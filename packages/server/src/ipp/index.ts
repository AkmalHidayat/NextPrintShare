import { FastifyInstance } from 'fastify';
import { IPrinterService } from '../hal/printers/index.js';
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { v4 as uuidv4 } from 'uuid';
import { PDFDocument } from 'pdf-lib';
import { lanOnlyPreHandler, serializePrintJob } from '../middleware/security.js';
import { getDatabase } from '../db/index.js';
import { ensurePrinterInDb } from '../routes/printers.js';
import { eventBus } from '../services/events.js';
import { convertToPdf } from '../services/converter.js';
import { PrintQueueWorker } from '../services/queue.js';

function encodeAttr(tag: number, name: string, value: Buffer | string): Buffer {
  const nameBuf = Buffer.from(name, 'utf8');
  const valBuf = typeof value === 'string' ? Buffer.from(value, 'utf8') : value;
  const out = Buffer.alloc(1 + 2 + nameBuf.length + 2 + valBuf.length);
  let offset = 0;
  out[offset++] = tag;
  out.writeUInt16BE(nameBuf.length, offset);
  offset += 2;
  nameBuf.copy(out, offset);
  offset += nameBuf.length;
  out.writeUInt16BE(valBuf.length, offset);
  offset += 2;
  valBuf.copy(out, offset);
  return out;
}

function encodeInt32Attr(tag: number, name: string, num: number): Buffer {
  const b = Buffer.alloc(4);
  b.writeInt32BE(num, 0);
  return encodeAttr(tag, name, b);
}

function encodeBoolAttr(name: string, bool: boolean): Buffer {
  return encodeAttr(0x22, name, Buffer.from([bool ? 1 : 0]));
}

function encodeRangeAttr(name: string, lower: number, upper: number): Buffer {
  const b = Buffer.alloc(8);
  b.writeInt32BE(lower, 0);
  b.writeInt32BE(upper, 4);
  return encodeAttr(0x33, name, b);
}

function encodeResolutionAttr(name: string, xDpi: number, yDpi: number, units: number = 3): Buffer {
  const b = Buffer.alloc(9);
  b.writeInt32BE(xDpi, 0);
  b.writeInt32BE(yDpi, 4);
  b[8] = units; // 3 = dots per inch
  return encodeAttr(0x32, name, b);
}

function encodeMemberAttr(memberName: string, valueTag: number, value: Buffer | string): Buffer {
  return Buffer.concat([
    encodeAttr(0x4a, '', memberName), // memberAttrName
    encodeAttr(valueTag, '', value),
  ]);
}

function encodeIntMemberAttr(memberName: string, num: number): Buffer {
  const b = Buffer.alloc(4);
  b.writeInt32BE(num, 0);
  return encodeMemberAttr(memberName, 0x21, b);
}

function encodeMediaCol(attrName: string, xDim: number, yDim: number, margin: number = 423): Buffer {
  return Buffer.concat([
    encodeAttr(0x34, attrName, Buffer.alloc(0)), // begCollection
    encodeAttr(0x4a, '', 'media-size'),
    encodeAttr(0x34, '', Buffer.alloc(0)), // nested begCollection
    encodeIntMemberAttr('x-dimension', xDim),
    encodeIntMemberAttr('y-dimension', yDim),
    encodeAttr(0x37, '', Buffer.alloc(0)), // endCollection (media-size)
    encodeIntMemberAttr('media-bottom-margin', margin),
    encodeIntMemberAttr('media-left-margin', margin),
    encodeIntMemberAttr('media-right-margin', margin),
    encodeIntMemberAttr('media-top-margin', margin),
    encodeMemberAttr('media-source', 0x44, 'auto'),
    encodeMemberAttr('media-type', 0x44, 'stationery'),
    encodeAttr(0x37, '', Buffer.alloc(0)), // endCollection (media-col)
  ]);
}

