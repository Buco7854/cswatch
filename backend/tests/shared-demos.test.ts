import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { loadConfig } from '../src/config.js';
import { now, Store } from '../src/db.js';
import { createApp } from '../src/server.js';
import { sharedDemoLimit } from '../src/shared-demos.js';
import { initializeFixture, insertFixtureUser } from './fixtures/initialized.js';
import { fixtureCookie, insertFixtureSession } from './fixtures/member-session.js';

process.env.LOG_LEVEL = 'silent';
const origin = 'http://localhost:8000';

async function instance(t: TestContext, publicAccess: boolean) {
  const root = mkdtempSync(join(tmpdir(), 'cswatch-shared-'));
  const config = loadConfig({
    APP_URL: origin,
    COOKIE_SECURE: 'false',
    DATA_DIR: root,
    PUBLIC_ACCESS: String(publicAccess),
    MFA_REQUIRED_ROLES: 'none',
  });
  const db = new Store(root);
  initializeFixture(db);
  const app = await createApp(config, db);
  t.after(async () => {
    await app.close();
    rmSync(root, { recursive: true, force: true });
  });
  for (const member of ['alice', 'bob', 'carol']) {
    insertFixtureUser(db, member);
    insertFixtureSession(db, member, member, member + '-csrf', now() + 3600);
  }
  let created = now() - 1000;
  const demo = (id: string, owner: string, shared: boolean, map = 'de_mirage') =>
    db.run(
      "INSERT INTO demos(id,owner_id,name,source,status,size,created_at,public,map,rounds) VALUES(?,?,?,'upload','ready',100,?,?,?,24)",
      id,
      owner,
      id + '.dem',
      created++,
      Number(shared),
      map,
    );
  const read = (member: string | null, path: string, site = 'same-origin') =>
    app.inject({
      url: path,
      headers: {
        host: config.host,
        'sec-fetch-site': site,
        ...(member ? { cookie: fixtureCookie(member) } : {}),
      },
    });
  const write = (member: string, method: 'PATCH' | 'DELETE', path: string, body?: object) =>
    app.inject({
      method,
      url: path,
      headers: {
        host: config.host,
        origin,
        cookie: fixtureCookie(member),
        'x-csrf-token': member + '-csrf',
      },
      ...(body ? { payload: body } : {}),
    });
  const shared = async (member: string, query = '') => {
    const response = await read(member, '/api/demos?scope=shared' + query);
    assert.equal(response.statusCode, 200, response.body);
    const page = response.json();
    return { ids: page.demos.map((row: { id: string }) => row.id), page };
  };
  const entries = () => db.one('SELECT count(*) AS n FROM shared_demo_visits')!.n;
  return { app, db, config, demo, read, write, shared, entries };
}

for (const publicAccess of [true, false])
  test(`members find opened shared demos under Shared with me only while they stay shared (public access ${publicAccess})`, async (t) => {
    const f = await instance(t, publicAccess);
    f.demo('alice-shared', 'alice', true);
    f.demo('alice-private', 'alice', false);
    f.demo('alice-ancient', 'alice', true, 'de_ancient');

    // Opening one's own demo, a private demo or nothing records no entry.
    assert.equal((await f.read('alice', '/api/demos/alice-shared')).statusCode, 200);
    assert.equal((await f.read('bob', '/api/demos/alice-private')).statusCode, 404);
    assert.deepEqual((await f.shared('alice')).ids, []);
    assert.deepEqual((await f.shared('bob')).ids, []);
    // A cross-site read cannot plant an entry in a member's list.
    assert.equal((await f.read('bob', '/api/demos/alice-shared', 'cross-site')).statusCode, 200);
    assert.equal(f.entries(), 0);

    const opened = await f.read('bob', '/api/demos/alice-shared');
    assert.equal(opened.statusCode, 200);
    assert.equal(opened.json().owned, false);
    assert.equal(opened.json().public, true);
    assert.equal((await f.read('bob', '/api/demos/alice-ancient')).statusCode, 200);
    const listed = await f.shared('bob');
    assert.deepEqual(listed.ids, ['alice-ancient', 'alice-shared']);
    assert.equal(listed.page.total, 2);
    const row = listed.page.demos[1];
    assert.equal(row.owned, false);
    assert.equal(row.name, 'alice-shared.dem');
    assert.equal(row.map, 'de_mirage');
    assert.equal('owner_id' in row, false);
    assert.deepEqual((await f.shared('bob', '&q=ancient')).ids, ['alice-ancient']);
    assert.deepEqual((await f.shared('bob', '&source=faceit')).ids, []);
    // Each member has their own list; the owner's library is unchanged.
    assert.deepEqual((await f.shared('carol')).ids, []);
    const mine = (await f.read('alice', '/api/demos')).json();
    assert.equal(mine.total, 3);
    assert.equal(
      mine.demos.every((demo: { owned: boolean }) => demo.owned),
      true,
    );

    // Stopping sharing removes every entry; sharing again does not bring it back unopened.
    assert.equal(
      (await f.write('alice', 'PATCH', '/api/demos/alice-shared', { public: false })).statusCode,
      200,
    );
    assert.deepEqual((await f.shared('bob')).ids, ['alice-ancient']);
    assert.equal(f.entries(), 1);
    assert.equal(
      (await f.write('alice', 'PATCH', '/api/demos/alice-shared', { public: true })).statusCode,
      200,
    );
    assert.deepEqual((await f.shared('bob')).ids, ['alice-ancient']);

    // The listing applies the access rule again, whatever is stored.
    f.db.run('UPDATE demos SET public=0 WHERE id=?', 'alice-ancient');
    assert.deepEqual((await f.shared('bob')).ids, []);
    assert.equal((await f.shared('bob')).page.total, 0);
    f.db.run('UPDATE demos SET public=1 WHERE id=?', 'alice-ancient');

    // Deleting the demo removes its entries.
    assert.equal((await f.read('bob', '/api/demos/alice-shared')).statusCode, 200);
    assert.equal((await f.read('carol', '/api/demos/alice-shared')).statusCode, 200);
    assert.equal(f.entries(), 3);
    assert.equal((await f.write('alice', 'DELETE', '/api/demos/alice-shared')).statusCode, 200);
    assert.equal(
      f.db.one("SELECT count(*) AS n FROM shared_demo_visits WHERE demo_id='alice-shared'")!.n,
      0,
    );
    assert.deepEqual((await f.shared('carol')).ids, []);
  });

