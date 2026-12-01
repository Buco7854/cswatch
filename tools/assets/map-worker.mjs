#!/usr/bin/env node
/** Optional official-asset worker. Mount jobs, catalog, assets and disposable
 * cache only. This process never receives application data or credentials. */
import { safePresentationLabel } from './presentation-diagnostics.mjs';
import { constants } from 'node:fs';
import { open, mkdtemp, rm } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import {
  officialMapInventoryLimits,
  latestOfficialSelection,
  latestMapRequestId,
} from '../../backend/dist/map-catalog.js';
import {
  prepareMapJobs,
  readMapRequest,
  readMapResult,
  writeMapWorkerStatus,
  enqueueLatestMapRequest,
  readMapPolicy,
  retireSupersededMapJobs,
} from '../../backend/dist/map-jobs.js';
import { pruneServedStamps, relieveMapStorage, resumeMapEvictions } from './map-eviction.mjs';
import { withDirectory } from '../../backend/dist/map-asset-files.js';
import { localDirectory } from './toolchain-security.mjs';
import { readableDirectory, regular } from './asset-storage.mjs';
import { officialInventoryFailure } from './official-map-inventory.mjs';
import { presentationDirectory } from '../../backend/dist/asset-preparer.js';
import {
  viewerAssetKinds,
  presentationKinds,
  consumePresentationRetries,
  readPresentationStatus,
} from '../../backend/dist/presentation-assets.js';
import { cleanPresentationStages } from './presentation-stages.mjs';
import { processOneMapRemoval } from './remove-map-pack.mjs';
import { mapWorkerLimits, defaultNetworkDeny, mapWorkerOptions } from './map-worker-options.mjs';
import {
  processOneMapRequest,
  pendingMapWork,
  cleanMapPreparations,
  mapFailureCode,
} from './map-request.mjs';
import {
  refreshWorkerInventory,
  readWorkerMapPool,
  prepareIdlePresentation,
  prepareIdleMapPreview,
  prepareIdleEffectTextures,
  prepareIdleGameplaySounds,
} from './map-idle-assets.mjs';

const now = () => Math.floor(Date.now() / 1000);

/** Linux flock locks the inherited open-file description. Parent ownership
 * keeps the lock alive after the tiny flock child exits, and crashes release it. */
export async function lockMapWorker(jobs) {
  await prepareMapJobs(jobs);
  return withDirectory(jobs, ['locks'], async (directory) => {
    const file = await open(
      `/proc/self/fd/${directory.fd}/worker.lock`,
      constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW | constants.O_NONBLOCK,
      0o600,
    );
    let keep = false;
    try {
      const stat = await file.stat();
      if (!stat.isFile() || stat.nlink !== 1 || stat.size > 4096 || stat.mode & 0o022)
        throw Error('Unsafe asset-worker lock.');
      const result = spawnSync('flock', ['-n', '3'], {
        stdio: ['ignore', 'ignore', 'ignore', file.fd],
        timeout: 5000,
      });
      if (result.error || result.status !== 0) return;
      keep = true;
      return () => file.close();
    } finally {
      if (!keep) await file.close();
    }
  });
}

const yieldReason = () =>
  Object.assign(new Error('Idle preparation yielded to a map request.'), {
    name: 'PresentationYield',
  });
/** Idle work that a newly queued map interrupts. The stopped work keeps its attempt
 * budget and starts again once the queue is empty; its downloaded sources stay cached. */
async function yieldingToMaps(options, pending, work) {
  const controller = new AbortController();
  const signal = options.signal
    ? AbortSignal.any([options.signal, controller.signal])
    : controller.signal;
  let checking = false;
  const timer = setInterval(() => {
    if (checking || controller.signal.aborted) return;
    checking = true;
    pending(options.jobs)
      .then((waiting) => waiting && controller.abort(yieldReason()))
      .catch(() => undefined)
      .finally(() => {
        checking = false;
      });
  }, options.yieldCheckMs ?? mapWorkerLimits.yieldCheckMs);
  try {
    return { value: await work({ ...options, signal }) };
  } catch (error) {
    if (controller.signal.aborted && !options.signal?.aborted) return { yielded: true };
    throw error;
  } finally {
    clearInterval(timer);
  }
}

