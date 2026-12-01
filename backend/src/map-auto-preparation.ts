import type { Config } from './config.js';
import { now, type Store } from './db.js';
import { chargeBudget } from './security.js';
import { readMapPreparationState } from './map-readiness.js';
import { latestMapRequestId } from './map-catalog.js';
import {
  enqueueLatestMapRequest,
  enqueueMapRequest,
  readMapRequest,
  readMapResult,
  writeMapPolicy,
} from './map-jobs.js';
import { headerMapResolution, recordedMapResolution } from './demo-map-assets.js';

type DemoRow = {
  id: string;
  owner_id: string;
  status: string;
  map: string;
  metadata: string | null;
};
type State = Awaited<ReturnType<typeof readMapPreparationState>>;

/**
 * Official maps are prepared for a demo as soon as its map is known: from the parser's
 * header while the match is still being read, and again from the full recorded identity
 * once the replay is ready. Requests go through the same bounded queue, owner budget and
 * policy as the viewer's request. Failed jobs are never retried here.
 */
export const autoFailureLogMs = 10 * 60 * 1000;
/** A sweep looks at most 64 recent demos, so older decisions need not stay in memory. */
export const rememberedDemoStages = 1024;
function remember(set: Set<string>) {
  if (set.size <= rememberedDemoStages) return;
  for (const key of set) {
    set.delete(key);
    if (set.size <= rememberedDemoStages / 2) break;
  }
}

export function startMapAutoPreparation(
  db: Store,
  c: Config,
  options: {
    log: (event: Record<string, unknown>) => void;
    onReady?: () => void;
    everyMs?: number;
  },
) {
  // Demo and stage already handled by this process. A restart reconsiders recent demos;
  // queued or finished requests make that a no-op.
  const handled = new Set<string>(),
    announced = new Set<string>();
  let running = false;
  async function consider(row: DemoRow, state: State) {
    const resolution =
      row.status === 'ready'
        ? await recordedMapResolution(c, row, state)
        : headerMapResolution(row.map, state);
    if (!resolution || (resolution.status !== 'approved' && resolution.status !== 'latest'))
      return true;
    const requestId =
      resolution.status === 'approved'
        ? resolution.packId
        : latestMapRequestId(resolution.selection);
    if (
      (await readMapResult(c.mapJobsDir, requestId)) ||
      (await readMapRequest(c.mapJobsDir, requestId))
    )
      return true;
    const publish = (write: () => void) =>
      db.transaction(() => {
        const current = db.one('SELECT owner_id,map FROM demos WHERE id=?', row.id);
        if (
          current?.owner_id !== row.owner_id ||
          current.map !== row.map ||
          !db.flag(c, 'auto_official_maps_enabled')
        )
          throw new Error('Demo changed before map preparation was requested.');
        // The viewer's request shares this owner budget.
        chargeBudget(db, 'map-acquisition', row.owner_id, 6, 3600);
        write();
      });
    try {
      const queued =
        resolution.status === 'approved'
          ? await enqueueMapRequest(c.mapJobsDir, resolution.approval, publish)
          : await enqueueLatestMapRequest(c.mapJobsDir, resolution.selection, publish);
      if (queued === 'full') return false;
      if (queued === 'queued')
        options.log({
          event: 'map.auto_requested',
          map: row.map,
          from: row.status === 'ready' ? 'replay' : 'header',
          source: resolution.status,
        });
    } catch (error) {
      options.log({
        event: 'map.auto_skipped',
        map: row.map,
        reason: (error as { statusCode?: number }).statusCode === 429 ? 'owner_budget' : 'changed',
      });
    }
    return true;
  }
  let published: boolean | undefined;
  async function sweep() {
    const automatic = db.flag(c, 'auto_official_maps_enabled');
    if (published !== automatic) {
      await writeMapPolicy(c.mapJobsDir, { schemaVersion: 1, automatic });
      published = automatic;
    }
    if (!automatic) return;
    const rows = (
      db.all(
        "SELECT id,owner_id,status,map,metadata FROM demos WHERE map IS NOT NULL AND status IN ('processing','ready') AND created_at>? ORDER BY created_at DESC LIMIT 64",
        now() - 86400,
      ) as DemoRow[]
    ).filter((row) => !handled.has(row.id + ':' + row.status));
    if (!rows.length) return;
    const ready = rows.filter((row) => row.status === 'ready' && !announced.has(row.id));
    for (const row of ready) announced.add(row.id);
    if (ready.length) options.onReady?.();
    const state = await readMapPreparationState(c);
    // Without a live worker and fresh inventory, look again on the next sweep.
    if (!state.diagnostics.worker.available || !state.inventoryFresh) return;
    for (const row of rows) if (await consider(row, state)) handled.add(row.id + ':' + row.status);
  }
  // The sweep runs every second. A lasting failure is logged when it starts, then at most every
  // ten minutes with its count, and once more when sweeps succeed again.
  let failures = 0,
    loggedAt = 0;
  const timer = setInterval(() => {
    if (running) return;
    running = true;
    sweep()
      .then(() => {
        if (failures) options.log({ event: 'map.auto_recovered', failures });
        failures = 0;
      })
      .catch(() => {
        const at = Date.now();
        if (!failures++ || at - loggedAt >= autoFailureLogMs) {
          loggedAt = at;
          options.log({ event: 'map.auto_failed', failures });
        }
      })
      .finally(() => {
        running = false;
        remember(handled);
        remember(announced);
      });
  }, options.everyMs ?? 1000);
  timer.unref();
  return () => clearInterval(timer);
}
