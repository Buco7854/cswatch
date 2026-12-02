import { z } from 'zod';
import { opusDuration } from './voice-packets.js';
import { crosshairCodePattern } from './crosshairs.js';
import { gameplaySoundRegistry } from './gameplay-sound-registry.js';
import { gameplaySoundLimits } from './gameplay-sounds.js';
import { mapIdentitySchema } from './map-identity.js';
import type { SmokeTrack } from '../../shared/smoke-state.mjs';
import type { GaitHistory } from '../../shared/agent-gait-history.mjs';
import type { AgentDeathAnchor } from '../../shared/agent-deaths.mjs';
import { validAgentDeaths } from './replay-agent-deaths.js';
import type { MapBreakable, MapDoor, MapVisibility } from '../../shared/map-breakables.mjs';
import type { InfernoBank } from '../../shared/inferno-state.mjs';
import { agentModelLimits } from './agent-model-requests.js';
import { recordedReloadTickLimit } from './parser-fields.js';
import { itemSampleSchema, itemChunkSampleLimit } from './item-state-replay.js';
import { replayLimits, replayVersion } from './replay-limits.js';

const tick = z
  .number()
  .int()
  .min(0)
  .max(64 * 60 * 180);
const coordinate = z.number().finite().min(-1e7).max(1e7);
const objectiveDeadline = z
  .number()
  .finite()
  .min(0)
  .max(64 * 60 * 360);
const objectiveDuration = z.number().finite().positive().max(10800);
const objectiveActor = z.string().regex(/^\d{1,20}$/);
const objectiveBase = { tick, entity: z.string().min(1).max(80), present: z.boolean() };
export const objectiveSampleSchema = z.discriminatedUnion('kind', [
  z
    .object({
      ...objectiveBase,
      kind: z.literal('plant'),
      arming: z.boolean().optional(),
      actor: objectiveActor.optional(),
      endTick: objectiveDeadline.optional(),
    })
    .strict(),
  z
    .object({
      ...objectiveBase,
      kind: z.literal('bomb'),
      ticking: z.boolean().optional(),
      beingDefused: z.boolean().optional(),
      defused: z.boolean().optional(),
      exploded: z.boolean().optional(),
      actor: objectiveActor.optional(),
      site: z.union([z.literal(0), z.literal(1)]).optional(),
      endTick: objectiveDeadline.optional(),
      duration: objectiveDuration.optional(),
      defuseEndTick: objectiveDeadline.optional(),
      defuseDuration: objectiveDuration.optional(),
    })
    .strict(),
]);
const point = z.object({ tick, x: coordinate, y: coordinate, z: coordinate }).strict();
const buttonMask = z
  .string()
  .regex(/^\d{1,20}$/)
  .refine((value) => BigInt(value) <= 18446744073709551615n);
const input = z
  .object({
    source: z.enum(['usercmd', 'network']),
    buttons: buttonMask.optional(),
    pressedButtons: buttonMask.optional(),
    releasedButtons: buttonMask.optional(),
    forward: z.boolean().optional(),
    back: z.boolean().optional(),
    left: z.boolean().optional(),
    right: z.boolean().optional(),
    jump: z.boolean().optional(),
    duck: z.boolean().optional(),
    walk: z.boolean().optional(),
    attack: z.boolean().optional(),
    attack2: z.boolean().optional(),
    reload: z.boolean().optional(),
    use: z.boolean().optional(),
    mouseDx: z.number().int().min(-2147483648).max(2147483647).optional(),
    mouseDy: z.number().int().min(-2147483648).max(2147483647).optional(),
  })
  .strict();
const matchClockSchema = z
  .object({
    kind: z.enum(['round', 'freeze', 'timeout', 'warmup']),
    startTick: objectiveDeadline.optional(),
    endTick: objectiveDeadline.optional(),
    paused: z.boolean().optional(),
    pausedAtTick: objectiveDeadline.optional(),
  })
  .strict();
