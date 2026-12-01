import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { mapPreparerRevision } from '../src/asset-preparer.js';
import { loadConfig } from '../src/config.js';
import { now, Store } from '../src/db.js';
import { reserve } from '../src/ingestion.js';
import { enqueueMapRequest, prepareMapJobs, retireSupersededMapJobs } from '../src/map-jobs.js';
import { token } from '../src/security.js';
import { bookmarkLimit } from '../src/bookmark-routes.js';
import { bulkFileRoutes, createApp } from '../src/server.js';
import { auditRetentionSeconds, expiringTables, housekeeping } from '../src/worker.js';
import { fixtureCookie, insertFixtureSession } from './fixtures/member-session.js';
import { withRouteInventory } from './fixtures/route-inventory.js';

process.env.LOG_LEVEL = 'silent';
const origin = 'http://localhost:8000';

function store(t: TestContext, env: NodeJS.ProcessEnv = {}) {
  const root = mkdtempSync(join(tmpdir(), 'cswatch-retention-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const config = loadConfig({ APP_URL: origin, COOKIE_SECURE: 'false', DATA_DIR: root, ...env });
  return { root, config, db: new Store(root) };
}

function user(db: Store, username: string) {
  const id = token().slice(0, 32);
  db.run('INSERT INTO users(id,username,created_at) VALUES(?,?,?)', id, username, now());
  return id;
}

function session(db: Store, userId: string | null, expires: number) {
  const id = token().slice(0, 32),
    hash = token();
  db.run(
    `INSERT INTO sessions(id,token_hash,user_id,csrf,stage,generation,created_at,last_used_at,expires_at,device)
     VALUES(?,?,?,?,?,0,?,?,?,'Fixture browser')`,
    id,
    hash,
    userId,
    token(),
    userId ? 'full' : 'anonymous',
    now(),
    now(),
    expires,
  );
  return { id, hash };
}

/** One expired and one live row in every table with a deadline, tied to live owners. */
function seedDeadlines(db: Store, at: number) {
  const past = at - 1,
    future = at + 600;
  for (const [label, deadline] of [
    ['expired', past],
    ['live', future],
  ] as const) {
    const owner = user(db, `${label}_owner`);
    const browser = session(db, owner, future);
    const anonymous = session(db, null, future);
    const ms = deadline * 1000;
    db.run(
      `INSERT INTO auth_states(token_hash,user_id,session_hash,expires_at,return_to,purpose,policy)
       VALUES(?,?,?,?,'/library','login','admin')`,
      token(),
      owner,
      browser.hash,
      deadline,
    );
    db.run('INSERT INTO steam_nonces VALUES(?,?)', token(), deadline);
    db.run('INSERT INTO rate_limits VALUES(?,1,?)', token(), deadline);
    db.run(
      'INSERT INTO anonymous_grant_deliveries VALUES(?,?,?)',
      token(),
      anonymous.hash,
      deadline,
    );
    db.run(
      'INSERT INTO password_resets(user_id,verifier,generation,expires_at) VALUES(?,?,0,?)',
      owner,
      token(),
      deadline,
    );
    db.run(
      `INSERT INTO recovery_receipts(browser_id,user_id,claim_hash,attempt_hash,generation,expires_at)
       VALUES(?,?,?,?,0,?)`,
      anonymous.id,
      owner,
      token(),
      token(),
      deadline,
    );
    db.run('INSERT INTO email_verifications VALUES(?,?,0,?,?)', owner, token(), at - 700, deadline);
    db.run('INSERT INTO email_recovery_codes VALUES(?,?,0,0,?)', owner, token(), deadline);
    db.run(
      "INSERT INTO auth_passkey_challenges VALUES(?,'step-up',?,?)",
      browser.hash,
      token(),
      deadline,
    );
    db.run(
      'INSERT INTO auth_totp_enrollments VALUES(?,?,?,?,?)',
      browser.hash,
      owner,
      token(),
      Buffer.from([1]),
      deadline,
    );
    db.run(
      'INSERT INTO auth_passkey_enrollments(session_hash,attempt_hash,expires_at,retain_until) VALUES(?,?,?,?)',
      browser.hash,
      token(),
      deadline,
      deadline,
    );
    db.run(
      'INSERT INTO auth_otp_pacing VALUES(?,?,?,?,?)',
      browser.hash,
      owner,
      token(),
      token(),
      ms,
    );
    const demo = token().slice(0, 32);
    db.run(
      `INSERT INTO demos(id,owner_id,name,source,status,size,created_at) VALUES(?,?,'d.dem','upload','ready',1,?)`,
      demo,
      owner,
      now(),
    );
    db.run('INSERT INTO guest_upload_grants VALUES(?,?,?,?)', demo, token(), anonymous.hash, ms);
  }
  session(db, null, past);
}

const deadlineTables = [
  ...expiringTables,
  'auth_passkey_enrollments',
  'auth_otp_pacing',
  'guest_upload_grants',
];
const count = (db: Store, table: string) =>
  db.one(`SELECT count(*) AS n FROM ${table}`)!.n as number;

test('idle housekeeping removes every expired exchange, grant and secret and keeps live ones', (t) => {
  const { db, config } = store(t);
  const at = now();
  seedDeadlines(db, at);
  const before = Object.fromEntries(deadlineTables.map((table) => [table, count(db, table)]));
  // Every table holds both an expired and a live row before the sweep.
  for (const table of deadlineTables)
    assert.ok(before[table] >= 2, `${table} has ${before[table]} rows`);
  db.run(
    "INSERT INTO audit(actor,action,created_at,outcome,scope) VALUES(NULL,'old.event',?,'success','public')",
    at - auditRetentionSeconds - 1,
  );
  db.run(
    "INSERT INTO audit(actor,action,created_at,outcome,scope) VALUES(NULL,'recent.event',?,'success','public')",
    at - auditRetentionSeconds + 60,
  );
  housekeeping(db, config);
  for (const table of deadlineTables) {
    const after = count(db, table);
    if (table === 'sessions') {
      // Only the expired session goes; the live owners' sessions and their rows stay.
      assert.equal(after, before[table] - 1, table);
    } else assert.equal(after, before[table] / 2, table);
  }
  assert.deepEqual(
    db.all("SELECT action FROM audit WHERE action LIKE '%.event'").map((row) => row.action),
    ['recent.event'],
  );
});

test('audit groups stay within their caps under sustained writes', (t) => {
  const { db } = store(t);
  const operatorCap = 15000,
    accountCap = 18000,
    publicDeniedCap = 2000;
  db.transaction(() => {
    for (let index = 0; index < 22000; index++) {
      db.audit('operator-fixture', 'settings.updated', { administrative: true });
      db.audit('member-fixture', 'password.sign_in', { target: 'member-fixture' });
      db.audit(null, 'password.sign_in', { outcome: 'denied' });
    }
  });
  const group = (scope: string, outcome: string) =>
    db.one('SELECT count(*) AS n FROM audit WHERE scope=? AND outcome=?', scope, outcome)!.n;
  // Cleanup runs every 128 inserts, so a group can exceed its cap by at most 127 rows.
  assert.ok(
    group('operator', 'success') <= operatorCap + 127,
    String(group('operator', 'success')),
  );
  assert.ok(group('operator', 'success') >= operatorCap);
  assert.ok(group('account', 'success') <= accountCap + 127);
  assert.ok(group('public', 'denied') <= publicDeniedCap + 127);
  // The newest rows are the ones kept.
  const newest = db.one('SELECT max(id) AS id FROM audit')!.id;
  assert.ok(db.one('SELECT 1 FROM audit WHERE id=?', newest));
});

test('notes per demo and member are capped', async (t) => {
  const { db, config } = store(t, { MFA_REQUIRED_ROLES: 'none' });
  const app = await createApp(config, db);
  t.after(() => app.close());
  db.run(
    "INSERT INTO users(id,username,password_hash,role,created_at) VALUES(?,'note_admin','x','admin',?)",
    token().slice(0, 32),
    now(),
  );
  const member = user(db, 'note_member');
  insertFixtureSession(db, 'note-member', member, 'note-csrf', now() + 600);
  const demo = reserve(db, config, member, 'match.dem', 'upload');
  db.run(
    "UPDATE demos SET status='ready',metadata=? WHERE id=?",
    JSON.stringify({ firstTick: 0, lastTick: 1000 }),
    demo.id,
  );
  db.transaction(() => {
    for (let index = 0; index < bookmarkLimit - 1; index++)
      db.run(
        "INSERT INTO bookmarks VALUES(?,?,?,10,'Earlier note')",
        token().slice(0, 32),
        demo.id,
        member,
      );
  });
  const add = () =>
    app.inject({
      method: 'POST',
      url: `/api/demos/${demo.id}/bookmarks`,
      headers: {
        host: config.host,
        origin,
        cookie: fixtureCookie('note-member'),
        'x-csrf-token': 'note-csrf',
      },
      payload: { tick: 20, label: 'Last note' },
    });
  assert.equal((await add()).statusCode, 201);
  const refused = await add();
  assert.equal(refused.statusCode, 409);
  assert.match(refused.body, /maximum number of notes/);
  assert.equal(count(db, 'bookmarks'), bookmarkLimit);
});

test('bulk file routes skip routine request logs without overriding a quieter level', async (t) => {
  for (const [configured, expected] of [
    ['info', 'warn'],
    ['debug', 'warn'],
    ['error', 'error'],
  ] as const) {
    const { db, config } = store(t);
    const levels = new Map<string, string>();
    process.env.LOG_LEVEL = configured;
    try {
      const { app, routes } = await withRouteInventory(
        () => createApp(config, db),
        (fastify) =>
          fastify.addHook('onRequest', async (request) => {
            levels.set(request.routeOptions.url ?? '', request.log.level);
          }),
      );
      t.after(() => app.close());
      const paths = new Set(routes.map((route) => route.path));
      for (const route of bulkFileRoutes)
        if (route !== '/assets/*') assert.ok(paths.has(route), route);
      const probe = (url: string) => app.inject({ url, headers: { host: config.host } });
      await probe('/api/demos/' + 'a'.repeat(32) + '/playback/chunks/0');
      await probe('/api/sound-assets/missing.ogg');
      await probe('/api/health');
      assert.equal(levels.get('/api/demos/:id/playback/chunks/:index'), expected, configured);
      assert.equal(levels.get('/api/sound-assets/:filename'), expected, configured);
      assert.equal(levels.get('/api/health'), configured);
    } finally {
      process.env.LOG_LEVEL = 'silent';
    }
  }
});

test('the asset worker retires queue records of earlier preparer revisions only', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'cswatch-map-retire-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  await prepareMapJobs(root);
  const approval = (manifest: string) =>
    ({
      identity: {
        map: 'de_mirage',
        buildNum: 9842,
        patchVersion: 13984,
        demoVersionGuid: '8e9d71ab-04a1-4c01-bb61-acfede27c046',
        addonPresence: 'none',
      },
      source: { appId: 730, depotId: 2347770, manifest, mapSha256: 'a'.repeat(64) },
    }) as Parameters<typeof enqueueMapRequest>[1];
  assert.equal(await enqueueMapRequest(root, approval('6678473446694075055')), 'queued');
  const [current] = readdirSync(join(root, 'requests'));
  const record = (revision: unknown, id: string) =>
    JSON.stringify({ schemaVersion: revision, packId: id, status: 'ready', updatedAt: 1 });
  const write = (folder: string, id: string, body: string, mode = 0o640) => {
    writeFileSync(join(root, folder, id + '.json'), body, { mode });
    chmodSync(join(root, folder, id + '.json'), mode);
  };
  const older = (index: number) => 'c' + index.toString(16).padStart(63, '0');
  // A long-running instance accumulates records across revisions until the scan bound refuses work.
  for (let index = 0; index < 1100; index++)
    write('requests', older(index), record(mapPreparerRevision - 1, older(index)));
  write('results', older(0), record(mapPreparerRevision - 1, older(0)));
  write('requests', 'd'.repeat(64), record(mapPreparerRevision + 1, 'd'.repeat(64)));
  write('requests', 'e'.repeat(64), '{not json');
  write('requests', 'f'.repeat(64), record(1, 'f'.repeat(64)), 0o666);
  symlinkSync(join(root, 'requests', current), join(root, 'results', '9'.repeat(64) + '.json'));
  assert.equal(await enqueueMapRequest(root, approval('6678473446694075056')), 'full');

  assert.equal(await retireSupersededMapJobs(root), 1101);
  assert.deepEqual(readdirSync(join(root, 'requests')).sort(), [
    current,
    'd'.repeat(64) + '.json',
    'e'.repeat(64) + '.json',
    'f'.repeat(64) + '.json',
  ]);
  assert.deepEqual(readdirSync(join(root, 'results')), ['9'.repeat(64) + '.json']);
  assert.equal(await enqueueMapRequest(root, approval('6678473446694075056')), 'queued');
  assert.equal(await retireSupersededMapJobs(root), 0);
});
