import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  AnimationClip,
  Bone,
  Group,
  Matrix4,
  PerspectiveCamera,
  Vector3,
  VectorKeyframeTrack,
} from '../../frontend/node_modules/three/build/three.module.js';
import {
  agentWeaponClass,
  agentStrideProfile,
  createDirectionalAgent,
  directionalClips,
  directionalGait,
  type DirectionalSample,
} from '../../frontend/src/directional-agent.js';
import { agentPoseVisibility } from '../../frontend/src/agent-culling.js';
import { agentCenteredMotionAt, agentPhaseAt } from '../../frontend/src/agent-phase.js';
import {
  agentActionAt,
  deadAgentsAt,
  worldBodyVisible,
  indexAgentDraws,
  indexAgentEvents,
} from '../../frontend/src/agent-replay.js';
import {
  directionalRoles,
  directionalMovementRoles,
} from '../../shared/agent-animation-contract.mjs';
import type { DirectionalAgentRole } from '../../shared/agent-animation.js';
import {
  encodeGaitHistory,
  integrateGait,
  validGaitHistory,
} from '../../shared/agent-gait-history.mjs';
import type { Playback, Position } from '../../shared/playback.js';
import { replayAgentDeaths, validAgentDeaths } from '../src/replay-agent-deaths.js';
import { validateReplayArtifacts, writeReplay } from '../src/replay.js';

test('the selected identity owns POV body visibility across death and camera changes', () => {
  for (const mode of ['pov', 'follow', 'orbit', 'tactical']) {
    assert.equal(worldBodyVisible(mode, { id: 'victim' }, { id: 'victim' }), mode !== 'pov');
    assert.equal(worldBodyVisible(mode, { id: 'teammate' }, { id: 'victim' }), true);
    const human = { id: 'human', pawnHandle: 0x40012 };
    const bot = { id: 'bot', pawnHandle: human.pawnHandle };
    assert.equal(worldBodyVisible(mode, human, bot), mode !== 'pov');
    assert.equal(worldBodyVisible(mode, human, { ...bot, pawnHandle: 0x80012 }), true);
  }
});

const idle = { yaw: 0, pitch: 0, velocityX: 0, velocityY: 0, weapon: 'ak47' };
type Authored = (role: DirectionalAgentRole) => { strideMeters: number; duration: number };
const uniform: Authored = (role) => ({
  strideMeters: role.includes('-run-') ? 4 : role.includes('-crouch-') ? 1 : 2,
  duration: 1,
});
function fixture(roles: readonly DirectionalAgentRole[] = directionalRoles, authored = uniform) {
  const clips: AnimationClip[] = [];
  const declarations = roles.map((role, i) => {
    const { strideMeters, duration } = authored(role);
    const base = role.startsWith('death') ? -1 : i / 100;
    const clip = new AnimationClip('cswatch:' + role, duration, [
      new VectorKeyframeTrack(
        'root_motion.position',
        [0, duration / 2, duration],
        [0, base, 0, 0, base + 0.5, 0, 0, base, 0],
      ),
      new VectorKeyframeTrack('wpnPivot.position', [0, duration], [0, 1, 0.25, 0, 1, 0.25]),
      new VectorKeyframeTrack(
        'hand_L.position',
        [0, duration],
        [0, 0.2, 0.4, 0, role === 'rifle-fire' ? 0.6 : 0.2, 0.4],
      ),
    ]);
    clips.push(clip);
    return {
      name: clip.name,
      extras: {
        cswatch: {
          kind: 'native-agent',
          schemaVersion: 3,
          role,
          rootMotion: 'recorded-position',
          ...(directionalMovementRoles.has(role) ? { strideMeters, phaseOffset: 0 } : {}),
        },
      },
    };
  });
  return { clips, declarations, validated: directionalClips(clips, declarations)! };
}

const inches = (value: number) => value * 0.0254;
const weightOf = (samples: { role: string; weight: number }[], pattern: RegExp) =>
  samples.filter(({ role }) => pattern.test(role)).reduce((sum, { weight }) => sum + weight, 0);

