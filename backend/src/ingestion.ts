import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { Store } from './db.js';
import { now } from './db.js';
import type { Config } from './config.js';
import { demoWriteTimeoutMs, globalDemoStorage, removeDemoFiles } from './demo-deletion.js';
import { HttpError, token } from './security.js';
export { validateMagic } from './demo-format.js';
export function reserve(
  db: Store,
  c: Config,
  owner: string,
  name: string,
  source: string,
  matchId: string | null = null,
  sourceRef: string | null = null,
  authorize?: (writeExpiresAt: number) => string | void,
) {
  const id = token().slice(0, 32);
  // The row reserves the most this upload may write: the upload limit, or less when the
  // owner's or the instance's remaining storage is smaller. Callers stop at `maxBytes`.
  let size = c.maxUploadMb * 1024 ** 2;
  const folder = join(db.root, 'demos', id);
  const writeExpiresAt = Date.now() + demoWriteTimeoutMs;
  let created = false;
  try {
    db.transaction(() => {
      const anonymousGrantHash = authorize?.(writeExpiresAt);
      if (db.one('SELECT 1 FROM pending_demo_deletions WHERE id=?', id))
        throw new HttpError(503, 'Demo storage is unavailable.');
      if (
        sourceRef &&
        db.one(
          "SELECT 1 FROM demos WHERE owner_id=? AND source_ref=? AND (status!='failed' OR source_ref NOT LIKE 'steam:%')",
          owner,
          sourceRef,
        )
      )
        throw sourceRef.startsWith('steam:')
          ? new HttpError(
              409,
              'This Steam demo has already been added.',
              undefined,
              'steam_already_added',
            )
          : new HttpError(409, 'This FACEIT demo has already been added.');

      const u = db.one(
        'SELECT count(*) AS n,coalesce(sum(size),0) AS size FROM demos WHERE owner_id=?',
        owner,
      )!;
      const ownerRoom = c.userStorageMb * 1024 ** 2 - u.size;
      if (u.n >= c.userDemoLimit || ownerRoom <= 0)
        throw new HttpError(
          413,
          'Your storage limit has been reached. Delete a demo before uploading.',
          undefined,
          sourceRef?.startsWith('steam:') ? 'steam_storage_limit' : undefined,
        );
      const instanceRoom = c.globalStorageMb * 1024 ** 2 - globalDemoStorage(db);
      if (instanceRoom <= 0)
        throw new HttpError(503, 'Demo storage is full. Delete an older demo or try again later.');
      size = Math.min(size, ownerRoom, instanceRoom);
      db.run(
        'INSERT INTO demos(id,owner_id,name,source,status,size,created_at,faceit_match_id,source_ref) VALUES(?,?,?,?,?,?,?,?,?)',
        id,
        owner,
        name,
        source,
        'uploading',
        size,
        now(),
        matchId,
        sourceRef,
      );
      if (anonymousGrantHash)
        db.run(
          'INSERT INTO guest_upload_grants(demo_id,original_hash,session_hash,expires_at_ms) VALUES(?,?,?,?)',
          id,
          anonymousGrantHash,
          anonymousGrantHash,
          writeExpiresAt,
        );
      try {
        mkdirSync(folder, { mode: 0o700 });
        created = true;
      } catch {
        throw new HttpError(503, 'Demo storage is unavailable.');
      }
    });
  } catch (error) {
    if (created) rmSync(folder, { recursive: true, force: true });
    throw error;
  }
  return { id, folder, writeExpiresAt, maxBytes: size };
}
/** Upload and provider pipelines call this only after their file descriptor
 * closes, or when no file was opened. Keep the reservation on storage failure. */
export function abandonUpload(db: Store, id: string) {
  db.transaction(() => {
    const demo = db.one('SELECT status FROM demos WHERE id=?', id);
    if (demo && demo.status !== 'uploading') return;
    removeDemoFiles(db, id);
    db.run('DELETE FROM demos WHERE id=?', id);
    db.run('DELETE FROM pending_demo_deletions WHERE id=?', id);
  });
}

/** The demo access rule: the owner (a member or a guest browser) always, anyone else only
 * while the demo is shared and the caller does not need ownership. */
export function canOpenDemo(
  d: Record<string, unknown>,
  user: { id: string } | null,
  ownerOnly = false,
  guest?: { id: string } | null,
) {
  return user?.id === d.owner_id || guest?.id === d.owner_id || (!ownerOnly && !!d.public);
}

export function accessDemo(
  db: Store,
  id: string,
  user: { id: string } | null,
  ownerOnly = false,
  guest?: { id: string } | null,
) {
  const d = db.one('SELECT * FROM demos WHERE id=?', id);
  if (!d || !canOpenDemo(d, user, ownerOnly, guest)) throw new HttpError(404, 'Demo not found.');
  return d;
}
