import { expect, test } from '@playwright/test';
import { Group, PerspectiveCamera, Scene, Vector3, type WebGLRenderer } from 'three';
import { povFar, povNear, povOffset, povProjection, scopedVerticalFov } from '../src/pov-camera';
import { landingEnvelope, povDraw, povLanding, povMovement } from '../src/pov-movement';
import { renderPovEquipment, updatePovCamera } from '../src/pov-render';
import type { Frame, Playback, Position } from '../src/types';
import { availablePovRigs, heldModelKey, isKnife, povRigCandidates } from '../src/pov-rig';
import { canonicalEquipmentKey } from '../src/equipment-key';
import recordedEquipment from '../../shared/recorded-equipment.json' with { type: 'json' };
import { viewmodelSources } from '../../tools/assets/viewmodel-sources.mjs';

const actor: Position = {
  id: '76561198000000001',
  alive: true,
  team: 3,
  health: 100,
  weapon: 'ak47',
  x: 12,
  y: 8,
  z: 0,
  yaw: 179,
  pitch: 0,
};
const sample = (tick: number, patch: Partial<Position> = {}): Frame => ({
  tick,
  players: [{ ...actor, ...patch }],
});
const history = (frames: Frame[], rounds: Playback['rounds'] = []) => ({
  frames,
  rounds,
  tickRate: 64,
});

test('POV projection fits tall canvases and keeps square pixels at each aspect', () => {
  const tangent = (fov: number) => Math.tan((fov * Math.PI) / 360);
  const reference = povProjection(4 / 3);
  expect(tangent(reference.fov) * reference.aspect).toBeCloseTo(tangent(68), 10);
  for (const aspect of [4 / 3, 16 / 9, 21 / 9, 390 / 844]) {
    const view = povProjection(aspect);
    expect(view.aspect).toBe(aspect);
    expect(tangent(view.fov) * aspect).toBeCloseTo(tangent(reference.fov) * Math.max(1, aspect));
    const camera = new PerspectiveCamera(view.fov, aspect, povNear, povFar);
    const projected = new Vector3(povOffset.right, povOffset.up, -povOffset.forward - 0.35).project(
      camera,
    );
    expect(projected.x).toBeGreaterThan(0);
    expect(projected.x).toBeLessThan(1);
    expect(projected.y).toBeLessThan(0);
    expect(projected.y).toBeGreaterThan(-1);
  }
  expect(povProjection(NaN)).toEqual(povProjection(16 / 9));
  expect(povProjection(0)).toEqual(povProjection(16 / 9));
});

test('POV camera shares the eye transform through world FOV and scope changes, with its own clip planes', () => {
  const world = new PerspectiveCamera(48, 16 / 9, 0.05, 3000);
  const parent = new Group();
  parent.position.set(3, 1, -2);
  parent.rotation.y = 0.27;
  parent.add(world);
  world.position.set(-12, 8, 21);
  world.rotation.set(0.2, 1.2, 0);
  const pov = new PerspectiveCamera(50, 1, povNear, povFar);
  updatePovCamera(world, pov, 16 / 9);
  const projection = pov.projectionMatrix.clone();
  const muzzle = new Vector3(0.27, -0.12, -0.78).applyMatrix4(world.matrixWorld);
  const pixel = muzzle.clone().project(pov);
  for (const fov of [
    100,
    scopedVerticalFov({ ...actor, weapon: 'awp', scoped: true, scopeFov: 10 })!,
    48,
  ]) {
    world.fov = fov;
    world.updateProjectionMatrix();
    updatePovCamera(world, pov, 16 / 9);
    expect(world.fov).toBe(fov);
    expect(pov.projectionMatrix.equals(projection)).toBe(true);
    expect(muzzle.clone().project(pov)).toEqual(pixel);
  }
  expect(pov.near).toBe(povNear);
  expect(pov.far).toBe(povFar);
  expect(pov.position.distanceTo(world.getWorldPosition(new Vector3()))).toBeLessThan(1e-10);
  updatePovCamera(world, pov, 390 / 844);
  expect(pov.aspect).toBe(390 / 844);
  expect(pov.projectionMatrix.equals(projection)).toBe(false);
});

