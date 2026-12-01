import { shotAim } from './recorded-shot';
import type { WorldQueries } from './world/queries';
import type { Playback } from './types';

type Point = [number, number, number];
/** A recorded shot as it leaves the recorded eye along its recorded ray (see shotAim), ending
 * where it meets the prepared map (scene metres). */
export type ShotRay = {
  from: Point;
  to: Point;
  direction: Point;
  material?: number;
  /** World-space normal of the surface hit. */
  normal?: Point;
};
export const shotReach = 80;

export function recordedShotRay(
  data: Playback,
  id: string,
  tick: number,
  queries: Pick<WorldQueries, 'hit'>,
): ShotRay | null {
  const aim = shotAim(data, id, tick);
  if (!aim) return null;
  const { origin, direction } = aim;
  const far = origin.map((value, axis) => value + direction[axis] * shotReach) as Point;
  const found = queries.hit({ target: origin, position: far });
  return {
    from: origin,
    to: found ? (found.point.toArray() as Point) : far,
    direction,
    ...(found ? { material: found.material } : {}),
    ...(found?.normal ? { normal: found.normal.toArray() as Point } : {}),
  };
}
