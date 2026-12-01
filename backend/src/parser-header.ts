import { closeSync, constants, fstatSync, openSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { officialMapName } from './map-identity.js';

/** Written by the confined parser right after the demo header, before the long passes. */
export const headerFile = 'header.json';
export const headerBytes = 256;

/** The untrusted child's early map name, or undefined while it is absent or invalid.
 * Only a bare official-style name survives; anything else waits for the manifest. */
export function readParserHeader(folder: string): { map: string } | undefined {
  let fd: number | undefined;
  try {
    fd = openSync(
      join(folder, headerFile),
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    const info = fstatSync(fd);
    if (!info.isFile() || info.nlink !== 1 || info.size < 2 || info.size > headerBytes) return;
    const value = JSON.parse(readFileSync(fd, 'utf8'));
    const map = officialMapName.safeParse(value?.map);
    if (!map.success || Object.keys(value).length !== 1) return;
    return { map: map.data };
  } catch {
    return;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}
