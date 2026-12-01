import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Store } from './db.js';
import { HttpError, chargeBudgets, requireUser, token } from './security.js';
import { accessDemo } from './ingestion.js';

/** Private notes per member and demo; the demo's own deletion removes them. */
export const bookmarkLimit = 500;

export function bookmarkRoutes(
  app: FastifyInstance,
  db: Store,
  revalidatePrincipal: (r: FastifyRequest) => void,
) {
  app.get<{ Params: { id: string } }>('/api/demos/:id/bookmarks', async (r) => {
    const u = requireUser(r);
    accessDemo(db, r.params.id, u);
    return db.all(
      'SELECT id,tick,label FROM bookmarks WHERE demo_id=? AND user_id=? ORDER BY tick',
      r.params.id,
      u.id,
    );
  });
  app.post<{ Params: { id: string } }>('/api/demos/:id/bookmarks', (r, reply) =>
    db.transaction(() => {
      revalidatePrincipal(r);
      const u = requireUser(r),
        d = accessDemo(db, r.params.id, u),
        b = z
          .object({
            tick: z.number().int().min(0).max(1e8),
            label: z.string().trim().min(1).max(100),
          })
          .parse(r.body),
        summary = JSON.parse(d.metadata || '{}');
      if (d.status !== 'ready' || b.tick < summary.firstTick || b.tick > summary.lastTick)
        throw new HttpError(400, 'Bookmark is outside this demo.');
      chargeBudgets(db, r, [['bookmarks', 100, 3600, u.id]]);
      const notes = db.one(
        'SELECT count(*) AS n FROM bookmarks WHERE demo_id=? AND user_id=?',
        d.id,
        u.id,
      )!.n;
      if (notes >= bookmarkLimit)
        throw new HttpError(409, 'This demo already has the maximum number of notes.');
      const id = token().slice(0, 32);
      db.run('INSERT INTO bookmarks VALUES(?,?,?,?,?)', id, d.id, u.id, b.tick, b.label);
      reply.code(201);
      return { id, ...b };
    }),
  );
  app.delete<{ Params: { id: string } }>('/api/bookmarks/:id', (r) =>
    db.transaction(() => {
      revalidatePrincipal(r);
      const u = requireUser(r);
      db.run('DELETE FROM bookmarks WHERE id=? AND user_id=?', r.params.id, u.id);
      return { ok: true };
    }),
  );
}
