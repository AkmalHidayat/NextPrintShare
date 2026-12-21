import { FastifyReply, FastifyRequest } from 'fastify';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { getDataDir, getHostSettings } from '../db/index.js';

export function resolveJwtSecret(explicitSecret?: string, customDataDir?: string): string {
  if (explicitSecret) return explicitSecret;
  if (process.env.JWT_SECRET) return process.env.JWT_SECRET;

  const dir = customDataDir || getDataDir();
  const secretPath = path.join(dir, '.jwt-secret');
  if (fs.existsSync(secretPath)) {
    const existing = fs.readFileSync(secretPath, 'utf-8').trim();
    if (existing.length >= 32) return existing;
  }

  const generated = crypto.randomBytes(48).toString('hex');
  try {
    fs.writeFileSync(secretPath, generated, { mode: 0o600 });
  } catch {
    // Fallback cleanly if filesystem ignores mode
    fs.writeFileSync(secretPath, generated);
  }
  return generated;
}

export function normalizeIp(rawIp: string | undefined): string {
  if (!rawIp) return '';
  let ip = rawIp.trim();
  if (ip.startsWith('::ffff:')) {
    ip = ip.slice(7);
  }
  return ip;
}

export function isPrivateIp(rawIp: string | undefined): boolean {
  const ip = normalizeIp(rawIp);
  if (!ip) return false;

  if (ip === '127.0.0.1' || ip === '::1' || ip === 'localhost') {
    return true;
  }

  // IPv6 ULA / Link-local
  const lower = ip.toLowerCase();
  if (lower.startsWith('fe80:') || lower.startsWith('fc') || lower.startsWith('fd')) {
    return true;
  }

  // IPv4 RFC1918 + link-local 169.254.0.0/16
  const parts = ip.split('.').map(n => Number(n));
  if (parts.length !== 4 || parts.some(n => Number.isNaN(n) || n < 0 || n > 255)) {
    return false;
  }

  const [a, b] = parts;
  if (a === 10) return true;
  if (a === 127) return true;
  if (a === 192 && b === 168) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 169 && b === 254) return true;
  return false;
}

export function isPublicTunnelRequest(req: FastifyRequest): boolean {
  const headers = req.headers;
  if (headers['cf-connecting-ip'] || headers['cf-ray'] || headers['tailscale-user-login']) {
    return true;
  }

  const checkPublicHost = (rawHost: string): boolean => {
    const hostOnly = rawHost.toLowerCase().trim().split(':')[0];
    if (!hostOnly) return false;
    if (hostOnly.endsWith('.trycloudflare.com') || hostOnly.endsWith('.ts.net') || hostOnly.endsWith('.wasmer.app')) {
      return true;
    }
    try {
      const settings = getHostSettings();
      for (const configured of [settings.tunnel.customPublicUrl, settings.tunnel.bridgeUrl]) {
        if (!configured) continue;
        try {
          const parsedHost = new URL(configured).hostname.toLowerCase();
          if (parsedHost && !isPrivateIp(parsedHost) && parsedHost !== 'localhost' && hostOnly === parsedHost) {
            return true;
          }
        } catch {}
      }
    } catch {}
    return false;
  };

  const fwdHost = String(headers['x-forwarded-host'] || '');
  if (fwdHost && checkPublicHost(fwdHost)) {
    return true;
  }

  const reqHost = String(headers['host'] || '');
  if (reqHost && checkPublicHost(reqHost)) {
    return true;
  }

  const xff = headers['x-forwarded-for'];
  if (xff) {
    const firstIp = String(Array.isArray(xff) ? xff[0] : xff).split(',')[0].trim();
    if (firstIp && !isPrivateIp(firstIp)) {
      return true;
    }
  }

  return false;
}

