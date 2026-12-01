import { nativeIndex, nativePayload, nativePayloadName } from './native-map-files.js';
import { requireMutationRequest } from './request-security.js';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { MapAssets } from '../../shared/map-assets.js';
import type {
  DemoMapAssets,
  MapResolution,
  MapReadinessReason,
} from '../../shared/map-acquisition.js';
import type { Config } from './config.js';
import type { Store } from './db.js';
import { accessDemo } from './ingestion.js';
import { HttpError, rateLimit, requireSession, sessionUser } from './security.js';
import { currentGuest } from './guest.js';
import {
  readMapCatalog,
  resolveMap,
  mapPackId,
  latestOfficialSelection,
  latestMapRequestId,
  latestMapPackMarkerSchema,
} from './map-catalog.js';
import { readMapPreparationState } from './map-readiness.js';
import { unsettledMapRemoval } from './map-removals.js';
import { recordMapServed } from './map-eviction.js';
import { mapIdentitySchema, officialMapName } from './map-identity.js';
import { withDirectory, regularFile, bytesFrom, fileVersion } from './map-asset-files.js';
import {
  enqueueMapRequest,
  retryMapRequest,
  canRetryMapResult,
  packIdSchema,
  readMapRequest,
  readMapResult,
  readOfficialMapInventory,
  latestMapResultMatches,
  enqueueLatestMapRequest,
  retryLatestMapRequest,
} from './map-jobs.js';
import type { mapAssetRoutes } from './map-assets.js';
import type { MapAssetLocation } from './map-asset-location.js';
const emptyAssets: MapAssets = { model: null, overview: null };
const packLocation = (c: Config, packId: string): MapAssetLocation => ({
  root: c.mapAssetsDir,
  parts: ['packs', packId, 'maps'],
  key: packId,
  apiPrefix: `/api/map-packs/${packId}/maps`,
  modelPrefix: `/api/map-packs/${packId}/models`,
});
type Repository = Awaited<ReturnType<typeof mapAssetRoutes>>;

export function demoMapIdentity(demo: Record<string, any>) {
  try {
    const raw = JSON.parse(demo.metadata || '{}').mapIdentity;
    if (raw === undefined) return { invalid: false };
    const identity = mapIdentitySchema.parse(raw);
    if (identity.map !== demo.map || identity.conflicted) return { invalid: true };
    return { identity, invalid: false };
  } catch {
    return { invalid: true };
  }
}
type PreparationState = Awaited<ReturnType<typeof readMapPreparationState>>;
/** Source selection from the recorded identity alone; shared by the viewer routes and
 * the web's automatic preparation, which must choose exactly the same source. */
export async function recordedMapResolution(
  c: Config,
  demo: Record<string, any>,
  state: PreparationState,
): Promise<MapResolution> {
  const recorded = demoMapIdentity(demo);
  if (recorded.invalid) return { status: 'unknown' };
  const identity = recorded.identity;
  const exact = resolveMap(identity, state.catalog);
  if (identity?.addonPresence === 'present') return exact;
  if (exact.status === 'approved') {
    const result = await readMapResult(c.mapJobsDir, exact.packId);
    if (result?.status !== 'failed' || result.code !== 'source_unavailable') return exact;
  }
  if (!officialMapName.safeParse(demo.map).success) return exact;
  const fresh = state.inventoryFresh;
  const inventory = state.inventory;
  const selection = inventory && latestOfficialSelection(inventory, demo.map);
  // A recording that names its map's own addon matches only an official community addon map.
  if (identity?.addonPresence === 'own' && !selection?.addon) return exact;
  if (selection && !fresh) {
    const requestId = latestMapRequestId(selection),
      queued = await readMapRequest(c.mapJobsDir, requestId),
      result = await readMapResult(c.mapJobsDir, requestId);
    if (
      !queued ||
      !result ||
      !['ready', 'processing'].includes(result.status) ||
      !latestMapResultMatches(queued, result)
    )
      return exact;
  }
  return selection
    ? { status: 'latest', selection, inventoryUpdatedAt: inventory!.updatedAt, source: null }
    : exact;
}

