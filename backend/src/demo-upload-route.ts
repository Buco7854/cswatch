import type { FastifyInstance } from 'fastify';
import { createWriteStream } from 'node:fs';
import { join, basename } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { z } from 'zod';
import type { Config } from './config.js';
import type { Store } from './db.js';
import { HttpError, chargeBudgets, currentUser, requireSession, requireUser } from './security.js';
import { faceitId } from './match-library.js';
import { abandonUpload, reserve, validateMagic } from './ingestion.js';
import { demoWriteTimeoutMs } from './demo-deletion.js';
import type { providerRoutes } from './providers.js';
import { currentGuest, currentReservedGuest } from './guest.js';

export function demoUploadRoute(
  app: FastifyInstance,
  db: Store,
  c: Config,
  providers: Awaited<ReturnType<typeof providerRoutes>>,
) {
  app.post('/api/demos', async (r, reply) => {
    const u = r.user || r.guest || requireUser(r);
    const { steam_match, faceit_match } = z
      .object({
        faceit_match: faceitId.optional(),
        steam_match: z
          .string()
          .regex(/^[1-9]\d{0,19}$/)
          .optional(),
      })
      .parse(r.query);
    if (steam_match && faceit_match) throw new HttpError(400, 'Choose one match for this upload.');
    const operation = faceit_match ? providers.operationFor(requireUser(r).id) : undefined;
    try {
      const faceit = faceit_match
        ? await providers.verifyFaceitUpload(r, requireUser(r), faceit_match)
        : undefined;
      const anonymousUpload = !r.user && r.authSession?.stage === 'anonymous';
      function checkUploadOwner(reservedDemo?: string) {
        if (faceit) {
          providers.revalidateFaceit(r, requireUser(r), faceit.subject);
          if (operation?.signal.aborted)
            throw new HttpError(409, 'The FACEIT connection changed. Try again.');
        }
        const live = r.user
          ? currentUser(db, r, c)
          : anonymousUpload && reservedDemo
            ? currentReservedGuest(db, r, c, reservedDemo)
            : currentGuest(db, r, c);
        if (!live || live.id !== u.id || live.csrf !== u.csrf)
          throw new HttpError(401, 'Session expired. Refresh the page and try again.');
        if (
          steam_match &&
          (!r.user ||
            !db.one(
              'SELECT 1 FROM steam_matches WHERE user_id=? AND match_id=?',
              u.id,
              steam_match,
            ))
        )
          throw new HttpError(404, 'This Steam match is no longer in your history.');
      }
      checkUploadOwner();
      const uploadMb = r.user ? c.maxUploadMb : Math.min(c.maxUploadMb, c.guestStorageMb),
        file = await r.file({ limits: { fileSize: uploadMb * 1024 ** 2 } });
      const formats = steam_match
        ? {
            extensions: ['.dem', '.dem.zst', '.dem.bz2'],
            choose: 'Choose a .dem, .dem.zst or .dem.bz2 file.',
            unsupported: 'Only .dem, .dem.zst and .dem.bz2 files are supported for Steam matches.',
          }
        : faceit
          ? {
              extensions: ['.dem', '.dem.zst', '.dem.gz'],
              choose: 'Choose a .dem, .dem.zst or .dem.gz file.',
              unsupported:
                'Only .dem, .dem.zst and .dem.gz files are supported for FACEIT matches.',
            }
          : {
              extensions: ['.dem', '.dem.zst'],
              choose: 'Choose a .dem or .dem.zst file.',
              unsupported: 'Only .dem and .dem.zst files are supported.',
            };
      if (!file) throw new HttpError(400, formats.choose);
      const filename = basename(file.filename),
        lower = filename.toLowerCase(),
        suffix = formats.extensions.find((candidate) => lower.endsWith(candidate));
      if (!suffix) {
        file.file.resume();
        throw new HttpError(400, formats.unsupported);
      }
      const ext = suffix.slice(suffix.lastIndexOf('.'));
      const name =
        filename.length > 120
          ? filename.slice(0, 120 - suffix.length) + filename.slice(-suffix.length)
          : filename;
      const quota = r.user
        ? c
        : {
            ...c,
            maxUploadMb: uploadMb,
            userDemoLimit: c.guestDemoLimit,
            userStorageMb: c.guestStorageMb,
          };
      checkUploadOwner();
      const { id, folder, writeExpiresAt, maxBytes } = reserve(
        db,
        quota,
        u.id,
        name,
        r.user ? 'upload' : 'guest',
        null,
        steam_match ? 'steam:' + steam_match : null,
        (deadline) => {
          checkUploadOwner();
          if (r.user) return;
          const browser = anonymousUpload ? requireSession(db, r, c, ['anonymous']) : null;
          if (browser && browser.expires_at * 1000 < deadline)
            throw new HttpError(409, 'Could not start a private upload. Try again.');
          chargeBudgets(db, r, [['guest-upload', c.guestDemoLimit, 86400, u.id]]);
          return browser?.token_hash;
        },
      );
      const deadline = AbortSignal.timeout(
        Math.max(1, Math.min(demoWriteTimeoutMs, writeExpiresAt - Date.now())),
      );
      const signal = operation ? AbortSignal.any([operation.signal, deadline]) : deadline;
      let size = 0;
      // The reservation may be smaller than the upload limit when little storage remains.
      const withinReservation = new Transform({
        transform(chunk: Buffer, _encoding, done) {
          size += chunk.length;
          done(
            size > maxBytes
              ? new HttpError(
                  413,
                  'Your storage limit has been reached. Delete a demo before uploading.',
                )
              : null,
            chunk,
          );
        },
      });
      try {
        await pipeline(
          file.file,
          withinReservation,
          createWriteStream(join(folder, 'input' + ext), { mode: 0o600 }),
          { signal },
        );
        if (file.file.truncated) throw new HttpError(413, 'Demo exceeds the upload limit.');
        validateMagic(join(folder, 'input' + ext), ext);
        db.transaction(() => {
          if (Date.now() >= writeExpiresAt)
            throw new HttpError(408, 'The upload timed out. Try again.');
          checkUploadOwner(id);
          const updated = db.run(
            "UPDATE demos SET status='queued',size=?,source_ref=?,source=?,faceit_match_id=?,metadata=? WHERE id=? AND owner_id=? AND status='uploading'",
            size,
            steam_match ? 'steam:' + steam_match : null,
            faceit ? 'faceit' : r.user ? 'upload' : 'guest',
            faceit_match ?? null,
            faceit
              ? JSON.stringify({ faceitMatch: faceit.summary, faceitSubject: faceit.subject })
              : null,
            id,
            u.id,
          );
          if (updated.changes !== 1) throw new HttpError(409, 'Upload is no longer active.');
          if (anonymousUpload) db.run('DELETE FROM guest_upload_grants WHERE demo_id=?', id);
        });
      } catch (e) {
        abandonUpload(db, id);
        if (operation?.signal.aborted)
          throw new HttpError(409, 'The FACEIT connection changed. Try again.');
        if (deadline.aborted) throw new HttpError(408, 'The upload timed out. Try again.');
        throw e;
      }
      db.audit(r.user?.id ?? null, 'demo.uploaded');
      reply.code(202);
      return { id };
    } finally {
      operation?.finish();
    }
  });
}
