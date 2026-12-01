import { writeNativeWorld } from './fixtures/native-world.mjs';
import { mapPreparerRevision } from '../../backend/dist/asset-preparer.js';
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readdir, rename, rm, unlink, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  canonicalMapApproval,
  latestMapPackId,
  latestMapRequestId,
  latestOfficialSelection,
  mapPackId,
} from '../../backend/dist/map-catalog.js';
import {
  enqueueLatestMapRequest,
  enqueueMapRequest,
  prepareMapJobs,
  readMapRequest,
  readMapResult,
  writeMapJobResult,
  writeOfficialMapInventory,
} from '../../backend/dist/map-jobs.js';
import { enqueueMapRemoval, listManagedMaps } from '../../backend/dist/map-removals.js';
import {
  listMapEvictions,
  readMapEviction,
  readStoragePressure,
  recordMapServed,
  writeMapEviction,
} from '../../backend/dist/map-eviction.js';
import { relieveMapStorage, resumeMapEvictions, storageInventory } from './map-eviction.mjs';
import { buildNetworkDeny } from './build-network-deny.mjs';

let boundaryRoot, networkDeny;
before(async () => {
  boundaryRoot = await mkdtemp(join(tmpdir(), 'cswatch-map-eviction-kernel-'));
  networkDeny = buildNetworkDeny(join(boundaryRoot, 'asset-network-deny'));
});
after(() => rm(boundaryRoot, { recursive: true, force: true }));

const day = 86400;
const at = Math.floor(Date.now() / 1000);
const GiB = 1024 ** 3;
const currentManifest = '9000000000000000001';
const sha = (letter) => letter.repeat(64);

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'cswatch-map-eviction-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const jobs = join(root, 'jobs'),
    assets = join(root, 'assets'),
    cache = join(root, 'cache');
  await prepareMapJobs(jobs);
  await mkdir(join(assets, 'packs'), { recursive: true });
  await mkdir(cache);
  // An operator's manual installation and a stray file are never touched.
  await mkdir(join(assets, 'de_nuke'), { recursive: true });
  await writeFile(join(assets, 'de_nuke', 'operator.txt'), 'manual map');
  const maps = ['de_mirage', 'de_inferno'];
  await writeOfficialMapInventory(jobs, {
    schemaVersion: 1,
    appId: 730,
    depotId: 2347770,
    manifest: currentManifest,
    updatedAt: at,
    maps: maps.map((map) => ({ map, sha1: 'c'.repeat(40), bytes: 1234 })),
  });
  const options = {
    jobs,
    assets,
    cache,
    networkDeny,
    log: (event) => events.push(event),
    // Plenty of free space unless a test says otherwise.
    freeSpace: async () => 100 * GiB,
  };
  const events = [];
  /** Publish one latest-official snapshot exactly as the worker does. */
  async function snapshot(map, manifest, { preparedAt = at - 30 * day, servedAt } = {}) {
    const selection =
      manifest === currentManifest
        ? latestOfficialSelection(
            {
              schemaVersion: 1,
              appId: 730,
              depotId: 2347770,
              manifest,
              updatedAt: at,
              maps: maps.map((name) => ({ map: name, sha1: 'c'.repeat(40), bytes: 1234 })),
            },
            map,
          )
        : { map, appId: 730, depotId: 2347770, manifest, sha1: 'c'.repeat(40), bytes: 1234 };
    const source = { appId: 730, depotId: 2347770, manifest, mapSha256: sha('a') };
    const requestId = latestMapRequestId(selection),
      packId = latestMapPackId(map, source);
    await enqueueLatestMapRequest(jobs, selection);
    await writeMapJobResult(jobs, {
      schemaVersion: mapPreparerRevision,
      packId: requestId,
      status: 'ready',
      updatedAt: preparedAt,
      assetPackId: packId,
      source,
      sourceCheckedAt: preparedAt,
    });
    const target = join(assets, 'packs', packId);
    writeNativeWorld(join(target, 'maps'), map, manifest);
    await writeFile(
      join(target, 'pack.json'),
      JSON.stringify({
        schemaVersion: mapPreparerRevision,
        kind: 'latest-official',
        packId,
        requestId,
        selection,
        source,
        preparedAt,
      }),
    );
    if (servedAt !== undefined) await recordMapServed(jobs, packId, servedAt * 1000);
    return { map, manifest, requestId, packId, target };
  }
  async function approvedPack(map, manifest) {
    const approval = {
      identity: {
        map,
        buildNum: 1,
        patchVersion: 1,
        demoVersionGuid: '8e9d71ab-04a1-4c01-bb61-acfede27c046',
        addonPresence: 'none',
      },
      source: { appId: 730, depotId: 2347770, manifest, mapSha256: sha('a') },
    };
    const packId = mapPackId(approval);
    await enqueueMapRequest(jobs, approval);
    await writeMapJobResult(jobs, {
      schemaVersion: mapPreparerRevision,
      packId,
      status: 'ready',
      updatedAt: at - 400 * day,
    });
    const target = join(assets, 'packs', packId);
    writeNativeWorld(join(target, 'maps'), map, manifest);
    await writeFile(
      join(target, 'pack.json'),
      JSON.stringify({
        schemaVersion: mapPreparerRevision,
        packId,
        approval: canonicalMapApproval(approval),
        preparedAt: at - 400 * day,
      }),
    );
    return { packId, requestId: packId, target };
  }
  async function failedRecord(map, manifest, updatedAt) {
    const selection = {
      map,
      appId: 730,
      depotId: 2347770,
      manifest,
      sha1: 'd'.repeat(40),
      bytes: 1,
    };
    const requestId = latestMapRequestId(selection);
    await enqueueLatestMapRequest(jobs, selection);
    await writeMapJobResult(jobs, {
      schemaVersion: mapPreparerRevision,
      packId: requestId,
      status: 'failed',
      code: 'preparation_failed',
      updatedAt,
    });
    return requestId;
  }
  const present = (snapshot) => existsSync(snapshot.target);
  return { jobs, assets, options, events, snapshot, approvedPack, failedRecord, present };
}