export function isAllowedCorsOrigin(origin: string | undefined): boolean {
  if (!origin) return true;
  try {
    const parsed = new URL(origin);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return false;
    }
    const host = parsed.hostname.toLowerCase();
    if (host === 'localhost' || isPrivateIp(host)) {
      return true;
    }
    if (host.endsWith('.trycloudflare.com') || host.endsWith('.ts.net') || host.endsWith('.wasmer.app')) {
      return true;
    }
    try {
      const settings = getHostSettings();
      for (const configured of [settings.tunnel.customPublicUrl, settings.tunnel.bridgeUrl]) {
        if (!configured) continue;
        try {
          if (new URL(configured).origin.toLowerCase() === parsed.origin.toLowerCase()) {
            return true;
          }
        } catch {}
      }
    } catch {}
    return false;
  } catch {
    return false;
  }
}

export function serializePrintJob(row: any): any {
  if (!row || typeof row !== 'object') return row;
  const { pin_code, file_path, ...rest } = row;
  return {
    ...rest,
    hasPin: Boolean(pin_code),
    hasFile: Boolean(file_path && fs.existsSync(file_path))
  };
}

export function isValidPaperSize(val: unknown): val is string {
  return typeof val === 'string' && /^[A-Za-z0-9._-]{1,32}$/.test(val.trim());
}

export function isValidPageRange(val: unknown): val is string {
  if (val === undefined || val === null || val === '') return true;
  return typeof val === 'string' && /^[0-9,\-\s]{1,64}$/.test(val.trim());
}

export function isValidBridgeHostId(val: unknown): val is string {
  return typeof val === 'string' && /^[a-zA-Z0-9_-]{1,48}$/.test(val.trim());
}

export function toPowerShellEncodedCommand(script: string): string {
  return Buffer.from(script, 'utf16le').toString('base64');
}

