const http = require('node:http');
const crypto = require('node:crypto');

function encodeAttr(tag, name, value) {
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

function encodeInt32Attr(tag, name, num) {
  const b = Buffer.alloc(4);
  b.writeInt32BE(num, 0);
  return encodeAttr(tag, name, b);
}

function encodeBoolAttr(name, bool) {
  return encodeAttr(0x22, name, Buffer.from([bool ? 1 : 0]));
}

function encodeRangeAttr(name, lower, upper) {
  const b = Buffer.alloc(8);
  b.writeInt32BE(lower, 0);
  b.writeInt32BE(upper, 4);
  return encodeAttr(0x33, name, b);
}

function encodeResolutionAttr(name, xDpi, yDpi, units = 3) {
  const b = Buffer.alloc(9);
  b.writeInt32BE(xDpi, 0);
  b.writeInt32BE(yDpi, 4);
  b[8] = units;
  return encodeAttr(0x32, name, b);
}

function encodeMemberAttr(memberName, valueTag, value) {
  return Buffer.concat([
    encodeAttr(0x4a, '', memberName),
    encodeAttr(valueTag, '', value),
  ]);
}

function encodeIntMemberAttr(memberName, num) {
  const b = Buffer.alloc(4);
  b.writeInt32BE(num, 0);
  return encodeMemberAttr(memberName, 0x21, b);
}

function encodeMediaCol(attrName, xDim, yDim, margin = 423) {
  return Buffer.concat([
    encodeAttr(0x34, attrName, Buffer.alloc(0)),
    encodeAttr(0x4a, '', 'media-size'),
    encodeAttr(0x34, '', Buffer.alloc(0)),
    encodeIntMemberAttr('x-dimension', xDim),
    encodeIntMemberAttr('y-dimension', yDim),
    encodeAttr(0x37, '', Buffer.alloc(0)),
    encodeIntMemberAttr('media-bottom-margin', margin),
    encodeIntMemberAttr('media-left-margin', margin),
    encodeIntMemberAttr('media-right-margin', margin),
    encodeIntMemberAttr('media-top-margin', margin),
    encodeMemberAttr('media-source', 0x44, 'auto'),
    encodeMemberAttr('media-type', 0x44, 'stationery'),
    encodeAttr(0x37, '', Buffer.alloc(0)),
  ]);
}

function makePrinterUuid(printerName) {
  const hex = crypto.createHash('sha256').update(printerName).digest('hex');
  return `urn:uuid:${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

function parseIppMessage(buf) {
  const msg = {
    versionMajor: 2,
    versionMinor: 0,
    operationIdOrStatus: 0,
    requestId: 1,
    attributes: new Map(),
    documentData: undefined,
    getStringAttr(name) {
      const vals = this.attributes.get(name);
      return vals && vals.length > 0 ? vals[0].toString('utf8') : undefined;
    },
    getIntAttr(name) {
      const vals = this.attributes.get(name);
      return vals && vals.length > 0 && vals[0].length >= 4 ? vals[0].readInt32BE(0) : undefined;
    },
    getBoolAttr(name) {
      const vals = this.attributes.get(name);
      return vals && vals.length > 0 && vals[0].length >= 1 ? vals[0][0] !== 0 : undefined;
    },
  };

  if (!buf || buf.length < 8) return msg;

  msg.versionMajor = buf[0];
  msg.versionMinor = buf[1];
  msg.operationIdOrStatus = buf.readInt16BE(2);
  msg.requestId = buf.readInt32BE(4);

  let offset = 8;
  let lastAttrName = '';
  let currentMemberName = '';

  while (offset < buf.length) {
    const tag = buf[offset++];
    if (tag === 0x03) {
      if (offset < buf.length) {
        msg.documentData = buf.subarray(offset);
      }
      break;
    }
    if (tag <= 0x0f) {
      lastAttrName = '';
      currentMemberName = '';
      continue;
    }
    if (offset + 2 > buf.length) break;
    const nameLen = buf.readUInt16BE(offset);
    offset += 2;
    if (offset + nameLen > buf.length) break;
    const rawName = nameLen > 0 ? buf.subarray(offset, offset + nameLen).toString('utf8') : '';
    offset += nameLen;
    if (rawName) {
      lastAttrName = rawName;
      currentMemberName = '';
    }
    if (offset + 2 > buf.length) break;
    const valLen = buf.readUInt16BE(offset);
    offset += 2;
    if (offset + valLen > buf.length) break;
    const valBuf = buf.subarray(offset, offset + valLen);
    offset += valLen;

    if (tag === 0x4a) {
      currentMemberName = valBuf.toString('utf8');
      continue;
    }
    if (tag === 0x34 || tag === 0x37) {
      if (tag === 0x37) currentMemberName = '';
      continue;
    }

    const attrKey = currentMemberName || lastAttrName;
    if (attrKey) {
      const list = msg.attributes.get(attrKey) || [];
      list.push(valBuf);
      msg.attributes.set(attrKey, list);
    }
  }

  return msg;
}

function createResponse(req, statusCode = 0x0000) {
  const header = Buffer.alloc(8);
  header[0] = req.versionMajor || 2;
  header[1] = req.versionMinor || 0;
  header.writeInt16BE(statusCode, 2);
  header.writeInt32BE(req.requestId, 4);

  return Buffer.concat([
    header,
    Buffer.from([0x01]),
    encodeAttr(0x47, 'attributes-charset', 'utf-8'),
    encodeAttr(0x48, 'attributes-natural-language', 'en'),
    Buffer.from([0x03]),
  ]);
}

function createJobResponse(req, jobId, jobUri, jobState, jobStateReason) {
  const header = Buffer.alloc(8);
  header[0] = req.versionMajor || 2;
  header[1] = req.versionMinor || 0;
  header.writeInt16BE(0x0000, 2);
  header.writeInt32BE(req.requestId, 4);

  return Buffer.concat([
    header,
    Buffer.from([0x01]),
    encodeAttr(0x47, 'attributes-charset', 'utf-8'),
    encodeAttr(0x48, 'attributes-natural-language', 'en'),
    Buffer.from([0x02]),
    encodeInt32Attr(0x21, 'job-id', jobId),
    encodeAttr(0x45, 'job-uri', jobUri),
    encodeInt32Attr(0x23, 'job-state', jobState),
    encodeAttr(0x44, 'job-state-reasons', jobStateReason),
    Buffer.from([0x03]),
  ]);
}

function createPrinterAttributesResponse(req, printerName, printerUri) {
  const header = Buffer.alloc(8);
  header[0] = req.versionMajor || 2;
  header[1] = req.versionMinor || 0;
  header.writeInt16BE(0x0000, 2);
  header.writeInt32BE(req.requestId, 4);

  return Buffer.concat([
    header,
    Buffer.from([0x01]),
    encodeAttr(0x47, 'attributes-charset', 'utf-8'),
    encodeAttr(0x48, 'attributes-natural-language', 'en'),
    Buffer.from([0x04]),
    encodeAttr(0x45, 'printer-uri-supported', printerUri),
    encodeAttr(0x44, 'uri-authentication-supported', 'none'),
    encodeAttr(0x44, 'uri-security-supported', 'none'),
    encodeAttr(0x42, 'printer-name', printerName),
    encodeAttr(0x41, 'printer-info', printerName),
    encodeAttr(0x41, 'printer-make-and-model', 'NextPrintShare Online Relay IPP'),
    encodeAttr(0x45, 'printer-uuid', makePrinterUuid(printerName)),
    encodeInt32Attr(0x23, 'printer-state', 3),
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
    encodeInt32Attr(0x23, 'operations-supported', 0x0002),
    encodeInt32Attr(0x23, '', 0x0004),
    encodeInt32Attr(0x23, '', 0x0005),
    encodeInt32Attr(0x23, '', 0x0006),
    encodeInt32Attr(0x23, '', 0x0008),
    encodeInt32Attr(0x23, '', 0x0009),
    encodeInt32Attr(0x23, '', 0x000a),
    encodeInt32Attr(0x23, '', 0x000b),
    encodeAttr(0x49, 'document-format-default', 'application/pdf'),
    encodeAttr(0x49, 'document-format-supported', 'application/pdf'),
    encodeAttr(0x49, '', 'image/jpeg'),
    encodeAttr(0x49, '', 'image/png'),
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
    encodeInt32Attr(0x23, 'print-quality-default', 4),
    encodeInt32Attr(0x23, 'print-quality-supported', 3),
    encodeInt32Attr(0x23, '', 4),
    encodeInt32Attr(0x23, '', 5),
    encodeInt32Attr(0x23, 'orientation-requested-default', 3),
    encodeInt32Attr(0x23, 'orientation-requested-supported', 3),
    encodeInt32Attr(0x23, '', 4),
    encodeResolutionAttr('printer-resolution-default', 300, 300),
    encodeResolutionAttr('printer-resolution-supported', 300, 300),
    Buffer.from([0x03]),
  ]);
}

function parseJobOptions(ippReq) {
  const rawName = ippReq.getStringAttr('job-name') || ippReq.getStringAttr('document-name') || '';
  const sanitizedName = rawName.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').trim();
  const jobName = sanitizedName || 'Virtual_Online_Print.pdf';

  const copies = Math.max(1, Math.min(99, ippReq.getIntAttr('copies') || 1));
  const colorAttr = ippReq.getStringAttr('print-color-mode') || 'color';
  const colorMode = colorAttr === 'monochrome' ? 'monochrome' : 'color';

  const sidesAttr = ippReq.getStringAttr('sides') || 'one-sided';
  const duplex =
    sidesAttr === 'two-sided-long-edge'
      ? 'duplex_long'
      : sidesAttr === 'two-sided-short-edge'
        ? 'duplex_short'
        : 'simplex';

  const orientCode = ippReq.getIntAttr('orientation-requested');
  const orientation = orientCode === 4 || orientCode === 5 ? 'landscape' : 'portrait';

  const mediaAttr = (ippReq.getStringAttr('media') || '').toLowerCase();
  let paperSize = 'A4';
  if (mediaAttr.includes('letter')) {
    paperSize = 'Letter';
  } else if (mediaAttr.includes('legal')) {
    paperSize = 'Legal';
  } else if (mediaAttr.includes('f4') || mediaAttr.includes('folio')) {
    paperSize = 'F4';
  } else {
    const xDim = ippReq.getIntAttr('x-dimension');
    const yDim = ippReq.getIntAttr('y-dimension');
    if (xDim && yDim) {
      const shortSide = Math.min(xDim, yDim);
      const longSide = Math.max(xDim, yDim);
      if (Math.abs(shortSide - 21590) <= 600 && Math.abs(longSide - 27940) <= 600) {
        paperSize = 'Letter';
      } else if (Math.abs(shortSide - 21590) <= 600 && Math.abs(longSide - 35560) <= 600) {
        paperSize = 'Legal';
      } else if (Math.abs(shortSide - 21500) <= 700 && Math.abs(longSide - 33000) <= 700) {
        paperSize = 'F4';
      }
    }
  }

  return { jobName, copies, colorMode, duplex, paperSize, orientation };
}

function createRelayServer(onDocument) {
  let nextJobId = 1;
  const jobs = new Map();

  const pruneJobs = () => {
    while (jobs.size > 100) {
      const oldestKey = jobs.keys().next().value;
      if (oldestKey === undefined) break;
      jobs.delete(oldestKey);
    }
  };

  const dispatchDoc = (record, documentData) => {
    if (!onDocument || !documentData || documentData.length === 0) {
      record.state = 9;
      record.reason = 'job-completed-successfully';
      return;
    }

    Promise.resolve(
      onDocument({
        documentData,
        jobName: record.jobName,
        copies: record.copies,
        colorMode: record.colorMode,
        duplex: record.duplex,
        paperSize: record.paperSize,
        orientation: record.orientation,
      })
    )
      .then((res) => {
        if (res && res.success === false) {
          record.state = 8;
          record.reason = 'job-completed-with-errors';
        } else {
          record.state = 9;
          record.reason = 'job-completed-successfully';
        }
      })
      .catch(() => {
        record.state = 8;
        record.reason = 'job-completed-with-errors';
      });
  };

  return http.createServer((req, res) => {
    const reqUrl = req.url || '/ipp/print';
    if (req.method === 'GET' && reqUrl.startsWith('/ipp/print')) {
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('NextPrintShare Client Online IPP Relay ready.');
      return;
    }

    if (req.method !== 'POST') {
      res.writeHead(404);
      res.end('Not found');
      return;
    }

    const MAX_BODY_BYTES = 100 * 1024 * 1024;
    const chunks = [];
    let totalBytes = 0;
    let payloadTooLarge = false;

    req.on('error', () => {
      if (!res.headersSent) {
        res.writeHead(400);
        res.end();
      }
    });

    req.on('data', (chunk) => {
      if (payloadTooLarge) return;
      totalBytes += chunk.length;
      if (totalBytes > MAX_BODY_BYTES) {
        payloadTooLarge = true;
        chunks.length = 0;
        if (!res.headersSent) {
          res.writeHead(413, { 'Content-Type': 'application/ipp' });
          res.end(Buffer.from([2, 0, 0x04, 0x08, 0, 0, 0, 1, 0x03]));
        }
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      if (payloadTooLarge || res.writableEnded) return;
      try {
      const rawBuffer = Buffer.concat(chunks);
      if (rawBuffer.length < 8) {
        res.writeHead(200, { 'Content-Type': 'application/ipp' });
        res.end(Buffer.from([2, 0, 0x04, 0x00, 0, 0, 0, 1, 0x03]));
        return;
      }

      const ippReq = parseIppMessage(rawBuffer);
      const op = ippReq.operationIdOrStatus;
      const addr = req.socket.localPort || 54322;
      const printerUri = ippReq.getStringAttr('printer-uri') || `http://127.0.0.1:${addr}/ipp/print`;

      if (op === 0x000b) {
        res.writeHead(200, { 'Content-Type': 'application/ipp' });
        res.end(createPrinterAttributesResponse(ippReq, 'NextPrintShare Online Relay', printerUri));
        return;
      }

      if (op === 0x0004 || op === 0x000a) {
        res.writeHead(200, { 'Content-Type': 'application/ipp' });
        res.end(createResponse(ippReq, 0x0000));
        return;
      }

      if (op === 0x0005) {
        const jobId = nextJobId++;
        const opts = parseJobOptions(ippReq);
        const record = { id: jobId, ...opts, chunks: [], state: 3, reason: 'job-incoming' };
        jobs.set(jobId, record);
        pruneJobs();
        res.writeHead(200, { 'Content-Type': 'application/ipp' });
        res.end(createJobResponse(ippReq, jobId, `${printerUri.replace(/\/+$/, '')}/jobs/${jobId}`, record.state, record.reason));
        return;
      }

      if (op === 0x0006) {
        const requestedJobId = ippReq.getIntAttr('job-id');
        let record = requestedJobId ? jobs.get(requestedJobId) : undefined;
        if (!record) {
          const opts = parseJobOptions(ippReq);
          const jobId = requestedJobId || nextJobId++;
          record = { id: jobId, ...opts, chunks: [], state: 3, reason: 'job-incoming' };
          jobs.set(jobId, record);
          pruneJobs();
        }
        if (ippReq.documentData && ippReq.documentData.length > 0) {
          record.chunks.push(ippReq.documentData);
        }
        const lastDocument = ippReq.getBoolAttr('last-document');
        if (lastDocument === false) {
          record.state = 3;
          record.reason = 'job-incoming';
        } else {
          record.state = 5;
          record.reason = 'job-printing';
          const mergedData = Buffer.concat(record.chunks);
          record.chunks = [];
          dispatchDoc(record, mergedData);
        }
        res.writeHead(200, { 'Content-Type': 'application/ipp' });
        res.end(createJobResponse(ippReq, record.id, `${printerUri.replace(/\/+$/, '')}/jobs/${record.id}`, record.state, record.reason));
        return;
      }

      if (op === 0x0002) {
        const jobId = nextJobId++;
        const opts = parseJobOptions(ippReq);
        const record = { id: jobId, ...opts, chunks: [], state: 5, reason: 'job-printing' };
        jobs.set(jobId, record);
        pruneJobs();
        dispatchDoc(record, ippReq.documentData);
        res.writeHead(200, { 'Content-Type': 'application/ipp' });
        res.end(createJobResponse(ippReq, jobId, `${printerUri.replace(/\/+$/, '')}/jobs/${jobId}`, record.state, record.reason));
        return;
      }

      if (op === 0x0009) {
        const requestedJobId = ippReq.getIntAttr('job-id') || 1;
        const record = jobs.get(requestedJobId);
        res.writeHead(200, { 'Content-Type': 'application/ipp' });
        res.end(
          createJobResponse(
            ippReq,
            requestedJobId,
            `${printerUri.replace(/\/+$/, '')}/jobs/${requestedJobId}`,
            record ? record.state : 9,
            record ? record.reason : 'job-completed-successfully'
          )
        );
        return;
      }

      if (op === 0x0008) {
        const requestedJobId = ippReq.getIntAttr('job-id');
        const record = requestedJobId ? jobs.get(requestedJobId) : undefined;
        if (record) {
          record.state = 7;
          record.reason = 'job-canceled-by-user';
        }
        res.writeHead(200, { 'Content-Type': 'application/ipp' });
        res.end(createResponse(ippReq, 0x0000));
        return;
      }

      res.writeHead(200, { 'Content-Type': 'application/ipp' });
      res.end(createResponse(ippReq, 0x0000));
      } catch {
        if (!res.headersSent) {
          res.writeHead(200, { 'Content-Type': 'application/ipp' });
          res.end(Buffer.from([2, 0, 0x05, 0x00, 0, 0, 0, 1, 0x03]));
        }
      }
    });
  });
}

