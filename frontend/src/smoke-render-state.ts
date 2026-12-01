import { createContext, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import { Box3, Frustum, Matrix4, Vector3, type Object3D } from 'three';
import { smokeLimits, type SmokeTrack } from '../../shared/smoke-state.mjs';
import {
  HALF_GRID,
  scenePoint,
  smooth,
  smokeTransmittance,
  type SmokeField,
  type SmokeSample,
  type XYZ,
} from './smoke-field';

type SmokeTarget = {
  key: string;
  track: SmokeTrack;
  offset: number;
  previousOffset: number;
  updateTick: number;
  fadeTicks: number;
};
export type SmokeDensityRequest = { targets: SmokeTarget[] };
export type SmokeDensityResult = {
  key: string;
  offset: number;
  previous?: SmokeField;
  current?: SmokeField;
  stoppedAt?: number;
};

function targetAt(track: SmokeTrack, tick: number, rate: number): SmokeTarget | undefined {
  if (tick < track.start || tick >= track.end) return;
  let low = 0;
  let high = track.updates.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (track.updates[middle][0] <= tick) low = middle + 1;
    else high = middle;
  }
  const [updateTick, offset] = track.updates[low - 1];
  return {
    key: track.entity + ':' + track.serial + ':' + track.start,
    track,
    updateTick,
    offset,
    previousOffset: track.updates[low - 2]?.[1] ?? offset,
    fadeTicks: Math.min(rate * 0.1, (track.updates[low]?.[0] ?? track.end) - updateTick),
  };
}

const requestKey = (targets: SmokeTarget[]) =>
  targets.map(({ key, offset }) => key + '@' + offset).join('|');

/** Ask for the latest visible revision. Keep exact matches only, including
 * when a response arrives after a seek but before the next demand frame. */
export function useSmokeDensity(tracks: SmokeTrack[] | undefined, tick: number, rate: number) {
  const [responses, setResponses] = useState<{
    tracks: SmokeTrack[];
    rows: SmokeDensityResult[];
  }>();
  const invalidate = useThree((state) => state.invalidate);
  const controller = useRef<((targets: SmokeTarget[]) => void) | undefined>(undefined);
  const targets = useMemo(() => {
    const result: SmokeTarget[] = [];
    for (const track of tracks ?? []) {
      if (track.start > tick || result.length >= smokeLimits.active) break;
      const target = targetAt(track, tick, rate);
      if (target) result.push(target);
    }
    return result;
  }, [tracks, tick, rate]);
  const desired = useRef<SmokeTarget[]>([]);
  useLayoutEffect(() => {
    desired.current = targets;
  }, [targets]);
  useLayoutEffect(() => {
    if (!tracks?.length || typeof Worker === 'undefined') return;
    let worker: Worker | undefined;
    let active = true;
    let waiting = false;
    let last = '';
    let latest: SmokeTarget[] = [];
    const fail = () => {
      active = false;
      worker?.terminate();
      setResponses(undefined);
      invalidate();
    };
    const send = () => {
      if (waiting || !active) return;
      const request = requestKey(latest);
      if (request === last) return;
      last = request;
      if (!request) return;
      if (!worker) {
        try {
          worker = new Worker(new URL('./smoke-density.worker.ts', import.meta.url), {
            type: 'module',
          });
        } catch {
          fail();
          return;
        }
        worker.onmessage = ({ data }: MessageEvent<SmokeDensityResult[]>) => {
          if (!active) return;
          const exact = data.filter((row) =>
            desired.current.some(
              (target) => target.key === row.key && target.offset === row.offset,
            ),
          );
          if (exact.length) {
            setResponses((previous) => {
              const retained =
                previous?.tracks === tracks
                  ? previous.rows.filter(
                      (row) =>
                        desired.current.some(
                          (target) =>
                            target.key === row.key &&
                            (target.offset === row.offset || target.previousOffset === row.offset),
                        ) && !exact.some(({ key }) => key === row.key),
                    )
                  : [];
              return { tracks, rows: [...retained, ...exact] };
            });
          } else last = '';
          waiting = false;
          invalidate();
        };
        worker.onerror = fail;
        worker.onmessageerror = fail;
      }
      waiting = true;
      try {
        worker.postMessage({ targets: latest } satisfies SmokeDensityRequest);
      } catch {
        fail();
      }
    };
    controller.current = (target) => {
      latest = target;
      send();
    };
    return () => {
      active = false;
      controller.current = undefined;
      worker?.terminate();
    };
  }, [tracks, invalidate]);

  const rows = responses && responses.tracks === tracks ? responses.rows : [];
  const projection = useMemo(() => new Matrix4(), []);
  const frustum = useMemo(() => new Frustum(), []);
  const box = useMemo(() => new Box3(), []);
  const extent = useMemo(() => new Vector3().setScalar(HALF_GRID), []);
  useFrame(({ camera }) => {
    if (!controller.current) return;
    if (!targets.length) {
      controller.current(targets);
      return;
    }
    camera.updateMatrixWorld();
    frustum.setFromProjectionMatrix(
      projection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse),
    );
    controller.current(
      targets.filter(({ key, offset, track }) => {
        if (rows.some((row) => row.key === key && row.offset === offset)) return false;
        box.min.fromArray(scenePoint(track.origin));
        box.max.copy(box.min).add(extent);
        box.min.sub(extent);
        return frustum.intersectsBox(box);
      }),
    );
  });

  return targets.map((target) => {
    const exact = rows.find((row) => row.key === target.key && row.offset === target.offset);
    // The already displayed predecessor is part of the new pair. Hold it
    // briefly while the next field arrives, without applying late replies.
    const reply =
      exact ?? rows.find((row) => row.key === target.key && row.offset === target.previousOffset);
    return {
      key: target.key,
      track: target.track,
      density:
        reply?.current && reply.previous
          ? {
              current: reply.current,
              previous: exact ? reply.previous : reply.current,
              mix: exact ? smooth(tick - target.updateTick, target.fadeTicks) : 1,
              stoppedAt: reply.stoppedAt,
            }
          : undefined,
    };
  });
}

/** The drawn smoke clouds, for actors whose x-ray outline shows through them. */
export const ActorSmoke = createContext<RefObject<SmokeSample[]> | null>(null);

// The transmittance below which smoke hides a label, as the label overlay draws it.
const labelHidden = 0.12;
// Chest and head above an actor's feet, in scene metres.
const actorPoints = [1.05, 1.6];
const actorPoint = new Vector3();
/** How much smoke hides an actor from the eye: 0 clear, 1 hidden. Its clearer point decides,
 * and the transmittance that hides a label hides the actor entirely. */
export function smokeHidesActor(
  volumes: readonly SmokeSample[] | null | undefined,
  eye: Vector3,
  actor: Object3D,
) {
  if (!volumes?.length) return 0;
  const from = eye.toArray();
  let clearest = 0;
  for (const height of actorPoints) {
    actor.localToWorld(actorPoint.set(0, 0, 0));
    actorPoint.y += height;
    let transmittance = 1;
    for (const smoke of volumes)
      transmittance *= smokeTransmittance(smoke, from, actorPoint.toArray());
    clearest = Math.max(clearest, transmittance);
  }
  return Math.min(1, Math.max(0, (1 - clearest) / (1 - labelHidden)));
}

export function smokeHidesLabel(volumes: SmokeSample[], from: XYZ, to: XYZ) {
  let transmittance = 1;
  for (const smoke of volumes) {
    transmittance *= smokeTransmittance(smoke, from, to);
    if (transmittance <= labelHidden) return true;
  }
  return false;
}
