import { opendir, lstat, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { localDirectory } from './toolchain-security.mjs';
import { allocatedStorage, checkFreeReserve, exists, regular } from './asset-storage.mjs';
import { selectedSteamManifest } from './steam-assets-plan.mjs';
import { mapWorkerLimits } from './map-worker-options.mjs';

const sourceMarker = '.cswatch-official-source.json';
const sourceProvenance = (manifest) =>
  JSON.stringify({ schemaVersion: 1, appId: 730, depotId: 2347770, manifest });

/** Only folders carrying our exact marker may be reclaimed. Published packs
 * and arbitrary operator directories are never cache-cleanup candidates. */
export async function sourceCache(options, manifest) {
  selectedSteamManifest(manifest);
  const sources = join(options.cache, 'sources');
  await localDirectory(sources, true);
  const current = join(sources, `steam-${manifest}`);
  const candidates = [];
  const folder = await opendir(sources);
  for await (const entry of folder) {
    if (!entry.isDirectory() || !/^steam-[1-9][0-9]{0,19}$/.test(entry.name)) continue;
    const directory = join(sources, entry.name);
    const marker = join(directory, sourceMarker);
    try {
      await localDirectory(directory);
      await regular(marker, 256);
      const content = await readFile(marker, 'utf8');
      const data = JSON.parse(content);
      if (
        data.schemaVersion !== 1 ||
        data.manifest !== entry.name.slice(6) ||
        data.appId !== 730 ||
        data.depotId !== 2347770
      )
        continue;
      selectedSteamManifest(data.manifest);
      if (content !== sourceProvenance(data.manifest)) continue;
      candidates.push({ directory, modified: (await lstat(marker)).mtimeMs });
    } catch {
      /* An unrecognized operator folder is never deleted. */
    }
  }
  const other = candidates
    .filter((item) => item.directory !== current)
    .sort((a, b) => b.modified - a.modified);
  const cacheSize = (await allocatedStorage(options.cache)).physicalBytes;
  const keep = cacheSize > mapWorkerLimits.cacheBytes / 2 ? 0 : mapWorkerLimits.keepSources - 1;
  for (const item of other.slice(keep)) await rm(item.directory, { recursive: true, force: true });
  const alreadyPresent = await exists(current);
  if (alreadyPresent && !(await exists(join(current, sourceMarker))))
    throw Error('Existing source cache is not owned by this worker.');
  await localDirectory(current, true);
  await pruneInstallRuns(current);
  const marker = join(current, sourceMarker),
    data = sourceProvenance(manifest);
  try {
    await writeFile(marker, data, { flag: 'wx', mode: 0o600 });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    await regular(marker, 256);
    if ((await readFile(marker, 'utf8')) !== data) throw Error('Source cache provenance mismatch.');
  }
  return current;
}

/** Installation run roots (`install-XXXXXX`: stage logs, manifests, failure report) inside one
 * worker-owned source cache. The worker runs one job at a time, so the live run is the newest;
 * older runs, including failures a newer attempt superseded, are removed beyond the newest few. */
export async function pruneInstallRuns(directory, keep = mapWorkerLimits.keepInstallRuns) {
  const runs = [];
  let scanned = 0;
  for await (const entry of await opendir(directory)) {
    if (++scanned > 4096) break;
    if (!/^install-[A-Za-z0-9]{6}$/.test(entry.name)) continue;
    const path = join(directory, entry.name);
    const info = await lstat(path);
    if (!info.isDirectory() || (process.getuid && info.uid !== process.getuid())) continue;
    runs.push({ path, modified: info.mtimeMs });
  }
  runs.sort((a, b) => b.modified - a.modified);
  for (const run of runs.slice(keep)) await rm(run.path, { recursive: true, force: true });
  return Math.max(0, runs.length - keep);
}

export async function checkStorageBudgets(options) {
  const [cache, assets] = await Promise.all([
    allocatedStorage(options.cache),
    allocatedStorage(options.assets),
  ]);
  if (
    cache.physicalBytes > mapWorkerLimits.cacheBytes ||
    assets.physicalBytes > mapWorkerLimits.assetBytes
  )
    throw Object.assign(Error('Official map storage limit reached.'), {
      code: 'ASSET_STORAGE_LIMIT',
    });
  await checkFreeReserve(options.cache, options.assets);
}