export function safeComparePin(expected: string, actual: string): boolean {
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(actual, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export async function lanOnlyPreHandler(req: FastifyRequest, reply: FastifyReply) {
  if (isPublicTunnelRequest(req) || !isPrivateIp(req.ip)) {
    return reply.status(403).send({
      success: false,
      message: 'Akses ditolak: Layanan IPP dan eSCL hanya diizinkan dari jaringan lokal (LAN).'
    });
  }
}

export async function enforceOnlineGuestPolicy(req: FastifyRequest, reply: FastifyReply) {
  const user = (req as any).user as { role?: string } | undefined;
  if (!user || user.role !== 'guest') return;

  if (isPublicTunnelRequest(req)) {
    const settings = getHostSettings();
    if (!settings.tunnel.allowGuestOnline) {
      return reply.status(403).send({
        success: false,
        message: 'Akun tamu dibatasi hanya untuk jaringan lokal oleh Admin.'
      });
    }
  }
}

export function sanitizeFilename(rawName: string): string {
  const base = path.basename(rawName || 'dokumen').replace(/[\r\n\0]/g, '');
  const cleaned = base.replace(/[^a-zA-Z0-9._\-\s()]/g, '_').trim();
  if (!cleaned || cleaned === '.' || cleaned === '..') {
    return `dokumen_${Date.now()}`;
  }
  return cleaned.slice(0, 120);
}

export const ALLOWED_DOCUMENT_EXTENSIONS = [
  '.pdf',
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.bmp',
  '.gif',
  '.txt',
  '.md',
  '.csv',
  '.tsv',
  '.json',
  '.xml',
  '.log',
  '.html',
  '.htm',
  '.docx',
  '.doc',
  '.rtf',
  '.odt',
  '.xlsx',
  '.xls',
  '.ods',
  '.pptx',
  '.ppt',
  '.odp'
] as const;

export function validateFileSignature(buffer: Buffer, ext: string): { valid: boolean; reason?: string } {
  if (!buffer || buffer.length === 0) {
    return { valid: false, reason: 'Berkas kosong tidak dapat diproses.' };
  }

  const lowerExt = ext.toLowerCase();

  // Reject Windows PE executables (.exe/.dll) or ELF binaries disguised as documents
  if (buffer.length >= 2 && buffer[0] === 0x4d && buffer[1] === 0x5a) {
    return { valid: false, reason: 'Berkas terdeteksi sebagai executable (MZ) dan ditolak demi keamanan.' };
  }
  if (buffer.length >= 4 && buffer[0] === 0x7f && buffer[1] === 0x45 && buffer[2] === 0x4c && buffer[3] === 0x46) {
    return { valid: false, reason: 'Berkas terdeteksi sebagai binary ELF dan ditolak demi keamanan.' };
  }

  if (lowerExt === '.pdf') {
    const head = buffer.subarray(0, 5).toString('ascii');
    if (!head.startsWith('%PDF-')) {
      return { valid: false, reason: 'Signature berkas PDF tidak valid (bukan header %PDF-).' };
    }
    return { valid: true };
  }

  if (lowerExt === '.png') {
    if (
      buffer.length < 8 ||
      buffer[0] !== 0x89 ||
      buffer[1] !== 0x50 ||
      buffer[2] !== 0x4e ||
      buffer[3] !== 0x47
    ) {
      return { valid: false, reason: 'Signature gambar PNG tidak valid.' };
    }
    return { valid: true };
  }

  if (lowerExt === '.jpg' || lowerExt === '.jpeg') {
    if (buffer.length < 3 || buffer[0] !== 0xff || buffer[1] !== 0xd8 || buffer[2] !== 0xff) {
      return { valid: false, reason: 'Signature gambar JPEG tidak valid.' };
    }
    return { valid: true };
  }

  if (lowerExt === '.webp') {
    const riff = buffer.subarray(0, 4).toString('ascii');
    const webp = buffer.subarray(8, 12).toString('ascii');
    if (buffer.length < 12 || riff !== 'RIFF' || webp !== 'WEBP') {
      return { valid: false, reason: 'Signature gambar WebP tidak valid.' };
    }
    return { valid: true };
  }

  if (lowerExt === '.bmp') {
    if (buffer.length < 2 || buffer[0] !== 0x42 || buffer[1] !== 0x4d) {
      return { valid: false, reason: 'Signature gambar BMP tidak valid.' };
    }
    return { valid: true };
  }

  if (lowerExt === '.gif') {
    const sig = buffer.subarray(0, 6).toString('ascii');
    if (sig !== 'GIF87a' && sig !== 'GIF89a') {
      return { valid: false, reason: 'Signature gambar GIF tidak valid.' };
    }
    return { valid: true };
  }

  if (['.docx', '.xlsx', '.pptx', '.odt', '.ods', '.odp'].includes(lowerExt)) {
    const isZip =
      buffer.length >= 4 &&
      buffer[0] === 0x50 &&
      buffer[1] === 0x4b &&
      (buffer[2] === 0x03 || buffer[2] === 0x05);
    if (!isZip) {
      return { valid: false, reason: `Signature dokumen Office/OpenDocument (${lowerExt}) tidak valid.` };
    }
    return { valid: true };
  }

  if (['.doc', '.xls', '.ppt'].includes(lowerExt)) {
    const isOle2 =
      buffer.length >= 8 &&
      buffer[0] === 0xd0 &&
      buffer[1] === 0xcf &&
      buffer[2] === 0x11 &&
      buffer[3] === 0xe0;
    const isZip =
      buffer.length >= 4 &&
      buffer[0] === 0x50 &&
      buffer[1] === 0x4b &&
      (buffer[2] === 0x03 || buffer[2] === 0x05);
    const isRtf = lowerExt === '.doc' && buffer.subarray(0, 5).toString('ascii') === '{\\rtf';
    if (!isOle2 && !isZip && !isRtf) {
      return { valid: false, reason: `Signature dokumen Office lama (${lowerExt}) tidak valid.` };
    }
    return { valid: true };
  }

  if (lowerExt === '.rtf') {
    if (!buffer.subarray(0, 5).toString('ascii').startsWith('{\\rtf')) {
      return { valid: false, reason: 'Signature dokumen RTF tidak valid.' };
    }
    return { valid: true };
  }

  if (['.txt', '.md', '.csv', '.tsv', '.json', '.xml', '.log', '.html', '.htm'].includes(lowerExt)) {
    const sample = buffer.subarray(0, 4096);
    if (sample.includes(0x00)) {
      return { valid: false, reason: 'Berkas teks mengandung byte biner yang tidak valid.' };
    }
    return { valid: true };
  }

  return { valid: false, reason: `Ekstensi '${lowerExt}' tidak diizinkan.` };
}
