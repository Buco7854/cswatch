import { join } from 'node:path';
import { readOfficialMapPool } from './official-map-pool.mjs';
import { checkFreeReserve } from './asset-storage.mjs';
import { deadlineSignal, runAssetProcess } from './asset-process.mjs';
import { selectedSteamManifest } from './steam-assets-plan.mjs';
import { refreshOfficialMapInventory } from './official-map-inventory.mjs';
import { previewMaps } from './prepare-map-preview.mjs';
import { installMapPreview, previewLimits } from './install-map-preview.mjs';
import { installGameplaySounds, gameplaySoundDeadlineMs } from './install-gameplay-sounds.mjs';
import { installEffectTextures, effectTextureDeadlineMs } from './install-effect-textures.mjs';
import { installPresentationAssets } from './install-presentation-assets.mjs';
import { defaultNetworkDeny } from './map-worker-options.mjs';
import { sourceCache, checkStorageBudgets } from './map-worker-storage.mjs';

function guardedAssetRunner(options) {
  return async (command, args, context) => {
    await checkStorageBudgets(options);
    return runAssetProcess(command, args, {
      ...context,
      storageGuard: async () => {
        await context.storageGuard?.();
        await checkFreeReserve(options.cache, options.assets);
      },
    });
  };
}

/** Production acquisition admission stays inside the real remote stage. Pure
 * scheduling adapters replace that entire stage, never any converter boundary. */
export async function refreshWorkerInventory(options) {
  await checkStorageBudgets(options);
  return refreshOfficialMapInventory(options);
}

/** The active-duty map names, read from the inventory manifest's own game data. */
export async function readWorkerMapPool(options, manifest) {
  await checkStorageBudgets(options);
  const cache = await sourceCache(options, manifest);
  return readOfficialMapPool({
    cache,
    assets: options.assets,
    toolchainCache: join(options.cache, 'tools'),
    manifest,
    signal: options.signal,
  });
}

/** Fixed native agents/icons/models share official metadata and cooldown, never recordings. */
export async function prepareIdlePresentation(options, manifest, kind, adapters = {}) {
  selectedSteamManifest(manifest);
  const cache = join(options.cache, 'sources', `steam-${manifest}`);
  return (adapters.install || installPresentationAssets)(
    {
      ...options,
      cache,
      toolchainCache: join(options.cache, 'tools'),
      cacheRoot: options.cache,
      prepareSource: async (selectedManifest, selectedCache) => {
        await checkStorageBudgets(options);
        if ((await sourceCache(options, selectedManifest)) !== selectedCache)
          throw Error('Native presentation source changed.');
      },
      networkDeny: options.networkDeny || defaultNetworkDeny,
      beforePublish: () => checkStorageBudgets(options),
    },
    manifest,
    kind,
    {
      ...adapters.installAdapters,
      run: guardedAssetRunner(options),
    },
  );
}

/** Decorative official artwork shares only source storage and supervisor limits, never demos. */
export function mapPreviewInstallOptions(options, manifest, signal) {
  selectedSteamManifest(manifest);
  return {
    cache: join(options.cache, 'sources', `steam-${manifest}`),
    output: options.assets,
    toolchainCache: join(options.cache, 'tools'),
    ...(options.previewMaps && {
      maps: previewMaps.filter((map) => options.previewMaps.includes(map)),
    }),
    manifest,
    networkDeny: options.networkDeny || defaultNetworkDeny,
    signal,
    beforePublish: () => checkStorageBudgets(options),
  };
}
export async function prepareIdleMapPreview(options, manifest, adapters = {}) {
  selectedSteamManifest(manifest);
  const signal = deadlineSignal(options.signal, previewLimits.deadlineMs);
  await checkStorageBudgets(options);
  const cache = await sourceCache(options, manifest);
  const installation = mapPreviewInstallOptions(options, manifest, signal);
  if (installation.cache !== cache) throw Error('Official preview source changed.');
  return (adapters.install || installMapPreview)(installation, {
    run: guardedAssetRunner(options),
  });
}

async function prepareIdleBank(options, manifest, timeoutMs, install, bankOptions) {
  selectedSteamManifest(manifest);
  const signal = deadlineSignal(options.signal, timeoutMs);
  await checkStorageBudgets(options);
  const cache = await sourceCache(options, manifest);
  return install(
    {
      ...bankOptions,
      cache,
      output: options.assets,
      toolchainCache: join(options.cache, 'tools'),
      manifest,
      networkDeny: options.networkDeny || defaultNetworkDeny,
      signal,
      beforePublish: () => checkStorageBudgets(options),
    },
    { run: guardedAssetRunner(options) },
  );
}

export function prepareIdleEffectTextures(options, manifest, adapters = {}) {
  return prepareIdleBank(
    options,
    manifest,
    effectTextureDeadlineMs,
    adapters.install || installEffectTextures,
  );
}

export function prepareIdleGameplaySounds(options, manifest, adapters = {}) {
  return prepareIdleBank(
    options,
    manifest,
    gameplaySoundDeadlineMs,
    adapters.install || installGameplaySounds,
    {
      managed: true,
      cacheRoot: options.cache,
    },
  );
}
