export const replayVersion = 3;
export const replayLimits = {
  chunkFrames: 480,
  contextFrames: 80,
  chunks: 512,
  chunkBytes: 4 * 1024 ** 2,
  manifestBytes: 16 * 1024 ** 2,
  totalBytes: 512 * 1024 ** 2,
  storedBytes: 160 * 1024 ** 2,
} as const;