test('nothing is evicted without storage or record pressure', async (t) => {
  const f = await fixture(t);
  const old = await f.snapshot('de_mirage', '100', { preparedAt: at - 300 * day });
  await f.snapshot('de_mirage', currentManifest);
  for (const phase of ['prepare', 'publish', 'records']) {
    const relief = await relieveMapStorage(f.options, { phase, map: 'de_inferno' });
    assert.deepEqual(relief.evicted, [], phase);
  }
  assert.equal(f.present(old), true);
  assert.equal(await readStoragePressure(f.jobs), undefined);
  assert.deepEqual(f.events, []);
  assert.deepEqual(await listMapEvictions(f.jobs), []);
});

test('the fewest least recently served snapshots go first when a new map would breach the cap', async (t) => {
  const f = await fixture(t);
  const servedTenDaysAgo = await f.snapshot('de_mirage', '100', {
    preparedAt: at - 60 * day,
    servedAt: at - 10 * day,
  });
  const neverServed = await f.snapshot('de_mirage', '200', { preparedAt: at - 20 * day });
  const servedFiveDaysAgo = await f.snapshot('de_inferno', '300', {
    preparedAt: at - 90 * day,
    servedAt: at - 5 * day,
  });
  await f.snapshot('de_mirage', currentManifest, { preparedAt: at - day });
  await f.snapshot('de_inferno', currentManifest, { preparedAt: at - day });
  const { snapshots } = await storageInventory(f.options);
  const used = snapshots.length; // Sizes are measured; the cap is set relative to them below.
  assert.equal(used, 5);
  const { physicalBytes } = await (await import('./asset-storage.mjs')).allocatedStorage(f.assets);
  // A new map of the default size fits once exactly one older snapshot is gone.
  const options = { ...f.options, assetBytes: physicalBytes + GiB - 1 };
  const first = await relieveMapStorage(options, { phase: 'prepare', map: 'de_dust2' });
  assert.deepEqual(
    first.evicted.map((eviction) => eviction.packId),
    [neverServed.packId],
  );
  assert.equal(first.reason, 'storage_cap');
  assert.equal(f.present(neverServed), false);
  assert.equal(f.present(servedTenDaysAgo), true);
  // Needing one and a half snapshots' worth takes the next two, in order of last use.
  const remaining = (await (await import('./asset-storage.mjs')).allocatedStorage(f.assets))
    .physicalBytes;
  const tighter = {
    ...f.options,
    assetBytes: remaining + GiB - Math.ceil(first.evicted[0].bytes * 1.5),
  };
  const second = await relieveMapStorage(tighter, { phase: 'prepare', map: 'de_dust2' });
  assert.deepEqual(
    second.evicted.map((eviction) => eviction.packId),
    [servedTenDaysAgo.packId, servedFiveDaysAgo.packId],
  );
  const evicted = f.events.filter((event) => event.event === 'map.evicted');
  assert.equal(evicted.length, first.evicted.length + second.evicted.length);
  assert.deepEqual(Object.keys(evicted[0]).sort(), [
    'bytes',
    'event',
    'manifest',
    'map',
    'packId',
    'reason',
  ]);
  const pressure = await readStoragePressure(f.jobs);
  assert.equal(pressure.reason, 'storage_cap');
  assert.ok(pressure.snapshots >= 1 && pressure.freedBytes > 0);
  // Records and journal follow the pack.
  assert.equal(await readMapRequest(f.jobs, neverServed.requestId), undefined);
  assert.equal(await readMapResult(f.jobs, neverServed.requestId), undefined);
  assert.equal((await readMapEviction(f.jobs, neverServed.packId)).status, 'evicted');
});