export async function runMapWorker(options, adapters = {}) {
  // Test adapters replace scheduling time and remote work, never confinement,
  // worker locking, heartbeat storage or publication ownership.
  const clock = adapters.now || now,
    sleep = adapters.delay || delay,
    refreshInventory = adapters.refreshInventory || refreshWorkerInventory,
    processRequest = adapters.processRequest || processOneMapRequest,
    prepareSounds = adapters.prepareSounds || prepareIdleGameplaySounds,
    prepareEffects = adapters.prepareEffects || prepareIdleEffectTextures,
    preparePreview = adapters.preparePreview || prepareIdleMapPreview,
    preparePresentation = adapters.preparePresentation || prepareIdlePresentation,
    processRemoval = adapters.processRemoval || processOneMapRemoval,
    pendingMaps = adapters.pendingMaps || pendingMapWork,
    readPool = adapters.readPool || readWorkerMapPool;
  await localDirectory(options.jobs, true);
  await readableDirectory(options.assets);
  await localDirectory(options.assets);
  await localDirectory(options.cache, true);
  const networkDeny = options.networkDeny || defaultNetworkDeny;
  await regular(networkDeny, 1024 * 1024);
  const probeRoot = await mkdtemp(join(options.cache, '.confinement-probe-'));
  const probe = spawnSync(
    networkDeny,
    ['--write-root', probeRoot, '--', process.execPath, '-e', 'process.exit(0)'],
    {
      stdio: 'ignore',
      timeout: 10000,
      env: { PATH: process.env.PATH || '/usr/bin:/bin', LANG: 'C.UTF-8' },
    },
  );
  await rm(probeRoot, { recursive: true, force: true });
  if (probe.error || probe.status !== 0)
    throw Error('Required conversion network confinement is unavailable.');
  const release = await lockMapWorker(options.jobs);
  if (!release) throw Error('Another official-map worker owns this queue or flock is unavailable.');
  let busy = false,
    beat,
    inventoryFailure;
  let blockedUntil = 0;
  const nextPresentation = new Map();
  const onSteamRateLimit = () => {
    blockedUntil = Math.max(blockedUntil, clock() + mapWorkerLimits.steamCooldownSeconds);
    options.log?.({ event: 'map.steam_rate_limited', retryAt: blockedUntil });
    options.onSteamRateLimit?.();
  };
  const workOptions = {
    ...options,
    onSteamRateLimit,
    validatedPacks: new Map(),
    pinnedIndexes: new Map(),
  };
  const pause = async (milliseconds) => {
    try {
      await sleep(milliseconds, undefined, { signal: options.signal });
    } catch (error) {
      if (!options.signal?.aborted) throw error;
    }
  };
  const banks = {};
  const heartbeat = () => {
    if (beat) return beat;
    beat = writeMapWorkerStatus(options.jobs, {
      schemaVersion: 1,
      status: busy ? 'processing' : 'idle',
      updatedAt: clock(),
      ...(options.gameRoot ? { sharedPreparation: false } : {}),
      ...(Object.keys(banks).length ? { banks: { ...banks } } : {}),
      ...(inventoryFailure ? { inventoryFailure } : {}),
    }).finally(() => {
      beat = undefined;
    });
    return beat;
  };
  // A lasting heartbeat failure is logged when it starts, then every ten minutes with its count.
  let heartbeatFailures = 0,
    heartbeatLoggedAt = 0;
  const timer = setInterval(() => {
    heartbeat().then(
      () => {
        if (heartbeatFailures)
          options.log?.({ event: 'map.heartbeat_recovered', failures: heartbeatFailures });
        heartbeatFailures = 0;
      },
      () => {
        const at = Date.now();
        if (!heartbeatFailures++ || at - heartbeatLoggedAt >= 10 * 60 * 1000) {
          heartbeatLoggedAt = at;
          options.log?.({ event: 'map.heartbeat_failed', failures: heartbeatFailures });
        }
      },
    );
  }, 15000);
  try {
    await cleanMapPreparations(options);
    try {
      await cleanPresentationStages({
        ...options,
        assets: join(options.assets, presentationDirectory),
      });
    } catch {
      options.log?.({ event: 'presentation.recovery_failed', code: 'preparation_failed' });
    }
    const previousPresentation = Object.values(
      (await readPresentationStatus(options.jobs))?.categories || {},
    );

    blockedUntil = Math.max(
      blockedUntil,
      ...previousPresentation
        .filter((entry) => entry.code === 'steam_rate_limited')
        .map((entry) => entry.retryAt || 0),
    );
    await heartbeat();
    let refreshAt = 0,
      refreshFailures = 0,
      audioManifest,
      audioAttempts = 0,
      effectsManifest,
      effectsAttempts = 0,
      previewManifest,
      previewAttempts = 0,
      presentationManifest,
      presentationCheckedAt,
      presentationScanAt = 0,
      pendingPresentation = [],
      inventory,
      pool,
      poolAttempts = 0,
      poolRetryAt = 0,
      retireAt = 0;
    while (!options.signal?.aborted) {
      if (clock() >= retireAt) {
        retireAt = clock() + 3600;
        try {
          const retired = await retireSupersededMapJobs(options.jobs);
          if (retired) options.log?.({ event: 'map.jobs_retired', count: retired });
        } catch {
          options.log?.({ event: 'map.jobs_retire_failed' });
        }
        try {
          // Interrupted evictions finish first; then only the record cap can trigger relief.
          await resumeMapEvictions(workOptions);
          await relieveMapStorage(workOptions, { phase: 'records' });
          await pruneServedStamps(workOptions);
        } catch {
          options.log?.({ event: 'map.storage_relief_failed', phase: 'records' });
        }
      }
      busy = true;
      const removed = await processRemoval(workOptions);
      busy = false;
      if (removed) {
        await heartbeat();
        continue;
      }
      for (const retry of await consumePresentationRetries(options.jobs)) {
        nextPresentation.delete(retry.kind);
        if (!pendingPresentation.includes(retry.kind)) pendingPresentation.push(retry.kind);
      }
      if (clock() < blockedUntil) {
        await heartbeat();
        await pause(Math.min(15000, (blockedUntil - clock()) * 1000));
        continue;
      }
      if (!options.gameRoot && clock() >= refreshAt) {
        busy = true;
        try {
          inventory = await refreshInventory(workOptions);
          if (pool?.manifest !== inventory.manifest) poolAttempts = 0;
          inventoryFailure = undefined;
          refreshFailures = 0;
          refreshAt = clock() + 3600;
          if (audioAttempts < 3) audioManifest = inventory.manifest;
          if (effectsAttempts < 3) effectsManifest = inventory.manifest;
          if (previewAttempts < 3) previewManifest = inventory.manifest;
          presentationManifest = inventory.manifest;
          presentationCheckedAt = clock();
          pendingPresentation = [...presentationKinds];
          presentationScanAt = clock() + 60;
          options.log?.({
            event: 'map.inventory_ready',
            manifest: inventory.manifest,
            maps: inventory.maps.length,
          });
        } catch (error) {
          if (error?.code === 'STEAM_RATE_LIMIT') onSteamRateLimit();
          refreshFailures++;
          // Discovery backoff and the shared explicit-rate cooldown are separate.
          // Both respect Steam's advised fifteen-minute login-rate pause.
          refreshAt = clock() + Math.min(3600, 900 * 2 ** Math.min(refreshFailures - 1, 2));
          inventoryFailure = {
            ...officialInventoryFailure(error, 'storage', options.signal),
            at: clock(),
            retryAt: Math.max(refreshAt, blockedUntil),
          };
          options.log?.({ event: 'map.inventory_unavailable', ...inventoryFailure });
        }
        busy = false;
        await heartbeat();
      }
      if (options.signal?.aborted) break;
      if (clock() < blockedUntil) continue;
      const inventoryIsFresh = () =>
        presentationCheckedAt !== undefined &&
        clock() >= presentationCheckedAt &&
        clock() - presentationCheckedAt <= officialMapInventoryLimits.maxAgeSeconds;
      if (previewManifest && inventoryIsFresh()) {
        const selected = previewManifest;
        previewManifest = undefined;
        previewAttempts++;
        busy = true;
        try {
          const result = await preparePreview(
            { ...workOptions, previewMaps: inventory.maps.map((row) => row.map) },
            selected,
          );
          options.log?.({
            event: 'preview.ready',
            manifest: selected,
            prepared: result?.status === 'prepared' ? result.maps?.length : 0,
          });
          previewAttempts = 3;
        } catch (error) {
          if (error?.code === 'STEAM_RATE_LIMIT') onSteamRateLimit();
          if (error?.code === 'SOURCE_MAP_MISMATCH') previewAttempts = 3;
          options.log?.({ event: 'preview.failed', code: mapFailureCode(error, options.signal) });
        } finally {
          busy = false;
          await heartbeat();
        }
        // Recheck queued maps and the shared Steam cooldown before starting a large bank.
        continue;
      }
      busy = true;
      const worked = await processRequest(workOptions);
      busy = false;
      await heartbeat();
      if (
        inventoryIsFresh() &&
        presentationManifest &&
        !pendingPresentation.length &&
        clock() >= presentationScanAt
      ) {
        pendingPresentation = [...presentationKinds];
        presentationScanAt = clock() + 60;
      }
      const nextKind = () =>
        viewerAssetKinds.find((kind) => {
          if (kind === 'sound') return audioManifest;
          if (kind === 'effects') return effectsManifest;
          return pendingPresentation.includes(kind) && clock() >= (nextPresentation.get(kind) || 0);
        });
      if (
        !worked &&
        inventoryIsFresh() &&
        presentationManifest &&
        pendingPresentation.length &&
        !options.signal?.aborted
      ) {
        // One publication at a time. Ready banks do not delay or count as work.
        let published = false;
        while (pendingPresentation.length && !options.signal?.aborted && clock() >= blockedUntil) {
          const eligible = pendingPresentation.indexOf(nextKind());
          if (eligible < 0) break;
          const [kind] = pendingPresentation.splice(eligible, 1);
          busy = true;
          try {
            const retained = (await readPresentationStatus(options.jobs))?.categories[kind];
            const sourceManifest = retained?.manifest || presentationManifest;
            const outcome = await yieldingToMaps(workOptions, pendingMaps, (work) =>
              preparePresentation(work, sourceManifest, kind),
            );
            if (outcome.yielded) {
              // Back to the front: it resumes as soon as the waiting map is published.
              pendingPresentation.unshift(kind);
              options.log?.({ event: 'presentation.yielded', kind });
              published = true;
            } else {
              const result = outcome.value;
              if (result?.remaining || result?.status === 'backoff') pendingPresentation.push(kind);
              if (result?.status === 'backoff') nextPresentation.set(kind, result.retryAt);
              published = result?.status === 'prepared' || result?.status === 'checked';
            }
          } catch (error) {
            if (error?.code === 'STEAM_RATE_LIMIT') onSteamRateLimit();
            const retained = (await readPresentationStatus(options.jobs))?.categories[kind];
            if (retained?.code !== 'source_mismatch' && retained?.item) {
              pendingPresentation.push(kind);
            } else if (retained?.attempts !== 3 && retained?.code !== 'source_mismatch') {
              nextPresentation.set(kind, retained?.retryAt || clock() + 300);
              pendingPresentation.push(kind);
            }
            // Fixed labels only: the reason and native logs stay in the private cache.
            const step = safePresentationLabel(error?.presentationStep),
              detail = safePresentationLabel(error?.presentationDetail);
            options.log?.({
              event: 'presentation.failed',
              kind,
              code: mapFailureCode(error, options.signal),
              ...(step ? { step } : {}),
              ...(detail ? { detail } : {}),
              ...(step ? { diagnostics: `diagnostics/presentation-${kind}` } : {}),
            });
            // Recheck the queue after an acquisition attempt, successful or otherwise.
            published = true;
          } finally {
            busy = false;
            await heartbeat();
          }
          if (published) break;
        }
        if (published || clock() < blockedUntil) continue;
      }
      if (!worked && inventoryIsFresh() && nextKind() === 'sound' && !options.signal?.aborted) {
        const selected = audioManifest;
        audioManifest = undefined;
        audioAttempts++;
        banks.sound = 'preparing';
        busy = true;
        await heartbeat();
        try {
          if (
            (
              await yieldingToMaps(workOptions, pendingMaps, (work) =>
                prepareSounds(work, selected),
              )
            ).yielded
          ) {
            audioManifest = selected;
            audioAttempts--;
            delete banks.sound;
            options.log?.({ event: 'sound.yielded' });
            continue;
          }
          delete banks.sound;
          options.log?.({ event: 'sound.ready', manifest: selected });
          audioAttempts = 3;
        } catch (error) {
          banks.sound = 'failed';
          if (error?.code === 'STEAM_RATE_LIMIT') onSteamRateLimit();
          if (error?.code === 'SOURCE_MAP_MISMATCH') audioAttempts = 3;
          // Fixed labels only: the reason and native logs stay in the private cache.
          const step = safePresentationLabel(error?.soundStep),
            detail = safePresentationLabel(error?.soundDetail);
          options.log?.({
            event: 'sound.failed',
            code: mapFailureCode(error, options.signal),
            ...(step ? { step } : {}),
            ...(detail ? { detail } : {}),
            ...(step ? { diagnostics: 'diagnostics/sounds' } : {}),
          });
        } finally {
          busy = false;
          await heartbeat();
        }
        continue;
      }
      if (!worked && inventoryIsFresh() && nextKind() === 'effects' && !options.signal?.aborted) {
        const selected = effectsManifest;
        effectsManifest = undefined;
        effectsAttempts++;
        banks.effects = 'preparing';
        busy = true;
        await heartbeat();
        try {
          if (
            (
              await yieldingToMaps(workOptions, pendingMaps, (work) =>
                prepareEffects(work, selected),
              )
            ).yielded
          ) {
            effectsManifest = selected;
            effectsAttempts--;
            delete banks.effects;
            options.log?.({ event: 'effects.yielded' });
            continue;
          }
          delete banks.effects;
          options.log?.({ event: 'effects.ready', manifest: selected });
          effectsAttempts = 3;
        } catch (error) {
          banks.effects = 'failed';
          if (error?.code === 'STEAM_RATE_LIMIT') onSteamRateLimit();
          if (error?.code === 'SOURCE_MAP_MISMATCH') effectsAttempts = 3;
          options.log?.({ event: 'effects.failed', code: mapFailureCode(error, options.signal) });
        } finally {
          busy = false;
          await heartbeat();
        }
        continue;
      }
      if (
        !worked &&
        options.mapPool &&
        inventoryIsFresh() &&
        inventory &&
        // A bank item waiting out its retry backoff does not hold the pool back.
        !pendingPresentation.some((kind) => clock() >= (nextPresentation.get(kind) || 0)) &&
        !previewManifest &&
        !audioManifest &&
        !effectsManifest &&
        clock() >= blockedUntil &&
        !options.signal?.aborted
      ) {
        // Lowest priority: after every bank, and one map at a time so a viewer's map waits
        // for at most the one in progress. The administrator's switch also stops it.
        const policy = await readMapPolicy(options.jobs).catch(() => undefined);
        if (policy?.automatic !== false) {
          if (pool?.manifest !== inventory.manifest && poolAttempts < 3 && clock() >= poolRetryAt) {
            poolAttempts++;
            busy = true;
            try {
              const maps = await readPool(workOptions, inventory.manifest);
              pool = { manifest: inventory.manifest, maps };
              options.log?.({ event: 'map.pool_ready', manifest: inventory.manifest, maps });
            } catch (error) {
              if (error?.code === 'STEAM_RATE_LIMIT') onSteamRateLimit();
              poolRetryAt = clock() + 900;
              options.log?.({
                event: 'map.pool_failed',
                code: mapFailureCode(error, options.signal),
              });
            } finally {
              busy = false;
              await heartbeat();
            }
            continue;
          }
          if (pool?.manifest === inventory.manifest && !(await pendingMaps(options.jobs))) {
            let queued = false;
            for (const map of pool.maps) {
              const selection = latestOfficialSelection(inventory, map);
              if (!selection) continue;
              const id = latestMapRequestId(selection);
              if (
                (await readMapResult(options.jobs, id)) ||
                (await readMapRequest(options.jobs, id))
              )
                continue;
              if ((await enqueueLatestMapRequest(options.jobs, selection)) === 'queued') {
                options.log?.({ event: 'map.pool_requested', map });
                queued = true;
              }
              break;
            }
            if (queued) continue;
          }
        }
      }
      if (!worked) await pause(2000);
    }
  } finally {
    clearInterval(timer);
    try {
      await beat?.catch(() => undefined);
      await writeMapWorkerStatus(options.jobs, {
        schemaVersion: 1,
        status: 'idle',
        updatedAt: 0,
        ...(Object.keys(banks).length ? { banks: { ...banks } } : {}),
        ...(inventoryFailure ? { inventoryFailure } : {}),
      });
    } finally {
      await release();
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const controller = new AbortController();
  process.once('SIGTERM', () => controller.abort());
  process.once('SIGINT', () => controller.abort());
  runMapWorker({
    ...mapWorkerOptions(),
    signal: controller.signal,
    log: (event) => console.log(JSON.stringify(event)),
  }).catch(() => {
    console.error('Official map worker stopped. Check catalog, mounts and resource limits.');
    process.exitCode = 1;
  });
}