test('POV pass keeps world and equipment cameras distinct and restores state on draw failure', () => {
  const world = new Scene();
  const equipment = new Scene();
  world.environmentIntensity = 2;
  equipment.environmentIntensity = 0.4;
  const worldCamera = new PerspectiveCamera();
  const povCamera = new PerspectiveCamera();
  const calls: string[] = [];
  const renderer = {
    autoClear: true,
    clearDepth: () => calls.push('depth'),
    render(scene: Scene, camera: PerspectiveCamera) {
      if (scene === world) {
        expect(camera).toBe(worldCamera);
        expect(this.autoClear).toBe(true);
        calls.push('world');
      } else {
        expect(camera).toBe(povCamera);
        expect(this.autoClear).toBe(false);
        expect(equipment.environmentIntensity).toBe(1);
        calls.push('equipment');
        throw new Error('draw failed');
      }
    },
  };
  expect(() =>
    renderPovEquipment(
      renderer as unknown as WebGLRenderer,
      world,
      equipment,
      worldCamera,
      povCamera,
      0.5,
    ),
  ).toThrow('draw failed');
  expect(calls).toEqual(['world', 'depth', 'equipment']);
  expect(renderer.autoClear).toBe(true);
  expect(equipment.environmentIntensity).toBe(0.4);
});

test('landing is a bounded dip after observed descent and settling', () => {
  expect(landingEnvelope(-0.01, 7)).toBe(0);
  expect(landingEnvelope(0, 7)).toBe(0);
  expect(landingEnvelope(0.055, 7)).toBeGreaterThan(0.04);
  expect(landingEnvelope(0.055, 100)).toBeCloseTo(0.048);
  expect(landingEnvelope(0.13, 7)).toBeLessThan(landingEnvelope(0.055, 7));
  expect(landingEnvelope(0.24, 7)).toBe(0);
  expect(landingEnvelope(0.055, 1)).toBe(0);

  const frames = [
    sample(4, { z: 36 }),
    sample(8, { z: 16 }),
    sample(12),
    sample(16),
    sample(20),
    sample(24),
    sample(28),
    sample(32),
  ];
  const dip = (frame: number, fraction: number, overlap = frames) =>
    povLanding(
      history(overlap),
      frames.find((f) => f.tick === frame)!.players[0],
      frame,
      frame + fraction,
    );
  const first = dip(20, 0.25);
  expect(dip(12, 3.9)).toBe(0);
  expect(dip(16, 0)).toBe(0);
  expect(first).toBeGreaterThan(0.025);
  expect(dip(32, 0)).toBe(0);
  expect(dip(20, 0.25, frames.slice(1))).toBe(first);
  expect(dip(20, 0.25)).toBe(first);
  for (const invalid of [
    history([sample(8, { z: 100 }), ...frames.slice(2)]),
    history([sample(8, { z: 16, alive: false }), ...frames.slice(2)]),
    history([sample(8, { z: 16, id: '76561198000000002' }), ...frames.slice(2)]),
    history(frames, [{ number: 2, tick: 16 }]),
    history(frames.map((f) => sample(f.tick, { z: -f.tick }))),
  ]) {
    expect(povLanding(invalid, actor, 20, 20.25)).toBe(0);
  }
});

