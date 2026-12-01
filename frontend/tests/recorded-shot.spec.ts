import { expect, test } from '@playwright/test';
import { recordedShotAt, shotAim, shotDirection, shotView } from '../src/recorded-shot';
import { traceRecordedShot } from '../src/shot-tracer';
import { shotReach } from '../src/shot-ray';
import type { GameEvent, Playback } from '../src/types';

// One ray per recorded shot, shared by the tracer, world impact, decal, impact sound and blood.
const fire = (tick: number, extra: Partial<GameEvent> = {}): GameEvent => ({
  type: 'weapon_fire',
  tick,
  user_steamid: 'a',
  weapon: 'weapon_ak47',
  shot_x: 100,
  shot_y: 200,
  shot_z: 64,
  shot_pitch: 0,
  shot_yaw: 90,
  shot_spread: 0.01,
  shot_source: 'message',
  ...extra,
});

test('a shot’s recorded ray is found by shooter and tick, within the allowed ticks before', () => {
  const events = [
    fire(100),
    fire(110, { shot_yaw: 0, shot_source: 'punch' }),
    fire(120, { shot_x: undefined }),
  ];
  const at100 = recordedShotAt(events, 'a', 100)!;
  expect(at100.source).toBe('message');
  expect(at100.spread).toBe(0.01);
  // Source inches, z up → scene metres, y up and −y as z.
  expect(at100.origin.map((v) => +v.toFixed(4))).toEqual([2.54, 1.6256, -5.08]);
  // Yaw 90° faces Source +y, which is scene −z.
  const close = (actual: number[], expected: number[]) =>
    expected.forEach((value, axis) => expect(actual[axis]).toBeCloseTo(value, 6));
  close(at100.direction, [0, 0, -1]);
  expect(recordedShotAt(events, 'a', 101)).toBeUndefined();
  expect(recordedShotAt(events, 'a', 102, 2)?.source).toBe('message');
  expect(recordedShotAt(events, 'a', 111, 2)?.source).toBe('punch');
  // A shot without a recorded ray is not used; nor are other shooters' shots.
  expect(recordedShotAt(events, 'a', 120)).toBeUndefined();
  expect(recordedShotAt(events, 'b', 100)).toBeUndefined();
  // Pitch is positive downwards, as in the game.
  close(shotDirection(90, 0), [0, -1, 0]);
});

test('replays without recorded shots keep the recorded eye', () => {
  const data = {
    tickRate: 64,
    events: [{ type: 'weapon_fire', tick: 10, user_steamid: 'a', weapon: 'weapon_ak47' }],
    players: [{ id: 'a', name: 'a', team: 2 }],
    rounds: [],
    frames: [
      {
        tick: 8,
        players: [{ id: 'a', x: 0, y: 0, z: 0, yaw: 0, pitch: 0, alive: true, team: 2 }],
      },
      {
        tick: 12,
        players: [{ id: 'a', x: 0, y: 0, z: 0, yaw: 0, pitch: 0, alive: true, team: 2 }],
      },
    ],
  } as unknown as Playback;
  const aim = shotAim(data, 'a', 10)!;
  expect(aim.source).toBe('eye');
  [1, 0, 0].forEach((value, axis) => expect(aim.direction[axis]).toBeCloseTo(value, 6));
});

test('the tracer ends where the shot’s eye ray meets the map, like the impact and decal', () => {
  const aim = {
    origin: [0, 1.6, 0] as [number, number, number],
    direction: shotDirection(-2, 10),
    source: 'message' as const,
  };
  // A wall at x = 6 m.
  const wall = (segment: { target: number[]; position: number[] }) => {
    const [ax, ay, az] = segment.target,
      [bx, by, bz] = segment.position;
    if (bx <= 6 || ax >= 6) return segment.position as [number, number, number];
    const t = (6 - ax) / (bx - ax);
    return [6, ay + (by - ay) * t, az + (bz - az) * t] as [number, number, number];
  };
  const view = shotView(aim);
  const ray = traceRecordedShot(view, wall)!;
  const end = ray.origin.map((v, axis) => v + ray.direction[axis] * ray.stop);
  const impact = wall({
    target: aim.origin,
    position: aim.origin.map((v, axis) => v + aim.direction[axis] * shotReach),
  });
  for (let axis = 0; axis < 3; axis++) expect(end[axis]).toBeCloseTo(impact[axis], 9);
  expect(ray.hit).toBe(true);
  // A wall in front of the muzzle proxy leaves nothing to draw.
  expect(
    traceRecordedShot(view, (segment) =>
      segment.position[0] > 0.3
        ? ([0.3, 1.6, 0] as [number, number, number])
        : (segment.position as [number, number, number]),
    ),
  ).toBeNull();
});
