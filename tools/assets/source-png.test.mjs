import assert from 'node:assert/strict';
import test from 'node:test';
import { crc32 } from 'node:zlib';
import sharp from 'sharp';
import { completePng } from './source-png.mjs';
const png = (width = 64, height = 32) =>
  sharp({
    create: {
      width,
      height,
      channels: 4,
      background: { r: 100, g: 120, b: 140, alpha: 113 / 255 },
    },
  })
    .png()
    .toBuffer();

test('a complete Source PNG can use more than 4096 IDAT chunks within its byte bound', async () => {
  const original = await png();
  const empty = Buffer.alloc(12);
  empty.write('IDAT', 4);
  empty.writeUInt32BE(crc32(empty.subarray(4, 8)), 8);
  const split = Buffer.alloc(4096 * empty.length, empty);
  assert.doesNotThrow(() =>
    completePng(Buffer.concat([original.subarray(0, -12), split, original.subarray(-12)])),
  );
});

test('a truncated PNG or a chunk with a damaged CRC is rejected', async () => {
  const complete = await png();
  assert.throws(() => completePng(complete.subarray(0, -5)), /truncated/);
  complete[complete.length - 1] ^= 1;
  assert.throws(() => completePng(complete), /CRC/);
});