test('protected snapshots survive any pressure', async (t) => {
  const f = await fixture(t);
  const newestOfMap = await f.snapshot('de_inferno', '400', { preparedAt: at - 200 * day });
  const current = await f.snapshot('de_mirage', currentManifest, { preparedAt: at - 300 * day });
  // Newer than the current selection, so the current one is protected only by being selected.
  const newerThanCurrent = await f.snapshot('de_mirage', '900', { preparedAt: at - day });
  const recentlyServed = await f.snapshot('de_mirage', '500', {
    preparedAt: at - 300 * day,
    servedAt: at - 3600,
  });
  const beingRemoved = await f.snapshot('de_mirage', '600', { preparedAt: at - 300 * day });
  const inFlight = await f.snapshot('de_mirage', '700', { preparedAt: at - 300 * day });
  const approved = await f.approvedPack('de_mirage', '800');
  const [removable] = (await listManagedMaps(f.assets, f.jobs)).filter(
    (map) => map.packId === beingRemoved.packId,
  );
  await enqueueMapRemoval(f.assets, f.jobs, beingRemoved.packId, removable.version);
  const relief = await relieveMapStorage(
    { ...f.options, assetBytes: 0, freeSpace: async () => 0 },
    { phase: 'prepare', map: 'de_dust2', exclude: [inFlight.requestId] },
  );
  assert.deepEqual(relief.evicted, []);
  assert.equal(relief.reason, 'disk');
  for (const kept of [
    newestOfMap,
    current,
    newerThanCurrent,
    recentlyServed,
    beingRemoved,
    inFlight,
    approved,
  ])
    assert.equal(f.present({ target: kept.target }), true, kept.packId);
  assert.equal(existsSync(join(f.assets, 'de_nuke', 'operator.txt')), true);
});

test('disk pressure on the assets filesystem stops as soon as the reserve is restored', async (t) => {
  const f = await fixture(t);
  const older = await f.snapshot('de_mirage', '100', { preparedAt: at - 90 * day });
  const old = await f.snapshot('de_mirage', '200', { preparedAt: at - 60 * day });
  await f.snapshot('de_mirage', currentManifest);
  let free = 4 * GiB; // Short of the 4 GiB conversion space plus the 512 MiB reserve.
  const options = {
    ...f.options,
    freeSpace: async () => free,
    log: (event) => {
      if (event.event === 'map.evicted') free += GiB;
    },
  };
  const relief = await relieveMapStorage(options, { phase: 'prepare', map: 'de_mirage' });
  assert.deepEqual(
    relief.evicted.map((eviction) => eviction.packId),
    [older.packId],
  );
  assert.equal(relief.reason, 'disk');
  assert.equal(f.present(old), true);
  // Publishing needs only the reserve, which is available.
  assert.deepEqual(
    (await relieveMapStorage(options, { phase: 'publish', map: 'de_mirage' })).evicted,
    [],
  );
});

