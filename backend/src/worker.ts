import {
  copyFileSync,
  chmodSync,
  constants,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  opendirSync,
  renameSync,
  rmSync,
} from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type Store, now, openStoreForStartup } from './db.js';
import { loadConfig, type Config } from './config.js';
import { replayVersion } from './replay-limits.js';
import { captionArtifactName } from './captions.js';
import { syncDirectory } from './directory-sync.js';
import { readMatchPerformance } from './match-performance.js';
import { runParserJob } from './parser-job.js';
import { validateReplayArtifacts } from './replay-validation.js';
import { parserFailureMessages, processingFailure } from './parser-failure.js';
import { cleanupExpiredGuests } from './guest.js';
import {
  cleanupDeletedDemos,
  createDemoScratch,
  enqueueUserDemoDeletion,
  globalDemoStorage,
} from './demo-deletion.js';
import {
  initialTranscriptionStatus,
  maintainTranscriptions,
  processTranscriptionOne,
} from './transcription-worker.js';
export { processTranscriptionOne } from './transcription-worker.js';
// Only a known older format authorizes replacing published artifacts.
const olderReplay = `CASE WHEN json_valid(metadata) THEN
  json_type(metadata,'$.replayVersion')='integer' AND json_extract(metadata,'$.replayVersion') BETWEEN 1 AND ? END`;

export function queueOlderReplays(db: Store) {
  db.run(
    `UPDATE demos SET status='queued', transcription_status='disabled', transcription_job_id=NULL
     WHERE status='ready' AND (${olderReplay})`,
    replayVersion - 1,
  );
}

