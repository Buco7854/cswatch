import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { databaseVersion, DatabaseVersionError, Store } from '../src/db.js';

test('empty data directories get a complete versioned schema once', () => {
  const root = mkdtempSync(join(tmpdir(), 'cswatch-schema-'));
  try {
    writeFileSync(join(root, 'replay.db'), '');
    const db = new Store(root);
    assert.equal(db.one('PRAGMA user_version')?.user_version, databaseVersion);
    assert.equal(db.one('PRAGMA journal_mode')?.journal_mode, 'wal');
    db.run('INSERT INTO settings VALUES(?,?)', 'public_access', 1);
    db.close();
    const reopened = new Store(root);
    try {
      assert.equal(
        reopened.one('SELECT value FROM settings WHERE key=?', 'public_access')?.value,
        1,
      );
      const columns = reopened.all('PRAGMA table_info(demos)').map(({ name }) => name);
      for (const field of [
        'source_ref',
        'transcription_status',
        'transcription_job_id',
        'transcription_started_at',
        'transcription_bytes',
        'transcription_artifact',
      ])
        assert.ok(columns.includes(field));
      assert.equal(
        reopened.one("SELECT name FROM sqlite_schema WHERE name='schema_version'"),
        undefined,
      );
    } finally {
      reopened.close();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('opens populated version 11 data with the exact v0.1.0 schema', () => {
  const template = mkdtempSync(join(tmpdir(), 'cswatch-schema-template-'));
  const root = mkdtempSync(join(tmpdir(), 'cswatch-schema-v11-'));
  try {
    const db = new Store(template);
    const ddl = db
      .all(
        "SELECT sql FROM sqlite_schema WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' ORDER BY rowid",
      )
      .map((row) => row.sql)
      .join(';\n');
    db.close();
    // Fingerprinted on main at 3c2cc24. Build the fixture directly with SQLite.
    assert.equal(
      createHash('sha256').update(ddl).digest('hex'),
      '9776b44455485c3541fce9d332f86d87f7c96c1cc1d093d5ed566e48503dd354',
    );
    const original = new DatabaseSync(join(root, 'replay.db'));
    original.exec(
      ddl +
        "; PRAGMA user_version=11; INSERT INTO users(id,username,created_at) VALUES('fixture','existing-owner',1)",
    );
    original.close();
    const opened = new Store(root);
    try {
      assert.equal(opened.one('PRAGMA user_version')?.user_version, 11);
      assert.equal(
        opened.one("SELECT username FROM users WHERE id='fixture'")?.username,
        'existing-owner',
      );
    } finally {
      opened.close();
    }
  } finally {
    rmSync(template, { recursive: true, force: true });
    rmSync(root, { recursive: true, force: true });
  }
});

test('incompatible databases, WAL and SHM are unchanged by both startup entry points', () => {
  for (const version of [0, 10, databaseVersion + 1]) {
    const root = mkdtempSync(join(tmpdir(), 'cswatch-schema-reject-'));
    const file = join(root, 'replay.db');
    const old = new DatabaseSync(file);
    try {
      old.exec(
        `CREATE TABLE sentinel(value TEXT); PRAGMA user_version=${version}; PRAGMA journal_mode=WAL; INSERT INTO sentinel VALUES('preserve');`,
      );
      const files = [file, file + '-wal', file + '-shm'];
      const oldBytes = files.map((path) => readFileSync(path));
      const oldStats = files.map((path) => statSync(path));
      assert.throws(() => new Store(root), DatabaseVersionError);
      for (const entry of ['server', 'worker']) {
        const script = resolve(`dist/${entry}.js`);
        if (!existsSync(script)) continue;
        const result = spawnSync(process.execPath, [script], {
          env: {
            ...process.env,
            APP_URL: 'https://localhost',
            DATA_DIR: root,
            NODE_NO_WARNINGS: '1',
          },
          encoding: 'utf8',
          timeout: 10000,
        });
        assert.equal(result.status, 1, result.stderr);
        assert.equal(result.stderr.trim(), new DatabaseVersionError(version).message);
      }
      for (const [index, path] of files.entries()) {
        assert.deepEqual(readFileSync(path), oldBytes[index]);
        assert.equal(statSync(path).mode, oldStats[index].mode);
        assert.equal(statSync(path).mtimeMs, oldStats[index].mtimeMs);
      }
      assert.equal(existsSync(join(root, 'demos')), false);
      assert.equal(existsSync(join(root, 'maps')), false);
    } finally {
      old.close();
      rmSync(root, { recursive: true, force: true });
    }
  }
});

function releasedDatabase(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'cswatch-v11-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const db = new DatabaseSync(join(root, 'replay.db'));
  db.exec(readFileSync(new URL('./fixtures/schema-v0.1.0.sql', import.meta.url), 'utf8'));
  db.exec("INSERT INTO users(id,username,created_at) VALUES('member','alice',1)");
  db.close();
  return root;
}

const backups = (root: string) =>
  readdirSync(root).filter((name) => name.startsWith('replay.db.before-v'));
const to12 = {
  version: 12,
  steps: {
    12(db: DatabaseSync): undefined {
      db.exec('ALTER TABLE users ADD COLUMN migrated INTEGER DEFAULT 1');
    },
  },
};

test('a v0.1.0 installation upgrades to the production schema with its data', (t) => {
  const root = releasedDatabase(t);
  const upgraded = new Store(root);
  const fresh = new Store(join(root, 'fresh'));
  try {
    assert.equal(upgraded.one('PRAGMA user_version')?.user_version, databaseVersion);
    assert.equal(upgraded.one("SELECT username FROM users WHERE id='member'")?.username, 'alice');
    assert.deepEqual(upgraded.all('PRAGMA foreign_key_check'), []);
    const objects = 'SELECT type,name,tbl_name FROM sqlite_schema ORDER BY name';
    assert.deepEqual(upgraded.all(objects), fresh.all(objects));
    for (const { name } of fresh.all("SELECT name FROM sqlite_schema WHERE type='table'")) {
      const columns = 'SELECT * FROM pragma_table_xinfo(?)';
      assert.deepEqual(upgraded.all(columns, name), fresh.all(columns, name), name);
    }
  } finally {
    upgraded.close();
    fresh.close();
  }
});

test('migration snapshots include committed WAL and are private, reopenable and taken once', (t) => {
  const root = releasedDatabase(t);
  const writer = new DatabaseSync(join(root, 'replay.db'));
  try {
    writer.exec("PRAGMA journal_mode=WAL; INSERT INTO settings VALUES('recent',42)");
    const migrated = new Store(root, to12);
    try {
      assert.equal(migrated.one('PRAGMA user_version')?.user_version, 12);
      assert.equal(migrated.one("SELECT migrated FROM users WHERE username='alice'")?.migrated, 1);
    } finally {
      migrated.close();
    }
    new Store(root, to12).close();
    // The main header can still be v11 while a newer commit is in the WAL.
    assert.throws(() => new Store(root, { version: 11, steps: {} }), /downgrades are unsupported/);
    const files = backups(root);
    assert.equal(files.length, 1);
    const path = join(root, files[0]);
    assert.equal(statSync(path).mode & 0o777, 0o600);
    const backup = new DatabaseSync(path, { readOnly: true });
    try {
      assert.equal(backup.prepare('PRAGMA user_version').get()?.user_version, 11);
      assert.equal(
        backup.prepare("SELECT value FROM settings WHERE key='recent'").get()?.value,
        42,
      );
      assert.throws(() => backup.prepare('SELECT migrated FROM users'), /no such column/);
    } finally {
      backup.close();
    }
  } finally {
    writer.close();
  }
});

test('a backup failure stops before the first migration', (t) => {
  const root = releasedDatabase(t);
  mkdirSync(join(root, 'replay.db.migration-backup.partial'));
  assert.throws(() => new Store(root, to12), /migration-backup.partial/);
  const original = new DatabaseSync(join(root, 'replay.db'));
  try {
    assert.equal(original.prepare('PRAGMA user_version').get()?.user_version, 11);
    assert.throws(() => original.prepare('SELECT migrated FROM users'), /no such column/);
    assert.deepEqual(backups(root), []);
  } finally {
    original.close();
  }
});

test('a failing step or invalid foreign key rolls back the entire upgrade and bounds backups on retry', (t) => {
  const root = releasedDatabase(t);
  const operatorFile = join(root, 'replay.db.before-v11-manual');
  writeFileSync(operatorFile, 'operator');
  for (let attempt = 0; attempt < 5; attempt++) {
    const broken = {
      version: 13,
      steps: {
        ...to12.steps,
        13(db: DatabaseSync): undefined {
          assert.equal(db.prepare('PRAGMA user_version').get()?.user_version, 12);
          if (attempt === 0) throw new Error('test step failed');
          if (attempt === 1) {
            db.exec(
              'PRAGMA ignore_check_constraints=ON; UPDATE users SET profile_required=2; PRAGMA ignore_check_constraints=OFF',
            );
            return;
          }
          db.exec(
            "PRAGMA defer_foreign_keys=ON; INSERT INTO identities VALUES('provider','subject','missing')",
          );
        },
      },
    };
    assert.throws(
      () => new Store(root, broken),
      [/test step failed/, /integrity check/][attempt] ?? /foreign key check/,
    );
    const original = new DatabaseSync(join(root, 'replay.db'));
    try {
      assert.equal(original.prepare('PRAGMA user_version').get()?.user_version, 11);
      assert.equal(original.prepare('SELECT username FROM users').get()?.username, 'alice');
      assert.throws(() => original.prepare('SELECT migrated FROM users'), /no such column/);
    } finally {
      original.close();
    }
  }
  assert.equal(backups(root).length, 4);
  assert.equal(readFileSync(operatorFile, 'utf8'), 'operator');
});

test('two starting processes serialize migration and use the same upgraded schema', async (t) => {
  const root = releasedDatabase(t);
  const writer = new DatabaseSync(join(root, 'replay.db'));
  writer.exec('BEGIN IMMEDIATE');
  const script = `
    import {Store} from './src/db.ts';
    console.log('opening');
    const store = new Store(process.argv[1], {version:12,steps:{
      12(db) { db.exec("INSERT INTO settings VALUES('only-once',1)") }
    }});
    if (store.one("SELECT value FROM settings WHERE key='only-once'")?.value!==1) process.exitCode=1;
    store.close();
  `;
  const children = Array.from({ length: 2 }, () => {
    const child = spawn(process.execPath, [
      '--import',
      'tsx',
      '--input-type=module',
      '-e',
      script,
      root,
    ]);
    let stderr = '';
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    const opening = new Promise<void>((resolve, reject) => {
      child.stdout.once('data', () => resolve());
      child.once('error', reject);
      child.once('exit', () => reject(new Error(stderr || 'child exited before opening')));
    });
    const done = new Promise<void>((resolve, reject) => {
      child.once('error', reject);
      child.once('close', (code) =>
        code === 0 ? resolve() : reject(new Error(stderr || 'startup failed')),
      );
    });
    return { opening, done };
  });
  const done = Promise.all(children.map((child) => child.done));
  try {
    await Promise.race([Promise.all(children.map((child) => child.opening)), done]);
  } finally {
    writer.exec('COMMIT');
    writer.close();
  }
  await done;
  assert.equal(backups(root).length, 1);
});