test("directional sets follow the game's Move blend space and Source yaw handedness at angle wrap", () => {
  const { validated } = fixture();
  const gait = (input: Partial<DirectionalSample>, speed = inches(136), duck = 0, phase = 1.37) =>
    directionalGait(validated, { ...idle, ...input }, speed, duck, phase);
  // The official points: walk at 136 u/s, run at 225 u/s, crouch at 96 u/s, idle at rest.
  assert.deepEqual(gait({ velocityY: 2 }).samples, [{ role: 'rifle-walk-w', weight: 1 }]);
  assert.deepEqual(gait({ velocityY: -2 }).samples, [{ role: 'rifle-walk-e', weight: 1 }]);
  assert.deepEqual(gait({ velocityX: -2 }).samples, [{ role: 'rifle-walk-s', weight: 1 }]);
  assert.deepEqual(gait({ velocityX: 2 }, inches(225)).samples, [
    { role: 'rifle-run-n', weight: 1 },
  ]);
  assert.deepEqual(gait({ yaw: 180, velocityY: -2 }, inches(96), 1).samples, [
    { role: 'rifle-crouch-w', weight: 1 },
  ]);
  // Below the walk point the pose blends towards the idle, never towards the run.
  const slow = gait({ velocityX: 2 }, inches(68)).samples;
  assert.ok(Math.abs(weightOf(slow, /walk-n$/) - 0.5) < 1e-9);
  assert.ok(Math.abs(weightOf(slow, /-idle$/) - 0.5) < 1e-9);
  // Between walk and run the triangle of the two neighbouring points.
  const brisk = gait({ velocityX: 2 }, inches(180)).samples;
  assert.ok(Math.abs(weightOf(brisk, /run-n$/) - 44 / 89) < 1e-9);
  assert.ok(Math.abs(weightOf(brisk, /walk-n$/) - 45 / 89) < 1e-9);
  // Beyond the hull the game clamps to the run.
  assert.deepEqual(gait({ velocityX: 2 }, inches(300)).samples, [
    { role: 'rifle-run-n', weight: 1 },
  ]);
  const diagonal = gait({ yaw: 22.5, velocityX: 2 }, inches(120));
  assert.equal(weightOf(diagonal.samples, /-run-/), 0);
  assert.ok(
    weightOf(diagonal.samples, /walk-ne$/) > 0 && weightOf(diagonal.samples, /walk-n$/) > 0,
  );
  assert.ok(Math.abs(weightOf(diagonal.samples, /./) - 1) < 1e-9);
  assert.equal(diagonal.duration, 1);
  assert.ok(Math.abs(diagonal.phase! - 0.37) < 1e-10);
});

test('a shift-walk keeps the walk cycle and cadence in every direction', () => {
  // The prepared bank's authored cycles: one-second walks, 0.733 s runs whose sideways
  // strides (2.55 m) are barely faster than a walk, and 0.8 s crouches.
  const { validated } = fixture(directionalRoles, (role) => ({
    strideMeters: role.includes('-run-')
      ? /-run-(n|s)$/.test(role)
        ? 3.71
        : 2.55
      : role.includes('-crouch-')
        ? 1.79
        : /-walk-(n|s)$/.test(role)
          ? 2.84
          : 2.67,
    duration: role.includes('-run-') ? 0.733 : role.includes('-crouch-') ? 0.8 : 1,
  }));
  const profile = agentStrideProfile(validated);
  // Walking speeds are 52% of the weapon's: 112-130 u/s. The walk points form an octagon whose
  // narrowest radius is 136 cos 22.5° = 125.6 u/s; only the fastest walk grazes the run.
  for (const walk of [112, 117, 125, 130])
    for (let bearing = 0; bearing < 360; bearing += 15) {
      const speed = inches(walk),
        angle = (bearing * Math.PI) / 180;
      const motion = { velocityX: Math.cos(angle) * speed, velocityY: Math.sin(angle) * speed };
      const gait = directionalGait(validated, { ...idle, ...motion }, speed, 0, 0);
      const run = weightOf(gait.samples, /-run-/);
      assert.ok(walk <= 125 ? run === 0 : run < 0.05, `${walk} u/s at ${bearing}°: ${run}`);
      assert.ok(Math.abs(weightOf(gait.samples, /./) - 1) < 1e-9);
      // The idle steps nowhere, so a slower walk takes shorter steps at the same cadence:
      // the walk octagon (126-136 u/s) over the authored 2.67-2.84 m strides, in every direction.
      const cadence = speed / profile.strideAt('rifle', speed, 0, bearing);
      if (walk <= 125)
        assert.ok(cadence > 1.1 && cadence < 1.35, `${walk} u/s at ${bearing}°: ${cadence} Hz`);
    }
  for (const slow of [20, 60, 90]) {
    const speed = inches(slow);
    const cadence = speed / profile.strideAt('rifle', speed, 0, 0);
    assert.ok(Math.abs(cadence - inches(136) / 2.84) < 1e-9, `${slow} u/s: ${cadence} Hz`);
  }
  // Beyond the run point a full run covers the run clip's authored stride per cycle.
  assert.ok(Math.abs(profile.strideAt('knife', inches(250), 0, 0) - 3.71) < 1e-9);
});

