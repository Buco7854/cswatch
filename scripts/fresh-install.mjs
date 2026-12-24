// WORKER_BASE=/empty/directory node scripts/fresh-install.mjs [de_mirage]
// Linux, Node 26, online. Install the project and tools/assets dependencies, run npm run build
// and npm --prefix tools/assets run build:boundary. Build the exporter and Source2Viewer CLI with
// pinned VRF source and .NET 11 SDK (tools/cs2export/README.md). Put dotnet on PATH and set
// DOTNET_ROOT, ASTCENC_PATH and CS2EXPORT_BCENC to the SDK and pinned encoders outside Docker.
// Leaves the map, banks and private worker cache under WORKER_BASE for inspection.
import { mkdir, readdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { latestMapRequestId, latestOfficialSelection } from '../backend/dist/map-catalog.js';
import {
  enqueueLatestMapRequest,
  readMapResult,
  readOfficialMapInventory,
} from '../backend/dist/map-jobs.js';
import { presentationKinds, readPresentationStatus } from '../backend/dist/presentation-assets.js';
import { runMapWorker } from '../tools/assets/map-worker.mjs';
import { mapWorkerOptions } from '../tools/assets/map-worker-options.mjs';

const map = process.argv[2] ?? 'de_mirage';
if (!process.env.WORKER_BASE || process.argv.length > 3)
  throw Error('Usage: WORKER_BASE=/empty/directory node scripts/fresh-install.mjs [map]');
const base = resolve(process.env.WORKER_BASE);
await mkdir(base, { recursive: true });
if ((await readdir(base)).length) throw Error('WORKER_BASE must be empty.');
const options = mapWorkerOptions({
  MAP_JOBS_DIR: join(base, 'jobs'),
  MAP_ASSETS_DIR: join(base, 'maps'),
  MAP_CACHE_DIR: join(base, 'cache'),
  MAP_CATALOG_FILE: join(base, 'catalog.json'),
});
await mkdir(options.assets);
await writeFile(options.catalog, JSON.stringify({ schemaVersion: 1, entries: [] }), { flag: 'wx' });

const controller = new AbortController();
const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(3 * 60 * 60 * 1000)]);
for (const name of ['SIGINT', 'SIGTERM']) process.once(name, () => controller.abort(Error(name)));
const status = Object.fromEntries(
  ['preview', map, ...presentationKinds, 'sound', 'effects'].map((name) => [name, 'pending']),
);
let requestId;
function log(record) {
  console.log(JSON.stringify(record));
  if (signal.aborted) return;
  if (record.event === 'preview.ready') status.preview = record.prepared > 0 ? 'ready' : 'failed';
  if (record.event === 'sound.ready') status.sound = 'ready';
  if (record.event === 'effects.ready') status.effects = 'ready';
  if (record.event === 'map.inventory_unavailable') {
    controller.abort(Error('Official inventory unavailable.'));
    return;
  }
  if (
    (record.event === 'map.failed' && record.packId === requestId) ||
    ['preview.failed', 'presentation.failed', 'sound.failed', 'effects.failed'].includes(
      record.event,
    )
  ) {
    const category = record.kind ?? record.event.split('.')[0];
    status[category === 'map' ? map : category] = 'failed';
    controller.abort(Error(`Fresh install failed on first attempt: ${record.event}`));
  }
}

async function verify() {
  while (true) {
    await sleep(2000, undefined, { signal });
    if (!requestId) {
      const inventory = await readOfficialMapInventory(options.jobs);
      if (!inventory) continue;
      const selection = latestOfficialSelection(inventory, map);
      if (!selection) throw Error(`Map missing from official inventory: ${map}`);
      requestId = latestMapRequestId(selection);
      await enqueueLatestMapRequest(options.jobs, selection);
    }
    const result = await readMapResult(options.jobs, requestId);
    if (result) status[map] = result.status;
    const presentation = await readPresentationStatus(options.jobs);
    for (const kind of presentationKinds)
      status[kind] = presentation?.categories[kind]?.status ?? 'pending';
    if (Object.values(status).some((state) => state === 'failed' || state === 'preserved'))
      throw Error('A requested asset could not be prepared.');
    if (Object.values(status).every((state) => state === 'ready')) return;
  }
}

const worker = runMapWorker({ ...options, signal, log });
try {
  await Promise.race([
    verify(),
    worker.then(() => {
      throw signal.reason ?? Error('Worker exited early.');
    }),
  ]);
} finally {
  controller.abort();
  try {
    await worker;
  } finally {
    console.log(JSON.stringify({ status }));
  }
}
