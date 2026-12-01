import { constants } from 'node:fs';
import {
  open,
  opendir,
  lstat,
  mkdtemp,
  readFile,
  rename,
  rm,
  writeFile,
  chmod,
} from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import {
  canonicalMapApproval,
  latestMapPackId,
  latestMapPackMarkerSchema,
  readMapCatalog,
  resolveMap,
} from '../../backend/dist/map-catalog.js';
import {
  mapJobLimits,
  mapJobTemporaryName,
  readMapRequest,
  readMapResult,
  readOfficialMapInventory,
  latestMapResultMatches,
  writeMapJobResult,
  writeMapWorkerStatus,
  finishLinkedMapRequest,
} from '../../backend/dist/map-jobs.js';
import { relieveMapStorage } from './map-eviction.mjs';
import {
  withDirectory,
  regularFile,
  bytesFrom,
  fileVersion,
} from '../../backend/dist/map-asset-files.js';
import { localDirectory } from './toolchain-security.mjs';
import { checkFreeReserve, exists, readableDirectory, regular } from './asset-storage.mjs';
import { installSteamAssets } from './install-steam-assets.mjs';
import { deadlineSignal, runAssetProcess } from './asset-process.mjs';
import { installLocalWorld, validatePreparedMap } from './native-world-pack.mjs';
import { prepareToolchain } from './prepare-toolchain.mjs';
import { markSteamRateLimit } from './official-map-inventory.mjs';
import { mapPreparerRevision } from '../../backend/dist/asset-preparer.js';
import { managedMapPaths, retireInvalidMapPack } from './remove-map-pack.mjs';
import { mapWorkerLimits, defaultNetworkDeny } from './map-worker-options.mjs';
import { sourceCache, checkStorageBudgets } from './map-worker-storage.mjs';

const now = () => Math.floor(Date.now() / 1000);

async function requests(jobs) {
  return (
    (await withDirectory(jobs, ['requests'], async (directory) => {
      const folder = await opendir(`/proc/self/fd/${directory.fd}`),
        current = [];
      let scanned = 0;
      for await (const entry of folder) {
        if (++scanned > mapJobLimits.scanned) throw Error('Map queue scan limit reached.');
        if (entry.isFile() && mapJobTemporaryName.test(entry.name)) {
          await finishLinkedMapRequest(directory, entry.name);
          continue;
        }
        if (!entry.isFile() || !/^[a-f0-9]{64}\.json$/.test(entry.name))
          throw Error('Unexpected map queue entry.');
        const request = await readMapRequest(jobs, entry.name.slice(0, -5));
        if (!request) continue;
        if (current.length >= mapJobLimits.retained) throw Error('Map queue limit reached.');
        current.push(request);
      }
      return current.sort((a, b) => a.packId.localeCompare(b.packId));
    })) || []
  );
}
/** A queued map without a finished result: a viewer is waiting for it. */
export async function pendingMapWork(jobs) {
  for (const request of await requests(jobs)) {
    const result = await readMapResult(jobs, request.packId);
    if (!result || result.status === 'processing') return true;
  }
  return false;
}

async function approved(options, request) {
  if (request.kind === 'latest-official') {
    // The request was admitted against fresh worker-observed membership. A
    // later inventory refresh must not rewrite its immutable source selection.
    const inventory = await readOfficialMapInventory(options.jobs, now(), { allowStale: true });
    return Boolean(inventory?.maps.some((entry) => entry.map === request.selection.map));
  }
  const catalog = await readMapCatalog(options.catalog);
  const resolution = resolveMap(request.approval.identity, catalog);
  return (
    resolution.status === 'approved' &&
    resolution.packId === request.packId &&
    canonicalMapApproval(resolution.approval) === canonicalMapApproval(request.approval)
  );
}