test('requires the complete role set and exact metadata for all authored clips', () => {
  const pack = fixture();
  assert.equal(agentWeaponClass('weapon_glock'), 'pistol');
  assert.equal(agentWeaponClass('weapon_smokegrenade'), 'knife');
  assert.equal(agentWeaponClass('weapon_c4'), 'knife');
  const sample = { ...idle, weapon: 'glock', velocityX: 3 };
  assert.equal(directionalGait(pack.validated, sample, 3, 0, 1).weapon, 'pistol');
  assert.equal(
    fixture(directionalRoles.filter((role) => role !== 'knife-draw')).validated,
    undefined,
  );
  assert.equal(
    directionalClips(pack.clips, [...pack.declarations.slice(1), pack.declarations[1]]),
    undefined,
  );
  pack.declarations[2].extras.cswatch.strideMeters = Infinity;
  assert.equal(directionalClips(pack.clips, pack.declarations), undefined);
});

test('shared animation curves bind per actor and sample independently across backward seeks', () => {
  const { validated } = fixture();
  const rig = () => {
    const group = new Group();
    for (const name of ['root_motion', 'wpnPivot', 'hand_L']) {
      const bone = new Bone();
      bone.name = name;
      group.add(bone);
    }
    return group;
  };
  const a = rig();
  const b = rig();
  const first = createDirectionalAgent(a, validated)!;
  const second = createDirectionalAgent(b, validated)!;
  const position = (group: Group) => group.getObjectByName('root_motion')!.position.toArray();
  const sample = (actor: typeof first, seconds: number) =>
    actor.sample(seconds, 0, 0, undefined, idle);

  sample(first, 0.15);
  const early = position(a);
  sample(second, 0.67);
  const late = position(b);
  assert.notDeepEqual(early, late);
  assert.deepEqual(position(a), early);
  sample(first, 0.67);
  sample(second, 0.15);
  assert.deepEqual(position(a), late);
  assert.deepEqual(position(b), early);
  sample(first, 0.15);
  assert.deepEqual(position(a), early);
  assert.equal(createDirectionalAgent(new Group(), validated), undefined);
});