/** While the parser runs only the header's map name is known. An official name with no
 * operator approval for it selects the disclosed latest snapshot; an approved name waits
 * for the recorded identity, which picks between its approvals. */
export function headerMapResolution(
  map: string,
  state: PreparationState,
): MapResolution | undefined {
  if (!officialMapName.safeParse(map).success || !state.inventory || !state.inventoryFresh) return;
  if (state.catalog?.entries.some((entry) => entry.identity.map === map)) return;
  const selection = latestOfficialSelection(state.inventory, map);
  return selection
    ? { status: 'latest', selection, inventoryUpdatedAt: state.inventory.updatedAt, source: null }
    : undefined;
}

/** Anonymous public access to the site never authorizes preparation of a private
 * demo. Sources are resolved entirely from validated recorded metadata/catalog. */
export async function demoMapAssetRoutes(
  app: FastifyInstance,
  db: Store,
  c: Config,
  repository: Repository,
) {
  function livePrincipals(request: FastifyRequest) {
    const user = request.user ? sessionUser(requireSession(db, request, c, ['full'])) : null;
    if (!user && !db.flag(c, 'public_access'))
      throw new HttpError(401, 'This instance is private. Sign in to continue.');
    const current = request.guest ? currentGuest(db, request, c) : null;
    const guest =
      current?.id === request.guest?.id && current?.csrf === request.guest?.csrf ? current : null;
    if (request.guest && !guest && !user)
      throw new HttpError(401, 'Session expired. Refresh the page and try again.');
    return { user, guest };
  }

  /** `early` also admits a demo the parser is still reading once its header named the map:
   * the viewer downloads a prepared world while the match is parsed. */
  function liveDemo(request: FastifyRequest, id: string, ownerOnly: boolean, early = false) {
    const { user, guest } = livePrincipals(request);
    if (ownerOnly) {
      const csrf = user?.csrf ?? guest?.csrf;
      requireMutationRequest(request, c, csrf, false);
    }
    const demo = accessDemo(db, id, user, ownerOnly, guest);
    if (demo.status !== 'ready' && !(early && demo.status === 'processing' && demo.map))
      throw new HttpError(409, 'This demo is not ready.');
    return demo;
  }

  function requireCurrentDemo(
    request: FastifyRequest,
    demo: ReturnType<typeof accessDemo>,
    enabled: boolean,
    ownerOnly: boolean,
  ) {
    const current = liveDemo(request, demo.id, ownerOnly, demo.status === 'processing');
    if (
      current.status !== demo.status ||
      current.map !== demo.map ||
      current.metadata !== demo.metadata ||
      db.flag(c, 'auto_official_maps_enabled') !== enabled
    )
      throw new HttpError(409, 'Map availability changed. Refresh and try again.');
  }

  const recordedIdentity = demoMapIdentity;
  const resolutionFor = (demo: Record<string, any>, state: PreparationState) =>
    recordedMapResolution(c, demo, state);
  const latestReadyPack = async (assetPackId: string, name: string): Promise<boolean> => {
    const marker = await withDirectory(
      c.mapAssetsDir,
      ['packs', assetPackId],
      async (directory) => {
        const file = await regularFile(directory, 'pack.json', 2, 16384);
        if (!file) return;
        try {
          const version = await fileVersion(file),
            data = await bytesFrom(file, (await file.stat()).size, 16384);
          if (version !== (await fileVersion(file))) return;
          return latestMapPackMarkerSchema.parse(JSON.parse(data.toString('utf8')));
        } finally {
          await file.close();
        }
      },
    );
    if (marker && marker.packId === assetPackId && marker.selection.map === name) {
      const selected = await readMapRequest(c.mapJobsDir, marker.requestId),
        result = await readMapResult(c.mapJobsDir, marker.requestId);
      // Stale metadata cannot choose a NEW source, but does not invalidate a
      // previously verified immutable source when the supervisor is stopped.
      const inventory = await readOfficialMapInventory(
        c.mapJobsDir,
        Math.floor(Date.now() / 1000),
        { allowStale: true },
      );
      if (
        selected?.kind === 'latest-official' &&
        result?.status === 'ready' &&
        latestMapResultMatches(selected, result) &&
        result.assetPackId === assetPackId &&
        latestMapRequestId(selected.selection) === marker.requestId &&
        inventory?.maps.some((item) => item.map === name) &&
        marker.preparedAt <= Math.floor(Date.now() / 1000) + 300 &&
        result.sourceCheckedAt! <= Math.floor(Date.now() / 1000) + 300
      )
        return true;
    }
    return false;
  };
  const describeAssets = async (
    request: FastifyRequest,
    demo: Record<string, any>,
    state: PreparationState,
    enabled: boolean,
  ): Promise<DemoMapAssets> => {
    let resolution = await resolutionFor(demo, state);
    const owned = request.user?.id === demo.owner_id || request.guest?.id === demo.owner_id;
    if (resolution.status === 'approved' || resolution.status === 'latest') {
      const requestId =
        resolution.status === 'approved'
          ? resolution.packId
          : latestMapRequestId(resolution.selection);
      const result = await readMapResult(c.mapJobsDir, requestId);
      const queuedRequest =
        resolution.status === 'latest' ? await readMapRequest(c.mapJobsDir, requestId) : undefined;
      const validLatest =
        resolution.status === 'latest' &&
        result &&
        queuedRequest &&
        latestMapResultMatches(queuedRequest, result);
      if (resolution.status === 'latest' && validLatest)
        resolution = { ...resolution, source: result!.source! };
      const assetPackId =
        resolution.status === 'approved'
          ? resolution.packId
          : validLatest
            ? result!.assetPackId!
            : null;
      if (assetPackId && (await unsettledMapRemoval(c.mapJobsDir, assetPackId)))
        return {
          resolution,
          acquisition: 'failed',
          canAcquire: false,
          verification: 'unavailable',
          packId: resolution.status === 'approved' ? resolution.packId : null,
          code: 'removed_by_admin',
          assets: emptyAssets,
        };
      const repairing: DemoMapAssets = {
        resolution,
        acquisition: 'processing',
        canAcquire: false,
        verification: 'unavailable',
        packId: resolution.status === 'approved' ? resolution.packId : null,
        code: 'pack_invalid',
        ...(result?.phase ? { phase: result.phase } : {}),
        assets: emptyAssets,
      };
      if (result?.status === 'ready') {
        if (
          !assetPackId ||
          (resolution.status === 'latest' &&
            !(await latestReadyPack(assetPackId, resolution.selection.map)))
        )
          return repairing;
        const assets = await repository.describe(
          resolution.status === 'approved'
            ? resolution.approval.identity.map
            : resolution.selection.map,
          packLocation(c, assetPackId),
        );
        if (assets.model && assets.overview) {
          // Storage relief evicts least recently served snapshots first.
          if (resolution.status === 'latest') void recordMapServed(c.mapJobsDir, assetPackId);
          return {
            resolution,
            acquisition: 'ready',
            canAcquire: false,
            verification:
              resolution.status === 'approved' ? 'operator-approved' : 'latest-official',
            packId: assetPackId,
            assets,
          };
        }
        return repairing;
      }
      if (result?.repairing) return repairing;
      if (result)
        return {
          resolution,
          acquisition: result.status,
          ...(result.phase ? { phase: result.phase } : {}),
          canAcquire: Boolean(
            enabled &&
            owned &&
            canRetryMapResult(result) &&
            state.diagnostics.worker.available &&
            (result.code !== 'removed_by_admin' ||
              !(await unsettledMapRemoval(c.mapJobsDir, result.assetPackId || requestId))),
          ),
          verification: 'unavailable',
          packId: resolution.status === 'approved' ? resolution.packId : null,
          ...(result.code ? { code: result.code } : {}),
          assets: emptyAssets,
        };
      const queued = queuedRequest ?? (await readMapRequest(c.mapJobsDir, requestId));
      if (queued)
        return {
          resolution,
          acquisition: 'queued',
          canAcquire: false,
          verification: 'unavailable',
          packId: resolution.status === 'approved' ? resolution.packId : null,
          assets: emptyAssets,
        };
      if (enabled)
        return {
          resolution,
          acquisition: 'unavailable',
          canAcquire: owned && state.diagnostics.worker.available,
          verification: 'unavailable',
          packId: resolution.status === 'approved' ? resolution.packId : null,
          assets: emptyAssets,
        };
    }
    // Manual operator installation remains an explicit, version-unverified mode.
    // Automatic mode never quietly substitutes a same-name/current map pack.
    if (!enabled && /^[a-zA-Z0-9_-]{1,80}$/.test(demo.map || '')) {
      const assets = await repository.describe(demo.map);
      const renderable = Boolean(assets.model || assets.overview);
      return {
        resolution,
        acquisition: 'disabled',
        canAcquire: false,
        verification: renderable ? 'version-unverified' : 'unavailable',
        packId: null,
        assets: renderable ? assets : emptyAssets,
      };
    }
    return {
      resolution,
      acquisition: enabled ? 'unavailable' : 'disabled',
      canAcquire: false,
      verification: 'unavailable',
      packId: null,
      assets: emptyAssets,
    };
  };
  const describe = async (
    request: FastifyRequest,
    demo: Record<string, any>,
    enabled: boolean,
  ): Promise<DemoMapAssets> => {
    const state = await readMapPreparationState(c);
    const assets = await describeAssets(request, demo, state, enabled);
    if (
      assets.acquisition === 'ready' ||
      assets.acquisition === 'queued' ||
      assets.acquisition === 'processing' ||
      assets.verification === 'version-unverified'
    )
      return assets;
    // Existing terminal source failures retain their evidence and recovery rules.
    if (assets.acquisition === 'failed' && assets.code !== 'source_unavailable') return assets;
    let readinessReason: MapReadinessReason | undefined;
    if (recordedIdentity(demo).invalid || !officialMapName.safeParse(demo.map).success)
      readinessReason = 'identity_invalid';
    else if (assets.resolution.status === 'addon' || assets.resolution.status === 'ambiguous')
      return assets;
    else if (!enabled) readinessReason = 'automatic_disabled';
    else if (!state.diagnostics.worker.available) readinessReason = 'worker_unavailable';
    else if (assets.resolution.status !== 'approved' && assets.resolution.status !== 'latest') {
      readinessReason =
        state.diagnostics.inventory.status === 'unavailable'
          ? 'inventory_unavailable'
          : state.diagnostics.inventory.status === 'stale'
            ? 'inventory_stale'
            : 'official_map_unknown';
    } else if (request.user?.id !== demo.owner_id && request.guest?.id !== demo.owner_id)
      readinessReason = 'owner_required';
    return readinessReason ? { ...assets, readinessReason } : assets;
  };
  function worldUrl(id: string, assets: DemoMapAssets) {
    if (assets.assets.model)
      assets.assets.model = `/api/demos/${id}/world/${assets.packId ?? 'manual'}/${assets.assets.model}/map.json`;
    return assets;
  }
  app.get<{ Params: { id: string; generation: string; hash: string; file: string } }>(
    '/api/demos/:id/world/:generation/:hash/:file',
    async (request, reply) => {
      const { id, generation, hash, file } = request.params;
      const demo = liveDemo(request, id, false, true);
      const early = demo.status === 'processing';
      const enabled = db.flag(c, 'auto_official_maps_enabled');
      if (
        !nativePayloadName.test(file) ||
        !/^[a-f0-9]{64}$/.test(hash) ||
        !(generation === 'manual' || packIdSchema.safeParse(generation).success)
      )
        throw new HttpError(404, 'World file not found.');
      const state = await readMapPreparationState(c);
      const resolution = early
        ? (headerMapResolution(demo.map, state) ?? ({ status: 'unknown' } as const))
        : await resolutionFor(demo, state);
      let authorized: string | null = null;
      if (resolution.status === 'approved' || resolution.status === 'latest') {
        const reqId =
          resolution.status === 'approved'
            ? resolution.packId
            : latestMapRequestId(resolution.selection);
        const result = await readMapResult(c.mapJobsDir, reqId);
        if (result?.status === 'ready') {
          authorized = resolution.status === 'approved' ? reqId : (result.assetPackId ?? null);
          if (
            !authorized ||
            (await unsettledMapRemoval(c.mapJobsDir, authorized)) ||
            (resolution.status === 'latest' && !(await latestReadyPack(authorized, demo.map)))
          )
            throw new HttpError(404, 'World pack unavailable.');
        } else if (result || (await readMapRequest(c.mapJobsDir, reqId)))
          throw new HttpError(404, 'World pack unavailable.');
      }
      if (
        generation !== 'manual' &&
        resolution.status === 'latest' &&
        generation !== authorized &&
        (await latestReadyPack(generation, demo.map))
      )
        authorized = generation;
      // A demo still being parsed never falls back to an unverified manual pack.
      if ((authorized ?? (enabled || early ? null : 'manual')) !== generation)
        throw new HttpError(404, 'World generation unavailable.');
      const location = authorized ? packLocation(c, authorized) : repository.defaultLocation;
      const encodings = (request.headers['accept-encoding'] ?? '')
        .split(',')
        .map((value) => value.trim());
      const br = encodings.some((value) =>
        /^br(?:\s*;\s*q\s*=\s*(?:1(?:\.0*)?|0?\.\d*[1-9]\d*))?$/i.test(value),
      );
      const item = await nativePayload(location, demo.map, hash, file, br);
      if (authorized && (await unsettledMapRemoval(c.mapJobsDir, authorized)))
        throw new HttpError(404, 'World pack unavailable.');
      db.transaction(() => requireCurrentDemo(request, demo, enabled, false));
      if (!item) throw new HttpError(404, 'World file not found.');
      if (item.compressed) reply.header('Content-Encoding', 'br');
      // The URL names the pack generation and the payload's content hash, so a revisit
      // reuses the browser's copy. Every fetch still passes the access checks above.
      return reply
        .header('Cache-Control', 'private, max-age=31536000, immutable')
        .header('Vary', 'Accept-Encoding')
        .type(file === 'map.json' ? 'application/json' : 'application/octet-stream')
        .send(item.bytes);
    },
  );
  /** The prepared world of a demo still being parsed, so the viewer can download it now.
   * Only a header-selected latest official snapshot that is already published qualifies. */
  app.get<{ Params: { id: string } }>('/api/demos/:id/world-prefetch', async (request, reply) => {
    const demo = liveDemo(request, request.params.id, false, true);
    reply.header('Cache-Control', 'private, no-store');
    if (demo.status !== 'processing') return { model: null };
    const resolution = headerMapResolution(demo.map, await readMapPreparationState(c));
    if (resolution?.status !== 'latest') return { model: null };
    const requestId = latestMapRequestId(resolution.selection);
    const [queued, result] = await Promise.all([
      readMapRequest(c.mapJobsDir, requestId),
      readMapResult(c.mapJobsDir, requestId),
    ]);
    if (
      result?.status !== 'ready' ||
      !queued ||
      !latestMapResultMatches(queued, result) ||
      !result.assetPackId ||
      (await unsettledMapRemoval(c.mapJobsDir, result.assetPackId)) ||
      !(await latestReadyPack(result.assetPackId, demo.map))
    )
      return { model: null };
    const assets = await repository.describe(demo.map, packLocation(c, result.assetPackId));
    db.transaction(() =>
      requireCurrentDemo(request, demo, db.flag(c, 'auto_official_maps_enabled'), false),
    );
    return {
      model: assets.model
        ? `/api/demos/${demo.id}/world/${result.assetPackId}/${assets.model}/map.json`
        : null,
    };
  });
  app.get<{ Params: { id: string } }>('/api/demos/:id/map-assets', async (request, reply) => {
    const demo = liveDemo(request, request.params.id, false);
    const enabled = db.flag(c, 'auto_official_maps_enabled');
    const assets = await describe(request, demo, enabled);
    db.transaction(() => requireCurrentDemo(request, demo, enabled, false));
    reply.header('Cache-Control', 'private, no-store');
    return worldUrl(demo.id, assets);
  });
  app.post<{ Params: { id: string } }>('/api/demos/:id/map-assets', async (request, reply) => {
    const demo = liveDemo(request, request.params.id, true);
    z.object({})
      .strict()
      .parse(request.body ?? {});
    const enabled = db.flag(c, 'auto_official_maps_enabled');
    const before = await describe(request, demo, enabled);
    db.transaction(() => requireCurrentDemo(request, demo, enabled, true));
    if (!before.canAcquire || !['approved', 'latest'].includes(before.resolution.status))
      return worldUrl(demo.id, before);

    const publish = (write: () => void) =>
      db.transaction(() => {
        requireCurrentDemo(request, demo, enabled, true);
        write();
      });
    rateLimit(db, request, 'map-acquisition', 6, 3600, demo.owner_id);
    rateLimit(db, request, 'map-acquisition-ip', 12, 3600);
    const queued =
      before.resolution.status === 'approved'
        ? before.acquisition === 'failed'
          ? await retryMapRequest(c.mapJobsDir, before.resolution.approval, undefined, { publish })
          : await enqueueMapRequest(c.mapJobsDir, before.resolution.approval, publish)
        : before.resolution.status === 'latest'
          ? before.acquisition === 'failed'
            ? await retryLatestMapRequest(c.mapJobsDir, before.resolution.selection, undefined, {
                publish,
              })
            : await enqueueLatestMapRequest(c.mapJobsDir, before.resolution.selection, publish)
          : 'ineligible';
    const assets =
      queued === 'full'
        ? { ...before, canAcquire: false, code: 'queue_full' as const }
        : await describe(request, demo, enabled);
    db.transaction(() => requireCurrentDemo(request, demo, enabled, true));
    if (queued !== 'ineligible') reply.code(queued === 'full' ? 503 : 202);
    return worldUrl(demo.id, assets);
  });

  /** Delivery requires a current exact approval, or a worker-proven immutable
   * latest snapshot. A refreshed inventory must not relabel an older snapshot. */
  const readyLocation = async (request: FastifyRequest) => {
    const params = request.params as { packId?: string; name?: string; '*'?: string };
    const id = packIdSchema.safeParse(params.packId);
    if (!id.success) throw new HttpError(404, 'Map pack not found.');
    if (await unsettledMapRemoval(c.mapJobsDir, id.data))
      throw new HttpError(404, 'Map pack not found.');
    const catalog = await readMapCatalog(c.mapCatalogFile);
    const approvals = catalog?.entries.filter((entry) => mapPackId(entry) === id.data) || [];
    const name = params.name ?? params['*']?.split('/')[0];
    if (
      approvals.length &&
      resolveMap(approvals[0].identity, catalog).status === 'approved' &&
      (await readMapResult(c.mapJobsDir, id.data))?.status === 'ready' &&
      name === approvals[0].identity.map
    )
      return packLocation(c, id.data);
    if (name && (await latestReadyPack(id.data, name))) return packLocation(c, id.data);
    throw new HttpError(404, 'Map pack not found.');
  };
  app.get<{ Params: { packId: string; name: string } }>(
    '/api/map-packs/:packId/maps/:name',
    async (request) => {
      const assets = await repository.describe(request.params.name, await readyLocation(request));
      livePrincipals(request);
      return assets;
    },
  );
  app.get<{ Params: { packId: string; name: string } }>(
    '/api/map-packs/:packId/maps/:name/overview.png',
    async (request, reply) => {
      const item = await repository.loadOverview(request.params.name, await readyLocation(request));
      livePrincipals(request);
      if (!item) throw new HttpError(404, 'Map overview not found.');
      return reply.header('Cache-Control', 'private, no-store').type('image/png').send(item.image);
    },
  );
}
