import tracers from '../../shared/weapon-tracers.json' with { type: 'json' };
import { povProjection, type CameraView } from './pov-camera';
import { shotReach } from './shot-ray';

/** Keep recent shot rays (including blocked muzzle origins) for one map and replay. */
export function createShotRayCache<T>(capacity = 128) {
  const rays = new Map<string, T>();
  return {
    resolve(id: string, tick: number, compute: () => T): T {
      const key = id + ':' + tick;
      const existing = rays.get(key);
      if (existing !== undefined) return existing;
      const ray = compute();
      rays.set(key, ray);
      if (rays.size > capacity) rays.delete(rays.keys().next().value!);
      return ray;
    },
  };
}

/** Reproject the independent viewmodel lens into the world camera's eye space. */
export function povMuzzleScale(aspect: number, worldFov: number) {
  return (
    Math.tan((worldFov * Math.PI) / 360) / Math.tan((povProjection(aspect).fov * Math.PI) / 360)
  );
}

/** How much of the live muzzle's offset a point `distance` along the shot keeps. The game moves
 * its tracer in a straight line from the muzzle to the impact (C_INIT_MoveBetweenPoints), so the
 * offset falls linearly to nothing at the map-clipped end, which stays fixed. */
export function shotMuzzleWeight(distance: number, clip: number) {
  return Math.max(0, 1 - distance / clip);
}

type Point = CameraView['position'];
type ShotTrace = (ray: CameraView) => Point;

/** The tracer leaves a fixed muzzle proxy in the shot's eye basis and ends where the shot's
 * eye ray meets the map within the shared shot reach: the same point as the world impact, decal
 * and impact sound. */
export function traceRecordedShot(view: CameraView, trace: ShotTrace) {
  const [dx, dy, dz] = view.target.map((value, axis) => value - view.position[axis]);
  const length = Math.hypot(dx, dy, dz);
  if (!length || !Number.isFinite(length)) return null;
  const eye: Point = [dx / length, dy / length, dz / length];
  const horizontal = Math.hypot(dx, dz) || 1;
  const right: Point = [-dz / horizontal, 0, dx / horizontal];
  const up: Point = [-right[2] * eye[1], right[2] * eye[0] - right[0] * eye[2], right[0] * eye[1]];
  const origin = view.position.map(
    (value, axis) => value + eye[axis] * 0.68 + right[axis] * 0.17 - up[axis] * 0.18,
  ) as Point;
  if (trace({ target: view.position, position: origin }) !== origin) return null;
  const reach = view.position.map((value, axis) => value + eye[axis] * shotReach) as Point;
  const impact = trace({ target: view.position, position: reach });
  const toward = impact.map((value, axis) => value - origin[axis]) as Point;
  const stop = Math.hypot(...toward);
  // A wall closer than the muzzle proxy: nothing to draw.
  if (!(stop > 0.05) || toward[0] * eye[0] + toward[1] * eye[1] + toward[2] * eye[2] <= 0)
    return null;
  const direction = toward.map((value) => value / stop) as Point;
  // Past the shared reach without meeting the map: no impact to flash.
  return { origin, direction, stop, hit: impact !== reach };
}

type Layer = {
  radiusScale: number;
  minLength?: number;
  maxLength?: number;
  lengthFadeIn?: number;
  minSize?: number;
  maxSize?: number;
  blend: 'add' | 'blend-add';
};
type Fade = {
  startFadeIn: number;
  endFadeIn: number;
  startFadeOut: number;
  endFadeOut: number;
  startAlpha: number;
  endAlpha: number;
};
/** One official tracer system (shared/weapon-tracers.json; distances in inches). */
export type TracerSystem =
  | {
      renderer: 'trails';
      speed: number;
      colorMin: number[];
      colorMax: number[];
      radius: number;
      alpha: number[];
      trailTime: number[];
      fade: Fade;
      lifetimeDistance?: number;
      layers: Layer[];
    }
  | {
      renderer: 'ropes';
      speed: number;
      segment: number;
      colorFade: number[];
      radius: number;
      layers: Layer[];
    };

const INCH = 0.0254;
const systems = tracers.systems as Record<string, TracerSystem | { renderer: 'other' }>;
const byWeapon = new Map(
  Object.entries(tracers.weapons).map(([weapon, entry]) => [weapon.replace(/_/g, ''), entry]),
);
const drawn = (system: TracerSystem | { renderer: 'other' } | undefined) =>
  system && system.renderer !== 'other' ? system : undefined;

/** The weapon's official tracer system, or none (unknown weapons, and the taser's wire system,
 * which is not drawn). */
export function tracerSystem(weapon: string) {
  const entry = byWeapon.get(weapon.replace(/^weapon_/, '').replace(/_/g, ''));
  return entry ? drawn(systems[entry.system]) : undefined;
}

/** Whether the game draws this shot's tracer: the weapon's m_nTracerFrequency for its mode
 * (silenced is the secondary mode) taken on the recorded recoil index, so a spray draws its
 * first shot and every frequency-th after it. A replay without the index draws every shot. */
