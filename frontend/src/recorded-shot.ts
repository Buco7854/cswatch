import { frameAt, poseTimingAt } from './playback';
import { playerPose } from './player-pose';
import { firstPersonView, type CameraView } from './pov-camera';
import type { GameEvent, Playback } from './types';

type Point = [number, number, number];
/** One shot's ray in scene metres: where the bullet left and its direction. */
export type ShotAim = {
  origin: Point;
  direction: Point;
  /** "message": the server's firearm message (eye + recoil at the shot's sub-tick moment);
   * "punch": the pawn's eye plus twice its aim punch; "eye": the viewer's frame-interpolated
   * eye, for replays processed before shots were recorded. */
  source: 'message' | 'punch' | 'eye';
  /** The recorded inaccuracy + spread bound (radians): the seeded per-bullet offset lies
   * inside it and is not reconstructed. */
  spread?: number;
};

type Recorded = { tick: number; event: GameEvent };
const indexes = new WeakMap<GameEvent[], Map<string, Recorded[]>>();
function recordedShots(events: GameEvent[]) {
  let index = indexes.get(events);
  if (index) return index;
  index = new Map();
  for (const event of events) {
    if (
      event.type !== 'weapon_fire' ||
      typeof event.user_steamid !== 'string' ||
      !Number.isFinite(event.shot_pitch) ||
      !Number.isFinite(event.shot_yaw) ||
      !Number.isFinite(event.shot_x) ||
      !Number.isFinite(event.shot_y) ||
      !Number.isFinite(event.shot_z)
    )
      continue;
    const list = index.get(event.user_steamid) ?? [];
    list.push({ tick: event.tick, event });
    index.set(event.user_steamid, list);
  }
  for (const list of index.values()) list.sort((a, b) => a.tick - b.tick);
  indexes.set(events, index);
  return index;
}

/** Source angles (degrees) to a scene direction (three.js axes: x, z up as y, −y as z). */
export function shotDirection(pitch: number, yaw: number): Point {
  const p = (pitch * Math.PI) / 180,
    y = (yaw * Math.PI) / 180;
  return [Math.cos(y) * Math.cos(p), -Math.sin(p), -Math.sin(y) * Math.cos(p)];
}

/** The recorded ray of `id`'s latest shot within `before` ticks up to `tick`. */
export function recordedShotAt(
  events: GameEvent[],
  id: string,
  tick: number,
  before = 0,
): ShotAim | undefined {
  const list = recordedShots(events).get(id);
  if (!list) return;
  let low = 0,
    high = list.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (list[middle].tick <= tick) low = middle + 1;
    else high = middle;
  }
  const found = list[low - 1];
  if (!found || tick - found.tick > before) return;
  const e = found.event;
  return {
    origin: [e.shot_x! * 0.0254, e.shot_z! * 0.0254, -e.shot_y! * 0.0254],
    direction: shotDirection(e.shot_pitch!, e.shot_yaw!),
    source: e.shot_source === 'punch' ? 'punch' : 'message',
    ...(Number.isFinite(e.shot_spread) ? { spread: e.shot_spread as number } : {}),
  };
}

/** The ray every shot presentation shares — tracer, world impact, decal, impact sound and body
 * hit: the recorded shot when the replay has it, else the recorded eye. */
export function shotAim(data: Playback, id: string, tick: number, before = 0): ShotAim | undefined {
  return recordedShotAt(data.events, id, tick, before) ?? eyeAim(data, id, tick);
}

/** The recorded eye along the frame-interpolated view: the fallback, and what shots used before
 * shots were recorded. */
export function eyeAim(data: Playback, id: string, tick: number): ShotAim | undefined {
  const span = frameAt(data, tick);
  const pawn = span.frame.players.find((player) => player.id === id);
  if (!pawn?.alive) return;
  const view = firstPersonView(
    playerPose(
      pawn,
      span.next.players.find((player) => player.id === id),
      span.alpha,
      poseTimingAt(data, span, id),
    ),
  );
  const d = view.target.map((value, axis) => value - view.position[axis]);
  const length = Math.hypot(...d);
  if (!length) return;
  return {
    origin: view.position as Point,
    direction: d.map((value) => value / length) as Point,
    source: 'eye',
  };
}

/** The shot as a camera-style segment (eye → a point 8 m along the shot). */
export function shotView(aim: ShotAim): CameraView {
  return {
    position: aim.origin,
    target: aim.origin.map((value, axis) => value + aim.direction[axis] * 8) as Point,
  };
}
