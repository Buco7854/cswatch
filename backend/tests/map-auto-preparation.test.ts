import { mapPreparerRevision } from '../src/asset-preparer.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { loadConfig } from '../src/config.js';
import { Store, now } from '../src/db.js';
import { initializeFixture, insertFixtureUser } from './fixtures/initialized.js';
import {
  prepareMapJobs,
  writeMapWorkerStatus,
  writeOfficialMapInventory,
  writeMapJobResult,
  readMapRequest,
} from '../src/map-jobs.js';
import { latestOfficialSelection, latestMapRequestId } from '../src/map-catalog.js';
import { startMapAutoPreparation } from '../src/map-auto-preparation.js';
import { readParserHeader, headerFile } from '../src/parser-header.js';
import { inspectParserScratch } from '../src/parser-job.js';
import { chargeBudget } from '../src/security.js';

function fixture(env: Record<string, string> = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'cswatch-map-auto-')),
    root = join(directory, 'data'),
    jobs = join(directory, 'jobs'),
    catalog = join(directory, 'catalog.json');
  mkdirSync(join(directory, 'maps'));
  writeFileSync(catalog, JSON.stringify({ schemaVersion: 1, entries: [] }), { mode: 0o600 });
  const db = new Store(root);
  initializeFixture(db);
  insertFixtureUser(db, 'member');
  const config = loadConfig({
    DATA_DIR: root,
    MAP_ASSETS_DIR: join(directory, 'maps'),
    MAP_JOBS_DIR: jobs,
    MAP_CATALOG_FILE: catalog,
    APP_URL: 'http://localhost:8000',
    COOKIE_SECURE: 'false',
    ...env,
  });
  const inventory = {
    schemaVersion: 1 as const,
    appId: 730 as const,
    depotId: 2347770 as const,
    manifest: '239443625111074552',
    updatedAt: now(),
    maps: ['de_ancient', 'de_mirage', 'de_dust2'].map((map) => ({
      map,
      sha1: 'a'.repeat(40),
      bytes: 1234,
    })),
  };
  const idFor = (map: string) => latestMapRequestId(latestOfficialSelection(inventory, map)!);
  const demo = (id: string, status: string, map: string | null, metadata = '{}') =>
    db.run(
      'INSERT INTO demos(id,owner_id,name,source,status,size,created_at,map,metadata) VALUES(?,?,?,?,?,?,?,?,?)',
      id,
      'member',
      id,
      'upload',
      status,
      1,
      now(),
      map,
      metadata,
    );
  const events: Record<string, unknown>[] = [];
  let ready = 0;
  const start = () =>
    startMapAutoPreparation(db, config, {
      log: (event) => events.push(event),
      onReady: () => ready++,
      everyMs: 10,
    });
  return {
    directory,
    jobs,
    catalog,
    db,
    inventory,
    idFor,
    demo,
    events,
    ready: () => ready,
    start,
    setup: async () => {
      await prepareMapJobs(jobs);
      await writeMapWorkerStatus(jobs, { schemaVersion: 1, status: 'idle', updatedAt: now() });
      await writeOfficialMapInventory(jobs, inventory);
    },
    close: () => {
      db.close();
      rmSync(directory, { recursive: true, force: true });
    },
  };
}
const until = async (check: () => boolean | Promise<boolean>) => {
  for (let i = 0; i < 200 && !(await check()); i++) await sleep(10);
};

test('the parser header queues an official map while the match is still being read', async () => {
  const f = fixture();
  await f.setup();
  const stop = f.start();
  try {
    f.demo('parsing', 'processing', 'de_mirage');
    await until(async () => Boolean(await readMapRequest(f.jobs, f.idFor('de_mirage'))));
    const request = await readMapRequest(f.jobs, f.idFor('de_mirage'));
    assert.equal(request?.kind, 'latest-official');
    assert.deepEqual(
      f.events.filter((e) => e.event === 'map.auto_requested'),
      [{ event: 'map.auto_requested', map: 'de_mirage', from: 'header', source: 'latest' }],
    );
    assert.deepEqual(JSON.parse(readFileSync(join(f.jobs, 'map-policy.json'), 'utf8')), {
      schemaVersion: 1,
      automatic: true,
    });
    // The ready replay of the same map finds the request already queued.
    f.db.run("UPDATE demos SET status='ready' WHERE id='parsing'");
    await until(() => f.ready() > 0);
    await sleep(50);
    assert.equal(f.events.filter((e) => e.event === 'map.auto_requested').length, 1);
    assert.equal(readdirSync(join(f.jobs, 'requests')).length, 1);
  } finally {
    stop();
    f.close();
  }
});

