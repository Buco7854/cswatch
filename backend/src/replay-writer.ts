import { writeFileSync, mkdirSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import type { Playback, PlaybackManifest, Grenade, Frame } from '../../shared/playback.js';
import { gameplaySoundLimits } from './gameplay-sounds.js';
import { validSmokeTracks } from './smoke-state-wire.js';
import { encodeGaitHistory } from './replay-gait-history.js';
import { replayAgentDeaths } from './replay-agent-deaths.js';
import { validMapBreakables, validMapDoors, validMapVisibility } from './map-breakables-wire.js';
import { validInfernoBank } from './inferno-state-wire.js';
import { replayStride } from './replay-stride.js';
import { recordedAgentModels } from './agent-model-requests.js';
import type { AimSlices } from './aim-track.js';
import { ItemSliceIndex, itemChunkSampleLimit } from './item-state-replay.js';
import { replayLimits, replayVersion } from './replay-limits.js';

const unavailableSoundCoverage = {
  weapon: 'unavailable',
  footstep: 'unavailable',
  reload: 'unavailable',
  utility: 'unavailable',
  objective: 'unavailable',
  round: 'unavailable',
} as const;

function* grenadeSlice(
  paths: Grenade[],
  start: number,
  end: number,
  primaryStart: number,
  presentationRate: number,
): Generator<Grenade> {
  for (const path of paths) {
    const firstPoint = path.points[0],
      lastPoint = path.points.at(-1);
    if (!firstPoint || !lastPoint || firstPoint.tick > end) continue;
    // Keep the original samples for bounded grenade lifetimes. Smoke entities
    // may still be sampled after detonation, so their raw lifetime can exceed flight.
    if (
      presentationRate > 0 &&
      path.points.length <= 512 &&
      lastPoint.tick - firstPoint.tick <= 32 * presentationRate &&
      lastPoint.tick + 5.25 * presentationRate >= primaryStart
    ) {
      yield path;
      continue;
    }
    if (lastPoint.tick < start) continue;
    const first = path.points.findIndex((p) => p.tick >= start);
    const after = path.points.findIndex((p) => p.tick > end);
    yield {
      ...path,
      points: path.points.slice(Math.max(0, first - 1), after < 0 ? undefined : after + 1),
    };
  }
}

const replayJSON = (value: unknown) =>
  JSON.stringify(value, (_, item) => (typeof item === 'bigint' ? String(item) : item));

/** Preceding samples support movement trails and flash-envelope continuity.
 * The canonical chunk keeps all other metadata for a seek into that time. */
function trailFrame(frame: Frame, combatContext: boolean): Frame {
  return {
    tick: frame.tick,
    players: frame.players.map(
      ({ id, x, y, z, yaw, pitch, health, team, alive, weapon, flash, pawnHandle }) => ({
        id,
        x,
        y,
        z,
        yaw,
        pitch,
        health,
        team,
        alive,
        weapon,
        ...(pawnHandle !== undefined && { pawnHandle }),
        ...(combatContext && flash !== undefined ? { flash } : {}),
      }),
    ),
  };
}

/** Each adjacent chunk shares its boundary frame, preserving interpolation across seeks. */
export async function writeReplay(folder: string, data: Playback, aim?: AimSlices): Promise<void> {
  const limits = [
    'Replay output limit',
    'Stored replay limit',
    'Replay has too many chunks',
    'Replay metadata limit',
  ];
  const written: string[] = [];
  let combatContext = true;
  let droppedAudio = false;
  for (;;) {
    try {
      await writeReplayCore(folder, data, written, combatContext, aim);
      return;
    } catch (error) {
      if (
        (!aim && !combatContext && (data.sounds === undefined || droppedAudio)) ||
        !(error instanceof Error) ||
        !limits.includes(error.message)
      )
        throw error;
      for (const path of written.splice(0)) unlinkSync(path);
      // Downgrade whole recordings so shared boundaries retain consistent coverage.
      if (aim) {
        aim = undefined;
        continue;
      }
      if (combatContext) {
        combatContext = false;
        continue;
      }
      droppedAudio = true;
      data = {
        ...data,
        sounds: [],
        gameplaySounds: {
          coverage: unavailableSoundCoverage,
          truncated: true,
        },
      };
    }
  }
}
async function writeReplayCore(
  folder: string,
  data: Playback,
  written: string[],
  combatContext: boolean,
  aim?: AimSlices,
): Promise<void> {
  if (!data.frames.length) throw new Error('No replay frames');
  const {
    captions: _captions,
    strideAnchor: _anchor,
    frames,
    grenades,
    voice,
    sounds,
    itemSamples,
    ...metadata
  } = data;
  const items = new ItemSliceIndex(itemSamples || []);
  const stride = data.players.length <= 128 ? replayStride(data) : undefined;
  if (frames.length > replayLimits.chunks * replayLimits.chunkFrames + 1)
    throw new Error('Replay has too many chunks');
  // Count one frame at a time, retaining only small numeric prefix sums. A rich
  // frame must not force a speculative many-megabyte chunk string allocation.
  const frameBytes = new Float64Array(frames.length + 1);
  const trailBytes = new Float64Array(frames.length + 1);
  for (let index = 0; index < frames.length; index++) {
    const bytes = Buffer.byteLength(replayJSON(frames[index]));
    if (bytes > replayLimits.chunkBytes) throw new Error('Replay output limit');
    frameBytes[index + 1] = frameBytes[index] + bytes + 1;
    trailBytes[index + 1] =
      trailBytes[index] +
      Buffer.byteLength(replayJSON(trailFrame(frames[index], combatContext))) +
      1;
    if (frameBytes[index + 1] - 1 > replayLimits.totalBytes) throw new Error('Replay output limit');
  }
  const bounds = {
    minX: Infinity,
    minY: Infinity,
    minZ: Infinity,
    maxX: -Infinity,
    maxY: -Infinity,
    maxZ: -Infinity,
  };
  for (const frame of frames)
    for (const player of frame.players) {
      bounds.minX = Math.min(bounds.minX, player.x);
      bounds.maxX = Math.max(bounds.maxX, player.x);
      bounds.minY = Math.min(bounds.minY, player.y);
      bounds.maxY = Math.max(bounds.maxY, player.y);
      bounds.minZ = Math.min(bounds.minZ, player.z);
      bounds.maxZ = Math.max(bounds.maxZ, player.z);
    }
  const manifest: PlaybackManifest = {
    ...metadata,
    version: replayVersion,
    worldBounds: bounds,
    deadTimes: data.deadTimes ?? [],
    warnings: data.warnings ?? [],
    chat: data.chat ?? [],
    communications: data.communications ?? {
      voice: 'absent',
      chat: 'absent',
      captions: 'unavailable',
      unsupportedPackets: 0,
    },
    gameplaySounds: data.gameplaySounds ?? {
      truncated: false,
      coverage: unavailableSoundCoverage,
    },
    objectives: data.objectives ?? { complete: false, samples: [] },
    matchState: data.matchState ?? { complete: false, samples: [] },
    crosshairs: data.crosshairs ?? { complete: false, samples: [] },
    itemState: data.itemState ?? {
      complete: false,
      coverage: { dropped: false, planted: false, projectile: false },
    },
    eventAvailability: data.eventAvailability ?? { player_death: false, player_hurt: false },
    throwInputs: data.throwInputs ?? [],
    capabilities: data.capabilities ?? {
      economy: false,
      equipment: false,
      inventory: false,
      inputButtons: 'unavailable',
      mouseInput: false,
      utilityThrows: false,
      pawnMovement: false,
    },
    firstTick: frames[0].tick,
    lastTick: frames.at(-1)!.tick,
    chunks: [],
    agentDeaths: replayAgentDeaths(data),
    gaitHistory: encodeGaitHistory(data),
    agentModels: recordedAgentModels(frames),
  };

  mkdirSync(join(folder, 'chunks'), { recursive: true, mode: 0o700 });
  let rawTotal = 0,
    storedTotal = 0;
  for (let offset = 0, index = 0; offset < frames.length; index++) {
    if (index >= replayLimits.chunks) throw new Error('Replay has too many chunks');
    const contextStart = Math.max(0, offset - replayLimits.contextFrames);
    const context = frames
      .slice(contextStart, offset)
      .map((frame) => trailFrame(frame, combatContext));
    const itemsAt = items.from(frames[contextStart].tick);
    const overhead = Buffer.byteLength(
      replayJSON({
        version: replayVersion,
        index,
        frames: [],
        grenades: [],
        voice: [],
        sounds: [],
        itemSamples: [],
      }),
    );
    const candidate = (end: number) => {
      let bytes =
        overhead +
        trailBytes[offset] -
        trailBytes[contextStart] +
        frameBytes[end + 1] -
        frameBytes[offset] -
        1;
      if (bytes > replayLimits.chunkBytes) return null;
      const startTick = frames[contextStart].tick,
        endTick = frames[end].tick;
      const aimSlice = aim?.(frames[offset].tick, endTick);
      if (aimSlice === null) return null;
      if (aimSlice) {
        bytes += 7 + Buffer.byteLength(replayJSON(aimSlice)); // ,"aim":
        if (bytes > replayLimits.chunkBytes) return null;
      }
      const paths: Grenade[] = [];
      for (const path of grenadeSlice(
        grenades || [],
        startTick,
        endTick,
        frames[offset].tick,
        combatContext ? data.tickRate : 0,
      )) {
        bytes += Buffer.byteLength(replayJSON(path)) + (paths.length ? 1 : 0);
        if (bytes > replayLimits.chunkBytes) return null;
        paths.push(path);
      }
      const packets: NonNullable<Playback['voice']> = [];
      for (const packet of voice || []) {
        if (packet.tick < Math.max(0, startTick - 128) || packet.tick > endTick + 64) continue;
        bytes += Buffer.byteLength(replayJSON(packet)) + (packets.length ? 1 : 0);
        if (bytes > replayLimits.chunkBytes) return null;
        packets.push(packet);
      }
      const soundSlice = (sounds || []).filter(
        (cue) => cue.tick >= startTick && cue.tick <= endTick,
      );
      if (soundSlice.length > gameplaySoundLimits.chunkSamples) return null;
      for (const [i, cue] of soundSlice.entries()) {
        bytes += Buffer.byteLength(replayJSON(cue)) + (i ? 1 : 0);
        if (bytes > replayLimits.chunkBytes) return null;
      }
      const itemSlice = itemsAt(endTick);
      if (itemSlice.length > itemChunkSampleLimit) return null;
      for (const [itemIndex, sample] of itemSlice.entries()) {
        bytes += Buffer.byteLength(replayJSON(sample)) + (itemIndex ? 1 : 0);
        if (bytes > replayLimits.chunkBytes) return null;
      }
      return {
        end,
        bytes,
        payload: {
          version: replayVersion,
          index,
          frames: [...context, ...frames.slice(offset, end + 1)],
          grenades: paths,
          voice: packets,
          sounds: soundSlice,
          itemSamples: itemSlice,
          ...(aimSlice ? { aim: aimSlice } : {}),
        },
      };
    };
    const maximum = Math.min(frames.length - 1, offset + replayLimits.chunkFrames);
    let selected = candidate(maximum);
    if (!selected) {
      // For a fixed context, frame/trajectory/voice bytes grow with the end tick.
      // Keep the complete context and choose the largest bounded forward slice.
      let low = Math.min(offset + 1, maximum),
        high = maximum - 1;
      while (low <= high) {
        const middle = Math.floor((low + high) / 2),
          part = candidate(middle);
        if (part) {
          selected = part;
          low = middle + 1;
        } else high = middle - 1;
      }
    }
    // Never shrink trail history or omit primary-frame metadata, media or trajectories.
    if (!selected) throw new Error('Replay output limit');
    const { payload, end } = selected;
    const part = payload.frames;
    const json = replayJSON(payload);
    const bytes = Buffer.byteLength(json);
    rawTotal += bytes;
    if (
      bytes !== selected.bytes ||
      bytes > replayLimits.chunkBytes ||
      rawTotal > replayLimits.totalBytes
    )
      throw new Error('Replay output limit');
    const compressed = gzipSync(json);
    storedTotal += compressed.length;
    if (storedTotal > replayLimits.storedBytes) throw new Error('Stored replay limit');
    writeFileSync(join(folder, 'chunks', `${index}.json.gz`), compressed, {
      mode: 0o600,
      flag: 'wx',
    });
    written.push(join(folder, 'chunks', `${index}.json.gz`));
    manifest.chunks.push({
      index,
      startTick: frames[offset].tick,
      firstFrameTick: part[0].tick,
      endTick: part.at(-1)!.tick,
      frames: part.length,
      bytes,
      ...(stride ? { stride: stride(offset) } : {}),
    });
    // The shared boundary becomes the next start; the final boundary needs no
    // singleton tail chunk, including when the complete replay has one frame.
    if (end === frames.length - 1) break;
    offset = end;
  }
  if (!validSmokeTracks(manifest.smokeTracks, manifest.lastTick)) delete manifest.smokeTracks;
  if (!validInfernoBank(manifest.infernos, manifest.lastTick)) delete manifest.infernos;
  if (!validMapDoors(manifest.mapDoors, manifest.lastTick)) delete manifest.mapDoors;
  if (!validMapBreakables(manifest.mapBreakables, manifest.lastTick)) delete manifest.mapBreakables;
  if (!validMapVisibility(manifest.mapVisibility, manifest.lastTick)) delete manifest.mapVisibility;
  let json = replayJSON(manifest);
  // Drop optional evidence in priority order, rechecking the encoded size after each removal.
  for (const field of [
    'mapVisibility',
    'mapDoors',
    'mapBreakables',
    'gaitHistory',
    'agentDeaths',
    'infernos',
  ] as const) {
    if (manifest[field] && Buffer.byteLength(json) > replayLimits.manifestBytes) {
      delete manifest[field];
      json = replayJSON(manifest);
    }
  }
  if (stride && Buffer.byteLength(json) > replayLimits.manifestBytes) {
    for (const info of manifest.chunks) delete info.stride;
    json = replayJSON(manifest);
  }
  if (manifest.smokeTracks && Buffer.byteLength(json) > replayLimits.manifestBytes) {
    delete manifest.smokeTracks;
    json = replayJSON(manifest);
  }
  if (Buffer.byteLength(json) > replayLimits.manifestBytes)
    throw new Error('Replay metadata limit');
  writeFileSync(join(folder, 'manifest.json.gz'), gzipSync(json), { mode: 0o600, flag: 'wx' });
  written.push(join(folder, 'manifest.json.gz'));
}
