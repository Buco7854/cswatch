import { useContext, useEffect, useMemo, type RefObject } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import {
  Color,
  CustomBlending,
  Group,
  InstancedInterleavedBuffer,
  InterleavedBufferAttribute as InterleavedAttribute,
  OneFactor,
  OneMinusSrcAlphaFactor,
  SRGBColorSpace,
  Vector2,
  Vector3,
  type InterleavedBufferAttribute,
} from 'three';
import { LineSegments2 } from 'three/addons/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/addons/lines/LineSegmentsGeometry.js';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import { shotAim, shotView } from '../recorded-shot';
import {
  createShotRayCache,
  povMuzzleScale,
  shotMuzzleWeight,
  shotRandom,
  tracerDrawn,
  tracerMaxLife,
  tracerState,
  tracerSystem,
  traceRecordedShot,
} from '../shot-tracer';
import { smokeTransmittance, type SmokeSample } from '../smoke-field';
import type { SceneTrace } from '../world/queries';
import type { Playback } from '../types';
import { useReducedMotion } from '../reduced-motion';
import { ReplayFrameContext } from '../replay-frames';
import { useTracerEvidence } from './EquipmentFire';

/** Tracers drawn at once (every player spraying at once stays within it). */
export const maxTracers = 48;
/** Segments per tracer and layer: smoke is sampled at their ends (tail, middle, head). */
const steps = 2;
/** Smoke over tracers: a coarse march (steps per sight line) at the tail, middle and head of at
 * most this many sight lines a frame, the followed player's strokes first. A stroke past the
 * budget keeps its last values; one without any stays hidden rather than show through smoke. */
const smokeSteps = 24;
const smokeBudget = 48;
/** Per segment: alpha at each end, world width (m), screen size bounds (fractions of the view
 * height) and how much it covers what is behind (0 additive, 1 the game's "blend add"). */
const stride = 6;

type Tracer = {
  id: string;
  tick: number;
  weapon: string;
};

/** One batch for every tracer: one line layer per renderer of the game's systems. */
export function tracerDraw() {
  const group = new Group();
  group.name = 'presentation-shot-tracers';
  const resolution = new Vector2();
  const layer = (order: number) => {
    const geometry = new LineSegmentsGeometry();
    geometry.setPositions(new Float32Array(maxTracers * steps * 6));
    geometry.setColors(new Float32Array(maxTracers * steps * 6));
    const extra = new InstancedInterleavedBuffer(
      new Float32Array(maxTracers * steps * stride),
      stride,
      1,
    );
    const names = ['AlphaStart', 'AlphaEnd', 'Width', 'MinSize', 'MaxSize', 'Cover'];
    names.forEach((name, i) =>
      geometry.setAttribute('instance' + name, new InterleavedAttribute(extra, 1, i)),
    );
    const positions = (geometry.getAttribute('instanceStart') as InterleavedBufferAttribute).data;
    const colors = (geometry.getAttribute('instanceColorStart') as InterleavedBufferAttribute).data;
    const material = new LineMaterial({
      linewidth: 1,
      vertexColors: true,
      transparent: true,
      depthWrite: false,
      toneMapped: false,
    });
    // Premultiplied: additive when a segment covers nothing, the game's "blend add" otherwise.
    material.blending = CustomBlending;
    material.blendSrc = OneFactor;
    material.blendDst = OneMinusSrcAlphaFactor;
    material.onBeforeCompile = (shader) => {
      shader.vertexShader = shader.vertexShader
        .replace(
          'void main() {',
          `attribute float instanceAlphaStart;
attribute float instanceAlphaEnd;
attribute float instanceWidth;
attribute float instanceMinSize;
attribute float instanceMaxSize;
attribute float instanceCover;
varying float vTracerAlpha;
varying float vTracerCover;
void main() {`,
        )
        .replace(
          'offset *= linewidth;',
          `vec4 tracerClip = ( position.y < 0.5 ) ? clipStart : clipEnd;
  // The particle's world width on screen, within the renderer's screen size bounds; below a
  // pixel it keeps one pixel at proportionally lower alpha (the same light, never vanishing).
  float tracerPixels = instanceWidth * projectionMatrix[ 1 ][ 1 ] * 0.5 * resolution.y / max( tracerClip.w, 1e-4 );
  tracerPixels = clamp( tracerPixels, instanceMinSize * resolution.y, instanceMaxSize * resolution.y );
  vTracerAlpha = ( ( position.y < 0.5 ) ? instanceAlphaStart : instanceAlphaEnd ) * min( tracerPixels, 1.0 );
  vTracerCover = instanceCover;
  offset *= max( tracerPixels, 1.0 );`,
        );
      shader.fragmentShader = shader.fragmentShader
        .replace(
          'void main() {',
          'varying float vTracerAlpha;\nvarying float vTracerCover;\nvoid main() {',
        )
        .replace(
          'gl_FragColor = vec4( diffuseColor.rgb, alpha );',
          `float tracerAlpha = alpha * vTracerAlpha;
  gl_FragColor = vec4( diffuseColor.rgb * tracerAlpha, tracerAlpha * vTracerCover );`,
        );
    };
    material.customProgramCacheKey = () => 'cswatch-tracer-trail';
    const mesh = new LineSegments2(geometry, material);
    mesh.frustumCulled = false;
    mesh.renderOrder = order;
    mesh.onBeforeRender = () => material.resolution.copy(resolution);
    group.add(mesh);
    return { mesh, geometry, material, positions, colors, extra };
  };
  // Every official system has two renderers.
  const layers = [layer(10), layer(11)];
  return { group, resolution, layers };
}