test('Remove from list forgets only this member’s entry and needs the exact origin and CSRF token', async (t) => {
  const f = await instance(t, true);
  f.demo('alice-shared', 'alice', true);
  for (const member of ['bob', 'carol'])
    assert.equal((await f.read(member, '/api/demos/alice-shared')).statusCode, 200);
  const remove = (headers: Record<string, string>) =>
    f.app.inject({
      method: 'DELETE',
      url: '/api/shared-demos/alice-shared',
      headers: { host: f.config.host, cookie: fixtureCookie('bob'), ...headers },
    });
  assert.equal((await remove({ origin, 'x-csrf-token': 'wrong' })).statusCode, 403);
  assert.equal(
    (await remove({ origin: 'https://evil.invalid', 'x-csrf-token': 'bob-csrf' })).statusCode,
    403,
  );
  assert.deepEqual((await f.shared('bob')).ids, ['alice-shared']);
  assert.equal((await remove({ origin, 'x-csrf-token': 'bob-csrf' })).statusCode, 200);
  assert.deepEqual((await f.shared('bob')).ids, []);
  // Other members keep their entry; the demo and its sharing are untouched.
  assert.deepEqual((await f.shared('carol')).ids, ['alice-shared']);
  assert.equal(f.db.one("SELECT public FROM demos WHERE id='alice-shared'")!.public, 1);
  assert.equal((await f.read('bob', '/api/demos/alice-shared')).statusCode, 200);
  // Guests have no list to change.
  const anonymous = await f.app.inject({
    method: 'DELETE',
    url: '/api/shared-demos/alice-shared',
    headers: { host: f.config.host, origin },
  });
  assert.notEqual(anonymous.statusCode, 200);
});

test('visitors without an account open a shared demo on a public instance and record nothing', async (t) => {
  const f = await instance(t, true);
  f.demo('alice-shared', 'alice', true);
  const visitor = await f.read(null, '/api/demos/alice-shared');
  assert.equal(visitor.statusCode, 200, visitor.body);
  assert.equal(visitor.json().owned, false);
  assert.equal((await f.read(null, '/api/demos?scope=shared')).statusCode, 401);
  assert.equal(f.entries(), 0);
});

test('Shared with me keeps the newest entries per member', async (t) => {
  const f = await instance(t, true);
  const at = now() - 100000;
  f.db.transaction(() => {
    for (let index = 0; index < sharedDemoLimit; index++) {
      f.demo('old-' + index, 'alice', true);
      f.db.run(
        'INSERT INTO shared_demo_visits(user_id,demo_id,opened_at) VALUES(?,?,?)',
        'bob',
        'old-' + index,
        at + index,
      );
    }
  });
  f.demo('newest', 'alice', true);
  assert.equal((await f.read('bob', '/api/demos/newest')).statusCode, 200);
  assert.equal(f.entries(), sharedDemoLimit);
  assert.equal(
    f.db.one("SELECT 1 AS kept FROM shared_demo_visits WHERE demo_id='old-0'"),
    undefined,
  );
  const first = await f.shared('bob');
  assert.equal(first.page.total, sharedDemoLimit);
  assert.equal(first.ids[0], 'newest');
  assert.equal(first.ids.length, 50);
  // Opening an older entry again moves it to the top without growing the list.
  f.db.run("UPDATE shared_demo_visits SET opened_at=opened_at-10 WHERE demo_id='newest'");
  assert.equal((await f.read('bob', '/api/demos/old-1')).statusCode, 200);
  assert.equal((await f.shared('bob')).ids[0], 'old-1');
  assert.equal(f.entries(), sharedDemoLimit);
});