for (const team of ['ct', 't']) {
  test(`${team} sampled pose seeks both ways, carries the weapon rigidly, and clamps death to its last pose`, () => {
    const rig = new Group();
    const add = (name: string, parent = rig as Group | Bone) => {
      const joint = new Bone();
      joint.name = name;
      parent.add(joint);
      return joint;
    };
    const root = add('root_motion'),
      weapon = add('wpnPivot', root);
    let chest = root;
    for (let i = 0; i < 4; i++) {
      chest = add('spine_' + i, chest);
      chest.position.y = 0.2;
    }
    const hand = add('hand_L', chest);
    const sampler = createDirectionalAgent(rig, fixture().validated)!;
    const draw = (seconds: number, pitch: number, other = {}) =>
      sampler.sample(seconds, 2, 0, 0.5, { ...idle, velocityY: 2, pitch, ...other });
    const snapshot = () => {
      rig.updateMatrixWorld(true);
      return [...weapon.matrixWorld.elements, ...hand.matrixWorld.elements];
    };
    const grip = () => new Matrix4().copy(weapon.matrixWorld).invert().multiply(hand.matrixWorld);
    draw(7, 0);
    const level = snapshot(),
      unpitchedGrip = grip();
    draw(7, -65);
    const up = snapshot();
    assert.ok(new Vector3(0, 0, 1).transformDirection(weapon.matrixWorld).y > 0.85);
    grip().elements.forEach((value, i) =>
      assert.ok(Math.abs(value - unpitchedGrip.elements[i]) < 1e-10),
    );
    draw(7, 65);
    snapshot();
    assert.ok(new Vector3(0, 0, 1).transformDirection(weapon.matrixWorld).y < -0.85);
    draw(7, -65);
    assert.deepEqual(snapshot(), up);
    draw(7, 0);
    assert.deepEqual(snapshot(), level);
    const rootPosition = root.position.clone();
    draw(7, 0, { action: { kind: 'fire', age: 0.25 } });
    const fired = snapshot();
    assert.deepEqual(root.position, rootPosition, 'action mask preserves locomotion root');
    assert.notDeepEqual(fired, level);
    draw(7, 0);
    draw(7, 0, { action: { kind: 'fire', age: 0.25 } });
    assert.deepEqual(snapshot(), fired);
    // Two closely spaced observations still join at the outgoing native pose.
    draw(7, 0, { action: { kind: 'fire', age: 0.03, nextFireInterval: 0.03 } });
    const priorShot = snapshot();
    draw(7, 0, { action: { kind: 'fire', age: 0, priorFireAge: 0.03 } });
    assert.deepEqual(snapshot(), priorShot);
    draw(7, 0, { action: { kind: 'fire', age: 0.015, priorFireAge: 0.045 } });
    const overlap = snapshot();
    draw(10, 20);
    draw(7, 0, { action: { kind: 'fire', age: 0.015, priorFireAge: 0.045 } });
    assert.deepEqual(snapshot(), overlap);

    sampler.sample(0.1, 2, 0, undefined, { ...idle, velocityX: 2 });
    const legacy = snapshot();
    sampler.sample(0.25, 2, 0, undefined, { ...idle, velocityX: 2 });
    assert.notDeepEqual(snapshot(), legacy, 'missing gait history still samples the native cycle');
    sampler.sample(0.1, 2, 0, undefined, { ...idle, velocityX: 2 });
    assert.deepEqual(snapshot(), legacy);
    draw(123, 0);
    assert.deepEqual(snapshot(), level, 'gait uses observed distance');
    draw(100, 0, { death: { variant: 42, age: 2 } });
    const dead = snapshot();
    draw(7, 0);
    draw(200, 0, { death: { variant: 42, age: 100 } });
    assert.deepEqual(snapshot(), dead);
  });
}

