import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { steamAssetLimits } from './steam-assets-plan.mjs';

export const mapWorkerLimits = Object.freeze({
  deadlineMs: 45 * 60 * 1000,
  cacheBytes: steamAssetLimits.cacheBytes,
  assetBytes: 32 * 1024 ** 3,
  keepSources: 2,
  // Each map installation keeps its stage logs; the newest runs per source cache stay for review.
  keepInstallRuns: 8,
  attempts: 3,
  steamCooldownSeconds: 15 * 60,
  packRecheckMs: 60 * 60 * 1000,
  yieldCheckMs: 3000,
});
export const defaultNetworkDeny = fileURLToPath(
  new URL('./bin/asset-network-deny', import.meta.url),
);

export function mapWorkerOptions(env = process.env) {
  const options = {
    gameRoot: env.MAP_GAME_ROOT ? resolve(env.MAP_GAME_ROOT) : undefined,
    jobs: resolve(env.MAP_JOBS_DIR || '/map-jobs'),
    assets: resolve(env.MAP_ASSETS_DIR || '/map-assets'),
    catalog: resolve(env.MAP_CATALOG_FILE || '/map-catalog/catalog.json'),
    cache: resolve(env.MAP_CACHE_DIR || '/map-cache'),
    networkDeny: resolve(env.CSWATCH_ASSET_NETWORK_DENY || defaultNetworkDeny),
    // The game's active-duty maps are prepared in the background unless turned off here.
    mapPool: !/^(?:0|false|no|off)$/i.test(env.OFFICIAL_MAP_POOL ?? ''),
  };
  const roots = [options.jobs, options.assets, options.cache];
  if (
    roots.includes('/') ||
    roots.some((root) => options.catalog === root || options.catalog.startsWith(root + '/'))
  )
    throw Error('Map storage roots and the readonly approval catalog must remain separate.');
  if (
    roots.some((root, index) =>
      roots.some(
        (other, otherIndex) =>
          index !== otherIndex && (root === other || root.startsWith(other + '/')),
      ),
    )
  )
    throw Error('Map jobs, assets and disposable cache require separate directories.');
  return options;
}