function tryListen(server, port) {
  return new Promise((resolve, reject) => {
    const onError = (err) => {
      server.removeListener('listening', onListening);
      reject(err);
    };
    const onListening = () => {
      server.removeListener('error', onError);
      const addr = server.address();
      resolve(typeof addr === 'object' && addr ? addr.port : port);
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, '127.0.0.1');
  });
}

async function startIppRelay({ preferredPort = 54322, onDocument } = {}) {
  const server = createRelayServer(onDocument);
  const attempts = preferredPort === 0 ? [0] : [0, 1, 2, 3, 4, 5, 6].map((d) => preferredPort + d);

  let boundPort = null;
  let lastErr = null;
  for (const cand of attempts) {
    try {
      boundPort = await tryListen(server, cand);
      break;
    } catch (err) {
      lastErr = err;
    }
  }

  if (boundPort === null) {
    throw lastErr || new Error('Gagal memulai local IPP relay.');
  }

  return {
    server,
    port: boundPort,
    url: `http://127.0.0.1:${boundPort}/ipp/print`,
    stop: () =>
      new Promise((resolve) => {
        if (typeof server.closeIdleConnections === 'function') {
          server.closeIdleConnections();
        }
        if (typeof server.closeAllConnections === 'function') {
          server.closeAllConnections();
        }
        server.close(() => resolve());
      }),
  };
}

module.exports = {
  parseIppMessage,
  startIppRelay,
};
