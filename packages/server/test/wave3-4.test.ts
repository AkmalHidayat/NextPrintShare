import { describe, it, expect, afterEach } from 'vitest';
import path from 'node:path';
import fs from 'node:fs';
import { initDatabase, getDatabase, closeDatabase, getHostSettings, saveHostSettings } from '../src/db/index.js';
import { buildApp } from '../src/app.js';
import { MockPrinterService } from '../src/hal/printers/mock.js';
import { MockScannerService } from '../src/hal/scanners/mock.js';
import { startNextPrintShareServer, eventBus } from '../src/bootstrap.js';
import { IppMessage } from '../src/ipp/index.js';

describe('Wave 3 & Wave 4: Hybrid WASM SQLite, Pro IPP/eSCL, and Bootstrap Server', () => {
  const tempPaths: string[] = [];
  const origDataDir = process.env.NEXTPRINTSHARE_DATA_DIR;

  afterEach(async () => {
    closeDatabase();
    if (origDataDir === undefined) {
      delete process.env.NEXTPRINTSHARE_DATA_DIR;
    } else {
      process.env.NEXTPRINTSHARE_DATA_DIR = origDataDir;
    }

    for (const p of tempPaths.splice(0, tempPaths.length)) {
      if (fs.existsSync(p)) {
        try {
          fs.rmSync(p, { recursive: true, force: true });
        } catch {
          // ignore cleanup lock errors
        }
      }
    }
  });

  it('should initialize node-sqlite3-wasm driver, persist settings, and insert jobs', () => {
    const wasmDbPath = path.resolve(process.cwd(), `test-wave34-wasm-${Date.now()}.db`);
    tempPaths.push(wasmDbPath);

    const db = initDatabase(wasmDbPath, 'wasm');
    expect(db.driver).toBe('wasm');

    const admin = db.prepare('SELECT id, username, role FROM users WHERE username = ?').get('admin') as any;
    expect(admin).toBeTruthy();
    expect(admin.role).toBe('admin');

    const missing = db.prepare('SELECT id FROM users WHERE username = ?').get('does-not-exist');
    expect(missing).toBeUndefined();

    saveHostSettings({ printRetentionMinutes: 120, requireGuestApproval: true });
    const updated = getHostSettings();
    expect(updated.printRetentionMinutes).toBe(120);
    expect(updated.requireGuestApproval).toBe(true);

    db.prepare(`
      INSERT INTO printers (id, system_name, display_name, is_enabled, is_default, status)
      VALUES ('wasm-p1', 'WASM_Printer', 'WASM Printer', 1, 1, 'idle')
    `).run();

    db.prepare(`
      INSERT INTO print_jobs (
        id, user_id, printer_id, file_name, file_path, file_size,
        pages_count, copies, color_mode, duplex, paper_size, orientation, priority, status
      ) VALUES ('wasm-j1', ?, 'wasm-p1', 'test.pdf', '/tmp/test.pdf', 128, 1, 1, 'color', 'simplex', 'A4', 'portrait', 'high', 'queued')
    `).run(admin.id);

    closeDatabase();

    // Reopen to verify persistence on disk via WASM
    const reopened = initDatabase(wasmDbPath, 'wasm');
    const savedJob = reopened.prepare('SELECT id, priority, status FROM print_jobs WHERE id = ?').get('wasm-j1') as any;
    expect(savedJob).toEqual({ id: 'wasm-j1', priority: 'high', status: 'queued' });
    expect(getHostSettings().printRetentionMinutes).toBe(120);
    expect(getHostSettings().requireGuestApproval).toBe(true);
  });

  it('should expose IPP capabilities and log IPP Print-Job + eSCL ScanJobs to database', async () => {
    const testDbPath = path.resolve(process.cwd(), `test-wave34-ippescl-${Date.now()}.db`);
    const uploadDir = path.resolve(process.cwd(), `test-wave34-uploads-${Date.now()}`);
    tempPaths.push(testDbPath, uploadDir);

    initDatabase(testDbPath);
    const app = await buildApp({
      printerService: new MockPrinterService(),
      scannerService: new MockScannerService(),
      uploadDir,
      jwtSecret: 'test-wave34-secret',
    });
    await app.ready();

    // 1. IPP Get-Printer-Attributes (0x000B)
    const attrHeader = Buffer.alloc(8);
    attrHeader[0] = 2;
    attrHeader[1] = 0;
    attrHeader.writeInt16BE(0x000b, 2);
    attrHeader.writeInt32BE(77, 4);
    const attrRes = await app.inject({
      method: 'POST',
      url: '/ipp/print',
      headers: { 'Content-Type': 'application/ipp' },
      payload: Buffer.concat([attrHeader, Buffer.from([0x01, 0x03])]),
    });

    expect(attrRes.statusCode).toBe(200);
    const attrText = attrRes.rawPayload.toString('utf8');
    expect(attrText).toContain('application/pdf');
    expect(attrText).toContain('iso_a4_210x297mm');
    expect(attrText).toContain('one-sided');

    // 2. IPP Print-Job (0x0002) -> logged to print_jobs
    const printHeader = Buffer.alloc(8);
    printHeader[0] = 2;
    printHeader[1] = 0;
    printHeader.writeInt16BE(0x0002, 2);
    printHeader.writeInt32BE(88, 4);
    const printRes = await app.inject({
      method: 'POST',
      url: '/ipp/print',
      headers: { 'Content-Type': 'application/ipp' },
      payload: Buffer.concat([
        printHeader,
        Buffer.from([0x01, 0x03]),
        Buffer.from('%PDF-1.4\n%Test IPP payload'),
      ]),
    });
    expect(printRes.statusCode).toBe(200);

    const db = getDatabase();
    const ippJobs = db.prepare("SELECT file_name FROM print_jobs WHERE file_name = 'IPP_Network_Print.pdf'").all() as any[];
    expect(ippJobs.length).toBeGreaterThanOrEqual(1);

    // 3. eSCL ScanJobs -> returns 201 and logs to scan_jobs + emits SSE event
    let emittedScan = false;
    const listener = () => {
      emittedScan = true;
    };
    eventBus.on('scan:created', listener);

    const scanRes = await app.inject({
      method: 'POST',
      url: '/eSCL/ScanJobs',
    });
    eventBus.off('scan:created', listener);

    expect(scanRes.statusCode).toBe(201);
    expect(scanRes.headers.location).toContain('/eSCL/ScanJobs/');
    expect(emittedScan).toBe(true);

    const scanRows = db.prepare("SELECT id, output_format, status FROM scan_jobs WHERE output_format = 'pdf'").all() as any[];
    expect(scanRows.length).toBeGreaterThanOrEqual(1);

    await app.close();
  });

  it('should boot in-process bootstrap server, authenticate, list printers, and stop cleanly', async () => {
    const tmpDataDir = path.resolve(process.cwd(), `test-wave34-boot-${Date.now()}`);
    tempPaths.push(tmpDataDir);

    const handle = await startNextPrintShareServer({
      port: 0,
      host: '127.0.0.1',
      dataDir: tmpDataDir,
      enableMdns: false,
      enableAutoTunnel: false,
    });

    try {
      expect(handle.port).toBeGreaterThan(0);
      expect(fs.existsSync(path.join(tmpDataDir, 'nextprintshare.db'))).toBe(true);

      const loginRes = await fetch(`http://127.0.0.1:${handle.port}/api/v1/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'admin', password: 'admin' }),
      });
      expect(loginRes.status).toBe(200);
      const loginJson = (await loginRes.json()) as any;
      expect(loginJson.success).toBe(true);
      expect(typeof loginJson.token).toBe('string');

      const printersRes = await fetch(`http://127.0.0.1:${handle.port}/api/v1/printers`, {
        headers: { Authorization: `Bearer ${loginJson.token}` },
      });
      expect(printersRes.status).toBe(200);
      const printersJson = (await printersRes.json()) as any;
      expect(printersJson.success).toBe(true);
      expect(Array.isArray(printersJson.printers)).toBe(true);
    } finally {
    await handle.stop();
    }
  }, 20000);

  it('should parse IPP TLV containing 0x03 bytes and support Validate-Job/Create-Job/Send-Document/Get-Job-Attributes', async () => {
    const encodeIppStr = (tag: number, name: string, val: string) => {
      const nb = Buffer.from(name, 'utf8');
      const vb = Buffer.from(val, 'utf8');
      const buf = Buffer.alloc(1 + 2 + nb.length + 2 + vb.length);
      buf[0] = tag;
      buf.writeUInt16BE(nb.length, 1);
      nb.copy(buf, 3);
      buf.writeUInt16BE(vb.length, 3 + nb.length);
      vb.copy(buf, 5 + nb.length);
      return buf;
    };
    const encodeIppInt = (tag: number, name: string, num: number) => {
      const nb = Buffer.from(name, 'utf8');
      const buf = Buffer.alloc(1 + 2 + nb.length + 2 + 4);
      buf[0] = tag;
      buf.writeUInt16BE(nb.length, 1);
      nb.copy(buf, 3);
      buf.writeUInt16BE(4, 3 + nb.length);
      buf.writeInt32BE(num, 5 + nb.length);
      return buf;
    };

    // Build IPP payload where copies int32 = 3 (contains byte 0x03!)
    const hdr = Buffer.alloc(8);
    hdr[0] = 2;
    hdr[1] = 0;
    hdr.writeInt16BE(0x0002, 2);
    hdr.writeInt32BE(555, 4);

    const pdfBytes = Buffer.from('%PDF-1.4\n%SafeBody');
    const rawMsg = Buffer.concat([
      hdr,
      Buffer.from([0x01]),
      encodeIppStr(0x47, 'attributes-charset', 'utf-8'),
      encodeIppStr(0x42, 'job-name', 'Laporan_Keuangan.pdf'),
      Buffer.from([0x02]),
      encodeIppInt(0x21, 'copies', 3),
      Buffer.from([0x03]),
      pdfBytes,
    ]);

    const parsed = IppMessage.parse(rawMsg);
    expect(parsed.getStringAttr('job-name')).toBe('Laporan_Keuangan.pdf');
    expect(parsed.getIntAttr('copies')).toBe(3);
    expect(parsed.documentData?.equals(pdfBytes)).toBe(true);

    const testDbPath = path.resolve(process.cwd(), `test-wave34-ippflow-${Date.now()}.db`);
    const uploadDir = path.resolve(process.cwd(), `test-wave34-ippflow-up-${Date.now()}`);
    tempPaths.push(testDbPath, uploadDir);

    initDatabase(testDbPath);
    const app = await buildApp({
      printerService: new MockPrinterService(),
      scannerService: new MockScannerService(),
      uploadDir,
      jwtSecret: 'test-wave34-ippflow-secret',
    });
    await app.ready();

    // Get-Printer-Attributes includes Windows 11 IPP Class Driver required attributes
    const gaHdr = Buffer.alloc(8);
    gaHdr[0] = 2;
    gaHdr[1] = 0;
    gaHdr.writeInt16BE(0x000b, 2);
    gaHdr.writeInt32BE(10, 4);
    const gaRes = await app.inject({
      method: 'POST',
      url: '/ipp/print',
      headers: { 'Content-Type': 'application/ipp', host: '127.0.0.1:54321' },
      payload: Buffer.concat([gaHdr, Buffer.from([0x01, 0x03])]),
    });
    expect(gaRes.statusCode).toBe(200);
    const gaStr = gaRes.rawPayload.toString('utf8');
    expect(gaStr).toContain('printer-uri-supported');
    expect(gaStr).toContain('media-col-default');
    expect(gaStr).toContain('operations-supported');
    expect(gaStr).toContain('print-color-mode-supported');
    expect(gaStr).toContain('ipp-features-supported');

    // Validate-Job (0x0004)
    const vjHdr = Buffer.alloc(8);
    vjHdr[0] = 2;
    vjHdr[1] = 0;
    vjHdr.writeInt16BE(0x0004, 2);
    vjHdr.writeInt32BE(11, 4);
    const vjRes = await app.inject({
      method: 'POST',
      url: '/ipp/print',
      headers: { 'Content-Type': 'application/ipp' },
      payload: Buffer.concat([vjHdr, Buffer.from([0x01, 0x03])]),
    });
    expect(vjRes.statusCode).toBe(200);
    expect(vjRes.rawPayload.readInt16BE(2)).toBe(0x0000);

    // Create-Job (0x0005)
    const cjHdr = Buffer.alloc(8);
    cjHdr[0] = 2;
    cjHdr[1] = 0;
    cjHdr.writeInt16BE(0x0005, 2);
    cjHdr.writeInt32BE(12, 4);
    const cjRes = await app.inject({
      method: 'POST',
      url: '/ipp/print',
      headers: { 'Content-Type': 'application/ipp', host: '127.0.0.1:54321' },
      payload: Buffer.concat([
        cjHdr,
        Buffer.from([0x01]),
        encodeIppStr(0x42, 'job-name', 'Invoice_Windows_IPP.pdf'),
        Buffer.from([0x03]),
      ]),
    });
    expect(cjRes.statusCode).toBe(200);
    const cjParsed = IppMessage.parse(cjRes.rawPayload);
    const createdJobId = cjParsed.getIntAttr('job-id');
    expect(createdJobId).toBe(1);

    // Send-Document (0x0006)
    const sdHdr = Buffer.alloc(8);
    sdHdr[0] = 2;
    sdHdr[1] = 0;
    sdHdr.writeInt16BE(0x0006, 2);
    sdHdr.writeInt32BE(13, 4);
    const sdRes = await app.inject({
      method: 'POST',
      url: '/ipp/print',
      headers: { 'Content-Type': 'application/ipp', host: '127.0.0.1:54321' },
      payload: Buffer.concat([
        sdHdr,
        Buffer.from([0x01]),
        encodeIppInt(0x21, 'job-id', createdJobId!),
        Buffer.from([0x03]),
        pdfBytes,
      ]),
    });
    expect(sdRes.statusCode).toBe(200);
    expect(sdRes.rawPayload.readInt16BE(2)).toBe(0x0000);

    const db = getDatabase();
    const row = db.prepare("SELECT file_name FROM print_jobs WHERE file_name = 'Invoice_Windows_IPP.pdf'").get() as any;
    expect(row?.file_name).toBe('Invoice_Windows_IPP.pdf');

    // Get-Job-Attributes (0x0009)
    const gjHdr = Buffer.alloc(8);
    gjHdr[0] = 2;
    gjHdr[1] = 0;
    gjHdr.writeInt16BE(0x0009, 2);
    gjHdr.writeInt32BE(14, 4);
    const gjRes = await app.inject({
      method: 'POST',
      url: '/ipp/print',
      headers: { 'Content-Type': 'application/ipp', host: '127.0.0.1:54321' },
      payload: Buffer.concat([gjHdr, Buffer.from([0x01]), encodeIppInt(0x21, 'job-id', createdJobId!), Buffer.from([0x03])]),
    });
    expect(gjRes.statusCode).toBe(200);
    expect(IppMessage.parse(gjRes.rawPayload).getIntAttr('job-id')).toBe(createdJobId);

    await app.close();
  });
});
