/** Storage-pressure relief for published latest-official map snapshots.
 * Nothing is evicted unless preparing or publishing a map would breach the published-pack cap
 * or the free-space reserve, or the request records approach their cap. Then the fewest
 * snapshots are evicted, least recently served first. Operator-approved packs, manual
 * installations, each map's newest and currently selected snapshot, recently served
 * snapshots and snapshots with a pending administrator removal are never candidates. */
import { lstat, statfs } from 'node:fs/promises';
import { join } from 'node:path';
import { allocatedStorage } from './asset-storage.mjs';
import { steamAssetLimits } from './steam-assets-plan.mjs';
import { evictMapSnapshot, finishMapEviction } from './remove-map-pack.mjs';
import { mapWorkerLimits } from './map-worker-options.mjs';
import { latestMapRequestId, latestOfficialSelection } from '../../backend/dist/map-catalog.js';
import {
  mapJobLimits,
  readMapRequest,
  readMapResult,
  readOfficialMapInventory,
  retireMapJobRecords,
} from '../../backend/dist/map-jobs.js';
import {
  inspectManagedPack,
  mapQueueIds,
  unsettledMapRemoval,
} from '../../backend/dist/map-removals.js';
import {
  abandonMapEviction,
  forgetMapServed,
  listMapEvictions,
  mapEvictionLimits,
  readMapServedAt,
  servedStampIds,
  writeStoragePressure,
} from '../../backend/dist/map-eviction.js';

const now = () => Math.floor(Date.now() / 1000);

/** Every current-revision request record, and the published latest snapshots among them. */
export async function storageInventory(options) {
  const snapshots = [],
    failedRecords = [];
  const ids = await mapQueueIds(options.jobs, 'requests');
  for (const requestId of ids) {
    const request = await readMapRequest(options.jobs, requestId);
    if (request?.kind !== 'latest-official') continue;
    const result = await readMapResult(options.jobs, requestId);
    if (result?.status === 'ready') {
      const pack = await inspectManagedPack(options.assets, request, result);
      if (pack)
        snapshots.push({
          ...pack,
          requestId,
          servedAt: await readMapServedAt(options.jobs, pack.packId),
        });
    } else if (result?.status === 'failed' && result.code !== 'removed_by_admin')
      failedRecords.push({ requestId, map: request.selection.map, updatedAt: result.updatedAt });
  }
  return { records: ids.length, snapshots, failedRecords };
}

/** Candidates in eviction order: least recently served (publication when never served). */
export async function evictionCandidates(options, inventory, exclude = new Set(), at = now()) {
  const current = await readOfficialMapInventory(options.jobs, at, { allowStale: true });
  const selected = new Set();
  const newest = new Map();
  for (const snapshot of inventory.snapshots) {
    const best = newest.get(snapshot.map);
    if (
      !best ||
      snapshot.preparedAt > best.preparedAt ||
      (snapshot.preparedAt === best.preparedAt && snapshot.packId > best.packId)
    )
      newest.set(snapshot.map, snapshot);
    const selection = current && latestOfficialSelection(current, snapshot.map);
    if (selection) selected.add(latestMapRequestId(selection));
  }
  const candidates = [];
  for (const snapshot of inventory.snapshots) {
    if (
      newest.get(snapshot.map) === snapshot ||
      selected.has(snapshot.requestId) ||
      exclude.has(snapshot.requestId) ||
      (snapshot.servedAt ?? 0) >= at - mapEvictionLimits.graceSeconds ||
      (await unsettledMapRemoval(options.jobs, snapshot.packId))
    )
      continue;
    candidates.push({ ...snapshot, lastUsed: snapshot.servedAt ?? snapshot.preparedAt });
  }
  candidates.sort((a, b) => a.lastUsed - b.lastUsed || a.packId.localeCompare(b.packId));
  const records = inventory.failedRecords
    .filter((record) => !selected.has(record.requestId) && !exclude.has(record.requestId))
    .sort((a, b) => a.updatedAt - b.updatedAt || a.requestId.localeCompare(b.requestId));
  return { snapshots: candidates, records };
}

/** Tests substitute `options.freeSpace`; deployments read the filesystem. */
async function freeBytes(options, path) {
  if (options.freeSpace) return options.freeSpace(path);
  const disk = await statfs(path);
  return disk.bavail * disk.bsize;
}

/** Finish evictions a stopped worker left journaled. */
export async function resumeMapEvictions(options) {
  let resumed = 0;
  for (const eviction of await listMapEvictions(options.jobs)) {
    if (eviction.status !== 'evicting') continue;
    try {
      await finishMapEviction(options, eviction);
      options.log?.({ event: 'map.evicted', packId: eviction.packId, resumed: true });
      resumed++;
    } catch (error) {
      if (error?.removalCode === 'request_changed') {
        // The pack under that name is no longer the journaled snapshot; it stays.
        await abandonMapEviction(options.jobs, eviction);
        options.log?.({ event: 'map.eviction_abandoned', packId: eviction.packId });
      } else options.log?.({ event: 'map.eviction_failed', packId: eviction.packId });
    }
  }
  return resumed;
}

