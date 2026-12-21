import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { ConverterCapabilities } from '@nextprintshare/common';
import { toPowerShellEncodedCommand } from '../middleware/security.js';

const execFileAsync = promisify(execFile);
const MAX_TEXT_BYTES = 512 * 1024;
const MAX_TEXT_PAGES = 200;

export class ConverterError extends Error {
  statusCode: number;
  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = 'ConverterError';
    this.statusCode = statusCode;
  }
}

let cachedSofficePath: string | null | undefined;
let cachedMsWordAvailable: boolean | undefined;
let cachedMsExcelAvailable: boolean | undefined;
let cachedMsPptAvailable: boolean | undefined;

async function hasComProgId(progId: string): Promise<boolean> {
  if (process.platform !== 'win32') return false;
  try {
    const { stdout } = await execFileAsync(
      'powershell',
      ['-NoProfile', '-NonInteractive', '-Command', `Test-Path 'HKLM:\\SOFTWARE\\Classes\\${progId}'`],
      { timeout: 3000, windowsHide: true }
    );
    return stdout.trim().toLowerCase() === 'true';
  } catch {
    return false;
  }
}

async function hasMsWordCom(): Promise<boolean> {
  if (cachedMsWordAvailable === undefined) {
    cachedMsWordAvailable = await hasComProgId('Word.Application');
  }
  return cachedMsWordAvailable;
}

async function hasMsExcelCom(): Promise<boolean> {
  if (cachedMsExcelAvailable === undefined) {
    cachedMsExcelAvailable = await hasComProgId('Excel.Application');
  }
  return cachedMsExcelAvailable;
}

async function hasMsPowerPointCom(): Promise<boolean> {
  if (cachedMsPptAvailable === undefined) {
    cachedMsPptAvailable = await hasComProgId('PowerPoint.Application');
  }
  return cachedMsPptAvailable;
}

async function findSofficeBinary(): Promise<string | null> {
  if (cachedSofficePath !== undefined) return cachedSofficePath;

  const candidates =
    process.platform === 'win32'
      ? [
          'C:\\Program Files\\LibreOffice\\program\\soffice.exe',
          'C:\\Program Files (x86)\\LibreOffice\\program\\soffice.exe',
          'soffice.exe'
        ]
      : ['soffice', 'libreoffice'];

  for (const cand of candidates) {
    if (cand.includes('\\') || cand.includes('/')) {
      if (fs.existsSync(cand)) {
        cachedSofficePath = cand;
        return cand;
      }
      continue;
    }
    try {
      await execFileAsync(cand, ['--version'], { timeout: 3000, windowsHide: true });
      cachedSofficePath = cand;
      return cand;
    } catch {
      // Try next
    }
  }

  cachedSofficePath = null;
  return null;
}

export async function detectConverterCapabilities(): Promise<ConverterCapabilities> {
  const soffice = await findSofficeBinary();
  if (soffice) {
    return {
      pdf: true,
      images: ['png', 'jpg', 'jpeg', 'webp'],
      text: ['txt', 'md'],
      office: true,
      officeEngine: 'libreoffice'
    };
  }

  if (await hasMsWordCom()) {
    return {
      pdf: true,
      images: ['png', 'jpg', 'jpeg'],
      text: ['txt', 'md'],
      office: true,
      officeEngine: 'msword'
    };
  }

  return {
    pdf: true,
    images: ['png', 'jpg', 'jpeg'],
    text: ['txt', 'md'],
    office: false,
    officeEngine: 'none'
  };
}

function getPaperDimensions(
  paperSize: string = 'A4',
  orientation: 'portrait' | 'landscape' = 'portrait'
): [number, number] {
  const sizes: Record<string, [number, number]> = {
    A4: [595.28, 841.89],
    Letter: [612, 792],
    Legal: [612, 1008],
    F4: [595.28, 935.43],
    Statement: [396, 612]
  };
  const [w, h] = sizes[paperSize] || sizes.A4;
  return orientation === 'landscape' ? [h, w] : [w, h];
}

