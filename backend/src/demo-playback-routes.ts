import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { createReadStream, existsSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import type { Config } from './config.js';
import type { Store } from './db.js';
import { HttpError, rateLimit, requireUser } from './security.js';
import { accessDemo } from './ingestion.js';
import { captionArtifactName } from './captions.js';
import { requeueTranscription } from './transcription-worker.js';
import { replayLimits, replayVersion } from './replay-limits.js';

function sendReplayFile(
  reply: FastifyReply,
  path: string,
  missingStatus: number,
  missingMessage: string,
) {
  if (!existsSync(path)) throw new HttpError(missingStatus, missingMessage);
  return reply
    .type('application/json')
    .header('Content-Encoding', 'gzip')
    .send(createReadStream(path));
}

export function demoPlaybackRoutes(
  app: FastifyInstance,
  db: Store,
  c: Config,
  revalidatePrincipal: (r: FastifyRequest) => void,
) {
  const requireReplay = (demo: ReturnType<typeof accessDemo>) => {
    let version: unknown;
    try {
      version = JSON.parse(demo.metadata || '{}')?.replayVersion;
    } catch {
      /* Invalid metadata cannot establish a playable replay. */
    }
    if (demo.status !== 'ready' || version !== replayVersion)
      throw new HttpError(409, 'This demo is not ready.');
  };
  app.get<{ Params: { id: string } }>('/api/demos/:id/playback', async (r, reply) => {
    const d = accessDemo(db, r.params.id, r.user, false, r.guest);
    requireReplay(d);
    const path = join(db.root, 'demos', d.id, 'manifest.json.gz');
    return sendReplayFile(reply, path, 404, 'Replay file not found.');
  });
  app.get<{ Params: { id: string } }>('/api/demos/:id/captions', async (r, reply) => {
    const demo = accessDemo(db, r.params.id, r.user, false, r.guest);
    requireReplay(demo);
    const status = demo.transcription_status;
    if (status === 'ready' && demo.transcription_artifact) {
      let name: string;
      try {
        name = captionArtifactName(demo.transcription_artifact);
      } catch {
        throw new HttpError(503, 'Subtitles are temporarily unavailable.');
      }
      const path = join(db.root, 'demos', demo.id, name);
      return sendReplayFile(reply, path, 503, 'Subtitles are temporarily unavailable.');
    }
    return { status, cues: [] };
  });
  app.post<{ Params: { id: string } }>('/api/demos/:id/captions/retry', async (r, reply) => {
    const user = requireUser(r),
      demo = accessDemo(db, r.params.id, user, true);
    requireReplay(demo);
    rateLimit(db, r, 'subtitle-retry', 3, 3600, user.id);
    z.object({})
      .strict()
      .parse(r.body ?? {});
    const result = requeueTranscription(db, c, demo, () => revalidatePrincipal(r));
    db.audit(user.id, 'captions.requeued');
    reply.code(result.status === 'queued' ? 202 : 200);
    return result;
  });
  app.get<{ Params: { id: string; index: string } }>(
    '/api/demos/:id/playback/chunks/:index',
    async (r, reply) => {
      const d = accessDemo(db, r.params.id, r.user, false, r.guest);
      requireReplay(d);
      if (
        !/^(0|[1-9]\d{0,2})$/.test(r.params.index) ||
        Number(r.params.index) >= replayLimits.chunks
      )
        throw new HttpError(404, 'Replay chunk not found.');
      const path = join(db.root, 'demos', d.id, 'chunks', `${r.params.index}.json.gz`);
      return sendReplayFile(reply, path, 404, 'Replay chunk not found.');
    },
  );
}