test('unknown, operator-approved or previously failed maps are never queued automatically', async () => {
  const f = fixture();
  await f.setup();
  // An operator approval for this name waits for the recorded identity to choose it.
  writeFileSync(
    f.catalog,
    JSON.stringify({
      schemaVersion: 1,
      entries: [
        {
          identity: {
            map: 'de_ancient',
            buildNum: 1,
            patchVersion: 1,
            demoVersionGuid: '8e9d71ab-04a1-4c01-bb61-acfede27c046',
            addonPresence: 'none',
          },
          source: { appId: 730, depotId: 2347770, manifest: '1', mapSha256: 'b'.repeat(64) },
        },
      ],
    }),
    { mode: 0o600 },
  );
  await writeMapJobResult(f.jobs, {
    schemaVersion: mapPreparerRevision,
    packId: f.idFor('de_dust2'),
    status: 'failed',
    code: 'preparation_failed',
    updatedAt: now(),
  });
  const stop = f.start();
  try {
    f.demo('approved-name', 'processing', 'de_ancient');
    f.demo('failed-before', 'processing', 'de_dust2');
    f.demo('workshop', 'processing', 'workshop_map_1');
    f.demo('no-header-yet', 'processing', null);
    await sleep(150);
    assert.deepEqual(readdirSync(join(f.jobs, 'requests')), []);
    assert.equal(f.events.filter((e) => e.event === 'map.auto_requested').length, 0);
  } finally {
    stop();
    f.close();
  }
});

test('a disabled policy and a spent owner budget stop automatic requests', async () => {
  const f = fixture({ AUTO_OFFICIAL_MAPS_ENABLED: 'false' });
  await f.setup();
  let stop = f.start();
  try {
    f.demo('off', 'processing', 'de_mirage');
    await until(() => {
      try {
        return !JSON.parse(readFileSync(join(f.jobs, 'map-policy.json'), 'utf8')).automatic;
      } catch {
        return false;
      }
    });
    await sleep(50);
    assert.deepEqual(readdirSync(join(f.jobs, 'requests')), []);
  } finally {
    stop();
    f.close();
  }
  const g = fixture();
  await g.setup();
  // Six viewer requests this hour already spent the owner's budget.
  for (let i = 0; i < 6; i++)
    g.db.transaction(() => chargeBudget(g.db, 'map-acquisition', 'member', 6, 3600));
  stop = g.start();
  try {
    g.demo('over-budget', 'processing', 'de_mirage');
    await until(() => g.events.some((e) => e.event === 'map.auto_skipped'));
    assert.deepEqual(
      g.events.filter((e) => e.event === 'map.auto_skipped'),
      [{ event: 'map.auto_skipped', map: 'de_mirage', reason: 'owner_budget' }],
    );
    assert.deepEqual(readdirSync(join(g.jobs, 'requests')), []);
  } finally {
    stop();
    g.close();
  }
});

test('the parser header is read only as a bounded bare official map name', () => {
  const directory = mkdtempSync(join(tmpdir(), 'cswatch-header-'));
  try {
    const write = (value: string) => writeFileSync(join(directory, headerFile), value);
    assert.equal(readParserHeader(directory), undefined);
    write('{"map":"de_mirage"}');
    assert.deepEqual(readParserHeader(directory), { map: 'de_mirage' });
    for (const bad of [
      '{"map":"de_mirage"',
      '{"map":"../etc"}',
      '{"map":"de_mirage","extra":1}',
      JSON.stringify({ map: 'de_' + 'a'.repeat(300) }),
    ]) {
      write(bad);
      assert.equal(readParserHeader(directory), undefined);
    }
    write('{"map":"de_mirage"}');
    const config = loadConfig({ APP_URL: 'http://localhost:8000', COOKIE_SECURE: 'false' });
    inspectParserScratch(directory, config);
    write('x'.repeat(300));
    assert.throws(() => inspectParserScratch(directory, config), /storage limit/);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('a lasting sweep failure is logged once with its count and again on recovery', async () => {
  const f = fixture();
  // Without the jobs volume every sweep fails.
  const stop = f.start();
  try {
    await sleep(400);
    const failed = f.events.filter((e) => e.event === 'map.auto_failed');
    assert.deepEqual(failed, [{ event: 'map.auto_failed', failures: 1 }]);
    await f.setup();
    await until(() => f.events.some((e) => e.event === 'map.auto_recovered'));
    const [recovered] = f.events.filter((e) => e.event === 'map.auto_recovered');
    assert.ok(Number(recovered.failures) > 10, JSON.stringify(recovered));
    assert.equal(f.events.filter((e) => e.event === 'map.auto_failed').length, 1);
  } finally {
    stop();
    f.close();
  }
});
