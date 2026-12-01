/** Shared disk protocol for evicting published map snapshots under storage pressure.
 * The web records when a viewer is served a snapshot; the asset worker journals each
 * eviction before touching files and summarizes the latest relief. No app/database imports. */
import { constants, fsyncSync, renameSync } from 'node:fs';
import { open, opendir, unlink } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { officialMapName } from './map-identity.js';
import { packIdSchema } from './map-jobs.js';
import { withDirectory, regularFile, bytesFrom, fileVersion } from './map-asset-files.js';

export const mapEvictionLimits = Object.freeze({
  // A snapshot a viewer opened within this window is never evicted.
  graceSeconds: 24 * 3600,
  // The web refreshes a snapshot's served time at most this often.
  servedStampSeconds: 600,
  // Record relief starts this many records below the request cap and frees as many.
  recordHeadroom: 32,
  // Expected size of a new snapshot when no earlier one of the map exists.
  defaultPackBytes: 1024 ** 3,
  // Free space a conversion needs, on top of the worker's 512 MiB reserve.
  conversionFreeBytes: 4 * 1024 ** 3,
  bytes: 2048,
  scanned: 4096,
});
export const evictionReasons = ['disk', 'storage_cap', 'records'] as const;
export type EvictionReason = (typeof evictionReasons)[number];
const hex32 = z.string().regex(/^[a-f0-9]{32}$/);
const seconds = z.number().int().min(0).max(8640000000000);
export const mapEvictionSchema = z
  .object({
    schemaVersion: z.literal(1),
    evictionId: hex32,
    packId: packIdSchema,
    requestId: packIdSchema,
    map: officialMapName,
    manifest: z.string().regex(/^[1-9][0-9]{0,19}$/),
    markerSha256: packIdSchema,
    reason: z.enum(evictionReasons),
    bytes: z.number().int().min(0),
    createdAt: seconds,
    status: z.enum(['evicting', 'evicted']),
    completedAt: seconds.optional(),
  })
  .strict();
export type MapEviction = z.infer<typeof mapEvictionSchema>;
export const storagePressureSchema = z
  .object({
    schemaVersion: z.literal(1),
    at: seconds,
    reason: z.enum(evictionReasons),
    snapshots: z.number().int().min(0),
    records: z.number().int().min(0),
    freedBytes: z.number().int().min(0),
  })
  .strict();
export type StoragePressure = z.infer<typeof storagePressureSchema>;

async function readJson<T>(
  jobs: string,
  parts: string[],
  name: string,
  schema: z.ZodType<T>,
): Promise<T | undefined> {
  return withDirectory(jobs, parts, async (directory) => {
    let file;
    try {
      file = await regularFile(directory, name, 2, mapEvictionLimits.bytes);
      if (!file) return;
      const info = await file.stat();
      if ((process.getuid && info.uid !== process.getuid()) || info.mode & 0o022) return;
      const before = await fileVersion(file);
      const data = await bytesFrom(file, info.size, mapEvictionLimits.bytes);
      if (before !== (await fileVersion(file))) return;
      return schema.parse(JSON.parse(data.toString('utf8')));
    } catch {
      return;
    } finally {
      await file?.close();
    }
  });
}
async function writeJson(jobs: string, parts: string[], name: string, value: unknown) {
  const bytes = Buffer.from(JSON.stringify(value));
  if (bytes.length > mapEvictionLimits.bytes) throw Error('Map eviction record limit');
  const written = await withDirectory(
    jobs,
    parts,
    async (directory) => {
      const temporary = `/proc/self/fd/${directory.fd}/.${name}-${randomBytes(12).toString('hex')}.tmp`;
      let file;
      try {
        file = await open(
          temporary,
          constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | constants.O_NOFOLLOW,
          0o640,
        );
        await file.writeFile(bytes);
        await file.sync();
        await file.close();
        file = undefined;
        renameSync(temporary, `/proc/self/fd/${directory.fd}/${name}`);
        fsyncSync(directory.fd);
        return true;
      } finally {
        await file?.close();
        await unlink(temporary).catch(() => undefined);
      }
    },
    { propagateReadError: true },
  );
  if (!written) throw Error('Map eviction storage unavailable');
}
async function folderNames(jobs: string, folder: string, pattern: RegExp) {
  return (
    (await withDirectory(jobs, [folder], async (directory) => {
      const names: string[] = [];
      for await (const entry of await opendir(`/proc/self/fd/${directory.fd}`)) {
        if (names.length >= mapEvictionLimits.scanned) break;
        if (entry.isFile() && pattern.test(entry.name)) names.push(entry.name);
      }
      return names.sort();
    })) ?? []
  );
}

