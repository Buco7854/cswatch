import { presentationDirectory } from './asset-preparer.js';
import { withDirectory } from './map-asset-files.js';
import { workerAvailable, readMapWorkerStatus } from './map-jobs.js';
import { hasPublishedSounds } from './gameplay-sound-assets.js';
import { managedEffectDirectory } from './effect-assets.js';
import {
  viewerAssetKinds,
  presentationParts,
  readPresentationStatus,
} from './presentation-assets.js';
import type { Config } from './config.js';
import type {
  ViewerAssetKind,
  ViewerAssetReadiness,
  ViewerAssetState,
} from '../../shared/presentation-assets.js';

export async function viewerAssetReadiness(
  c: Config,
  snapshot?: {
    detail: Awaited<ReturnType<typeof readPresentationStatus>>;
    worker: Awaited<ReturnType<typeof readMapWorkerStatus>>;
  },
): Promise<ViewerAssetReadiness> {
  const [detail, heartbeat] = snapshot
    ? [snapshot.detail, snapshot.worker]
    : await Promise.all([readPresentationStatus(c.mapJobsDir), readMapWorkerStatus(c.mapJobsDir)]);
  const running = workerAvailable(heartbeat) && heartbeat?.sharedPreparation !== false;
  const absent = running ? 'waiting' : 'missing';
  const published = (parts: string[]) => withDirectory(c.mapAssetsDir, parts, async () => true);
  async function state(kind: ViewerAssetKind): Promise<ViewerAssetState> {
    // These banks publish complete directories atomically and have no worker category record.
    const bankState = (kind: 'sound' | 'effects') =>
      running ? (heartbeat?.banks?.[kind] ?? absent) : absent;
    if (kind === 'sound')
      return (await hasPublishedSounds(c.mapAssetsDir)) ? 'ready' : bankState(kind);
    if (kind === 'effects')
      return (await published([managedEffectDirectory, 'effects'])) ? 'ready' : bankState(kind);
    const value = detail?.categories[kind]?.status;
    if (value === 'preserved') return 'ready';
    if (value === 'preparing' && !running) return 'missing';
    if (value) return value;
    const parts =
      kind === 'viewmodels'
        ? [presentationDirectory, kind]
        : await presentationParts(c.mapAssetsDir, kind);
    return (await published(parts)) ? 'ready' : absent;
  }
  return Object.fromEntries(
    await Promise.all(viewerAssetKinds.map(async (kind) => [kind, await state(kind)])),
  ) as ViewerAssetReadiness;
}