/**
 * `phase` is `prepare` before a new snapshot is staged (it needs the conversion's free space
 * and room for a pack the size of the map's largest earlier one) or `publish` before staged
 * bytes are published (only the reserve). `records` checks only the request record cap.
 */
export async function relieveMapStorage(options, { phase, map, exclude = [], at = now() } = {}) {
  const excluded = new Set(exclude);
  const needs = { disk: 0, storage_cap: 0, records: 0 };
  const inventory = await storageInventory(options);
  const headroom = options.recordHeadroom ?? mapEvictionLimits.recordHeadroom;
  const recordLimit = (options.recordCap ?? mapJobLimits.retained) - headroom;
  if (inventory.records >= recordLimit)
    needs.records = inventory.records - (recordLimit - headroom);
  if (phase === 'prepare' || phase === 'publish') {
    const sameMap = inventory.snapshots.filter((snapshot) => snapshot.map === map);
    let estimate = 0;
    if (phase === 'prepare') {
      estimate = mapEvictionLimits.defaultPackBytes;
      for (const snapshot of sameMap)
        estimate = Math.max(
          estimate,
          (await allocatedStorage(join(options.assets, 'packs', snapshot.packId))).physicalBytes,
        );
    }
    const used = (await allocatedStorage(options.assets)).physicalBytes;
    needs.storage_cap = Math.max(0, used + estimate - mapWorkerCap(options));
    const required =
      steamAssetLimits.reserveBytes +
      (phase === 'prepare' ? mapEvictionLimits.conversionFreeBytes : 0);
    // Eviction frees only the assets filesystem; a full separate cache disk is not helped by it.
    const [assetsDevice, cacheDevice] = await Promise.all([
      lstat(options.assets),
      lstat(options.cache),
    ]);
    const assetsFree = await freeBytes(options, options.assets);
    const cacheFree =
      assetsDevice.dev === cacheDevice.dev ? assetsFree : await freeBytes(options, options.cache);
    if (assetsDevice.dev !== cacheDevice.dev && cacheFree < required) needs.disk = 0;
    else needs.disk = Math.max(0, required - assetsFree);
  }
  const reason = needs.disk ? 'disk' : needs.storage_cap ? 'storage_cap' : 'records';
  if (!needs.disk && !needs.storage_cap && !needs.records) return { evicted: [], records: 0 };

  const candidates = await evictionCandidates(options, inventory, excluded, at);
  const evicted = [];
  let records = 0,
    freedBytes = 0,
    recordsFreed = 0;
  // Failed records hold no map, so they relieve the record cap before any snapshot.
  for (const record of candidates.records) {
    if (recordsFreed >= needs.records) break;
    await retireMapJobRecords(options.jobs, record.requestId);
    records++;
    recordsFreed++;
  }
  for (const snapshot of candidates.snapshots) {
    const capLeft = needs.storage_cap - freedBytes;
    const diskLeft =
      needs.disk &&
      steamAssetLimits.reserveBytes +
        (phase === 'prepare' ? mapEvictionLimits.conversionFreeBytes : 0) -
        (await freeBytes(options, options.assets));
    if (capLeft <= 0 && diskLeft <= 0 && recordsFreed >= needs.records) break;
    let bytes, done;
    try {
      bytes = (await allocatedStorage(join(options.assets, 'packs', snapshot.packId)))
        .physicalBytes;
      done = await evictMapSnapshot(options, { ...snapshot, bytes }, reason);
    } catch {
      // A snapshot that changed or could not be removed is skipped; the next one is tried.
      options.log?.({ event: 'map.eviction_failed', packId: snapshot.packId });
      continue;
    }
    freedBytes += bytes;
    recordsFreed++;
    evicted.push(done);
    options.log?.({
      event: 'map.evicted',
      packId: snapshot.packId,
      map: snapshot.map,
      manifest: snapshot.manifest,
      reason,
      bytes,
    });
  }
  if (evicted.length || records) {
    await writeStoragePressure(options.jobs, {
      schemaVersion: 1,
      at: now(),
      reason,
      snapshots: evicted.length,
      records,
      freedBytes,
    });
    options.log?.({
      event: 'map.storage_relieved',
      reason,
      snapshots: evicted.length,
      records,
      freedBytes,
    });
  }
  return { evicted, records, reason };
}

/** The worker's published-pack cap; tests may lower it. */
function mapWorkerCap(options) {
  return options.assetBytes ?? mapWorkerLimits.assetBytes;
}

/** Delivery stamps of snapshots that no longer exist are dropped. */
export async function pruneServedStamps(options) {
  const { snapshots } = await storageInventory(options);
  const live = new Set(snapshots.map((snapshot) => snapshot.packId));
  let removed = 0;
  for (const id of await servedStampIds(options.jobs)) {
    if (live.has(id) || (await unsettledMapRemoval(options.jobs, id))) continue;
    await forgetMapServed(options.jobs, id);
    removed++;
  }
  return removed;
}
