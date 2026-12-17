import { getDatabase } from '../db/index.js';
import { AuditLogEntry } from '@nextprintshare/common';

export interface AuditParams {
  userId?: string | null;
  action: string;
  details?: Record<string, unknown>;
  ipAddress?: string;
}

export function logAudit(params: AuditParams): void {
  try {
    const db = getDatabase();
    db.prepare(`
      INSERT INTO audit_logs (user_id, action, details_json, ip_address)
      VALUES (?, ?, ?, ?)
    `).run(
      params.userId || null,
      params.action,
      params.details ? JSON.stringify(params.details) : null,
      params.ipAddress || null
    );
  } catch {
    // Audit failures must not break primary application operations
  }
}

export function getAuditLogs(options: { limit?: number; search?: string } = {}): AuditLogEntry[] {
  const db = getDatabase();
  const limit = Math.min(Math.max(options.limit || 100, 1), 500);
  const search = options.search?.trim();

  let rows: any[];
  if (search) {
    const like = `%${search}%`;
    rows = db.prepare(`
      SELECT a.id, a.user_id, u.username, u.display_name, a.action, a.details_json, a.ip_address, a.created_at
      FROM audit_logs a
      LEFT JOIN users u ON a.user_id = u.id
      WHERE a.action LIKE ? OR a.details_json LIKE ? OR u.username LIKE ? OR u.display_name LIKE ? OR a.ip_address LIKE ?
      ORDER BY a.id DESC
      LIMIT ?
    `).all(like, like, like, like, like, limit);
  } else {
    rows = db.prepare(`
      SELECT a.id, a.user_id, u.username, u.display_name, a.action, a.details_json, a.ip_address, a.created_at
      FROM audit_logs a
      LEFT JOIN users u ON a.user_id = u.id
      ORDER BY a.id DESC
      LIMIT ?
    `).all(limit);
  }

  return rows.map(row => {
    let details: Record<string, unknown> | undefined;
    if (row.details_json) {
      try {
        details = JSON.parse(row.details_json);
      } catch {
        details = { raw: row.details_json };
      }
    }
    return {
      id: row.id,
      userId: row.user_id || undefined,
      username: row.username || undefined,
      displayName: row.display_name || undefined,
      action: row.action,
      details,
      ipAddress: row.ip_address || undefined,
      createdAt: row.created_at
    };
  });
}