const matchStateSampleSchema = z
  .object({
    tick,
    ctScore: z.number().int().min(0).max(10000).optional(),
    tScore: z.number().int().min(0).max(10000).optional(),
    roundNumber: z.number().int().min(1).max(10000).optional(),
    roundNumberSource: z.enum(['round-start', 'completed-counter']).optional(),
    roundsPlayed: z.number().int().min(0).max(10000).optional(),
    overtime: z.number().int().min(0).max(10000).optional(),
    gamePhase: z.number().int().min(0).max(255).optional(),
    phase: z
      .enum([
        'warmup',
        'freeze',
        'live',
        'timeout',
        'technical',
        'paused',
        'round-end',
        'intermission',
        'game-over',
      ])
      .optional(),
    clock: matchClockSchema.optional(),
  })
  .strict();
const throwInputBase = {
  eventIndex: z.number().int().min(0).max(99999),
  tick,
  actorId: z.string().regex(/^\d{1,20}$/),
};
const throwInputSnapshotSchema = z.discriminatedUnion('provenance', [
  z.object({ ...throwInputBase, provenance: z.literal('unavailable') }).strict(),
  z
    .object({
      ...throwInputBase,
      provenance: z.enum(['event-usercmd', 'event-network', 'nearby-network']),
      sampleTick: tick,
      input,
    })
    .strict(),
]);
const position = z
  .object({
    id: z.string().max(40),
    x: coordinate,
    y: coordinate,
    z: coordinate,
    yaw: coordinate,
    pitch: coordinate,
    health: z.number().finite().min(0).max(10000),
    team: z.number().int().min(0).max(255),
    alive: z.boolean(),
    weapon: z.string().max(100),
    armor: z.number().finite().optional(),
    money: z.number().finite().optional(),
    ammo: z.number().finite().optional(),
    reloadStarted: tick.optional(),
    duck: z.number().finite().optional(),
    flash: z.number().finite().optional(),
    helmet: z.boolean().optional(),
    defuser: z.boolean().optional(),
    scoped: z.boolean().optional(),
    silencer: z.boolean().optional(),
    burst: z.boolean().optional(),
    scopeFov: z.number().int().min(5).max(89).optional(),
    eyeOffset: z
      .union([
        z.tuple([z.number().min(1).max(96)]),
        z.tuple([
          z.number().min(-32).max(32),
          z.number().min(-32).max(32),
          z.number().min(1).max(96),
        ]),
      ])
      .optional(),
    defusing: z.boolean().optional(),
    airborne: z.literal(true).optional(),
    ladder: z.literal(true).optional(),
    walking: z.literal(true).optional(),
    pawnHandle: z.number().int().positive().lt(0xffffff).optional(),
    agentModel: z
      .string()
      .regex(/^[1-9]\d{0,19}$/)
      .optional(),
    equipmentValue: z.number().int().min(0).max(1000000000).optional(),
    startMoney: z.number().int().min(0).max(1000000000).optional(),
    spentThisRound: z.number().int().min(0).max(1000000000).optional(),
    inventory: z.array(z.string().max(80)).max(64).optional(),
    input: input.optional(),
    stats: z
      .object({
        kills: z.number().int().min(0).max(1000000000).optional(),
        deaths: z.number().int().min(0).max(1000000000).optional(),
        assists: z.number().int().min(0).max(1000000000).optional(),
        headshotKills: z.number().int().min(0).max(1000000000).optional(),
        damage: z.number().int().min(0).max(1000000000).optional(),
      })
      .strict()
      .optional(),
  })
  .strict();
const grenade = z
  .object({ id: z.string().max(100), kind: z.string().max(100), points: z.array(point).max(5000) })
  .strict();
const frame = z
  .object({ tick, players: z.array(position).min(1).max(128) })
  .strict()
  .refine(({ tick, players }) =>
    players.every(
      (player) =>
        player.reloadStarted === undefined ||
        (player.alive &&
          player.reloadStarted <= tick &&
          tick - player.reloadStarted < recordedReloadTickLimit),
    ),
  );
const mediaTick = z
  .number()
  .finite()
  .min(0)
  .max(64 * 60 * 180 + 128);
const speaker = z.string().regex(/^\d{1,20}$/);
export const voicePacketSchema = z
  .object({
    id: z.string().max(80),
    speaker,
    tick: mediaTick,
    opus: z
      .string()
      .min(4)
      .max(10924)
      .regex(/^[A-Za-z0-9+/]+={0,2}$/),
    sampleRate: z.union([
      z.literal(8000),
      z.literal(12000),
      z.literal(16000),
      z.literal(24000),
      z.literal(48000),
    ]),
    channels: z.union([z.literal(1), z.literal(2)]),
    durationMs: z.number().finite().min(2.5).max(120),
  })
  .strict()
  .superRefine((packet, context) => {
    try {
      const bytes = Buffer.from(packet.opus, 'base64');
      if (
        bytes.toString('base64') !== packet.opus ||
        opusDuration(bytes) !== packet.durationMs ||
        (bytes[0] & 4 ? 2 : 1) !== packet.channels
      )
        throw new Error();
    } catch {
      context.addIssue({ code: 'custom', message: 'Invalid recorded Opus packet' });
    }
  });