type Draw = ReturnType<typeof tracerDraw>;
const linear = new Color();
/** Writes tracer `slot` into the batch. `point` maps a distance along the shot to a scene
 * position; `clear` is how much of that point the viewer sees through smoke (0-1). */
export function writeTracer(
  draw: Draw,
  slot: number,
  point: (distance: number) => number[],
  state: NonNullable<ReturnType<typeof tracerState>>,
  clear: (distance: number) => number = () => 1,
) {
  // Particle colours are authored in sRGB; the batch works in linear light.
  linear.setRGB(state.color[0], state.color[1], state.color[2], SRGBColorSpace);
  const color = [linear.r, linear.g, linear.b];
  draw.layers.forEach((layer, l) => {
    const spec = state.layers[l];
    for (let s = 0; s < steps; s++) {
      const base = slot * steps + s;
      if (!spec) {
        layer.extra.array.fill(0, base * stride, (base + 1) * stride);
        continue;
      }
      const from = spec.tail + ((state.head - spec.tail) * s) / steps,
        to = spec.tail + ((state.head - spec.tail) * (s + 1)) / steps;
      layer.positions.array.set([...point(from), ...point(to)], base * 6);
      layer.colors.array.set([...color, ...color], base * 6);
      layer.extra.array.set(
        [
          state.alpha * clear(from),
          state.alpha * clear(to),
          spec.width,
          spec.minSize,
          spec.maxSize,
          spec.blend === 'blend-add' ? 1 : 0,
        ],
        base * stride,
      );
    }
  });
}

/** Shows the first `count` tracers of the batch. */
export function finishTracers(draw: Draw, count: number) {
  for (const layer of draw.layers) {
    layer.positions.needsUpdate = true;
    layer.colors.needsUpdate = true;
    layer.extra.needsUpdate = true;
    layer.geometry.instanceCount = count * steps;
    layer.mesh.visible = count > 0;
  }
}

