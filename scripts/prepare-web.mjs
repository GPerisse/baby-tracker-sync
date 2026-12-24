import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const rootDir = process.cwd();
const publicDir = path.join(rootDir, 'public');
const wasmSource = path.join(rootDir, 'node_modules', 'sql.js', 'dist', 'sql-wasm.wasm');
const wasmTarget = path.join(publicDir, 'sql-wasm.wasm');

fs.mkdirSync(publicDir, { recursive: true });

if (!fs.existsSync(wasmSource)) {
  throw new Error(`Arquivo sql-wasm.wasm não encontrado em: ${wasmSource}`);
}
fs.copyFileSync(wasmSource, wasmTarget);

function crc32(buffer) {
  let crc = 0xffffffff;
  for (let i = 0; i < buffer.length; i += 1) {
    crc ^= buffer[i];
    for (let j = 0; j < 8; j += 1) {
      const mask = -(crc & 1);
      crc = (crc >>> 1) ^ (0xedb88320 & mask);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBytes = Buffer.from(type, 'ascii');
  const lenBytes = Buffer.alloc(4);
  lenBytes.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBytes, data]);
  const crcBytes = Buffer.alloc(4);
  crcBytes.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBytes, typeBytes, data, crcBytes]);
}

function createNurseryIconPng(size) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const raw = Buffer.alloc((size * 4 + 1) * size);
  const cx = size * 0.5;
  const cy = size * 0.5;
  const moonR = size * 0.27;
  const cutCx = cx + size * 0.11;
  const cutCy = cy - size * 0.07;
  const cutR = size * 0.22;
  const starCx = cx + size * 0.16;
  const starCy = cy - size * 0.15;
  const starR = size * 0.055;

  for (let y = 0; y < size; y += 1) {
    const rowStart = y * (size * 4 + 1);
    raw[rowStart] = 0;
    for (let x = 0; x < size; x += 1) {
      const dx = x - cx;
      const dy = y - cy;
      const dist = Math.hypot(dx, dy);
      const cutDist = Math.hypot(x - cutCx, y - cutCy);
      const starDx = Math.abs(x - starCx);
      const starDy = Math.abs(y - starCy);
      const inStar = starDx + starDy <= starR;
      const inMoon = dist <= moonR && cutDist >= cutR;

      // Background teal (#175E54) with subtle radial depth and warm cream crescent (#FAF7F1)
      let r = 23;
      let g = 94;
      let b = 84;
      if (dist < size * 0.42) {
        r = 35;
        g = 110;
        b = 98;
      }
      if (inMoon || inStar) {
        r = 250;
        g = 247;
        b = 241;
      }

      const px = rowStart + 1 + x * 4;
      raw[px] = r;
      raw[px + 1] = g;
      raw[px + 2] = b;
      raw[px + 3] = 255;
    }
  }

  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    signature,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

const iconTargets = [
  { name: 'icon-192.png', size: 192 },
  { name: 'icon-512.png', size: 512 },
  { name: 'apple-touch-icon.png', size: 180 },
];

for (const icon of iconTargets) {
  const dest = path.join(publicDir, icon.name);
  if (!fs.existsSync(dest)) {
    fs.writeFileSync(dest, createNurseryIconPng(icon.size));
  }
}

console.log('[web:prepare] sql-wasm.wasm e ícones PWA prontos em public/.');
