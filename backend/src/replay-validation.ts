import { lstatSync, readFileSync, opendirSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import type { PlaybackManifest } from '../../shared/playback.js';
import { isRecordedUtilityThrow } from './player-input.js';
import { gameplaySoundLimits } from './gameplay-sounds.js';
import { validSmokeTracks } from './smoke-state-wire.js';
import { validGaitHistory } from './replay-gait-history.js';
import { validMapBreakables, validMapDoors, validMapVisibility } from './map-breakables-wire.js';
import { validInfernoBank } from './inferno-state-wire.js';
import { aimBoundary, decodeAimChunk } from './aim-track-wire.js';
import { ItemArtifactValidator } from './item-state-replay.js';
import { replayLimits } from './replay-limits.js';
import { chunkSchema, manifestSchema } from './replay-schema.js';

function regularFile(path: string, limit: number) {
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.nlink !== 1 || stat.size < 1 || stat.size > limit)
    throw new Error('Invalid replay artifact');
  return stat.size;
}
/** Native child output is untrusted. Validate and bound it before publishing any artifact. */
export function validateReplayArtifacts(folder: string): {
  files: string[];
  bytes: number;
  manifest: PlaybackManifest;
} {
  const files = ['manifest.json.gz'];
  let bytes = regularFile(join(folder, files[0]), replayLimits.manifestBytes);
  const decode = (path: string, max: number) =>
    gunzipSync(readFileSync(path), { maxOutputLength: max });
  const manifest = manifestSchema.parse(
    JSON.parse(decode(join(folder, files[0]), replayLimits.manifestBytes).toString('utf8')),
  );
  if (
    manifest.smokeTracks !== undefined &&
    !validSmokeTracks(manifest.smokeTracks, manifest.lastTick)
  )
    throw new Error('Invalid recorded smoke bank');
  if (
    manifest.mapVisibility !== undefined &&
    !validMapVisibility(manifest.mapVisibility, manifest.lastTick)
  )
    throw new Error('Invalid recorded map visibility');
  if (manifest.mapDoors !== undefined && !validMapDoors(manifest.mapDoors, manifest.lastTick))
    throw new Error('Invalid recorded map doors');
  if (
    manifest.mapBreakables !== undefined &&
    !validMapBreakables(manifest.mapBreakables, manifest.lastTick)
  )
    throw new Error('Invalid recorded map breakables');
  if (manifest.infernos !== undefined && !validInfernoBank(manifest.infernos, manifest.lastTick))
    throw new Error('Invalid recorded inferno bank');
  if (
    manifest.firstTick > manifest.lastTick ||
    manifest.chunks[0].startTick !== manifest.firstTick ||
    manifest.chunks.at(-1)!.endTick !== manifest.lastTick
  )
    throw new Error('Invalid replay bounds');
  if (manifest.mapIdentity && manifest.mapIdentity.map !== manifest.map)
    throw new Error('Recorded map identity does not match replay map');
  const actors = new Set(manifest.players.map((player) => player.id));
  if (
    manifest.gaitHistory !== undefined &&
    !validGaitHistory(
      manifest.gaitHistory,
      actors,
      manifest.firstTick,
      manifest.lastTick,
      manifest.tickRate,
    )
  )
    throw new Error('Invalid recorded gait history');
  if (manifest.agentDeaths?.length) {
    const deathEvents = new Set(
      manifest.events
        .filter((event) => event.type === 'player_death' && typeof event.user_steamid === 'string')
        .map((event) => event.user_steamid + ':' + event.tick),
    );
    if (
      manifest.agentDeaths.some(
        ({ id, tick }) =>
          !actors.has(id) ||
          tick < manifest.firstTick ||
          tick > manifest.lastTick ||
          !deathEvents.has(id + ':' + tick),
      )
    )
      throw new Error('Invalid agent death identity or time');
  }
  const strides = new Map<string, number>();
  for (const chunk of manifest.chunks)
    for (const [id, distance] of chunk.stride ?? []) {
      if (!actors.has(id) || distance < (strides.get(id) ?? 0))
        throw new Error('Invalid recorded stride anchor');
      strides.set(id, distance);
    }
  const itemValidator = new ItemArtifactValidator();
  for (const [index, sample] of manifest.crosshairs.samples.entries()) {
    if (
      sample.tick > manifest.lastTick ||
      !actors.has(sample.actor) ||
      (index > 0 && sample.tick < manifest.crosshairs.samples[index - 1].tick)
    )
      throw new Error('Invalid recorded crosshair identity or time');
  }
  for (const [index, sample] of manifest.matchState.samples.entries()) {
    const clock = sample.clock;
    if (
      sample.tick > manifest.lastTick ||
      (index > 0 && sample.tick < manifest.matchState.samples[index - 1].tick) ||
      (clock?.startTick !== undefined &&
        clock.endTick !== undefined &&
        clock.startTick > clock.endTick) ||
      (clock?.pausedAtTick !== undefined &&
        (clock.paused !== true || clock.pausedAtTick > sample.tick)) ||
      (sample.roundNumberSource !== undefined && sample.roundNumber === undefined) ||
      (sample.roundNumberSource === 'completed-counter' &&
        (sample.roundsPlayed === undefined ||
          (sample.roundNumber !== sample.roundsPlayed &&
            sample.roundNumber !== sample.roundsPlayed + 1)))
    )
      throw new Error('Invalid recorded match state time');
  }
  for (const [index, snapshot] of manifest.throwInputs.entries()) {
    const event = manifest.events[snapshot.eventIndex];
    if (
      !event ||
      !isRecordedUtilityThrow(event) ||
      event.tick !== snapshot.tick ||
      snapshot.tick > manifest.lastTick ||
      event.user_steamid !== snapshot.actorId ||
      !actors.has(snapshot.actorId) ||
      (index > 0 && snapshot.eventIndex <= manifest.throwInputs[index - 1].eventIndex)
    )
      throw new Error('Invalid throw input event identity or time');
    if (snapshot.provenance !== 'unavailable') {
      if (
        snapshot.sampleTick > snapshot.tick ||
        (snapshot.provenance !== 'nearby-network' && snapshot.sampleTick !== snapshot.tick) ||
        (snapshot.provenance === 'nearby-network' &&
          snapshot.tick - snapshot.sampleTick > manifest.tickRate) ||
        snapshot.input.source !== (snapshot.provenance === 'event-usercmd' ? 'usercmd' : 'network')
      )
        throw new Error('Invalid throw input provenance or time');
    }
  }
  for (const [index, sample] of manifest.objectives.samples.entries()) {
    if (
      sample.tick > manifest.lastTick ||
      (index > 0 && sample.tick < manifest.objectives.samples[index - 1].tick) ||
      (sample.actor !== undefined && !actors.has(sample.actor))
    )
      throw new Error('Invalid objective state identity or time');
  }
  const chunksDir = lstatSync(join(folder, 'chunks'));
  if (!chunksDir.isDirectory() || chunksDir.isSymbolicLink())
    throw new Error('Invalid replay directory');
  const directory = opendirSync(join(folder, 'chunks'));
  let count = 0;
  try {
    while (directory.readSync()) {
      if (++count > manifest.chunks.length) throw new Error('Unexpected replay files');
    }
  } finally {
    directory.closeSync();
  }
  if (count !== manifest.chunks.length) throw new Error('Missing replay files');
  let rawTotal = 0;
  const soundIdentities = new Map<string, string>();
  let previousAimBoundary: string | undefined;
  for (const [i, info] of manifest.chunks.entries()) {
    if (
      info.index !== i ||
      info.firstFrameTick > info.startTick ||
      info.startTick > info.endTick ||
      (i > 0 && info.startTick !== manifest.chunks[i - 1].endTick)
    )
      throw new Error('Invalid chunk sequence');
    const path = `chunks/${i}.json.gz`;
    bytes += regularFile(join(folder, path), replayLimits.chunkBytes);
    if (bytes > replayLimits.storedBytes) throw new Error('Stored replay limit');
    const json = decode(join(folder, path), replayLimits.chunkBytes);
    rawTotal += json.byteLength;
    if (rawTotal > replayLimits.totalBytes || json.byteLength !== info.bytes)
      throw new Error('Replay size mismatch');
    const chunk = chunkSchema.parse(JSON.parse(json.toString('utf8')));
    const chunkSoundIds = new Set<string>();
    for (const [n, cue] of chunk.sounds.entries()) {
      const serialized = JSON.stringify(cue),
        previous = soundIdentities.get(cue.id);
      if (
        (cue.endTick !== undefined &&
          (cue.endTick < cue.tick || cue.endTick > manifest.lastTick)) ||
        cue.tick < info.firstFrameTick ||
        cue.tick > info.endTick ||
        (cue.actor !== undefined && !actors.has(cue.actor)) ||
        (n > 0 && cue.tick < chunk.sounds![n - 1].tick) ||
        chunkSoundIds.has(cue.id) ||
        (previous !== undefined && previous !== serialized)
      )
        throw Error('Invalid gameplay sound identity or time');
      chunkSoundIds.add(cue.id);
      soundIdentities.set(cue.id, serialized);
      if (soundIdentities.size > gameplaySoundLimits.samples)
        throw Error('Gameplay sound sample limit');
    }
    itemValidator.validate(chunk.itemSamples, info.firstFrameTick, info.endTick, manifest.lastTick);
    if (
      chunk.index !== i ||
      chunk.frames.length !== info.frames ||
      chunk.frames[0].tick !== info.firstFrameTick ||
      chunk.frames.at(-1)!.tick !== info.endTick ||
      !chunk.frames.some((frame) => frame.tick === info.startTick)
    )
      throw new Error('Replay chunk mismatch');
    if (chunk.frames.some((f, n) => n > 0 && f.tick <= chunk.frames[n - 1].tick))
      throw new Error('Unordered replay frames');
    const aim = decodeAimChunk(chunk.aim, info.startTick, info.endTick, actors);
    if (i > 0 && aimBoundary(aim, info.startTick) !== previousAimBoundary)
      throw new Error('Invalid recorded aim boundary');
    previousAimBoundary = aimBoundary(aim, info.endTick);
    files.push(path);
  }
  return { files, bytes, manifest };
}
