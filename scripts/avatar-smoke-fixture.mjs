import { randomBytes } from 'node:crypto';
import { crc32, deflateSync } from 'node:zlib';

export const avatarFixtureSide = 256;

export function avatarFixturePng() {
  const side = avatarFixtureSide;
  const stride = side * 3;
  const pixels = randomBytes(side * stride);
  const rows = Buffer.alloc(side * (stride + 1));
  for (let row = 0; row < side; row++)
    pixels.copy(rows, row * (stride + 1) + 1, row * stride, (row + 1) * stride);
  const header = Buffer.alloc(13);
  header.writeUInt32BE(side, 0);
  header.writeUInt32BE(side, 4);
  header[8] = 8;
  header[9] = 2;
  function chunk(name, bytes) {
    const type = Buffer.from(name);
    const length = Buffer.alloc(4);
    length.writeUInt32BE(bytes.length);
    const checksum = Buffer.alloc(4);
    checksum.writeUInt32BE(crc32(Buffer.concat([type, bytes])));
    return Buffer.concat([length, type, bytes, checksum]);
  }
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(rows)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}