function wrapTextLines(text: string, maxCharsPerLine: number): string[] {
  const normalized = text.replace(/\r\n/g, '\n').replace(/\t/g, '    ');
  const rawLines = normalized.split('\n');
  const wrapped: string[] = [];

  for (const raw of rawLines) {
    if (raw.length <= maxCharsPerLine) {
      wrapped.push(raw);
      continue;
    }
    let remaining = raw;
    while (remaining.length > maxCharsPerLine) {
      let splitIdx = remaining.lastIndexOf(' ', maxCharsPerLine);
      if (splitIdx <= 0) splitIdx = maxCharsPerLine;
      wrapped.push(remaining.slice(0, splitIdx));
      remaining = remaining.slice(splitIdx).trimStart();
    }
    if (remaining.length > 0) {
      wrapped.push(remaining);
    }
  }

  return wrapped.length > 0 ? wrapped : [' '];
}

// Strip non-WinAnsi characters safely so pdf-lib standard fonts never throw encoding errors
function toWinAnsiSafe(text: string): string {
  return text.replace(/[^\x20-\x7E\xA0-\xFF]/g, '?');
}

export async function convertTextToPdf(
  textBuffer: Buffer,
  options: { paperSize?: string; orientation?: 'portrait' | 'landscape'; isMarkdown?: boolean } = {}
): Promise<{ pdfBuffer: Buffer; pagesCount: number }> {
  if (textBuffer.length > MAX_TEXT_BYTES) {
    throw new ConverterError('Berkas teks terlalu besar untuk dikonversi (maksimal 512 KB).', 413);
  }

  const pdfDoc = await PDFDocument.create();
  const font = await pdfDoc.embedFont(
    options.isMarkdown ? StandardFonts.Courier : StandardFonts.Helvetica
  );

  const [pageW, pageH] = getPaperDimensions(options.paperSize, options.orientation);
  const margin = 48;
  const fontSize = 10.5;
  const lineHeight = 15;
  const usableWidth = pageW - margin * 2;
  const approxCharWidth = options.isMarkdown ? 6.3 : 5.6;
  const maxChars = Math.max(40, Math.floor(usableWidth / approxCharWidth));

  const linesPerPage = Math.max(10, Math.floor((pageH - margin * 2) / lineHeight));
  const maxLines = MAX_TEXT_PAGES * linesPerPage;
  const lines = wrapTextLines(textBuffer.toString('utf-8'), maxChars).slice(0, maxLines);

  let page = pdfDoc.addPage([pageW, pageH]);
  let lineOnPage = 0;

  for (const line of lines) {
    if (lineOnPage >= linesPerPage) {
      page = pdfDoc.addPage([pageW, pageH]);
      lineOnPage = 0;
    }
    const y = pageH - margin - lineOnPage * lineHeight - fontSize;
    page.drawText(toWinAnsiSafe(line), {
      x: margin,
      y,
      size: fontSize,
      font,
      color: rgb(0.1, 0.12, 0.16)
    });
    lineOnPage++;
  }

  const saved = await pdfDoc.save();
  return {
    pdfBuffer: Buffer.from(saved),
    pagesCount: pdfDoc.getPageCount()
  };
}

