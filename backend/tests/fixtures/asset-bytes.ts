import { crc32, deflateSync } from 'node:zlib';

export function pngChunk(kind: string, data: Buffer) {
  const size = Buffer.alloc(4);
  size.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(kind), data]);
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(crc32(body));
  return Buffer.concat([size, body, checksum]);
}

export function pngWithRows(width: number, height: number, rows: Buffer) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width);
  header.writeUInt32BE(height, 4);
  header.set([8, 6], 8);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', header),
    pngChunk('IDAT', deflateSync(rows)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

export function rgbaPng(width: number, height: number, value = 0) {
  const stride = 1 + width * 4;
  const rows = Buffer.alloc(stride * height, value);
  for (let offset = 0; offset < rows.length; offset += stride) rows[offset] = 0;
  return pngWithRows(width, height, rows);
}

export function glb(extra: Record<string, unknown> = {}) {
  const text = JSON.stringify({ asset: { version: '2.0' }, ...extra });
  const json = Buffer.from(text.padEnd(Math.ceil(text.length / 4) * 4, ' '));
  const header = Buffer.alloc(20);
  header.write('glTF');
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(20 + json.length, 8);
  header.writeUInt32LE(json.length, 12);
  header.writeUInt32LE(0x4e4f534a, 16);
  return Buffer.concat([header, json]);
}
