import { deflateSync } from 'node:zlib';
import { writeFileSync } from 'node:fs';

const sizes = [16, 32, 48, 64, 128, 256];
const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buffer) {
  let c = 0xffffffff;
  for (const byte of buffer) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const name = Buffer.from(type);
  const result = Buffer.alloc(data.length + 12);
  result.writeUInt32BE(data.length, 0); name.copy(result, 4); data.copy(result, 8);
  result.writeUInt32BE(crc32(Buffer.concat([name, data])), data.length + 8);
  return result;
}
function png(size) {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) {
    const row = y * (size * 4 + 1); raw[row] = 0;
    for (let x = 0; x < size; x++) {
      const p = row + 1 + x * 4;
      const nx = x / size, ny = y / size;
      let color = [12, 16, 13, 255];
      const radius = Math.hypot(nx - 0.5, ny - 0.5);
      if (radius < 0.48) color = [27, 35, 28, 255];
      const left = Math.abs(nx - (0.24 + 0.05 * (ny - 0.5))) < 0.065 && ny > 0.24 && ny < 0.77;
      const right = Math.abs(nx - (0.76 - 0.05 * (ny - 0.5))) < 0.065 && ny > 0.24 && ny < 0.77;
      const diagonal = ny > 0.35 && ny < 0.62 && Math.abs(nx - (0.24 + (ny - 0.35) * 1.45)) < 0.065;
      if (left || right || diagonal) color = [206, 255, 91, 255];
      raw[p] = color[0]; raw[p + 1] = color[1]; raw[p + 2] = color[2]; raw[p + 3] = color[3];
    }
  }
  const header = Buffer.alloc(13); header.writeUInt32BE(size, 0); header.writeUInt32BE(size, 4); header[8] = 8; header[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}
const images = sizes.map((size) => ({ size, data: png(size) }));
const header = Buffer.alloc(6 + images.length * 16);
header.writeUInt16LE(0, 0); header.writeUInt16LE(1, 2); header.writeUInt16LE(images.length, 4);
let offset = header.length;
images.forEach(({ size, data }, index) => {
  const entry = 6 + index * 16;
  header[entry] = size === 256 ? 0 : size; header[entry + 1] = size === 256 ? 0 : size;
  header[entry + 2] = 0; header[entry + 3] = 0;
  header.writeUInt16LE(1, entry + 4); header.writeUInt16LE(32, entry + 6);
  header.writeUInt32LE(data.length, entry + 8); header.writeUInt32LE(offset, entry + 12);
  offset += data.length;
});
writeFileSync(new URL('../assets/mfhry.ico', import.meta.url), Buffer.concat([header, ...images.map((item) => item.data)]));
console.log('Generated assets/mfhry.ico');
