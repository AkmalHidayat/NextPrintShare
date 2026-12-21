import fs from 'node:fs';
import path from 'node:path';
import { getDatabase, getHostSettings, parseSqliteTimestampMs } from '../db/index.js';

function isInsideDir(filePath: string, dirPath: string): boolean {
  const resolvedFile = path.resolve(filePath);
  const resolvedDir = path.resolve(dirPath);
  const rel = path.relative(resolvedDir, resolvedFile);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

export function runCleanup(uploadDir: string, scansDir: string): { removedFiles: number } {
  let removedFiles = 0;

  try {
    const db = getDatabase();
    const settings = getHostSettings();
    const printCutoffMs = Date.now() - settings.printRetentionMinutes * 60 * 1000;
    const scanCutoffMs = Date.now() - settings.scanRetentionMinutes * 60 * 1000;

    // 1. Clean expired print job files that are no longer active/held
    const printJobs = db
      .prepare(`
        SELECT id, file_path, created_at, finished_at, status
        FROM print_jobs
        WHERE status IN ('completed', 'failed', 'cancelled') AND file_path != ''
      `)
      .all() as Array<{ id: string; file_path: string; created_at: string; finished_at?: string; status: string }>;

    const activePrintPaths = new Set(
      (
        db
          .prepare(`
            SELECT file_path FROM print_jobs
            WHERE status IN ('queued', 'processing', 'held_for_pin', 'pending_approval')
          `)
          .all() as Array<{ file_path: string }>
      ).map(r => path.resolve(r.file_path))
    );

    for (const job of printJobs) {
      const refTime = parseSqliteTimestampMs(job.finished_at || job.created_at);
      if (!Number.isNaN(refTime) && refTime < printCutoffMs && job.file_path) {
        const resolved = path.resolve(job.file_path);
        if (isInsideDir(resolved, uploadDir) && !activePrintPaths.has(resolved) && fs.existsSync(resolved)) {
          try {
            fs.unlinkSync(resolved);
            removedFiles++;
          } catch {}
        }
      }
    }

    // 2. Clean expired scan files
    const scanJobs = db
      .prepare(`
        SELECT id, file_path, created_at, finished_at
        FROM scan_jobs
        WHERE status IN ('completed', 'failed', 'cancelled') AND file_path != ''
      `)
      .all() as Array<{ id: string; file_path: string; created_at: string; finished_at?: string }>;

    for (const sJob of scanJobs) {
      const refTime = parseSqliteTimestampMs(sJob.finished_at || sJob.created_at);
      if (!Number.isNaN(refTime) && refTime < scanCutoffMs && sJob.file_path) {
        const resolved = path.resolve(sJob.file_path);
        if ((isInsideDir(resolved, scansDir) || isInsideDir(resolved, uploadDir)) && fs.existsSync(resolved)) {
          try {
            fs.unlinkSync(resolved);
            removedFiles++;
          } catch {}
        }
      }
    }

    // 3. Clean orphan files in uploadDir & scansDir older than max retention
    const maxCutoff = Math.min(printCutoffMs, scanCutoffMs);
    for (const dir of [uploadDir, scansDir]) {
      if (!fs.existsSync(dir)) continue;
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (!entry.isFile()) continue;
        const fullPath = path.resolve(dir, entry.name);
        if (activePrintPaths.has(fullPath)) continue;
        try {
          const stat = fs.statSync(fullPath);
          if (stat.mtimeMs < maxCutoff) {
            fs.unlinkSync(fullPath);
            removedFiles++;
          }
        } catch {}
      }
    }
    // 4. Prune expired pairing codes (> 1 day old) and old audit logs (> 90 days / keep latest 10000)
    try {
      db.prepare("DELETE FROM pairing_codes WHERE expires_at < datetime('now', '-1 day')").run();
      db.prepare("DELETE FROM audit_logs WHERE created_at < datetime('now', '-90 days')").run();
      db.prepare(`
        DELETE FROM audit_logs
        WHERE id NOT IN (SELECT id FROM audit_logs ORDER BY id DESC LIMIT 10000)
      `).run();
    } catch {
      // Non-fatal DB pruning
    }
  } catch {
    // Cleanup never crashes server loop
  }

  return { removedFiles };
}

export function startCleanupScheduler(uploadDir: string, scansDir: string): NodeJS.Timeout {
  runCleanup(uploadDir, scansDir);
  const timer = setInterval(() => {
    runCleanup(uploadDir, scansDir);
  }, 5 * 60 * 1000);
  timer.unref();
  return timer;
}