test('turn lag uses the shortest recorded angle and preserves the pose at shared samples', () => {
  const wrapped = { ...actor, yaw: -179 };
  const next = { ...actor, yaw: -177 };
  const timing = { fromTick: 8, nextTick: 12, tickRate: 64 };
  const before = povMovement(actor, wrapped, 1, timing, undefined, 7);
  const after = povMovement(
    wrapped,
    next,
    0,
    { ...timing, fromTick: 12, nextTick: 16 },
    {
      tick: 8,
      position: actor,
    },
    7,
  );
  expect(before?.yaw).toBeCloseTo(-32 * 0.00008);
  expect(before?.side).toBeGreaterThan(0);
  expect(after).toEqual(before);
  expect(povMovement(wrapped, actor, 1, timing)?.yaw).toBeCloseTo(32 * 0.00008);
  expect(povMovement(actor, wrapped, 1, timing, undefined, 7)).toEqual(before);
});

test('walking and running follow the visible agent’s native gait phase', () => {
  const next = { ...actor, x: actor.x + 12 };
  const timing = { fromTick: 4, nextTick: 8, tickRate: 64 };
  const phaseAt = (travel: number, phase: number) =>
    povMovement(actor, next, 0.5, timing, undefined, travel, 0, 0, phase)!;
  expect(phaseAt(1, 0.25)).toEqual(phaseAt(2, 0.25));
  expect(phaseAt(1, 0.75).side).toBeLessThan(phaseAt(1, 0.25).side);
});

test('optional draw samples actual contiguous weapon switches, including in overlap', () => {
  const frames = [
    sample(4, { weapon: 'weapon_awp' }),
    sample(8),
    sample(12, { weapon: 'weapon_ak47' }),
    sample(16),
  ];
  const draw = (cut: Frame[]) => povDraw(history(cut), actor, 16, 18, 0.45);
  expect(draw(frames)).toEqual({ age: 10 / 64, weight: 1 });
  expect(draw(frames.slice(1))).toBeUndefined();
  expect(povDraw(history(frames), actor, 16, 45, 0.45)).toBeUndefined();
  expect(draw(frames)).toEqual({ age: 10 / 64, weight: 1 });
});

test('confirmed flight removes stride from the arms while preserving turn, rise and landing', () => {
  const next = { ...actor, x: actor.x + 12, z: 5, yaw: -176, pitch: 5 };
  const timing = { fromTick: 4, nextTick: 8, tickRate: 64 };
  const motion = (phase: number, air: number) =>
    povMovement(actor, next, 0.5, timing, undefined, phase, 0.02, air)!;
  const flight = motion(0, 1);
  expect(flight).toEqual(motion(0.3, 1));
  expect(flight.lift).toBeLessThan(-0.02);
  expect(flight.yaw).not.toBe(0);
  expect(flight.depth).toBe(0);
  const ground = motion(0.3, 0);
  expect(ground).not.toEqual(flight);
  expect(motion(0.3, 0.5).lift).toBeCloseTo((ground.lift + flight.lift) / 2, 12);
});

// Every held-item definition in the pinned game's scripts/items/items_game.txt that is a knife
// (`melee`, `melee_unusual`), the Zeus, the C4 or a grenade: definition index, class name and the
// English name (resource/csgo_english.txt) a recording carries.
const officialHeldItems: [number, string, string][] = [
  [31, 'weapon_taser', 'Zeus x27'],
  [41, 'weapon_knifegg', 'Knife'],
  [42, 'weapon_knife', 'Knife'],
  [43, 'weapon_flashbang', 'Flashbang'],
  [44, 'weapon_hegrenade', 'High Explosive Grenade'],
  [45, 'weapon_smokegrenade', 'Smoke Grenade'],
  [46, 'weapon_molotov', 'Molotov'],
  [47, 'weapon_decoy', 'Decoy Grenade'],
  [48, 'weapon_incgrenade', 'Incendiary Grenade'],
  [49, 'weapon_c4', 'C4 Explosive'],
  [59, 'weapon_knife_t', 'Knife'],
  [500, 'weapon_bayonet', 'Bayonet'],
  [503, 'weapon_knife_css', 'Classic Knife'],
  [505, 'weapon_knife_flip', 'Flip Knife'],
  [506, 'weapon_knife_gut', 'Gut Knife'],
  [507, 'weapon_knife_karambit', 'Karambit'],
  [508, 'weapon_knife_m9_bayonet', 'M9 Bayonet'],
  [509, 'weapon_knife_tactical', 'Huntsman Knife'],
  [512, 'weapon_knife_falchion', 'Falchion Knife'],
  [514, 'weapon_knife_survival_bowie', 'Bowie Knife'],
  [515, 'weapon_knife_butterfly', 'Butterfly Knife'],
  [516, 'weapon_knife_push', 'Shadow Daggers'],
  [517, 'weapon_knife_cord', 'Paracord Knife'],
  [518, 'weapon_knife_canis', 'Survival Knife'],
  [519, 'weapon_knife_ursus', 'Ursus Knife'],
  [520, 'weapon_knife_gypsy_jackknife', 'Navaja Knife'],
  [521, 'weapon_knife_outdoor', 'Nomad Knife'],
  [522, 'weapon_knife_stiletto', 'Stiletto Knife'],
  [523, 'weapon_knife_widowmaker', 'Talon Knife'],
  [525, 'weapon_knife_skeleton', 'Skeleton Knife'],
  [526, 'weapon_knife_kukri', 'Kukri Knife'],
];