export async function processOne(db: Store, c: Config) {
  const row = db.transaction(() => {
    const r = db.one(
      `SELECT *, (${olderReplay}) AS reparse FROM demos WHERE status='queued' ORDER BY created_at LIMIT 1`,
      replayVersion - 1,
    );
    if (r) db.run("UPDATE demos SET status='processing',started_at=? WHERE id=?", now(), r.id);
    return r;
  });
  if (!row) return false;
  const folder = join(db.root, 'demos', row.id);
  const stillOwned = () =>
    db.one('SELECT status FROM demos WHERE id=?', row.id)?.status === 'processing';
  let job = '',
    pending = '',
    complete = false,
    chunksPromoted = false,
    manifestPromoted = false;
  let stage = 'input';
  try {
    if (
      row.reparse &&
      (!/^[a-f0-9]{32}$/.test(row.id) ||
        !lstatSync(join(db.root, 'demos')).isDirectory() ||
        !lstatSync(folder).isDirectory())
    )
      throw new Error('Invalid stored demo directory');
    job = createDemoScratch(db, row.id, 'jobs', stillOwned);
    const inputs = ['input.dem', 'input.zst', 'input.gz', 'input.bz2'].filter((name) => {
      try {
        return lstatSync(join(folder, name)).isFile();
      } catch {
        return false;
      }
    });
    if (inputs.length !== 1) throw new Error('Invalid input');
    const input = lstatSync(join(folder, inputs[0]));
    if (input.nlink !== 1 || input.size > c.maxUploadMb * 1024 ** 2)
      throw new Error('Invalid input size');
    copyFileSync(join(folder, inputs[0]), join(job, inputs[0]), constants.COPYFILE_EXCL);
    chmodSync(join(job, inputs[0]), 0o600);
    if (row.reparse) {
      // The old format is already unplayable. Retire only derived files and
      // release their quota after removal, keeping the input and library row.
      db.transaction(() => {
        if (!stillOwned()) throw new Error('Job cancelled before reparse');
        if (row.transcription_artifact)
          rmSync(join(folder, captionArtifactName(row.transcription_artifact)), { force: true });
        rmSync(join(folder, 'manifest.json.gz'), { force: true });
        rmSync(join(folder, 'chunks'), { recursive: true, force: true });
        syncDirectory(folder);
        db.run(
          `UPDATE demos SET size=?, transcription_artifact=NULL, transcription_bytes=0,
          metadata=json_remove(metadata,'$.recordedScore','$.mapIdentity','$.matchPerformance')
          WHERE id=?`,
          input.size,
          row.id,
        );
      });
    }
    stage = 'sandbox';
    // The header names the map within a second; the web starts its preparation from this.
    await runParserJob(
      job,
      c,
      () => !stillOwned(),
      ({ map }) => {
        db.run(
          "UPDATE demos SET map=? WHERE id=? AND status='processing' AND map IS NULL",
          map,
          row.id,
        );
      },
    );
    stage = 'validation';
    const output = validateReplayArtifacts(job);
    const m = output.manifest;
    if (m.sample) throw new Error('Uploaded demos cannot publish synthetic sample data');
    const score = m.matchState?.samples.findLast(
      (sample) => sample.ctScore !== undefined && sample.tScore !== undefined,
    );
    const summary = {
      matchPerformance: readMatchPerformance(job, m.players),
      recordedScore:
        score?.ctScore !== undefined && score?.tScore !== undefined
          ? [score.ctScore, score.tScore]
          : undefined,
      map: m.map,
      mapIdentity: m.mapIdentity,
      duration: (m.lastTick - m.firstTick) / m.tickRate,
      rounds: m.rounds.length,
      players: m.players,
      firstTick: m.firstTick,
      lastTick: m.lastTick,
      warnings: m.warnings,
      replayVersion: m.version,
      communications: m.communications,
      capabilities: m.capabilities,
      // Recorded agent handles; the web publishes the official ones for the asset worker.
      agentModels: m.agentModels ?? [],
    };
    stage = 'publication';
    pending = mkdtempSync(join(folder, '.prepared-'));
    mkdirSync(join(pending, 'chunks'), { mode: 0o700 });
    for (const file of output.files) {
      copyFileSync(join(job, file), join(pending, file), constants.COPYFILE_EXCL);
      chmodSync(join(pending, file), 0o600);
    }
    db.transaction(() => {
      if (!stillOwned()) throw new Error('Job cancelled before publication');
      const user = db.one(
        'SELECT coalesce(sum(size),0) AS bytes FROM demos WHERE owner_id=?',
        row.owner_id,
      )!;
      if (
        user.bytes + output.bytes >
          (db.one('SELECT owner_id FROM guest_sessions WHERE owner_id=?', row.owner_id)
            ? c.guestStorageMb
            : c.userStorageMb) *
            1024 ** 2 ||
        globalDemoStorage(db) + output.bytes > c.globalStorageMb * 1024 ** 2
      )
        throw new Error('Prepared output exceeds storage quota');
      renameSync(join(pending, 'chunks'), join(folder, 'chunks'));
      chunksPromoted = true;
      renameSync(join(pending, 'manifest.json.gz'), join(folder, 'manifest.json.gz'));
      manifestPromoted = true;
      db.run(
        "UPDATE demos SET status='ready',map=?,duration=?,rounds=?,metadata=json_patch(CASE WHEN json_valid(metadata) THEN metadata ELSE '{}' END,?),size=size+?,transcription_status=? WHERE id=? AND status='processing'",
        summary.map,
        summary.duration,
        summary.rounds,
        JSON.stringify(summary),
        output.bytes,
        initialTranscriptionStatus(db, c, m.communications.voice),
        row.id,
      );
    });
    complete = true;
    console.info('Parsed demo', row.id);
  } catch (error) {
    const failure = processingFailure(error, stage);
    db.run(
      "UPDATE demos SET status='failed',error=? WHERE id=? AND status='processing'",
      `[${failure.code}] ${parserFailureMessages[failure.code]}`,
      row.id,
    );
    console.error(
      JSON.stringify({
        level: 'error',
        event: 'demo_processing_failed',
        demoId: row.id,
        stage,
        ...failure,
      }),
    );
  } finally {
    if (!complete) {
      if (chunksPromoted) rmSync(join(folder, 'chunks'), { recursive: true, force: true });
      if (manifestPromoted) rmSync(join(folder, 'manifest.json.gz'), { force: true });
    }
    if (job) rmSync(job, { recursive: true, force: true });
    if (pending) rmSync(pending, { recursive: true, force: true });
  }
  return true;
}
export function housekeeping(db: Store, c: Config) {
  cleanupExpiredGuests(db, c);
  maintainTranscriptions(db, c);
  // Mark interrupted work failed, rather than retrying a malicious crash input forever.
  db.run(
    "UPDATE demos SET status='failed',error='Processing was interrupted. Upload the demo again.' WHERE status='processing' AND started_at<?",
    now() - c.parserTimeoutSeconds - 60,
  );
  db.transaction(() => {
    const stale = db.all(
      "SELECT id,owner_id FROM demos WHERE (status='uploading' AND created_at<?) OR (created_at<? AND ?>0) ORDER BY created_at,id LIMIT 100",
      now() - 3600,
      now() - c.retentionDays * 86400,
      c.retentionDays,
    );
    for (const row of stale) {
      enqueueUserDemoDeletion(db, c, row.owner_id, row.id);
      db.run('DELETE FROM demos WHERE id=?', row.id);
    }
  });
  cleanupDeletedDemos(db);
  // Jobs use independent copies. Recover scratch left by a killed worker without
  // following symlinks or touching another worker's live, bounded job.
  const jobs = join(db.root, 'jobs');
  mkdirSync(jobs, { recursive: true, mode: 0o700 });
  const handle = opendirSync(jobs);
  try {
    for (let entry = handle.readSync(); entry; entry = handle.readSync()) {
      if (!/^[a-f0-9]{32}-[A-Za-z0-9]{6}$/.test(entry.name)) continue;
      const path = join(jobs, entry.name);
      try {
        const info = lstatSync(path);
        if (info.isDirectory() && info.mtimeMs < Date.now() - (c.parserTimeoutSeconds + 60) * 1000)
          rmSync(path, { recursive: true, force: true });
      } catch {
        /* Another worker may have completed cleanup. */
      }
    }
  } finally {
    handle.closeSync();
  }
  sweepExpiredRecords(db);
}

