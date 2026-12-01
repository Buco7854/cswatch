import { expect, test } from '@playwright/test';
import { projectilesAt } from '../src/utility-state';
import { burstLayers, burstParticles, sparkParticles } from '../src/explosion-particles';
import { fireLayers, fireParticles, type FireLayerId } from '../src/inferno-particles';

// Effects take continuous replay time. Sampled at 60 Hz, a moving projectile or a live particle
// system must change on every frame, never hold one recorded sample or one tick.
const rate = 64;
const frame = 1 / 60;

test('a projectile in flight moves on every 60 Hz frame between its recorded samples', () => {
  // Recorded every eight ticks along a parabola, like the parser's trajectory samples.
  const points = Array.from({ length: 12 }, (_, i) => {
    const t = (i * 8) / rate;
    return { tick: 1000 + i * 8, x: 400 * t, y: 50 * t, z: 300 * t - 400 * t * t };
  });
  const path = { id: 'he-1', kind: 'he', points };
  let previous: { x: number; y: number; z: number } | undefined;
  for (let second = 0; second < 1.3; second += frame) {
    const tick = 1000 + second * rate;
    const [state] = projectilesAt([path], tick, rate, false);
    expect(state).toBeDefined();
    const after = points.findIndex((point) => point.tick > tick);
    const from = points[Math.max(0, after - 1)],
      to = points[after];
    // Exactly on the straight line between the bracketing samples.
    const alpha = (tick - from.tick) / (to.tick - from.tick);
    expect(state.point.x).toBeCloseTo(from.x + (to.x - from.x) * alpha, 6);
    expect(state.point.z).toBeCloseTo(from.z + (to.z - from.z) * alpha, 6);
    if (previous)
      expect(
        Math.hypot(
          state.point.x - previous.x,
          state.point.y - previous.y,
          state.point.z - previous.z,
        ),
      ).toBeGreaterThan(0.5);
    previous = state.point;
  }
});

const signature = (
  particles: readonly {
    position: readonly number[];
    alpha: number;
    size: number;
    rotation: number;
  }[],
) =>
  particles
    .map((p) => [...p.position, p.alpha, p.size, p.rotation].map((v) => v.toFixed(5)).join(','))
    .join(';');

test('explosion and fire particles advance on every 60 Hz frame', () => {
  const detonation = (kind: 'he' | 'flash', age: number) => ({
    id: kind + '-1',
    kind,
    origin: [0, 0, 0] as const,
    age,
    seed: 7,
    floor: -2,
  });
  for (const kind of ['he', 'flash'] as const) {
    const layers = burstLayers.filter((layer) => layer.kind === kind);
    let previous = '',
      held = 0,
      live = 0;
    for (let age = frame; age < 1; age += frame) {
      const all = layers.flatMap((layer) => burstParticles(layer, [detonation(kind, age)]));
      if (kind === 'he') all.push(...sparkParticles([detonation(kind, age)]));
      const now = signature(all);
      if (all.length) live++;
      if (all.length && now === previous) held++;
      previous = now;
    }
    // The flash burst lives about a quarter of a second.
    expect(live, kind).toBeGreaterThan(kind === 'he' ? 50 : 10);
    expect(held, kind).toBe(0);
  }
  const points = [{ position: [0, 0, 0] as const, seed: 0.3, from: 0, until: 7 }];
  for (const id of Object.keys(fireLayers) as FireLayerId[]) {
    if (id === 'scorch') continue;
    let previous = '',
      held = 0;
    for (let time = 2; time < 3; time += frame) {
      const now = signature(fireParticles(id, points, time));
      expect(now.length, id).toBeGreaterThan(0);
      if (now === previous) held++;
      previous = now;
    }
    expect(held, id).toBe(0);
  }
});