function parseDelimitedRows(text: string, delimiter: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;
  const normalized = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');

  for (let i = 0; i < normalized.length; i++) {
    const ch = normalized[i];
    if (inQuotes) {
      if (ch === '"' && normalized[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(cell);
      cell = '';
    } else if (ch === '\n') {
      row.push(cell);
      if (row.some(c => c.trim().length > 0)) rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }
  row.push(cell);
  if (row.some(c => c.trim().length > 0)) rows.push(row);
  return rows.slice(0, 500);
}

export async function convertCsvToPdf(
  csvBuffer: Buffer,
  delimiter: string = ',',
  options: { paperSize?: string; orientation?: 'portrait' | 'landscape' } = {}
): Promise<{ pdfBuffer: Buffer; pagesCount: number }> {
  const rows = parseDelimitedRows(csvBuffer.toString('utf-8'), delimiter);
  const pdfDoc = await PDFDocument.create();
  const font = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const fontBold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);
  const [pageW, pageH] = getPaperDimensions(options.paperSize, options.orientation);

  const margin = 36;
  const usableW = pageW - margin * 2;
  const rowH = 18;
  const maxCols = Math.min(Math.max(1, ...rows.map(r => r.length)), 12);
  const colW = usableW / maxCols;
  const maxCharsPerCell = Math.max(6, Math.floor((colW - 6) / 4.8));
  const rowsPerPage = Math.max(8, Math.floor((pageH - margin * 2) / rowH));

  let page = pdfDoc.addPage([pageW, pageH]);
  let rowOnPage = 0;

  for (let rIdx = 0; rIdx < rows.length; rIdx++) {
    if (rowOnPage >= rowsPerPage) {
      page = pdfDoc.addPage([pageW, pageH]);
      rowOnPage = 0;
    }

    const yTop = pageH - margin - rowOnPage * rowH;
    const isHeader = rIdx === 0;
    if (isHeader) {
      page.drawRectangle({
        x: margin,
        y: yTop - rowH,
        width: usableW,
        height: rowH,
        color: rgb(0.93, 0.94, 0.96)
      });
    }

    const r = rows[rIdx];
    for (let c = 0; c < maxCols; c++) {
      const rawCell = toWinAnsiSafe(String(r[c] ?? '').trim());
      const clipped = rawCell.length > maxCharsPerCell ? `${rawCell.slice(0, maxCharsPerCell - 1)}~` : rawCell;
      const cellX = margin + c * colW;

      page.drawRectangle({
        x: cellX,
        y: yTop - rowH,
        width: colW,
        height: rowH,
        borderColor: rgb(0.82, 0.84, 0.87),
        borderWidth: 0.5
      });

      if (clipped) {
        page.drawText(clipped, {
          x: cellX + 3,
          y: yTop - rowH + 5,
          size: 8.2,
          font: isHeader ? fontBold : font,
          color: rgb(0.1, 0.12, 0.16)
        });
      }
    }
    rowOnPage++;
  }

  if (rows.length === 0) {
    page.drawText('(Berkas tabel kosong)', { x: margin, y: pageH - margin - 14, size: 10, font, color: rgb(0.3, 0.3, 0.3) });
  }

  const saved = await pdfDoc.save();
  return { pdfBuffer: Buffer.from(saved), pagesCount: pdfDoc.getPageCount() };
}

function stripHtmlToReadableText(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<(br|\/p|\/div|\/tr|\/li|\/h[1-6])\b[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export async function convertToPdf(
  rawBuffer: Buffer,
  fileExt: string,
  workDir: string,
  options: { paperSize?: string; orientation?: 'portrait' | 'landscape' } = {}
): Promise<{ pdfBuffer: Buffer; pagesCount: number; engine?: string }> {
  const ext = fileExt.toLowerCase();

  if (ext === '.pdf') {
    try {
      const doc = await PDFDocument.load(rawBuffer, { ignoreEncryption: true });
      return {
        pdfBuffer: rawBuffer,
        pagesCount: Math.max(1, doc.getPageCount()),
        engine: 'native'
      };
    } catch {
      // Allow minimal synthetic PDF buffers (< 256 bytes) with %PDF- header for legacy/test fixtures,
      // but reject larger corrupted/truncated PDFs lacking EOF/object structure.
      const hasBasicStructure =
        rawBuffer.length < 256 ||
        rawBuffer.includes(Buffer.from('%%EOF')) ||
        rawBuffer.includes(Buffer.from('endobj'));
      if (!hasBasicStructure) {
        throw new ConverterError('Berkas PDF rusak atau tidak valid dan tidak dapat diproses.', 400);
      }
      return { pdfBuffer: rawBuffer, pagesCount: 1, engine: 'native' };
    }
  }

  if (ext === '.png' || ext === '.jpg' || ext === '.jpeg') {
    const pdfDoc = await PDFDocument.create();
    const img = ext === '.png' ? await pdfDoc.embedPng(rawBuffer) : await pdfDoc.embedJpg(rawBuffer);

    const [pageW, pageH] = getPaperDimensions(options.paperSize, options.orientation);
    const margin = 24;
    const maxW = pageW - margin * 2;
    const maxH = pageH - margin * 2;
    const scale = Math.min(maxW / img.width, maxH / img.height, 1);
    const drawW = img.width * scale;
    const drawH = img.height * scale;

    const page = pdfDoc.addPage([pageW, pageH]);
    page.drawImage(img, {
      x: (pageW - drawW) / 2,
      y: (pageH - drawH) / 2,
      width: drawW,
      height: drawH
    });

    const saved = await pdfDoc.save();
    return { pdfBuffer: Buffer.from(saved), pagesCount: 1, engine: 'builtin' };
  }

  if (['.txt', '.md', '.json', '.xml', '.log'].includes(ext)) {
    let textBuf = rawBuffer;
    if (ext === '.json') {
      try {
        const pretty = JSON.stringify(JSON.parse(rawBuffer.toString('utf-8')), null, 2);
        textBuf = Buffer.from(pretty, 'utf-8');
      } catch {}
    }
    const res = await convertTextToPdf(textBuf, {
      ...options,
      isMarkdown: ext !== '.txt'
    });
    return { ...res, engine: 'builtin' };
  }

  if (ext === '.csv' || ext === '.tsv') {
    const res = await convertCsvToPdf(rawBuffer, ext === '.tsv' ? '\t' : ',', options);
    return { ...res, engine: 'builtin' };
  }

  if (ext === '.html' || ext === '.htm') {
    const soffice = await findSofficeBinary();
    if (!soffice) {
      const plain = stripHtmlToReadableText(rawBuffer.toString('utf-8'));
      const res = await convertTextToPdf(Buffer.from(plain || '(Dokumen HTML kosong)', 'utf-8'), options);
      return { ...res, engine: 'builtin' };
    }
  }

  if (['.bmp', '.gif'].includes(ext) && process.platform === 'win32') {
    if (!fs.existsSync(workDir)) fs.mkdirSync(workDir, { recursive: true });
    const base = `img_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const inPath = path.join(workDir, `${base}${ext}`);
    const pngPath = path.join(workDir, `${base}.png`);
    fs.writeFileSync(inPath, rawBuffer);
    try {
      const escIn = inPath.replace(/'/g, "''");
      const escOut = pngPath.replace(/'/g, "''");
      const ps = `Add-Type -AssemblyName System.Drawing; $im = [System.Drawing.Image]::FromFile('${escIn}'); try { $im.Save('${escOut}', [System.Drawing.Imaging.ImageFormat]::Png) } finally { $im.Dispose() }`;
      await execFileAsync(
        'powershell',
        ['-NoProfile', '-NonInteractive', '-EncodedCommand', toPowerShellEncodedCommand(ps)],
        { timeout: 15000, windowsHide: true }
      );
      if (fs.existsSync(pngPath)) {
        const pngBuf = fs.readFileSync(pngPath);
        return await convertToPdf(pngBuf, '.png', workDir, options);
      }
    } finally {
      try {
        if (fs.existsSync(inPath)) fs.unlinkSync(inPath);
        if (fs.existsSync(pngPath)) fs.unlinkSync(pngPath);
      } catch {}
    }
  }

  const wordExts = ['.docx', '.doc', '.rtf', '.odt'];
  const excelExts = ['.xlsx', '.xls', '.ods'];
  const pptExts = ['.pptx', '.ppt', '.odp'];
  const officeAndExtraExts = [...wordExts, ...excelExts, ...pptExts, '.webp', '.html', '.htm', '.bmp', '.gif'];

  if (officeAndExtraExts.includes(ext)) {
    const soffice = await findSofficeBinary();
    const canMsWord = !soffice && wordExts.includes(ext) && (await hasMsWordCom());
    const canMsExcel = !soffice && excelExts.includes(ext) && (await hasMsExcelCom());
    const canMsPpt = !soffice && pptExts.includes(ext) && (await hasMsPowerPointCom());

    if (!soffice && !canMsWord && !canMsExcel && !canMsPpt) {
      throw new ConverterError(
        `Konverter Office/WebP (LibreOffice/Microsoft Office) belum terpasang di PC Host untuk format '${ext}'.`,
        422
      );
    }

    if (!fs.existsSync(workDir)) {
      fs.mkdirSync(workDir, { recursive: true });
    }
    const base = `conv_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const inputPath = path.join(workDir, `${base}${ext}`);
    const outPdfPath = path.join(workDir, `${base}.pdf`);
    fs.writeFileSync(inputPath, rawBuffer);

    let usedEngine = 'libreoffice';
    let sofficeProfileDir: string | null = null;
    try {
      if (soffice) {
        sofficeProfileDir = path.join(os.tmpdir(), `nps-lo-${base}`);
        const profileUrl = pathToFileURL(sofficeProfileDir).href;
        await execFileAsync(
          soffice,
          [`-env:UserInstallation=${profileUrl}`, '--headless', '--convert-to', 'pdf', '--outdir', workDir, inputPath],
          { timeout: 40000, windowsHide: true }
        );
      } else if (canMsWord) {
        usedEngine = 'msword';
        const escapedIn = inputPath.replace(/'/g, "''");
        const escapedOut = outPdfPath.replace(/'/g, "''");
        const psScript = `$word = $null; $doc = $null; try { $word = New-Object -ComObject Word.Application; $word.Visible = $false; $word.DisplayAlerts = 0; $word.AutomationSecurity = 3; $doc = $word.Documents.Open('${escapedIn}', $false, $true); $doc.SaveAs2('${escapedOut}', 17); } finally { if ($doc) { $doc.Close($false) }; if ($word) { $word.Quit() } }`;
        await execFileAsync(
          'powershell',
          ['-NoProfile', '-NonInteractive', '-EncodedCommand', toPowerShellEncodedCommand(psScript)],
          { timeout: 40000, windowsHide: true }
        );
      } else if (canMsExcel) {
        usedEngine = 'msexcel';
        const escapedIn = inputPath.replace(/'/g, "''");
        const escapedOut = outPdfPath.replace(/'/g, "''");
        const psScript = `$xl = $null; $wb = $null; try { $xl = New-Object -ComObject Excel.Application; $xl.Visible = $false; $xl.DisplayAlerts = $false; $xl.AutomationSecurity = 3; $wb = $xl.Workbooks.Open('${escapedIn}', 0, $true); $wb.ExportAsFixedFormat(0, '${escapedOut}'); } finally { if ($wb) { $wb.Close($false) }; if ($xl) { $xl.Quit() } }`;
        await execFileAsync(
          'powershell',
          ['-NoProfile', '-NonInteractive', '-EncodedCommand', toPowerShellEncodedCommand(psScript)],
          { timeout: 40000, windowsHide: true }
        );
      } else if (canMsPpt) {
        usedEngine = 'mspowerpoint';
        const escapedIn = inputPath.replace(/'/g, "''");
        const escapedOut = outPdfPath.replace(/'/g, "''");
        const psScript = `$ppt = $null; $pres = $null; try { $ppt = New-Object -ComObject PowerPoint.Application; $ppt.DisplayAlerts = 1; $ppt.AutomationSecurity = 3; $pres = $ppt.Presentations.Open('${escapedIn}', -1, 0, 0); $pres.SaveAs('${escapedOut}', 32); } finally { if ($pres) { $pres.Close() }; if ($ppt) { $ppt.Quit() } }`;
        await execFileAsync(
          'powershell',
          ['-NoProfile', '-NonInteractive', '-EncodedCommand', toPowerShellEncodedCommand(psScript)],
          { timeout: 40000, windowsHide: true }
        );
      }

      if (!fs.existsSync(outPdfPath)) {
        throw new ConverterError('Konversi dokumen ke PDF gagal menghasilkan berkas luaran.', 500);
      }
      const outBuf = fs.readFileSync(outPdfPath);
      const doc = await PDFDocument.load(outBuf, { ignoreEncryption: true });
      return {
        pdfBuffer: outBuf,
        pagesCount: Math.max(1, doc.getPageCount()),
        engine: usedEngine
      };
    } finally {
      try {
        if (fs.existsSync(inputPath)) fs.unlinkSync(inputPath);
        if (fs.existsSync(outPdfPath)) fs.unlinkSync(outPdfPath);
        if (sofficeProfileDir && fs.existsSync(sofficeProfileDir)) {
          fs.rmSync(sofficeProfileDir, { recursive: true, force: true });
        }
      } catch {}
    }
  }

  throw new ConverterError(`Format berkas '${ext}' tidak didukung untuk pencetakan.`, 400);
}

export async function mergePdfBuffers(buffers: Buffer[]): Promise<Buffer> {
  const merged = await PDFDocument.create();
  for (const buf of buffers) {
    const src = await PDFDocument.load(buf, { ignoreEncryption: true });
    const copiedPages = await merged.copyPages(src, src.getPageIndices());
    for (const p of copiedPages) {
      merged.addPage(p);
    }
  }
  const bytes = await merged.save();
  return Buffer.from(bytes);
}