test('draw, reload and fire use newest evidence, while a death anchor survives an unloaded slice', async () => {
  const player: Position = {
    id: '90071992547409999',
    team: 2,
    alive: true,
    x: 13,
    y: 20,
    z: 0,
    yaw: 2,
    pitch: 0,
    health: 100,
    weapon: 'ak47',
  };
  const observer = { ...player, id: '123', team: 3 };
  const rounds = [{ number: 1, tick: 0, endTick: 640 }];
  const playback: Playback = {
    map: 'de_mirage',
    sample: false,
    tickRate: 64,
    players: [
      { id: player.id, name: 'fixture', team: player.team },
      { id: observer.id, name: 'observer', team: observer.team },
    ],
    rounds,
    frames: [
      { tick: 4, players: [{ ...player, weapon: 'glock' }] },
      { tick: 8, players: [player] },
      { tick: 16, players: [{ ...player, reloadStarted: 16 }] },
      { tick: 32, players: [observer] },
      { tick: 80, players: [observer] },
    ],
    events: [
      { type: 'weapon_fire', tick: 20, user_steamid: player.id, weapon: 'ak47' },
      { type: 'player_death', tick: 21, user_steamid: player.id },
    ],
  };
  const events = indexAgentEvents(playback),
    draws = indexAgentDraws(playback);
  const action = (p: Position, tick: number) =>
    agentActionAt(events, draws, p, tick, 64, 0, true, true);
  assert.equal(action(player, 7), undefined);
  assert.deepEqual(action(player, 12), { kind: 'draw', age: 4 / 64, previousWeapon: 'glock' });
  assert.deepEqual(action({ ...player, reloadStarted: 16 }, 19), { kind: 'reload', age: 3 / 64 });
  assert.deepEqual(action({ ...player, reloadStarted: 16 }, 20), { kind: 'fire', age: 0 });
  assert.equal(deadAgentsAt(playback, events, 20, rounds[0]).length, 0);
  const agentDeaths = replayAgentDeaths(playback);
  assert.ok(validAgentDeaths(agentDeaths));
  const burst = indexAgentEvents({
    ...playback,
    events: [18, 20, 20, 22].map((tick) => ({
      type: 'weapon_fire',
      tick,
      user_steamid: player.id,
      weapon: 'ak47',
    })),
  });
  const burstAt = (start: number, reloadStarted?: number) =>
    agentActionAt(burst, draws, { ...player, reloadStarted }, 20, 64, start, true, true);
  assert.deepEqual(burstAt(0), {
    kind: 'fire',
    age: 0,
    priorFireAge: 2 / 64,
    nextFireInterval: 2 / 64,
  });
  assert.equal(burstAt(19)?.priorFireAge, undefined);
  assert.equal(burstAt(0, 19)?.priorFireAge, undefined);

  const folder = await mkdtemp(join(tmpdir(), 'agent-death-replay-'));
  try {
    await writeReplay(folder, playback);
    assert.deepEqual(validateReplayArtifacts(folder).manifest.agentDeaths, agentDeaths);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
  const chunk = { ...playback, agentDeaths, frames: playback.frames.slice(-1) };
  const bodies = deadAgentsAt(chunk, indexAgentEvents(chunk), 639, rounds[0]);
  assert.equal(bodies.length, 1);
  assert.equal(bodies[0].position.x, 13);
  assert.equal(bodies[0].age, (639 - 21) / 64);
  assert.equal(deadAgentsAt(chunk, events, 640, rounds[0]).length, 0);
  assert.equal(deadAgentsAt(chunk, events, 639, { number: 2, tick: 630 }).length, 0);
  assert.equal(
    deadAgentsAt(chunk, indexAgentEvents(chunk), 639, rounds[0], {
      tick: 635,
      players: [player],
    }).length,
    0,
  );
  assert.equal(
    deadAgentsAt({ ...chunk, agentDeaths: undefined }, events, 639, rounds[0]).length,
    0,
  );
});

test('authored stride integrates across direction and crouch changes, holds across gaps, and agrees at cold seams', async () => {
  const id = '121';
  const player: Position = {
    id,
    team: 2,
    alive: true,
    health: 100,
    x: 0,
    y: 0,
    z: 0,
    yaw: 0,
    pitch: 0,
    weapon: 'ak47',
    duck: 0,
  };
  const samples = [
    [0, 0, 0, 0],
    [4, 4, 0, 0],
    [8, 4, 4, 0],
    [12, 4, 4, 0],
    [16, 4, 4, 1],
    [20, 0, 4, 1],
    [24, 0, 4, 1],
    [28, 600, 4, 1],
  ];
  const data: Playback = {
    map: 'de_mirage',
    sample: false,
    tickRate: 64,
    events: [],
    players: [{ id, team: 2, name: 'fixture' }],
    rounds: [{ number: 1, tick: 0 }],
    frames: samples.map(([tick, x, y, duck]) => ({ tick, players: [{ ...player, x, y, duck }] })),
  };
  const history = encodeGaitHistory(data)!;
  assert.equal(validGaitHistory(history, new Set([id]), 0, 28, 64), true);
  assert.equal(validGaitHistory(history, new Set([id]), 0, 24 - 8, 64), false);
  const folder = await mkdtemp(join(tmpdir(), 'agent-gait-replay-'));
  try {
    await writeReplay(folder, data);
    assert.deepEqual(validateReplayArtifacts(folder).manifest.gaitHistory, history);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
  const clips = fixture().validated;
  const calibration = agentStrideProfile(clips);
  assert.equal(calibration.referenceStride, clips.get('rifle-walk-n')!.metadata.strideMeters);
  assert.equal(agentPhaseAt(history, 'missing', 64, calibration), undefined);
  assert.equal(agentCenteredMotionAt(history, 'missing', 64), undefined);
  const sample = () =>
    integrateGait(history.players[0][1], 64, calibration.strideAt, history.version);
  const continuously = sample(),
    cold = sample();
  assert.equal(continuously(16), continuously(8));
  assert.equal(continuously(28), continuously(20));
  for (const tick of [22, 1, 16, 5, 8, 17, 20]) {
    assert.equal(continuously(tick), cold(tick));
  }
  // Four inches in four ticks is 64 u/s: 64/136 of the 2 m walk, then 64/96 of the 1 m crouch.
  const step = 4 * 0.0254;
  assert.ok(Math.abs(continuously(20) - (2 * step) / ((2 * 64) / 136) - step / (64 / 96)) < 1e-10);
});

test('pose frustum gate includes nearby rigs, rejects offscreen corpses, and preserves x-ray', () => {
  const visible = agentPoseVisibility();
  const camera = new PerspectiveCamera(60, 1, 0.1, 200);
  const rig = new Group();
  rig.position.set(0, 0, -12);
  assert.equal(visible(camera, rig, false), true);
  rig.position.set(35, 0, -12);
  assert.equal(visible(camera, rig, false), false);
  assert.equal(visible(camera, rig, true), true);
  camera.position.x = 35;
  assert.equal(visible(camera, rig, false), true);
});

test('centred motion cancels counter-strafes and uses identical evidence after a cold seek', () => {
  const id = '123';
  const player: Position = {
    id,
    team: 2,
    alive: true,
    health: 100,
    x: 0,
    y: 0,
    z: 0,
    yaw: 0,
    pitch: 0,
    weapon: 'ak47',
  };
  const data: Playback = {
    map: 'de_mirage',
    sample: false,
    tickRate: 64,
    events: [],
    players: [{ id, team: 2, name: 'fixture' }],
    rounds: [
      { number: 1, tick: 0 },
      { number: 2, tick: 44 },
    ],
    frames: Array.from({ length: 19 }, (_, i) => {
      const tick = i * 4;
      return {
        tick,
        players: [
          {
            ...player,
            alive: tick !== 52,
            x:
              (tick < 44 ? Math.min(tick, 32 - tick) : tick - 44 + 500) * 3 +
              (tick >= 64 ? 9000 : 0),
          },
        ],
      };
    }),
  };
  const history = encodeGaitHistory(data)!;
  const first = agentCenteredMotionAt(history, id, 64)!;
  const cold = agentCenteredMotionAt(structuredClone(history), id, 64)!;
  for (const tick of [16, 43, 10, 32, 24.125, 14, 44, 49, 54, 62, 65]) {
    assert.deepEqual(first(tick), cold(tick));
  }
  const incoming = first(9);
  const reversed = first(23);
  assert.ok(incoming.velocityX > 4 && reversed.velocityX < -4);
  assert.ok(first(16).speed < 1e-4);
  const motion = first(16);
  const gait = directionalGait(fixture().validated, { ...idle, ...motion }, motion.speed, 0);
  assert.deepEqual(gait.samples, [{ role: 'rifle-idle', weight: 1 }]);
  assert.equal(first(43).speed, 0);
  assert.ok(first(44).speed > 4, 'round start samples the new life only');
  assert.equal(first(50).speed, 0, 'death gap is idle');
  assert.ok(first(56).speed > 4, 'respawn starts a new movement run');
  assert.equal(first(62).speed, 0, 'teleport gap is idle');
  assert.ok(first(65).speed > 4);
});