const chatMessageSchema = z
  .object({
    id: z.string().max(80),
    tick: mediaTick,
    speaker: speaker.nullable(),
    name: z.string().max(256),
    text: z.string().max(1000),
    channel: z.enum(['all', 'team', 'unknown']),
  })
  .strict();
export const captionCueSchema = z
  .object({
    id: z.string().max(80),
    startTick: mediaTick,
    endTick: mediaTick,
    speaker: speaker.nullable(),
    text: z.string().max(1000),
    source: z.enum(['local-transcription', 'imported']),
    language: z.string().max(20).optional(),
  })
  .strict();
const communicationInfoSchema = z
  .object({
    voice: z.enum(['available', 'absent', 'unsupported', 'partial']),
    chat: z.enum(['available', 'absent', 'encrypted', 'partial']),
    captions: z.enum(['disabled', 'ready', 'partial', 'failed', 'unavailable']),
    unsupportedPackets: z.number().int().min(0).max(10000000),
  })
  .strict();
const gameplaySoundCueSchema = z
  .object({
    id: z.string().min(1).max(100),
    tick: mediaTick,
    endTick: mediaTick.optional(),
    soundId: z.string().max(60),
    category: z.enum(['weapon', 'footstep', 'reload', 'utility', 'objective', 'round']),
    eventName: z.string().min(1).max(128).optional(),
    shotAngles: z
      .object({
        pitch: z.number().finite().min(-90).max(90),
        yaw: z.number().finite().min(-360).max(360),
      })
      .strict()
      .optional(),
    evidence: z.enum(['game-event', 'network-sound']),
    selection: z.enum(['representative', 'recorded']),
    actor: speaker.optional(),
    position: z.object({ x: coordinate, y: coordinate, z: coordinate }).strict().optional(),
    volume: z.number().finite().min(0).max(1).optional(),
    pitch: z.number().finite().min(0.25).max(4).optional(),
  })
  .strict()
  .refine(
    (cue) =>
      Object.hasOwn(gameplaySoundRegistry.items, cue.soundId) &&
      gameplaySoundRegistry.items[cue.soundId].category === cue.category &&
      (!cue.shotAngles ||
        (cue.evidence === 'game-event' &&
          cue.category === 'weapon' &&
          cue.soundId.endsWith('-fire') &&
          Boolean(cue.actor && cue.position))),
    'Unknown sound or category',
  );
const soundCoverage = z.enum(['available', 'partial', 'unavailable']);
const gameplaySoundInfoSchema = z
  .object({
    coverage: z
      .object({
        weapon: soundCoverage,
        footstep: soundCoverage,
        reload: soundCoverage,
        utility: soundCoverage,
        objective: soundCoverage,
        round: soundCoverage,
      })
      .strict(),
    truncated: z.boolean(),
  })
  .strict();
const event = z
  .object({ type: z.string().max(100), tick })
  .catchall(z.union([z.string().max(1000), z.number().finite(), z.boolean(), z.null()]));
const descriptor = z
  .object({
    index: z
      .number()
      .int()
      .min(0)
      .max(replayLimits.chunks - 1),
    startTick: tick,
    firstFrameTick: tick,
    endTick: tick,
    frames: z
      .number()
      .int()
      .min(1)
      .max(replayLimits.chunkFrames + replayLimits.contextFrames + 1),
    bytes: z.number().int().min(1).max(replayLimits.chunkBytes),
    stride: z
      .array(z.tuple([z.string().regex(/^\d{1,20}$/), z.number().int().min(0).max(100_000_000)]))
      .max(128)
      .refine((values) => new Set(values.map(([id]) => id)).size === values.length)
      .optional(),
  })
  .strict();