export default function ShotTracers({
  data,
  tick,
  pov,
  trace,
  smoke,
}: {
  data: Playback;
  tick: number;
  pov?: string;
  trace: ReturnType<SceneTrace['fork']>;
  smoke?: RefObject<SmokeSample[]>;
}) {
  const evidence = useTracerEvidence();
  const frames = useContext(ReplayFrameContext);
  const steady = useReducedMotion();
  const invalidate = useThree((state) => state.invalidate);
  // The shots whose tracer the game draws and that may still be in flight, the followed
  // player's first, newest first.
  const active = useMemo(() => {
    if (!evidence || !data.frames.length) return [];
    const result: Tracer[] = [];
    const window = tracerMaxLife * data.tickRate + 1;
    for (const [id, shots] of evidence.index) {
      for (let i = shots.length - 1; i >= 0; i--) {
        const shot = shots[i];
        if (shot.tick > tick + 1) continue;
        if (tick - shot.tick > window) break;
        if (shot.tick < data.frames[0].tick) continue;
        if (!tracerDrawn(shot.weapon, shot.silenced, shot.index)) continue;
        result.push({ id, tick: shot.tick, weapon: shot.weapon });
      }
    }
    return result
      .sort((a, b) => Number(b.id === pov) - Number(a.id === pov) || b.tick - a.tick)
      .slice(0, maxTracers);
  }, [data, evidence?.index, pov, tick]);

  const rays = useMemo(
    () => createShotRayCache<ReturnType<typeof traceRecordedShot>>(512),
    [trace, evidence?.index],
  );
  const draw = useMemo(tracerDraw, []);
  const anchor = useMemo(() => new Vector3(), []);
  const offset = useMemo(() => new Vector3(), []);
  const seen = useMemo(() => new Map<string, [number, number, number]>(), []);

  useEffect(() => invalidate(), [active, invalidate]);
  useEffect(
    () => () => {
      for (const layer of draw.layers) {
        layer.geometry.dispose();
        layer.material.dispose();
      }
    },
    [draw],
  );
  useFrame(({ camera, size }) => {
    draw.resolution.set(size.width, size.height);
    // The frame clock, so a tracer living a few hundredths of a second is drawn on every frame.
    const now = frames?.active ? frames.tick : tick;
    const eye = camera.position.toArray();
    const volumes = smoke?.current ?? [];
    let count = 0,
      budget = volumes.length ? smokeBudget : 0;
    if (!volumes.length) seen.clear();
    for (const shot of active) {
      const system = tracerSystem(shot.weapon);
      if (!system) continue;
      const age = (now - shot.tick) / data.tickRate;
      if (age < 0) continue;
      const ray = rays.resolve(shot.id, shot.tick, () => {
        const aim = shotAim(data, shot.id, shot.tick);
        return aim ? traceRecordedShot(shotView(aim), trace) : null;
      });
      if (!ray) continue;
      const state = tracerState(
        age,
        ray.stop,
        system,
        (salt) => shotRandom(shot.id, shot.tick, salt),
        steady,
      );
      if (!state) continue;
      // The particle moves straight from the live muzzle (reprojected for the first-person
      // viewmodel's own lens) to the shot's impact.
      const hasAnchor = evidence?.muzzles?.get(shot.id)?.read(anchor);
      if (
        hasAnchor &&
        Math.hypot(anchor.x - ray.origin[0], anchor.y - ray.origin[1], anchor.z - ray.origin[2]) <
          1.5
      ) {
        if (shot.id === pov && 'fov' in camera && typeof camera.fov === 'number') {
          camera.worldToLocal(anchor);
          const scale = povMuzzleScale(size.width / size.height, camera.fov);
          anchor.x *= scale;
          anchor.y *= scale;
          camera.localToWorld(anchor);
        }
        offset.set(anchor.x - ray.origin[0], anchor.y - ray.origin[1], anchor.z - ray.origin[2]);
      } else offset.set(0, 0, 0);
      const point = (distance: number) => {
        const w = shotMuzzleWeight(distance, ray.stop);
        return [0, 1, 2].map(
          (axis) =>
            ray.origin[axis] + ray.direction[axis] * distance + offset.getComponent(axis) * w,
        );
      };
      // Smoke between the eye and the stroke hides it point by point like the world would.
      let clear: ((distance: number) => number) | undefined;
      if (volumes.length) {
        const tail = Math.min(...state.layers.map((layer) => layer.tail));
        const key = shot.id + ':' + shot.tick;
        let at = seen.get(key);
        if (budget >= 3) {
          budget -= 3;
          at = [0, 0.5, 1].map((f) => {
            const p = point(tail + (state.head - tail) * f) as [number, number, number];
            let through = 1;
            for (const cloud of volumes) through *= smokeTransmittance(cloud, eye, p, smokeSteps);
            return through;
          }) as [number, number, number];
          seen.set(key, at);
        }
        const [first, middle, last] = at ?? [0, 0, 0];
        const span = state.head - tail || 1;
        clear = (distance) => {
          const f = Math.min(1, Math.max(0, (distance - tail) / span));
          return f < 0.5
            ? first + (middle - first) * f * 2
            : middle + (last - middle) * (f - 0.5) * 2;
        };
      }
      writeTracer(draw, count, point, state, clear);
      count++;
    }
    finishTracers(draw, count);
    if (seen.size > maxTracers * 2) {
      const live = new Set(active.map((shot) => shot.id + ':' + shot.tick));
      for (const key of seen.keys()) if (!live.has(key)) seen.delete(key);
    }
  });

  return <primitive object={draw.group} />;
}