/** Rows that no reader accepts once their deadline passes. Request paths also prune their
 * own tables, but an idle instance still sheds expired secrets and exchanges every minute. */
export const expiringTables = [
  'sessions',
  'auth_states',
  'steam_nonces',
  'rate_limits',
  'anonymous_grant_deliveries',
  'password_resets',
  'recovery_receipts',
  'email_verifications',
  'email_recovery_codes',
  'auth_passkey_challenges',
  'auth_totp_enrollments',
] as const;
export const auditRetentionSeconds = 90 * 86400;
export function sweepExpiredRecords(db: Store, at = Date.now()) {
  const seconds = Math.floor(at / 1000);
  db.transaction(() => {
    for (const table of expiringTables) db.run(`DELETE FROM ${table} WHERE expires_at<?`, seconds);
    db.run('DELETE FROM auth_passkey_enrollments WHERE retain_until<?', seconds);
    db.run('DELETE FROM auth_otp_pacing WHERE expires_at_ms<?', at);
    db.run('DELETE FROM guest_upload_grants WHERE expires_at_ms<?', at);
    db.run('DELETE FROM audit WHERE created_at<?', seconds - auditRetentionSeconds);
  });
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.umask(0o077);
  const c = loadConfig(),
    db = openStoreForStartup(c.dataDir);
  if (c.workerRole !== 'transcription') queueOlderReplays(db);
  if (c.parserSandbox === 'off')
    console.warn(
      'Parser filesystem sandbox is disabled. Only process trusted demos in this development mode.',
    );
  let stop = false,
    lastClean = 0;
  const termination = new AbortController();
  process.on('SIGTERM', () => {
    stop = true;
    termination.abort();
  });
  process.on('SIGINT', () => {
    stop = true;
    termination.abort();
  });
  while (!stop) {
    if (Date.now() - lastClean > 60000) {
      housekeeping(db, c);
      lastClean = Date.now();
    }
    let worked = c.workerRole !== 'transcription' && (await processOne(db, c));
    if (!worked && !stop && c.workerRole !== 'parse')
      worked = await processTranscriptionOne(db, c, termination.signal);
    // A cheap indexed read: a fresh upload starts parsing within half a second.
    if (!worked && !stop) await new Promise((r) => setTimeout(r, 500));
  }
  db.close();
}