test('every recorded knife, Zeus, C4 and grenade resolves to a prepared first-person rig', () => {
  const prepared = viewmodelSources as Record<string, unknown>;
  const definitions = recordedEquipment.definitions as Record<string, string>;
  for (const [index, className, english] of officialHeldItems)
    for (const team of [2, 3]) {
      // The recorded definition index (item state), the class name and the display name.
      const names = [className, english, definitions[index]].filter(Boolean) as string[];
      for (const name of names) {
        const rigs = availablePovRigs(name, team, prepared);
        expect(rigs.length, `${name} (${index}) for team ${team}`).toBeGreaterThan(0);
        const knife = isKnife(name);
        expect(knife, name).toBe(/knife|bayonet/.test(className));
        // Knives always end with both default knives; nothing else falls back to a knife.
        if (knife) expect(rigs.slice(-2).sort()).toEqual(['knife', 'knifet']);
        else expect(rigs).toEqual([canonicalEquipmentKey(name)]);
      }
    }
  // The exact rig comes first wherever the bank prepares one; the generic name follows the team.
  expect(availablePovRigs('Karambit', 3, prepared)[0]).toBe('knifekarambit');
  expect(availablePovRigs('Knife', 2, prepared)[0]).toBe('knifet');
  expect(availablePovRigs('Knife', 3, prepared)[0]).toBe('knife');
  expect(availablePovRigs('weapon_knifegg', 2, prepared)).toEqual(['knifet', 'knife']);
});

test('a knife without its own prepared rig falls back to the team default knife, never nothing', () => {
  const partial = { knife: {}, knifet: {}, ak47: {} };
  expect(availablePovRigs('Butterfly Knife', 2, partial)).toEqual(['knifet', 'knife']);
  expect(availablePovRigs('Butterfly Knife', 3, partial)).toEqual(['knife', 'knifet']);
  expect(availablePovRigs('Butterfly Knife', 3, { knifet: {} })).toEqual(['knifet']);
  expect(availablePovRigs('Butterfly Knife', 3, { knifebutterfly: {}, knife: {} })).toEqual([
    'knifebutterfly',
    'knife',
  ]);
  // Unprepared firearms keep the static model fallback instead of a knife.
  expect(availablePovRigs('AK-47', 3, { knife: {} })).toEqual([]);
  // The held world model follows the same rule in third person and the static first person.
  expect(heldModelKey('Butterfly Knife', 2, partial)).toBe('knifet');
  expect(heldModelKey('weapon_knifegg', 3, partial)).toBe('knife');
  expect(heldModelKey('AK-47', 3, partial)).toBe('ak47');
  expect(heldModelKey('AWP', 3, partial)).toBeUndefined();
  expect(povRigCandidates('', 3)).toEqual([]);
});