async function reserveAttempt(jobs, request) {
  const generation = request.generation;
  const reserved = await withDirectory(jobs, ['locks'], async (directory) => {
    const name = `${request.packId}.attempts.json`;
    let count = 0;
    try {
      const file = await regularFile(directory, name, 2, 2048);
      if (!file) throw Error('Invalid map attempt ledger.');
      try {
        const before = await fileVersion(file);
        const data = JSON.parse(
          (await bytesFrom(file, (await file.stat()).size, 2048)).toString('utf8'),
        );
        if (
          before !== (await fileVersion(file)) ||
          data.schemaVersion !== 1 ||
          data.packId !== request.packId ||
          !/^[a-f0-9]{32}$/.test(data.generation) ||
          !Number.isInteger(data.attempts) ||
          data.attempts < 1 ||
          data.attempts > mapWorkerLimits.attempts
        )
          throw Error('Invalid map attempt ledger.');
        if (data.generation === generation) count = data.attempts;
      } finally {
        await file.close();
      }
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    if (count >= mapWorkerLimits.attempts) return false;
    const temporary = `.${request.packId}-${randomBytes(12).toString('hex')}.tmp`;
    const path = `/proc/self/fd/${directory.fd}/${temporary}`;
    let file;
    try {
      file = await open(
        path,
        constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | constants.O_NOFOLLOW,
        0o600,
      );
      await file.writeFile(
        JSON.stringify({
          schemaVersion: 1,
          packId: request.packId,
          generation,
          attempts: count + 1,
        }),
      );
      await file.sync();
      await file.close();
      file = undefined;
      await rename(path, `/proc/self/fd/${directory.fd}/${name}`);
      await directory.sync();
      return true;
    } finally {
      await file?.close();
      await rm(path, { force: true });
    }
  });
  return reserved === true;
}

const preparationMarker = (packId, requestId) =>
  JSON.stringify({
    schemaVersion: mapPreparerRevision,
    packId,
    kind: 'cswatch-official-map-preparation',
    ...(requestId ? { requestId } : {}),
  });

/** Call only while holding the worker flock, after confined converters have
 * exited. Exact markers distinguish our interrupted scratch from operator data. */
export async function cleanMapPreparations(options) {
  const packs = join(options.assets, 'packs');
  if (!(await exists(packs))) return;
  await localDirectory(packs);
  const directory = await opendir(packs);
  let inspected = 0;
  for await (const entry of directory) {
    if (++inspected > 1024) throw Error('Prepared map directory count limit reached.');
    const match = /^\.preparing-([a-f0-9]{64})-[A-Za-z0-9]{6}$/.exec(entry.name);
    if (!match || !entry.isDirectory()) continue;
    const path = join(packs, entry.name),
      marker = join(path, '.preparation.json');
    try {
      await localDirectory(path);
      await regular(marker, 256);
      const text = await readFile(marker, 'utf8');
      if (text !== preparationMarker(match[1])) {
        const data = JSON.parse(text);
        if (
          !/^[a-f0-9]{64}$/.test(data.packId || '') ||
          !/^[a-f0-9]{64}$/.test(data.requestId || '') ||
          ![data.packId, data.requestId].includes(match[1]) ||
          text !== preparationMarker(data.packId, data.requestId)
        )
          continue;
      }
    } catch {
      continue;
    }
    await rm(path, { recursive: true, force: true });
  }
}

/** Evict older snapshots only when this map's preparation or publication would otherwise breach
 * the published-pack cap or the free-space reserve. Relief never fails the job by itself. */
async function relieveStorage(options, phase, map, requestId) {
  try {
    await relieveMapStorage(options, { phase, map, exclude: [requestId] });
  } catch {
    options.log?.({ event: 'map.storage_relief_failed', phase });
  }
}

export function mapFailureCode(error, signal) {
  if (signal?.aborted) return 'worker_interrupted';
  if (error?.code === 'STEAM_RATE_LIMIT') return 'preparation_failed';
  if (error?.code === 'SOURCE_MAP_MISMATCH') return 'source_mismatch';
  if (error?.code === 'ASSET_ATTEMPTS_EXHAUSTED') return 'worker_interrupted';
  if (error?.code === 'STEAM_SOURCE_UNAVAILABLE') return 'source_unavailable';
  if (error?.code === 'APPROVAL_REMOVED') return 'approval_removed';
  if (
    error?.code === 'ASSET_STORAGE_LIMIT' ||
    /free disk space|storage limit|disk quota|ENOSPC/i.test(error?.message || '')
  )
    return 'storage_limit';
  if (/manifest request code|selected map.*absent|Steam.*unavailable/i.test(error?.message || ''))
    return 'source_unavailable';
  return 'preparation_failed';
}

async function validatePack(root, request, validate, proof) {
  const marker = join(root, 'pack.json');
  await regular(marker, 16384);
  const data = JSON.parse(await readFile(marker, 'utf8'));
  if (request.kind === 'latest-official') {
    const marker = latestMapPackMarkerSchema.parse(data);
    if (
      !proof ||
      !latestMapResultMatches(request, proof) ||
      marker.requestId !== request.packId ||
      marker.packId !== proof.assetPackId ||
      JSON.stringify(marker.selection) !== JSON.stringify(request.selection) ||
      marker.source.mapSha256 !== proof.source.mapSha256 ||
      marker.source.manifest !== proof.source.manifest
    )
      throw Error('Prepared latest pack source differs.');
    return validate(
      join(root, 'maps'),
      request.selection.map,
      `steam-2347770-${request.selection.manifest}`,
    );
  }
  if (
    data.schemaVersion !== mapPreparerRevision ||
    data.packId !== request.packId ||
    data.approval !== canonicalMapApproval(request.approval)
  )
    throw Error('Prepared pack approval differs.');
  const version =
    request.approval.assetVersion || `steam-2347770-${request.approval.source.manifest}`;
  return validate(join(root, 'maps'), request.approval.identity.map, version);
}

async function packStamp(root, paths) {
  const stamps = [];
  for (const path of paths) {
    const stat = await lstat(join(root, path), { bigint: true }).catch((error) => {
      if (error.code !== 'ENOENT') throw error;
    });
    if (stat?.isSymbolicLink()) throw Error('Unexpected prepared map symlink.');
    stamps.push(stat ? `${stat.dev}:${stat.ino}:${stat.size}:${stat.ctimeNs}:${stat.mtimeNs}` : '');
  }
  return stamps.join('|');
}
async function checkPublishedMap(root, request, validate, proof, cached) {
  const name =
    request.kind === 'latest-official' ? request.selection.map : request.approval.identity.map;
  const { nativeIndex } = await import('../../backend/dist/native-map-files.js');
  const world = await nativeIndex({ root, parts: ['maps'] }, name);
  const allowed = managedMapPaths(name, world?.files);
  const paths = ['', ...allowed.directories, ...allowed.files];
  const stamp = await packStamp(root, paths);
  const prior = cached?.get(root);
  if (
    prior?.generation === request.generation &&
    prior.stamp === stamp &&
    prior.recheckAt > performance.now()
  )
    return;
  await localDirectory(root);
  await validatePack(root, request, validate, proof);
  if (stamp !== (await packStamp(root, paths)))
    throw Error('Prepared map files changed during validation.');
  if (cached) {
    cached.set(root, {
      stamp,
      generation: request.generation,
      recheckAt: performance.now() + mapWorkerLimits.packRecheckMs,
    });
    if (cached.size > mapJobLimits.retained) cached.delete(cached.keys().next().value);
  }
}
/** Caller holds the single-worker lock. Test adapters replace conversion, never
 * request validation, current catalog approval or publication ownership. */
export async function processOneMapRequest(options, adapters = {}) {
  const validate = adapters.validate || validatePreparedMap;
  const cached = options.validatedPacks;
  for (const request of await requests(options.jobs)) {
    const { packId } = request;
    const previous = await readMapResult(options.jobs, packId);
    if (previous?.status === 'failed') continue;
    let staging,
      repairing = previous?.repairing === true;
    let proof =
      request.kind === 'latest-official' && previous && latestMapResultMatches(request, previous)
        ? {
            assetPackId: previous.assetPackId,
            source: previous.source,
            sourceCheckedAt: previous.sourceCheckedAt,
          }
        : undefined;
    const latest = request.kind === 'latest-official';
    const packs = join(options.assets, 'packs');
    let assetPackId = proof?.assetPackId || packId;
    let target = join(packs, assetPackId);
    if (previous?.status === 'ready') {
      try {
        if (latest && !proof) throw Error('Ready snapshot lacks source proof.');
        await checkPublishedMap(target, request, validate, previous, cached);
        continue;
      } catch {
        repairing = true;
        cached?.delete(target);
      }
    }
    const retire = () =>
      retireInvalidMapPack(
        options,
        request,
        assetPackId,
        signal,
        preparationMarker(assetPackId, latest ? packId : undefined),
      );
    const signal = deadlineSignal(options.signal, mapWorkerLimits.deadlineMs);
    let phase;
    const result = (status, code) =>
      writeMapJobResult(options.jobs, {
        schemaVersion: mapPreparerRevision,
        packId,
        status,
        updatedAt: now(),
        ...proof,
        ...(phase && status === 'processing' ? { phase } : {}),
        ...(repairing && status === 'processing' ? { repairing: true } : {}),
        ...(code ? { code } : {}),
      });
    try {
      if (!(await approved(options, request)))
        throw Object.assign(Error('Approval removed.'), { code: 'APPROVAL_REMOVED' });
      signal.throwIfAborted();
      await result('processing');
      await writeMapWorkerStatus(options.jobs, {
        schemaVersion: 1,
        status: 'processing',
        updatedAt: now(),
      });
      await readableDirectory(packs);
      await localDirectory(packs);
      let recoverable = false;
      if (!latest || proof) {
        if (await exists(target)) {
          try {
            await checkPublishedMap(target, request, validate, { packId, ...proof }, cached);
            recoverable = true;
          } catch {
            repairing = true;
            await result('processing');
          }
        }
        if (!recoverable && repairing) await retire();
      }
      if (!recoverable) {
        if (!(await reserveAttempt(options.jobs, request)))
          throw Object.assign(Error('Map preparation restart budget exhausted.'), {
            code: 'ASSET_ATTEMPTS_EXHAUSTED',
          });
        const map = latest ? request.selection.map : request.approval.identity.map,
          manifest = latest ? request.selection.manifest : request.approval.source.manifest;
        const cache = await sourceCache(options, manifest);
        await relieveStorage(options, 'prepare', map, request.packId);
        await checkStorageBudgets(options);
        staging = await mkdtemp(join(packs, `.preparing-${packId}-`));
        await writeFile(join(staging, '.preparation.json'), preparationMarker(packId), {
          flag: 'wx',
          mode: 0o600,
        });
        const prepare =
          adapters.prepare || (options.gameRoot ? installLocalWorld : installSteamAssets);
        let tools;
        await prepare(
          {
            gameRoot: options.gameRoot,
            networkDeny: options.networkDeny,
            maps: [map],
            manifest,
            onPhase: async (next) => {
              phase = next;
              await result('processing');
              options.log?.({ event: 'map.phase', packId, map, phase });
            },
            ...(latest
              ? {
                  expectedMapFiles: {
                    [map]: { sha1: request.selection.sha1, bytes: request.selection.bytes },
                  },
                  ...(request.selection.addon
                    ? { expectedAddonFiles: { [map]: request.selection.addon } }
                    : {}),
                  onSourceVerified: async (source) => {
                    if (
                      source.map !== map ||
                      source.manifest !== manifest ||
                      source.sha1 !== request.selection.sha1 ||
                      source.bytes !== request.selection.bytes ||
                      source.addon?.sha1 !== request.selection.addon?.sha1 ||
                      source.addon?.manifest !== request.selection.addon?.manifest ||
                      !/^[a-f0-9]{64}$/.test(source.mapSha256 || '')
                    )
                      throw Object.assign(Error('Official source changed.'), {
                        code: 'SOURCE_MAP_MISMATCH',
                      });
                    const verified = {
                      appId: 730,
                      depotId: 2347770,
                      manifest,
                      mapSha256: source.mapSha256,
                      ...(source.addon
                        ? {
                            addon: {
                              depotId: 2347773,
                              manifest: source.addon.manifest,
                              sha1: source.addon.sha1,
                            },
                          }
                        : {}),
                    };
                    assetPackId = latestMapPackId(map, verified);
                    target = join(packs, assetPackId);
                    proof = { assetPackId, source: verified, sourceCheckedAt: now() };
                    // Persist before conversion/publication so a crash after rename
                    // can recover exactly this content without another download.
                    await result('processing');
                  },
                }
              : {
                  assetVersion: request.approval.assetVersion,
                  expectedMapHashes: { [map]: request.approval.source.mapSha256 },
                }),
            output: join(staging, 'maps'),
            cache,
            signal,
          },
          {
            prepareToolchain: async ({ signal, onProgress }) => {
              tools = await (adapters.prepareToolchain || prepareToolchain)({
                cache: join(options.cache, 'tools'),
                signal,
                onProgress,
              });
              return tools;
            },
            run: async (command, args, context) => {
              if (!(await approved(options, request)))
                throw Object.assign(Error('Approval removed.'), { code: 'APPROVAL_REMOVED' });
              await checkStorageBudgets(options);
              let executable = command,
                arguments_ = args;
              if (command === tools?.s2v || command === process.execPath) {
                executable = options.networkDeny || defaultNetworkDeny;
                await regular(executable, 1024 * 1024);
                if (
                  !Array.isArray(context.conversionWriteRoots) ||
                  !context.conversionWriteRoots.length ||
                  context.conversionWriteRoots.length > 3
                )
                  throw Error('Conversion stage has no confined writable roots.');
                arguments_ = [
                  ...context.conversionWriteRoots.flatMap((root) => ['--write-root', root]),
                  '--',
                  command,
                  ...args,
                ];
              } else if (command !== tools?.downloader)
                throw Error('Unrecognized asset preparation command.');
              try {
                const outcome = await runAssetProcess(executable, arguments_, {
                  ...context,
                  storageGuard: async () => {
                    await context.storageGuard?.();
                    await checkFreeReserve(options.cache, options.assets);
                  },
                });
                if (command === tools?.downloader && outcome.code === 4)
                  throw Object.assign(Error('Steam login rate limit.'), {
                    code: 'STEAM_RATE_LIMIT',
                    exitCode: 4,
                  });
                return outcome;
              } catch (error) {
                if (command === tools?.downloader && markSteamRateLimit(error)) throw error;
                if (command === tools?.downloader && context.log) {
                  try {
                    await regular(context.log, 4 * 1024 ** 2);
                    const log = await readFile(context.log, 'utf8');
                    if (
                      /manifest request code|failed to (?:get|download).*manifest|manifest.*(?:unavailable|not available|access denied)/i.test(
                        log,
                      )
                    )
                      error.code = 'STEAM_SOURCE_UNAVAILABLE';
                  } catch {
                    /* Public results never include private native diagnostics. */
                  }
                }
                throw error;
              }
            },
          },
        );
        signal.throwIfAborted();
        if (latest && !proof) throw Error('Official source proof was not produced.');
        const version = (!latest && request.approval.assetVersion) || `steam-2347770-${manifest}`;
        await validate(join(staging, 'maps'), map, version, manifest);
        if (latest) {
          // The native converter has exited. Publication requires the content
          // ID in the private stage name, rather than the queue selection ID.
          const destination = await mkdtemp(join(packs, `.preparing-${assetPackId}-`));
          await rm(destination, { recursive: true });
          // Both pre/post-rename names recognize this exact marker after a crash.
          await writeFile(
            join(staging, '.preparation.json'),
            preparationMarker(assetPackId, packId),
          );
          await rename(staging, destination);
          staging = destination;
        }
        await writeFile(
          join(staging, 'pack.json'),
          JSON.stringify(
            latest
              ? latestMapPackMarkerSchema.parse({
                  schemaVersion: mapPreparerRevision,
                  kind: 'latest-official',
                  packId: assetPackId,
                  requestId: packId,
                  selection: request.selection,
                  source: proof.source,
                  preparedAt: now(),
                })
              : {
                  schemaVersion: mapPreparerRevision,
                  packId,
                  approval: canonicalMapApproval(request.approval),
                  preparedAt: now(),
                },
          ) + '\n',
          { flag: 'wx', mode: 0o644 },
        );
        await chmod(staging, 0o755);
        await validatePack(staging, request, validate, { packId, ...proof });
        if (!(await approved(options, request)))
          throw Object.assign(Error('Approval removed.'), { code: 'APPROVAL_REMOVED' });
        await relieveStorage(options, 'publish', map, request.packId);
        await checkStorageBudgets(options);
        let alreadyPublished = false;
        if (await exists(target)) {
          try {
            await checkPublishedMap(target, request, validate, { packId, ...proof }, cached);
            alreadyPublished = true;
          } catch {
            repairing = true;
            await result('processing');
            await retire();
          }
        }
        if (alreadyPublished) {
          await rm(staging, { recursive: true });
          staging = undefined;
        } else {
          const publication = spawnSync(
            options.networkDeny || defaultNetworkDeny,
            ['--publish', staging, target],
            { stdio: 'ignore', timeout: 10000 },
          );
          if (publication.error || publication.status !== 0)
            throw Error('Exclusive prepared map publication failed.');
          staging = undefined;
        }
      }
      if (!(await approved(options, request)))
        throw Object.assign(Error('Approval removed.'), { code: 'APPROVAL_REMOVED' });
      signal.throwIfAborted();
      await result('ready');
      options.log?.({ event: 'map.ready', packId });
    } catch (error) {
      if (error?.code === 'STEAM_RATE_LIMIT') options.onSteamRateLimit?.();
      const code = mapFailureCode(error, signal);
      await result(
        repairing && options.signal?.aborted ? 'processing' : 'failed',
        repairing && options.signal?.aborted ? undefined : code,
      );
      options.log?.({ event: 'map.failed', packId, code });
    } finally {
      if (staging) await rm(staging, { recursive: true, force: true });
      await writeMapWorkerStatus(options.jobs, {
        schemaVersion: 1,
        status: 'idle',
        updatedAt: now(),
      });
    }
    return true;
  }
  return false;
}