export const writeMapEviction = (jobs: string, value: MapEviction) =>
  writeJson(jobs, ['evictions'], `${value.packId}.json`, mapEvictionSchema.parse(value));
export const readMapEviction = (jobs: string, packId: string) =>
  packIdSchema.safeParse(packId).success
    ? readJson(jobs, ['evictions'], `${packId}.json`, mapEvictionSchema)
    : Promise.resolve(undefined);
export async function listMapEvictions(jobs: string) {
  const records: MapEviction[] = [];
  for (const name of await folderNames(jobs, 'evictions', /^[a-f0-9]{64}\.json$/)) {
    const record = await readMapEviction(jobs, name.slice(0, -5));
    if (record) records.push(record);
  }
  return records;
}
/** Called by the web after auditing a completed eviction, or by the worker to abandon one
 * whose pack changed. Only the exact journal entry is removed. */
export async function forgetMapEviction(jobs: string, eviction: MapEviction) {
  await withDirectory(jobs, ['evictions'], async (directory) => {
    const current = await readMapEviction(jobs, eviction.packId);
    if (current?.evictionId !== eviction.evictionId || current.status !== eviction.status) return;
    await unlink(`/proc/self/fd/${directory.fd}/${eviction.packId}.json`);
    await directory.sync();
  });
}
export const abandonMapEviction = (jobs: string, eviction: MapEviction) =>
  forgetMapEviction(jobs, eviction);
export const writeStoragePressure = (jobs: string, value: StoragePressure) =>
  writeJson(jobs, [], 'storage-pressure.json', storagePressureSchema.parse(value));
export const readStoragePressure = (jobs: string) =>
  readJson(jobs, [], 'storage-pressure.json', storagePressureSchema);

/** Viewer delivery stamps: one empty file per snapshot whose mtime is the last time a
 * viewer was given it. Writes are throttled per process; failures never block a viewer. */
const stamped = new Map<string, number>();
export async function recordMapServed(jobs: string, packId: string, at = Date.now()) {
  if (!packIdSchema.safeParse(packId).success) return;
  const key = jobs + '\0' + packId;
  const previous = stamped.get(key);
  if (previous !== undefined && at - previous < mapEvictionLimits.servedStampSeconds * 1000) return;
  stamped.set(key, at);
  if (stamped.size > mapEvictionLimits.scanned) stamped.delete(stamped.keys().next().value!);
  await withDirectory(jobs, ['served'], async (directory) => {
    const file = await open(
      `/proc/self/fd/${directory.fd}/${packId}`,
      constants.O_CREAT | constants.O_WRONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
      0o640,
    );
    try {
      const info = await file.stat();
      if (!info.isFile() || info.size || info.nlink !== 1) return;
      await file.utimes(at / 1000, at / 1000);
    } finally {
      await file.close();
    }
  }).catch(() => undefined);
}
export async function readMapServedAt(jobs: string, packId: string) {
  if (!packIdSchema.safeParse(packId).success) return;
  return withDirectory(jobs, ['served'], async (directory) => {
    const file = await regularFile(directory, packId, 0, 0);
    if (!file) return;
    try {
      return Math.floor((await file.stat()).mtimeMs / 1000);
    } finally {
      await file.close();
    }
  });
}
export async function forgetMapServed(jobs: string, packId: string) {
  if (!packIdSchema.safeParse(packId).success) return;
  await withDirectory(jobs, ['served'], async (directory) => {
    await unlink(`/proc/self/fd/${directory.fd}/${packId}`).catch((error) => {
      if (error.code !== 'ENOENT') throw error;
    });
  });
}
export const servedStampIds = async (jobs: string) => folderNames(jobs, 'served', /^[a-f0-9]{64}$/);