test('the record cap is relieved by failed records first, then snapshots with their records', async (t) => {
  const f = await fixture(t);
  const failed = await f.failedRecord('de_mirage', '50', at - 500 * day);
  const oldest = await f.snapshot('de_mirage', '100', { preparedAt: at - 90 * day });
  const middle = await f.snapshot('de_mirage', '200', { preparedAt: at - 60 * day });
  const recent = await f.snapshot('de_mirage', '300', { preparedAt: at - 30 * day });
  await f.snapshot('de_mirage', currentManifest);
  // Five records against a cap of 6 with headroom 2: relief starts at 4 and frees down to 2.
  const options = { ...f.options, recordCap: 6, recordHeadroom: 2 };
  const relief = await relieveMapStorage(options, { phase: 'records' });
  assert.equal(relief.reason, 'records');
  assert.equal(relief.records, 1);
  assert.deepEqual(
    relief.evicted.map((eviction) => eviction.packId),
    [oldest.packId, middle.packId],
  );
  assert.equal(await readMapRequest(f.jobs, failed), undefined);
  assert.equal(await readMapRequest(f.jobs, oldest.requestId), undefined);
  assert.equal(await readMapResult(f.jobs, middle.requestId), undefined);
  assert.equal(f.present(oldest), false);
  assert.equal(f.present(recent), true);
  assert.equal((await storageInventory(f.options)).records, 2);
  const pressure = await readStoragePressure(f.jobs);
  assert.deepEqual(
    { ...pressure, at: 0 },
    {
      schemaVersion: 1,
      at: 0,
      reason: 'records',
      snapshots: 2,
      records: 1,
      freedBytes: relief.evicted[0].bytes + relief.evicted[1].bytes,
    },
  );
});

test('an eviction interrupted at any step finishes on restart and is never served half-deleted', async (t) => {
  for (const step of ['journaled', 'records-retired', 'renamed', 'half-deleted']) {
    await t.test(step, async (t) => {
      const f = await fixture(t);
      const old = await f.snapshot('de_mirage', '100', { preparedAt: at - 90 * day });
      await f.snapshot('de_mirage', currentManifest);
      const [managed] = (await listManagedMaps(f.assets, f.jobs)).filter(
        (map) => map.packId === old.packId,
      );
      const eviction = {
        schemaVersion: 1,
        evictionId: 'e'.repeat(32),
        packId: old.packId,
        requestId: old.requestId,
        map: 'de_mirage',
        manifest: '100',
        markerSha256: managed.version,
        reason: 'disk',
        bytes: 1,
        createdAt: at,
        status: 'evicting',
      };
      await writeMapEviction(f.jobs, eviction);
      const quarantine = join(f.assets, 'packs', `.removing-${old.packId}-${'e'.repeat(32)}`);
      if (step !== 'journaled') {
        await unlink(join(f.jobs, 'results', old.requestId + '.json'));
        await unlink(join(f.jobs, 'requests', old.requestId + '.json'));
      }
      if (step === 'renamed' || step === 'half-deleted') await rename(old.target, quarantine);
      if (step === 'half-deleted') {
        const world = join(quarantine, 'maps', 'de_mirage');
        const files = (await readdir(world)).filter((name) => name.endsWith('.bin'));
        for (const name of files.slice(0, Math.ceil(files.length / 2)))
          await unlink(join(world, name));
      }
      // The served tree never holds a partial pack: it is either whole or absent.
      if (step === 'renamed' || step === 'half-deleted') assert.equal(f.present(old), false);
      assert.equal(await resumeMapEvictions(f.options), 1);
      assert.equal(f.present(old), false);
      assert.equal(existsSync(quarantine), false);
      assert.equal(await readMapRequest(f.jobs, old.requestId), undefined);
      assert.equal((await readMapEviction(f.jobs, old.packId)).status, 'evicted');
      assert.equal(await resumeMapEvictions(f.options), 0);
    });
  }
});

test('a journaled eviction never removes a different pack under the same name', async (t) => {
  const f = await fixture(t);
  const old = await f.snapshot('de_mirage', '100', { preparedAt: at - 90 * day });
  await f.snapshot('de_mirage', currentManifest);
  await writeMapEviction(f.jobs, {
    schemaVersion: 1,
    evictionId: 'f'.repeat(32),
    packId: old.packId,
    requestId: old.requestId,
    map: 'de_mirage',
    manifest: '100',
    markerSha256: sha('0'),
    reason: 'disk',
    bytes: 1,
    createdAt: at,
    status: 'evicting',
  });
  assert.equal(await resumeMapEvictions(f.options), 0);
  assert.equal(f.present(old), true);
  // Its records stay with it, and the stale journal entry is dropped.
  assert.ok(await readMapRequest(f.jobs, old.requestId));
  assert.equal(await readMapEviction(f.jobs, old.packId), undefined);
  assert.deepEqual(
    f.events.map((event) => event.event),
    ['map.eviction_abandoned'],
  );
});