function makePrinterUuid(printerName: string): string {
  const hex = crypto.createHash('sha256').update(printerName).digest('hex');
  return `urn:uuid:${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

export class IppMessage {
  versionMajor: number = 2;
  versionMinor: number = 0;
  operationIdOrStatus: number = 0;
  requestId: number = 1;
  attributes: Map<string, Buffer[]> = new Map();
  documentData?: Buffer;

  static parse(buf: Buffer): IppMessage {
    const msg = new IppMessage();
    if (!buf || buf.length < 8) return msg;

    msg.versionMajor = buf[0];
    msg.versionMinor = buf[1];
    msg.operationIdOrStatus = buf.readInt16BE(2);
    msg.requestId = buf.readInt32BE(4);

    let offset = 8;
    let lastAttrName = '';

    while (offset < buf.length) {
      const tag = buf[offset++];

      // 0x03 = end-of-attributes-tag
      if (tag === 0x03) {
        if (offset < buf.length) {
          msg.documentData = buf.subarray(offset);
        }
        break;
      }

      // Delimiter tags (0x00 - 0x0F, excluding 0x03 handled above)
      if (tag <= 0x0f) {
        lastAttrName = '';
        continue;
      }

      // Value tag requires nameLength (2B) + name + valueLength (2B) + value
      if (offset + 2 > buf.length) break;
      const nameLen = buf.readUInt16BE(offset);
      offset += 2;

      if (offset + nameLen > buf.length) break;
      const rawName = nameLen > 0 ? buf.subarray(offset, offset + nameLen).toString('utf8') : '';
      offset += nameLen;

      if (rawName) {
        lastAttrName = rawName;
      }

      if (offset + 2 > buf.length) break;
      const valLen = buf.readUInt16BE(offset);
      offset += 2;

      if (offset + valLen > buf.length) break;
      const valBuf = buf.subarray(offset, offset + valLen);
      offset += valLen;

      if (lastAttrName) {
        const list = msg.attributes.get(lastAttrName) || [];
        list.push(valBuf);
        msg.attributes.set(lastAttrName, list);
      }
    }

    return msg;
  }

  getStringAttr(name: string): string | undefined {
    const values = this.attributes.get(name);
    if (!values || values.length === 0) return undefined;
    return values[0].toString('utf8');
  }

  getIntAttr(name: string): number | undefined {
    const values = this.attributes.get(name);
    if (!values || values.length === 0 || values[0].length < 4) return undefined;
    return values[0].readInt32BE(0);
  }

  static createResponse(req: IppMessage, statusCode: number = 0x0000): Buffer {
    const header = Buffer.alloc(8);
    header[0] = req.versionMajor || 2;
    header[1] = req.versionMinor || 0;
    header.writeInt16BE(statusCode, 2);
    header.writeInt32BE(req.requestId, 4);

    return Buffer.concat([
      header,
      Buffer.from([0x01]), // operation-attributes-tag
      encodeAttr(0x47, 'attributes-charset', 'utf-8'),
      encodeAttr(0x48, 'attributes-natural-language', 'en'),
      Buffer.from([0x03]), // end-of-attributes-tag
    ]);
  }

  static createJobResponse(
    req: IppMessage,
    jobId: number,
    jobUri: string,
    jobState: number,
    jobStateReason: string
  ): Buffer {
    const header = Buffer.alloc(8);
    header[0] = req.versionMajor || 2;
    header[1] = req.versionMinor || 0;
    header.writeInt16BE(0x0000, 2);
    header.writeInt32BE(req.requestId, 4);

    return Buffer.concat([
      header,
      Buffer.from([0x01]), // operation-attributes-tag
      encodeAttr(0x47, 'attributes-charset', 'utf-8'),
      encodeAttr(0x48, 'attributes-natural-language', 'en'),
      Buffer.from([0x02]), // job-attributes-tag
      encodeInt32Attr(0x21, 'job-id', jobId),
      encodeAttr(0x45, 'job-uri', jobUri),
      encodeInt32Attr(0x23, 'job-state', jobState),
      encodeAttr(0x44, 'job-state-reasons', jobStateReason),
      Buffer.from([0x03]), // end-of-attributes-tag
    ]);
  }

  static createPrinterAttributesResponse(
    req: IppMessage,
    printerName: string,
    printerUri: string = 'http://localhost:54321/ipp/print'
  ): Buffer {
    const header = Buffer.alloc(8);
    header[0] = req.versionMajor || 2;
    header[1] = req.versionMinor || 0;
    header.writeInt16BE(0x0000, 2);
    header.writeInt32BE(req.requestId, 4);

    return Buffer.concat([
      header,
      Buffer.from([0x01]), // operation-attributes-tag
      encodeAttr(0x47, 'attributes-charset', 'utf-8'),
      encodeAttr(0x48, 'attributes-natural-language', 'en'),
      Buffer.from([0x04]), // printer-attributes-tag
      encodeAttr(0x45, 'printer-uri-supported', printerUri),
      encodeAttr(0x44, 'uri-authentication-supported', 'none'),
      encodeAttr(0x44, 'uri-security-supported', 'none'),
      encodeAttr(0x42, 'printer-name', printerName),
      encodeAttr(0x41, 'printer-info', printerName),
      encodeAttr(0x41, 'printer-make-and-model', 'NextPrintShare Virtual IPP'),
      encodeAttr(0x45, 'printer-uuid', makePrinterUuid(printerName)),
      encodeInt32Attr(0x23, 'printer-state', 3), // 3 = idle
      encodeAttr(0x44, 'printer-state-reasons', 'none'),
      encodeBoolAttr('printer-is-accepting-jobs', true),
      encodeInt32Attr(0x21, 'queued-job-count', 0),
      encodeInt32Attr(0x21, 'printer-up-time', Math.max(1, Math.floor(process.uptime()))),
      encodeAttr(0x47, 'charset-configured', 'utf-8'),
      encodeAttr(0x47, 'charset-supported', 'utf-8'),
      encodeAttr(0x48, 'natural-language-configured', 'en'),
      encodeAttr(0x48, 'generated-natural-language-supported', 'en'),
      encodeAttr(0x44, 'ipp-versions-supported', '1.1'),
      encodeAttr(0x44, '', '2.0'),
      encodeAttr(0x44, 'ipp-features-supported', 'ipp-everywhere'),
      encodeInt32Attr(0x23, 'operations-supported', 0x0002), // Print-Job
      encodeInt32Attr(0x23, '', 0x0004), // Validate-Job
      encodeInt32Attr(0x23, '', 0x0005), // Create-Job
      encodeInt32Attr(0x23, '', 0x0006), // Send-Document
      encodeInt32Attr(0x23, '', 0x0008), // Cancel-Job
      encodeInt32Attr(0x23, '', 0x0009), // Get-Job-Attributes
      encodeInt32Attr(0x23, '', 0x000a), // Get-Jobs
      encodeInt32Attr(0x23, '', 0x000b), // Get-Printer-Attributes
      encodeAttr(0x49, 'document-format-default', 'application/pdf'),
      encodeAttr(0x49, 'document-format-supported', 'application/pdf'),
      encodeAttr(0x49, '', 'image/jpeg'),
      encodeAttr(0x44, 'pdf-versions-supported', 'adobe-1.4'),
      encodeAttr(0x44, '', 'adobe-1.7'),
      encodeAttr(0x44, '', 'iso-32000-1_2008'),
      encodeAttr(0x44, 'pdl-override-supported', 'attempted'),
      encodeAttr(0x44, 'compression-supported', 'none'),
      encodeBoolAttr('color-supported', true),
      encodeAttr(0x44, 'print-color-mode-default', 'color'),
      encodeAttr(0x44, 'print-color-mode-supported', 'color'),
      encodeAttr(0x44, '', 'monochrome'),
      encodeAttr(0x44, 'sides-default', 'one-sided'),
      encodeAttr(0x44, 'sides-supported', 'one-sided'),
      encodeAttr(0x44, '', 'two-sided-long-edge'),
      encodeAttr(0x44, '', 'two-sided-short-edge'),
      encodeAttr(0x44, 'media-default', 'iso_a4_210x297mm'),
      encodeAttr(0x44, 'media-supported', 'iso_a4_210x297mm'),
      encodeAttr(0x44, '', 'na_letter_8.5x11in'),
      encodeMediaCol('media-col-default', 21000, 29700, 423),
      encodeAttr(0x44, 'media-col-supported', 'media-size'),
      encodeAttr(0x44, '', 'media-top-margin'),
      encodeAttr(0x44, '', 'media-bottom-margin'),
      encodeAttr(0x44, '', 'media-left-margin'),
      encodeAttr(0x44, '', 'media-right-margin'),
      encodeAttr(0x44, '', 'media-source'),
      encodeAttr(0x44, '', 'media-type'),
      encodeInt32Attr(0x21, 'copies-default', 1),
      encodeRangeAttr('copies-supported', 1, 99),
      encodeInt32Attr(0x23, 'print-quality-default', 4), // normal
      encodeInt32Attr(0x23, 'print-quality-supported', 3),
      encodeInt32Attr(0x23, '', 4),
      encodeInt32Attr(0x23, '', 5),
      encodeInt32Attr(0x23, 'orientation-requested-default', 3), // portrait
      encodeInt32Attr(0x23, 'orientation-requested-supported', 3),
      encodeInt32Attr(0x23, '', 4),
      encodeResolutionAttr('printer-resolution-default', 300, 300),
      encodeResolutionAttr('printer-resolution-supported', 300, 300),
      Buffer.from([0x03]), // end-of-attributes-tag
    ]);
  }
}

interface IppJobRecord {
  id: number;
  jobName: string;
  copies: number;
  colorMode: 'color' | 'monochrome';
  duplex: 'simplex' | 'duplex_long' | 'duplex_short';
  paperSize: string;
  orientation: 'portrait' | 'landscape';
  state: number;
  reason: string;
}

export function registerIppRoutes(
  app: FastifyInstance,
  printerService: IPrinterService,
  queueWorker: PrintQueueWorker,
  uploadDir: string
) {
  let nextIppJobId = 1;
  const ippJobs = new Map<number, IppJobRecord>();

  const pruneIppJobs = () => {
    while (ippJobs.size > 200) {
      const oldestKey = ippJobs.keys().next().value;
      if (oldestKey === undefined) break;
      ippJobs.delete(oldestKey);
    }
  };

  const parseJobOptions = (ippReq: IppMessage) => {
    const rawName = ippReq.getStringAttr('job-name') || ippReq.getStringAttr('document-name') || '';
    const sanitizedName = rawName.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').trim();
    const jobName = sanitizedName || 'IPP_Network_Print.pdf';

    const copies = Math.max(1, Math.min(99, ippReq.getIntAttr('copies') || 1));
    const colorAttr = ippReq.getStringAttr('print-color-mode') || 'color';
    const colorMode: 'color' | 'monochrome' = colorAttr === 'monochrome' ? 'monochrome' : 'color';

    const sidesAttr = ippReq.getStringAttr('sides') || 'one-sided';
    const duplex: 'simplex' | 'duplex_long' | 'duplex_short' =
      sidesAttr === 'two-sided-long-edge'
        ? 'duplex_long'
        : sidesAttr === 'two-sided-short-edge'
          ? 'duplex_short'
          : 'simplex';

    const orientCode = ippReq.getIntAttr('orientation-requested');
    const orientation: 'portrait' | 'landscape' = orientCode === 4 || orientCode === 5 ? 'landscape' : 'portrait';

    const mediaAttr = (ippReq.getStringAttr('media') || '').toLowerCase();
    const paperSize = mediaAttr.includes('letter')
      ? 'Letter'
      : mediaAttr.includes('legal')
        ? 'Legal'
        : mediaAttr.includes('f4') || mediaAttr.includes('folio')
          ? 'F4'
          : 'A4';

    return { jobName, copies, colorMode, duplex, paperSize, orientation };
  };

  const detectMagicExt = (buf: Buffer): '.pdf' | '.jpg' | '.png' | null => {
    if (!buf || buf.length < 4) return null;
    if (buf.length >= 5 && buf.subarray(0, 5).toString('ascii') === '%PDF-') return '.pdf';
    if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return '.jpg';
    if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return '.png';
    return null;
  };

  const dispatchIppDocument = async (
    documentData: Buffer,
    targetPrinter: Awaited<ReturnType<IPrinterService['getPrinters']>>[number],
    meta: Omit<IppJobRecord, 'id' | 'state' | 'reason'>,
    ippRecord?: IppJobRecord
  ) => {
    const detectedExt = detectMagicExt(documentData);
    if (!detectedExt) {
      console.warn(`[IPP] Menolak format dokumen tidak didukung untuk job '${meta.jobName}'`);
      if (ippRecord) {
        ippRecord.state = 8;
        ippRecord.reason = 'document-format-error';
      }
      return;
    }

    fs.mkdirSync(uploadDir, { recursive: true });
    let pdfBuffer = documentData;
    let pagesCount = 1;
    if (detectedExt !== '.pdf') {
      const converted = await convertToPdf(documentData, detectedExt, uploadDir, {
        paperSize: meta.paperSize,
        orientation: meta.orientation
      });
      pdfBuffer = converted.pdfBuffer;
      pagesCount = converted.pagesCount;
    } else {
      try {
        const doc = await PDFDocument.load(documentData, { ignoreEncryption: true });
        pagesCount = Math.max(1, doc.getPageCount());
      } catch {
        pagesCount = 1;
      }
    }

    let dbPrinter: any = null;
    let sysUser: { id: string } | undefined;
    try {
      const db = getDatabase();
      dbPrinter = ensurePrinterInDb(targetPrinter);
      if (dbPrinter && dbPrinter.is_enabled === 0) {
        if (ippRecord) {
          ippRecord.state = 8;
          ippRecord.reason = 'printer-stopped';
        }
        return;
      }
      sysUser = db.prepare("SELECT id FROM users WHERE role = 'admin' ORDER BY created_at ASC LIMIT 1").get() as
        | { id: string }
        | undefined;
    } catch {
      // Fallback dispatch if DB is unavailable
    }

    const tempPath = path.join(uploadDir, `ipp_${Date.now()}_${uuidv4().slice(0, 6)}.pdf`);
    await fs.promises.writeFile(tempPath, pdfBuffer);

    const printOpts = {
      copies: meta.copies,
      paperSize: meta.paperSize,
      orientation: meta.orientation,
      colorMode: meta.colorMode,
      duplex: meta.duplex
    };

    if (dbPrinter && sysUser) {
      try {
        const db = getDatabase();
        const jobId = `ipp-${Date.now()}-${uuidv4().slice(0, 6)}`;
        db.prepare(`
          INSERT INTO print_jobs (
            id, user_id, printer_id, file_name, file_path, file_size,
            pages_count, copies, color_mode, duplex, paper_size, orientation, priority, status
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'normal', 'queued')
        `).run(
          jobId,
          sysUser.id,
          dbPrinter.id,
          meta.jobName,
          tempPath,
          pdfBuffer.length,
          pagesCount,
          meta.copies,
          meta.colorMode,
          meta.duplex,
          meta.paperSize,
          meta.orientation
        );

        const inserted = serializePrintJob(db.prepare('SELECT * FROM print_jobs WHERE id = ?').get(jobId));
        eventBus.emitEvent('job:created', inserted, sysUser.id);

        queueWorker
          .enqueueExecution(dbPrinter.id, jobId, 'normal', false)
          .then((res: any) => {
            if (ippRecord) {
              ippRecord.state = res?.success ? 9 : 8;
              ippRecord.reason = res?.success ? 'job-completed-successfully' : 'job-completed-with-errors';
            }
          })
          .catch((err: any) => {
            if (ippRecord) {
              ippRecord.state = 8;
              ippRecord.reason = 'job-completed-with-errors';
            }
            try {
              getDatabase()
                .prepare("UPDATE print_jobs SET status = 'failed', error_message = ?, finished_at = CURRENT_TIMESTAMP WHERE id = ?")
                .run(err?.message || 'IPP print failed', jobId);
            } catch {}
          });
        return;
      } catch {
        // Fallback direct dispatch if DB insert fails
      }
    }

    printerService
      .printPdf(targetPrinter.id, tempPath, printOpts)
      .then((res) => {
        if (ippRecord) {
          ippRecord.state = res.success ? 9 : 8;
          ippRecord.reason = res.success ? 'job-completed-successfully' : 'job-completed-with-errors';
        }
      })
      .catch(() => {
        if (ippRecord) {
          ippRecord.state = 8;
          ippRecord.reason = 'job-completed-with-errors';
        }
      });
  };

  const handleIpp = async (req: any, reply: any) => {
    const rawBuffer = req.body as Buffer;
    if (!rawBuffer || rawBuffer.length < 8) {
      reply.header('Content-Type', 'application/ipp');
      return reply.send(Buffer.from([2, 0, 0x04, 0x00, 0, 0, 0, 1, 0x03]));
    }

    const ippReq = IppMessage.parse(rawBuffer);
    const op = ippReq.operationIdOrStatus;
    const baseHost = req.headers?.host || 'localhost:54321';
    const requestPath = req.url || '/ipp/print';
    const fallbackUri = `http://${baseHost}${requestPath}`;
    const printerUri = ippReq.getStringAttr('printer-uri') || fallbackUri;

    const printers =
      op === 0x000b || op === 0x0002 || op === 0x0006
        ? await printerService.getPrinters()
        : [];
    const targetPrinter = printers.find((p) => p.isDefault) || printers[0];

    if (op === 0x000b) {
      // Get-Printer-Attributes
      const resp = IppMessage.createPrinterAttributesResponse(
        ippReq,
        targetPrinter?.displayName || 'NextPrintShare Virtual IPP',
        printerUri
      );
      reply.header('Content-Type', 'application/ipp');
      return reply.send(resp);
    }

    if (op === 0x0004 || op === 0x000a) {
      // Validate-Job or Get-Jobs
      reply.header('Content-Type', 'application/ipp');
      return reply.send(IppMessage.createResponse(ippReq, 0x0000));
    }

    if (op === 0x0005) {
      // Create-Job
      const jobId = nextIppJobId++;
      const parsed = parseJobOptions(ippReq);
      const record: IppJobRecord = {
        id: jobId,
        ...parsed,
        state: 3, // pending
        reason: 'job-incoming',
      };
      ippJobs.set(jobId, record);
      pruneIppJobs();

      reply.header('Content-Type', 'application/ipp');
      return reply.send(
        IppMessage.createJobResponse(
          ippReq,
          jobId,
          `${printerUri.replace(/\/+$/, '')}/jobs/${jobId}`,
          record.state,
          record.reason
        )
      );
    }

    if (op === 0x0006) {
      // Send-Document
      const requestedJobId = ippReq.getIntAttr('job-id');
      let record = requestedJobId ? ippJobs.get(requestedJobId) : undefined;
      if (!record) {
        const parsed = parseJobOptions(ippReq);
        const jobId = requestedJobId || nextIppJobId++;
        record = {
          id: jobId,
          ...parsed,
          state: 5,
          reason: 'job-printing',
        };
        ippJobs.set(jobId, record);
      pruneIppJobs();
      }

      if (ippReq.documentData && ippReq.documentData.length > 0 && targetPrinter) {
        record.state = 5; // processing
        record.reason = 'job-printing';
        await dispatchIppDocument(ippReq.documentData, targetPrinter, record, record);
      } else {
        record.state = 9; // completed
        record.reason = 'job-completed-successfully';
      }

      reply.header('Content-Type', 'application/ipp');
      return reply.send(
        IppMessage.createJobResponse(
          ippReq,
          record.id,
          `${printerUri.replace(/\/+$/, '')}/jobs/${record.id}`,
          record.state,
          record.reason
        )
      );
    }

    if (op === 0x0002) {
      // Print-Job
      const jobId = nextIppJobId++;
      const parsed = parseJobOptions(ippReq);
      const record: IppJobRecord = {
        id: jobId,
        ...parsed,
        state: 5,
        reason: 'job-printing',
      };
      ippJobs.set(jobId, record);
      pruneIppJobs();

      if (ippReq.documentData && ippReq.documentData.length > 0 && targetPrinter) {
        await dispatchIppDocument(ippReq.documentData, targetPrinter, record, record);
      } else {
        record.state = 9;
        record.reason = 'job-completed-successfully';
      }

      reply.header('Content-Type', 'application/ipp');
      return reply.send(
        IppMessage.createJobResponse(
          ippReq,
          record.id,
          `${printerUri.replace(/\/+$/, '')}/jobs/${record.id}`,
          record.state,
          record.reason
        )
      );
    }

    if (op === 0x0009) {
      // Get-Job-Attributes
      const requestedJobId = ippReq.getIntAttr('job-id') || 1;
      const record = ippJobs.get(requestedJobId);
      const state = record ? record.state : 9;
      const reason = record ? record.reason : 'job-completed-successfully';
      reply.header('Content-Type', 'application/ipp');
      return reply.send(
        IppMessage.createJobResponse(
          ippReq,
          requestedJobId,
          `${printerUri.replace(/\/+$/, '')}/jobs/${requestedJobId}`,
          state,
          reason
        )
      );
    }

    if (op === 0x0008) {
      // Cancel-Job
      const requestedJobId = ippReq.getIntAttr('job-id');
      const record = requestedJobId ? ippJobs.get(requestedJobId) : undefined;
      if (record) {
        record.state = 7; // canceled
        record.reason = 'job-canceled-by-user';
      }
      reply.header('Content-Type', 'application/ipp');
      return reply.send(IppMessage.createResponse(ippReq, 0x0000));
    }

    const responseBuf = IppMessage.createResponse(ippReq, 0x0000);
    reply.header('Content-Type', 'application/ipp');
    return reply.send(responseBuf);
  };

  app.addContentTypeParser(
    'application/ipp',
    { parseAs: 'buffer', bodyLimit: 50 * 1024 * 1024 },
    (_req, body, done) => {
      done(null, body);
    }
  );

  app.get('/ipp/print', { preHandler: [lanOnlyPreHandler] }, async (_req, reply) => {
    return reply.type('text/plain').send('NextPrintShare IPP Everywhere endpoint ready.');
  });

  app.post('/ipp/print', { preHandler: [lanOnlyPreHandler] }, handleIpp);
  app.post('/printers/:name', { preHandler: [lanOnlyPreHandler] }, handleIpp);
}
