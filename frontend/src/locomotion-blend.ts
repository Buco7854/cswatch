import official from '../../shared/agent-locomotion-blend.json' with { type: 'json' };
import type { AgentWeaponClass } from '../../shared/agent-animation';

/** One point of the game's Move blend space: a clip at the local velocity it represents
 * (inches per second, x forward, y to the left). */
export type LocomotionPoint = { role: string; x: number; y: number; duration?: number };
export type LocomotionSpace = {
  points: LocomotionPoint[];
  triangles: number[][];
  hull: number[];
};
export type LocomotionWeight = { point: LocomotionPoint; weight: number };

export const locomotionSpaces = official.classes as Record<
  AgentWeaponClass,
  { stand: LocomotionSpace; crouch: LocomotionSpace }
>;

/** The blend space's weights at a local velocity: barycentric inside its triangulation and,
 * as in the game, the nearest hull point outside it (beyond the run speed). */
export function locomotionWeights(
  space: LocomotionSpace,
  x: number,
  y: number,
): LocomotionWeight[] {
  const { points } = space;
  if (!Number.isFinite(x) || !Number.isFinite(y)) x = y = 0;
  for (const [a, b, c] of space.triangles) {
    const p = points[a],
      q = points[b],
      r = points[c];
    const det = (q.y - r.y) * (p.x - r.x) + (r.x - q.x) * (p.y - r.y);
    if (!det) continue;
    const u = ((q.y - r.y) * (x - r.x) + (r.x - q.x) * (y - r.y)) / det;
    const v = ((r.y - p.y) * (x - r.x) + (p.x - r.x) * (y - r.y)) / det;
    const w = 1 - u - v;
    const epsilon = -1e-6;
    if (u >= epsilon && v >= epsilon && w >= epsilon) {
      const weights = [
        { point: p, weight: u },
        { point: q, weight: v },
        { point: r, weight: w },
      ].filter((entry) => entry.weight > 1e-9);
      const total = weights.reduce((sum, entry) => sum + entry.weight, 0);
      return weights.map((entry) => ({ point: entry.point, weight: entry.weight / total }));
    }
  }
  let best: LocomotionWeight[] = [{ point: points[space.hull[0]], weight: 1 }];
  let closest = Infinity;
  for (let i = 0; i + 1 < space.hull.length; i++) {
    const a = points[space.hull[i]],
      b = points[space.hull[i + 1]];
    const dx = b.x - a.x,
      dy = b.y - a.y;
    const length = dx * dx + dy * dy;
    const t = length ? Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / length)) : 0;
    const distance = (a.x + dx * t - x) ** 2 + (a.y + dy * t - y) ** 2;
    if (distance < closest) {
      closest = distance;
      best = [
        { point: a, weight: 1 - t },
        { point: b, weight: t },
      ].filter((entry) => entry.weight > 1e-9);
    }
  }
  return best;
}
