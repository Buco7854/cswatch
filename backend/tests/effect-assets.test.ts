import { rgbaPng } from './fixtures/asset-bytes.js';
import { fixtureCookie, insertFixtureSession } from './fixtures/member-session.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { createApp } from '../src/server.js';
import { loadConfig } from '../src/config.js';
import { Store, now } from '../src/db.js';
import { initializeFixture, insertFixtureUser } from './fixtures/initialized.js';
import { managedEffectDirectory } from '../../shared/effect-texture-bank.mjs';

process.env.LOG_LEVEL = 'silent';

async function fixture() {
  const directory = mkdtempSync(join(tmpdir(), 'cswatch-effect-assets-')),
    root = join(directory, 'data');
  const db = new Store(root);
  initializeFixture(db);
  insertFixtureUser(db, 'member');
  insertFixtureSession(db, 'effects-session', 'member', 'csrf', now() + 120);
  db.run('INSERT INTO settings VALUES(?,?)', 'public_access', 0);
  const app = await createApp(
    loadConfig({
      DATA_DIR: root,
      APP_URL: 'http://localhost:8000',
      COOKIE_SECURE: 'false',
      FRONTEND_DIR: join(directory, 'frontend'),
    }),
    db,
  );
  const item = join(root, 'maps', managedEffectDirectory, 'effects', 'fire-glow');
  mkdirSync(item, { recursive: true });
  const data = rgbaPng(16, 16);
  writeFileSync(join(item, 'atlas.png'), data);
  const manifest = {
    schemaVersion: 1,
    id: 'fire-glow',
    width: 16,
    height: 16,
    cell: 16,
    columns: 1,
    sequences: [{ start: 0, count: 1, clamp: true }],
    sha256: createHash('sha256').update(data).digest('hex'),
    bytes: data.length,
  };
  writeFileSync(join(item, 'manifest.json'), JSON.stringify(manifest));
  const headers = { host: 'localhost:8000', cookie: fixtureCookie('effects-session') };
  return {
    app,
    item,
    data,
    manifest,
    headers,
    async close() {
      await app.close();
      rmSync(directory, { recursive: true, force: true });
    },
  };
}

test('effect atlases are private, registry-bound and hash-checked on every read', async () => {
  const s = await fixture();
  try {
    const catalog = '/api/effect-assets';
    assert.equal(
      (await s.app.inject({ url: catalog, headers: { host: s.headers.host } })).statusCode,
      401,
    );
    const listed = (await s.app.inject({ url: catalog, headers: s.headers })).json().items;
    assert.deepEqual(Object.keys(listed), ['fire-glow']);
    assert.equal(listed['fire-glow'].url, '/api/effect-assets/fire-glow.png');
    assert.deepEqual(listed['fire-glow'].sequences, [{ start: 0, count: 1, clamp: true }]);
    const payload = await s.app.inject({ url: listed['fire-glow'].url, headers: s.headers });
    assert.equal(payload.statusCode, 200);
    assert.deepEqual(payload.rawPayload, s.data);
    // Unknown names and traversal never reach the file system.
    for (const name of ['unknown.png', '..%2Ffire-glow.png', 'fire-glow.jpg'])
      assert.equal(
        (await s.app.inject({ url: `/api/effect-assets/${name}`, headers: s.headers })).statusCode,
        404,
      );
    // A same-size replacement fails its recorded hash.
    const tampered = Buffer.from(s.data);
    tampered[tampered.length - 20] ^= 1;
    writeFileSync(join(s.item, 'atlas.png'), tampered);
    assert.equal(
      (await s.app.inject({ url: listed['fire-glow'].url, headers: s.headers })).statusCode,
      404,
    );
    // A manifest whose grid cannot hold its frames is not admitted.
    writeFileSync(join(s.item, 'atlas.png'), s.data);
    writeFileSync(
      join(s.item, 'manifest.json'),
      JSON.stringify({ ...s.manifest, sequences: [{ start: 0, count: 2, clamp: true }] }),
    );
    assert.deepEqual((await s.app.inject({ url: catalog, headers: s.headers })).json().items, {});
  } finally {
    await s.close();
  }
});