export const manifestSchema = z
  .object({
    version: z.literal(replayVersion),
    map: z.string().min(1).max(80),
    mapIdentity: mapIdentitySchema.optional(),
    tickRate: z.number().int().min(1).max(128),
    sample: z.boolean(),
    players: z
      .array(
        z
          .object({
            id: z.string().max(40),
            name: z.string().max(256),
            team: z.number().int().min(0).max(255),
          })
          .strict(),
      )
      .min(1)
      .max(128),
    rounds: z
      .array(
        z
          .object({
            number: z.number().int().min(0).max(1000),
            tick,
            liveTick: tick.optional(),
            endTick: tick.optional(),
            winner: z.number().int().min(0).max(255).optional(),
          })
          .strict(),
      )
      .max(1000),
    events: z.array(event).max(100000),
    smokeTracks: z.custom<SmokeTrack[]>().optional(),
    infernos: z.custom<InfernoBank>().optional(),
    mapBreakables: z.custom<MapBreakable[]>().optional(),
    mapDoors: z.custom<MapDoor[]>().optional(),
    mapVisibility: z.custom<MapVisibility[]>().optional(),
    deadTimes: z
      .array(
        z
          .object({ start: tick, end: tick, kind: z.enum(['freeze', 'timeout', 'technical']) })
          .strict(),
      )
      .max(10000),
    warnings: z.array(z.string().max(1000)).max(100),
    chat: z.array(chatMessageSchema).max(10000),
    communications: communicationInfoSchema,
    gameplaySounds: gameplaySoundInfoSchema,
    objectives: z
      .object({ samples: z.array(objectiveSampleSchema).max(10000), complete: z.boolean() })
      .strict(),
    matchState: z
      .object({ complete: z.boolean(), samples: z.array(matchStateSampleSchema).max(10000) })
      .strict(),
    crosshairs: z
      .object({
        samples: z
          .array(
            z
              .object({
                tick,
                actor: z.string().regex(/^\d{1,20}$/),
                code: z.string().max(64).regex(crosshairCodePattern).nullable(),
              })
              .strict(),
          )
          .max(10000),
        complete: z.boolean(),
      })
      .strict(),
    itemState: z
      .object({
        complete: z.boolean(),
        coverage: z
          .object({ dropped: z.boolean(), planted: z.boolean(), projectile: z.boolean() })
          .strict(),
      })
      .strict()
      .refine((info) => info.complete === Object.values(info.coverage).every(Boolean)),
    eventAvailability: z.object({ player_death: z.boolean(), player_hurt: z.boolean() }).strict(),
    throwInputs: z.array(throwInputSnapshotSchema).max(10000),
    capabilities: z
      .object({
        economy: z.boolean(),
        equipment: z.boolean(),
        inventory: z.boolean(),
        inputButtons: z.enum(['usercmd', 'network', 'unavailable']),
        mouseInput: z.boolean(),
        utilityThrows: z.boolean(),
        pawnMovement: z.boolean(),
      })
      .strict(),
    worldBounds: z
      .object({
        minX: coordinate,
        minY: coordinate,
        minZ: coordinate,
        maxX: coordinate,
        maxY: coordinate,
        maxZ: coordinate,
      })
      .strict(),
    agentDeaths: z.custom<AgentDeathAnchor[]>(validAgentDeaths).optional(),
    gaitHistory: z.custom<GaitHistory>().optional(),
    agentModels: z
      .array(z.string().regex(/^[1-9]\d{0,19}$/))
      .max(agentModelLimits.perDemo)
      .refine((handles) => new Set(handles).size === handles.length)
      .optional(),
    firstTick: tick,
    lastTick: tick,
    chunks: z.array(descriptor).min(1).max(replayLimits.chunks),
  })
  .strict();
export const chunkSchema = z
  .object({
    version: z.literal(replayVersion),
    index: z
      .number()
      .int()
      .min(0)
      .max(replayLimits.chunks - 1),
    frames: z
      .array(frame)
      .min(1)
      .max(replayLimits.chunkFrames + replayLimits.contextFrames + 1),
    grenades: z.array(grenade).max(20000),
    voice: z.array(voicePacketSchema).max(50000),
    sounds: z.array(gameplaySoundCueSchema).max(gameplaySoundLimits.chunkSamples),
    itemSamples: z.array(itemSampleSchema).max(itemChunkSampleLimit),
    aim: z.unknown().optional(),
  })
  .strict();
