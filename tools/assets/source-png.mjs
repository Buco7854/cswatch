import { crc32 } from 'node:zlib';

const sourceImageLimits = Object.freeze({
  bytes: 64 * 1024 ** 2,
  pixels: 64 * 1024 ** 2,
  chunks: 16384,
  edge: 16384,
});
const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
export function completePng(bytes) {
  if (
    bytes.length < 57 ||
    bytes.length > sourceImageLimits.bytes ||
    !bytes.subarray(0, 8).equals(pngSignature)
  )
    throw Error('Completed source image is not a bounded PNG.');
  let offset = 8,
    chunks = 0,
    data = false;
  while (offset + 12 <= bytes.length) {
    if (++chunks > sourceImageLimits.chunks)
      throw Error('Completed PNG exceeds its chunk-count bound.');
    const size = bytes.readUInt32BE(offset),
      end = offset + size + 12;
    if (end > bytes.length) break;
    const kind = bytes.toString('ascii', offset + 4, offset + 8);
    if (
      !/^[a-zA-Z]{4}$/.test(kind) ||
      crc32(bytes.subarray(offset + 4, end - 4)) !== bytes.readUInt32BE(end - 4)
    )
      break;
    if (chunks === 1) {
      if (kind !== 'IHDR' || size !== 13) break;
      const width = bytes.readUInt32BE(offset + 8),
        height = bytes.readUInt32BE(offset + 12);
      if (
        !width ||
        !height ||
        width > sourceImageLimits.edge ||
        height > sourceImageLimits.edge ||
        width * height > sourceImageLimits.pixels
      )
        throw Error('Completed PNG dimensions exceed the source image bound.');
    } else if (kind === 'IHDR' || ['acTL', 'fcTL', 'fdAT'].includes(kind)) break;
    if (kind === 'IDAT' && size > 0) data = true;
    if (kind === 'IEND') {
      if (data && size === 0 && end === bytes.length) return;
      break;
    }
    offset = end;
  }
  throw Error('Completed PNG is truncated or has invalid chunks/CRC.');
}
