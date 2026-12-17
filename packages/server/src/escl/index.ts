import { FastifyInstance } from 'fastify';
import { IScannerService } from '../hal/scanners/index.js';
import path from 'node:path';
import fs from 'node:fs';
import { lanOnlyPreHandler } from '../middleware/security.js';
import { getDatabase } from '../db/index.js';
import { eventBus } from '../services/events.js';

export function registerEsclRoutes(app: FastifyInstance, scannerService: IScannerService, scansDir: string) {
  app.get('/eSCL/ScannerCapabilities', { preHandler: [lanOnlyPreHandler] }, async (req, reply) => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<scan:ScannerCapabilities xmlns:scan="http://schemas.hp.com/imaging/escl/2011/05/03" xmlns:pwg="http://www.pwg.org/schemas/2010/12/sm">
  <pwg:Version>2.63</pwg:Version>
  <pwg:MakeAndModel>NextPrintShare Universal Scanner</pwg:MakeAndModel>
  <pwg:Manufacturer>NextPrintShare</pwg:Manufacturer>
  <scan:Platen>
    <scan:PlatenInputCaps>
      <scan:MinWidth>300</scan:MinWidth>
      <scan:MaxWidth>2550</scan:MaxWidth>
      <scan:MinHeight>300</scan:MinHeight>
      <scan:MaxHeight>3507</scan:MaxHeight>
      <scan:MaxScanRegions>1</scan:MaxScanRegions>
      <scan:SettingProfiles>
        <scan:SettingProfile>
          <scan:ColorModes>
            <scan:ColorMode>RGB24</scan:ColorMode>
            <scan:ColorMode>Grayscale8</scan:ColorMode>
          </scan:ColorModes>
          <scan:SupportedResolutions>
            <scan:DiscreteResolutions>
              <scan:DiscreteResolution>
                <scan:XResolution>150</scan:XResolution>
                <scan:YResolution>150</scan:YResolution>
              </scan:DiscreteResolution>
              <scan:DiscreteResolution>
                <scan:XResolution>300</scan:XResolution>
                <scan:YResolution>300</scan:YResolution>
              </scan:DiscreteResolution>
            </scan:DiscreteResolutions>
          </scan:SupportedResolutions>
          <scan:DocumentFormats>
            <scan:DocumentFormat>application/pdf</scan:DocumentFormat>
            <scan:DocumentFormat>image/jpeg</scan:DocumentFormat>
          </scan:DocumentFormats>
        </scan:SettingProfile>
      </scan:SettingProfiles>
    </scan:PlatenInputCaps>
  </scan:Platen>
</scan:ScannerCapabilities>`;

    reply.header('Content-Type', 'text/xml');
    return reply.send(xml);
  });

  app.get('/eSCL/ScannerStatus', { preHandler: [lanOnlyPreHandler] }, async (req, reply) => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<scan:ScannerStatus xmlns:scan="http://schemas.hp.com/imaging/escl/2011/05/03" xmlns:pwg="http://www.pwg.org/schemas/2010/12/sm">
  <pwg:Version>2.63</pwg:Version>
  <pwg:State>Idle</pwg:State>
</scan:ScannerStatus>`;

    reply.header('Content-Type', 'text/xml');
    return reply.send(xml);
  });

  app.post('/eSCL/ScanJobs', { preHandler: [lanOnlyPreHandler] }, async (req, reply) => {
    const scanners = await scannerService.getScanners();
    const targetScanner = scanners[0];

    const result = await scannerService.scanDocument(
      targetScanner ? targetScanner.id : 'default',
      {
        resolutionDpi: 300,
        colorMode: 'color',
        outputFormat: 'pdf'
      },
      scansDir
    );

    if (result.success && result.jobId) {
      try {
        if (targetScanner && result.filePath && fs.existsSync(result.filePath)) {
          const db = getDatabase();
          let dbScanner = db.prepare('SELECT id FROM scanners WHERE id = ? OR system_name = ?').get(targetScanner.id, targetScanner.systemName) as any;
          if (!dbScanner) {
            db.prepare(`
              INSERT INTO scanners (id, system_name, display_name, is_enabled, capabilities_json, status, last_seen)
              VALUES (?, ?, ?, 1, ?, ?, ?)
            `).run(
              targetScanner.id,
              targetScanner.systemName,
              targetScanner.displayName,
              JSON.stringify(targetScanner.capabilities),
              targetScanner.status,
              targetScanner.lastSeen
            );
            dbScanner = { id: targetScanner.id };
          }
          const sysUser = db.prepare("SELECT id FROM users WHERE role = 'admin' ORDER BY created_at ASC LIMIT 1").get() as
            | { id: string }
            | undefined;
          if (sysUser) {
            const stat = fs.statSync(result.filePath);
            db.prepare(`
              INSERT INTO scan_jobs (
                id, user_id, scanner_id, resolution_dpi, color_mode, output_format, file_path, file_size, status, finished_at
              ) VALUES (?, ?, ?, 300, 'color', 'pdf', ?, ?, 'completed', CURRENT_TIMESTAMP)
            `).run(result.jobId, sysUser.id, dbScanner.id, result.filePath, stat.size);
            eventBus.emitEvent('scan:created', { jobId: result.jobId, source: 'eSCL' });
          }
        }
      } catch {
        // DB logging failure must not fail eSCL response
      }

      reply.status(201);
      reply.header('Location', `/eSCL/ScanJobs/${result.jobId}/NextDocument`);
      return reply.send('');
    }
    reply.status(500);
    return reply.send('Gagal membuat scan job eSCL');
  });

  app.get('/eSCL/ScanJobs/:jobId/NextDocument', { preHandler: [lanOnlyPreHandler] }, async (req: any, reply) => {
    const { jobId } = req.params;
    const files = fs.readdirSync(scansDir).filter(f => f.includes(jobId));
    if (files.length === 0) {
      return reply.status(404).send('Dokumen eSCL tidak ditemukan');
    }

    const filePath = path.join(scansDir, files[0]);
    reply.header('Content-Type', 'application/pdf');
    return reply.send(fs.createReadStream(filePath));
  });
}