export function tracerDrawn(weapon: string, silenced?: boolean, index?: number) {
  const entry = byWeapon.get(weapon.replace(/^weapon_/, '').replace(/_/g, ''));
  if (!entry || !drawn(systems[entry.system])) return false;
  const frequency = entry.frequency[silenced ? 1 : 0];
  if (!(frequency > 0)) return false;
  if (index === undefined || !Number.isFinite(index)) return true;
  return Math.floor(index) % frequency === 0;
}

/** A shot's own random draws (0-1), the same on every frame and seek. */
export function shotRandom(id: string, tick: number, salt: number) {
  let h = 2166136261 ^ salt;
  for (const c of id + ':' + tick) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  h = Math.imul(h ^ (h >>> 15), 2246822507);
  h = Math.imul(h ^ (h >>> 13), 3266489909);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const ramp = (t: number, from: number, to: number) =>
  to > from ? Math.min(1, Math.max(0, (t - from) / (to - from))) : t >= to ? 1 : 0;

/** C_OP_FadeAndKill's alpha factor at `t` (fraction of the particle's life). */
export function fadeFactor(fade: Fade, t: number) {
  if (t < fade.endFadeIn)
    return lerp(fade.startAlpha, 1, ramp(t, fade.startFadeIn, fade.endFadeIn));
  if (t < fade.startFadeOut) return 1;
  return lerp(1, fade.endAlpha, ramp(t, fade.startFadeOut, fade.endFadeOut));
}

/** The tracer of a shot `age` seconds old along a ray of `stop` metres, as the game's particle
 * draws it: its head, its colour and alpha, and per renderer layer the trail's tail, its world
 * width (m), its screen size bounds (fractions of the view height) and blend. `random` gives
 * the shot's own draws (colour, alpha, trail time). Undefined once the particle is dead. */
export function tracerState(
  age: number,
  stop: number,
  system: TracerSystem,
  random: (salt: number) => number,
  steady = false,
) {
  if (!(age >= 0) || !(stop > 0)) return;
  const speed = system.speed * INCH;
  const travel = stop / speed;
  const layer = (tail: number, l: Layer) => ({
    tail,
    width: 2 * system.radius * l.radiusScale * INCH,
    minSize: l.minSize ?? 0,
    maxSize: l.maxSize ?? 5000,
    blend: l.blend,
  });
  let color: number[], alpha: number, head: number, tails: number[];
  if (system.renderer === 'trails') {
    color = system.colorMin.map((v, i) => lerp(v, system.colorMax[i], random(1)) / 255);
    const initial = lerp(system.alpha[0], system.alpha[1], random(2));
    const trailTime = lerp(system.trailTime[0], system.trailTime[1], random(3));
    // C_INIT_MoveBetweenPoints lives until it reaches the impact; C_INIT_DistanceToCPInit
    // shortens the life of shots closer than its range.
    const life =
      travel * (system.lifetimeDistance ? Math.min(1, stop / INCH / system.lifetimeDistance) : 1);
    if (steady) {
      if (age >= reducedMotion.time) return;
      return {
        head: stop,
        color,
        alpha: initial,
        layers: system.layers.map((l) => layer(Math.max(0, stop - reducedMotion.length), l)),
      };
    }
    if (age >= life) return;
    alpha = initial * fadeFactor(system.fade, age / life);
    head = Math.min(stop, speed * age);
    // C_OP_RenderTrails: speed × trail time, within the layer's length bounds, growing over
    // its fade-in.
    tails = system.layers.map((l) => {
      const length =
        Math.min(l.maxLength ?? 2000, Math.max(l.minLength ?? 0, system.speed * trailTime)) *
        INCH *
        (l.lengthFadeIn ? Math.min(1, age / l.lengthFadeIn) : 1);
      return Math.max(0, head - length);
    });
  } else {
    // Ropes: the texture streak (one texture length) scrolls from the muzzle to the impact.
    color = system.colorFade.map((v) => v / 255);
    alpha = 1;
    if (steady) {
      if (age >= reducedMotion.time) return;
      head = stop;
      tails = system.layers.map(() => Math.max(0, stop - reducedMotion.length));
      return { head, color, alpha, layers: system.layers.map((l, i) => layer(tails[i], l)) };
    }
    if (age >= travel) return;
    head = Math.min(stop, speed * age);
    tails = system.layers.map(() => Math.max(0, head - system.segment * INCH));
  }
  if (alpha <= 0.001) return;
  return { head, color, alpha, layers: system.layers.map((l, i) => layer(tails[i], l)) };
}

/** Reduced motion: a static stroke this long (m) ending at the impact, shown this long (s). */
export const reducedMotion = Object.freeze({ length: 1.5, time: 0.15 });

/** The longest a tracer lives (s): the slowest official system across the shared shot reach,
 * or the reduced-motion stroke. */
export const tracerMaxLife = Math.max(
  reducedMotion.time,
  ...Object.values(systems)
    .map(drawn)
    .filter((system) => system !== undefined)
    .map((system) => shotReach / (system.speed * INCH)),
);
