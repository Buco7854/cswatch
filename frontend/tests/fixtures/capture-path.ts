import { resolve } from 'node:path';

export function capturePath(group: string, file: string, directory?: string) {
  return resolve(directory ?? resolve('../var/captures', group), file);
}
