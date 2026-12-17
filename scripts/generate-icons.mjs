import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

// Precomputed CRC32 table for valid PNG encoding
const crcTable = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) {
    c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  crcTable[n] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function encodePng(width, height, rgba) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4 + 1;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    raw[y * stride] = 0; // filter type 0
    rgba.copy(raw, y * stride + 1, y * width * 4, (y + 1) * width * 4);
  }

  const compressed = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    signature,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', compressed),
    pngChunk('IEND', Buffer.alloc(0))
  ]);
}

function blendPixel(rgba, size, x, y, r, g, b, a) {
  if (x < 0 || y < 0 || x >= size || y >= size || a <= 0) return;
  const idx = (y * size + x) * 4;
  const srcA = a / 255;
  const dstA = rgba[idx + 3] / 255;
  const outA = srcA + dstA * (1 - srcA);
  if (outA <= 0) return;
  rgba[idx] = Math.round((r * srcA + rgba[idx] * dstA * (1 - srcA)) / outA);
  rgba[idx + 1] = Math.round((g * srcA + rgba[idx + 1] * dstA * (1 - srcA)) / outA);
  rgba[idx + 2] = Math.round((b * srcA + rgba[idx + 2] * dstA * (1 - srcA)) / outA);
  rgba[idx + 3] = Math.round(outA * 255);
}

function fillRoundedRect(rgba, size, x0, y0, w, h, radius, color) {
  const [r, g, b, a = 255] = color;
  const x1 = x0 + w;
  const y1 = y0 + h;
  for (let y = Math.floor(y0); y < Math.ceil(y1); y++) {
    for (let x = Math.floor(x0); x < Math.ceil(x1); x++) {
      const dx = x < x0 + radius ? x0 + radius - x : x > x1 - 1 - radius ? x - (x1 - 1 - radius) : 0;
      const dy = y < y0 + radius ? y0 + radius - y : y > y1 - 1 - radius ? y - (y1 - 1 - radius) : 0;
      if (dx * dx + dy * dy <= radius * radius) {
        blendPixel(rgba, size, x, y, r, g, b, a);
      }
    }
  }
}

function fillCircle(rgba, size, cx, cy, radius, color) {
  const [r, g, b, a = 255] = color;
  for (let y = Math.floor(cy - radius - 1); y <= Math.ceil(cy + radius + 1); y++) {
    for (let x = Math.floor(cx - radius - 1); x <= Math.ceil(cx + radius + 1); x++) {
      const d = Math.hypot(x - cx, y - cy);
      if (d <= radius) {
        blendPixel(rgba, size, x, y, r, g, b, a);
      }
    }
  }
}

function renderPrinterIcon(size, opts = {}) {
  const { bgColor = [79, 70, 229, 255], dotColor = null } = opts;
  const rgba = Buffer.alloc(size * size * 4);
  const s = size / 64;

  // Rounded app background
  fillRoundedRect(rgba, size, 2 * s, 2 * s, 60 * s, 60 * s, 14 * s, bgColor);
  // Top paper tray
  fillRoundedRect(rgba, size, 20 * s, 12 * s, 24 * s, 12 * s, 3 * s, [224, 231, 255, 255]);
  // Printer main chassis
  fillRoundedRect(rgba, size, 12 * s, 22 * s, 40 * s, 22 * s, 5 * s, [255, 255, 255, 255]);
  // Output paper sheet
  fillRoundedRect(rgba, size, 20 * s, 35 * s, 24 * s, 17 * s, 2 * s, [238, 242, 255, 255]);
  // Lines on output paper
  fillRoundedRect(rgba, size, 24 * s, 40 * s, 16 * s, 2.5 * s, 1 * s, [79, 70, 229, 255]);
  fillRoundedRect(rgba, size, 24 * s, 45 * s, 11 * s, 2.5 * s, 1 * s, [13, 148, 136, 255]);
  // Teal indicator dot on printer body
  fillCircle(rgba, size, 44 * s, 28 * s, 2.6 * s, [13, 148, 136, 255]);

  // Optional corner status badge for tray icons
  if (dotColor) {
    fillCircle(rgba, size, 51 * s, 51 * s, 11 * s, [255, 255, 255, 255]);
    fillCircle(rgba, size, 51 * s, 51 * s, 8.5 * s, dotColor);
  }

  return encodePng(size, size, rgba);
}

function buildIcoFromPngs(entries) {
  // ICO header (6 bytes) + N directory entries (16 bytes each)
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type 1 = ICO
  header.writeUInt16LE(entries.length, 4);

  const dirBuffers = [];
  let offset = 6 + entries.length * 16;

  for (const { size, png } of entries) {
    const dir = Buffer.alloc(16);
    dir[0] = size >= 256 ? 0 : size;
    dir[1] = size >= 256 ? 0 : size;
    dir[2] = 0;
    dir[3] = 0;
    dir.writeUInt16LE(1, 4); // planes
    dir.writeUInt16LE(32, 6); // bpp
    dir.writeUInt32LE(png.length, 8);
    dir.writeUInt32LE(offset, 12);
    dirBuffers.push(dir);
    offset += png.length;
  }

  return Buffer.concat([header, ...dirBuffers, ...entries.map(e => e.png)]);
}

function ensureDir(dir) {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
}

const hostAssets = path.resolve('packages/host-desktop/assets');
const clientAssets = path.resolve('packages/client-desktop/assets');
ensureDir(hostAssets);
ensureDir(clientAssets);

const icoSizes = [16, 32, 64, 256];

// Host icons (Indigo #4f46e5)
const hostPngs = icoSizes.map(size => ({ size, png: renderPrinterIcon(size, { bgColor: [79, 70, 229, 255] }) }));
fs.writeFileSync(path.join(hostAssets, 'icon.png'), hostPngs[hostPngs.length - 1].png);
fs.writeFileSync(path.join(hostAssets, 'icon.ico'), buildIcoFromPngs(hostPngs));
fs.writeFileSync(path.join(hostAssets, 'tray-idle.png'), renderPrinterIcon(32, { dotColor: [16, 185, 129, 255] }));
fs.writeFileSync(path.join(hostAssets, 'tray-online.png'), renderPrinterIcon(32, { dotColor: [13, 148, 136, 255] }));
fs.writeFileSync(path.join(hostAssets, 'tray-error.png'), renderPrinterIcon(32, { dotColor: [239, 68, 68, 255] }));

// Client icons (Teal-Indigo #0d9488)
const clientPngs = icoSizes.map(size => ({ size, png: renderPrinterIcon(size, { bgColor: [13, 148, 136, 255] }) }));
fs.writeFileSync(path.join(clientAssets, 'icon.png'), clientPngs[clientPngs.length - 1].png);
fs.writeFileSync(path.join(clientAssets, 'icon.ico'), buildIcoFromPngs(clientPngs));
fs.writeFileSync(path.join(clientAssets, 'tray.png'), renderPrinterIcon(32, { bgColor: [13, 148, 136, 255] }));

console.log('Generated all custom PNG and ICO assets successfully.');
