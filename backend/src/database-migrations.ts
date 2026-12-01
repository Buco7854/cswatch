import { DatabaseSync } from 'node:sqlite';
import {
  closeSync,
  openSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  unlinkSync,
} from 'node:fs';
import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { syncDirectory } from './directory-sync.js';

export const firstReleasedVersion = 11;
export const databaseVersion = 11;
export type MigrationSteps = Readonly<Partial<Record<number, (db: DatabaseSync) => undefined>>>;
export const migrations: MigrationSteps = {};

export class DatabaseVersionError extends Error {
  constructor(version?: number, target = databaseVersion) {
    super(
      version !== undefined && version > target
        ? `Database schema v${version} is newer than supported v${target}. Database downgrades are unsupported.`
        : 'Unsupported database schema. Start cswatch with an empty data directory.',
    );
  }
}

function backupDatabase(path: string, version: number) {
  const root = realpathSync(dirname(path));
  const live = realpathSync(path);
  const name = `replay.db.before-v${version}-${Date.now()}-${randomUUID()}`;
  // The writer lock also gives this process sole ownership of the staging file.
  const staging = join(root, 'replay.db.migration-backup.partial');
  if (staging === live) throw new Error('Migration backup path points to the live database.');
  const reader = new DatabaseSync(path, { readOnly: true });
  try {
    rmSync(staging, { force: true });
    closeSync(openSync(staging, 'wx', 0o600));
    // VACUUM cannot run on the connection holding the transaction. This
    // reader sees the last committed snapshot, including uncheckpointed WAL.
    reader.exec('PRAGMA synchronous=FULL');
    reader.prepare('VACUUM INTO ?').run(staging);
    renameSync(staging, join(root, name));
    syncDirectory(root);
  } finally {
    reader.close();
    rmSync(staging, { force: true });
  }
  console.info('Database migration backup:', join(root, name));
  const owned = /^replay\.db\.before-v\d+-(\d{13})-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
  const older = readdirSync(root, { withFileTypes: true })
    .filter(
      (entry) =>
        entry.isFile() &&
        entry.name !== name &&
        join(root, entry.name) !== live &&
        owned.test(entry.name),
    )
    .map((entry) => ({ name: entry.name, timestamp: Number(owned.exec(entry.name)![1]) }))
    .sort((a, b) => b.timestamp - a.timestamp);
  for (const backup of older.slice(2)) unlinkSync(join(root, backup.name));
}

/** The caller holds BEGIN IMMEDIATE from the version read through commit. */
export function migrateDatabase(
  db: DatabaseSync,
  path: string,
  from: number,
  target: number,
  steps: MigrationSteps,
) {
  if (from < firstReleasedVersion || from > target) throw new DatabaseVersionError(from, target);
  backupDatabase(path, from);
  for (let version = from + 1; version <= target; version++) {
    const apply = steps[version];
    if (!apply) throw new Error(`Missing database migration to v${version}.`);
    apply(db);
    db.exec(`PRAGMA user_version=${version}`);
  }
  if (db.prepare('PRAGMA foreign_key_check').get())
    throw new Error('Database migration failed the foreign key check.');
  if (db.prepare('PRAGMA quick_check(1)').get()?.quick_check !== 'ok')
    throw new Error('Database migration failed the integrity check.');
}
