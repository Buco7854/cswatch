import { expect, test } from '@playwright/test';
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
import {
  fadeFactor,
  shotRandom,
  tracerDrawn,
  tracerMaxLife,
  tracerState,
  tracerSystem,
} from '../src/shot-tracer';
import { shotReach } from '../src/shot-ray';

// Tracers as the game's own particles draw them (shared/weapon-tracers.json).
const INCH = 0.0254;
const fixed = () => 0.5;

test('each weapon takes its official system and draws on the game’s tracer frequency', () => {
  const ak = tracerSystem('ak47')!,
    awp = tracerSystem('awp')!;
  expect(ak.renderer).toBe('trails');
  expect(ak.speed).toBe(20500);
  expect(ak.layers.map((layer) => layer.radiusScale)).toEqual([0.5, 0.75]);
  expect(awp.speed).toBe(30000);
  // The taser's wire system is not a bullet tracer; unknown weapons draw none.
  expect(tracerSystem('taser')).toBeUndefined();
  expect(tracerSystem('unknown')).toBeUndefined();
  // AK-47: every third shot of a burst (recoil index 0, 3, 6 …); fractional indices between
  // taps take their whole part.
  expect([0, 1, 2, 3, 4, 5, 6].map((i) => tracerDrawn('ak47', false, i))).toEqual([
    true,
    false,
    false,
    true,
    false,
    false,
    true,
  ]);
  expect(tracerDrawn('ak47', false, 0.37)).toBe(true);
  expect(tracerDrawn('ak47', false, 1.37)).toBe(false);
  // Silenced is the secondary mode: the M4A1-S and USP-S draw none silenced; the MP5-SD never.
  expect(tracerDrawn('m4a1_silencer', true, 0)).toBe(false);
  expect(tracerDrawn('m4a1silencer', false, 0)).toBe(true);
  expect(tracerDrawn('usp_silencer', true, 0)).toBe(false);
  expect(tracerDrawn('mp5sd', false, 0)).toBe(false);
  expect(tracerDrawn('awp', false, 0)).toBe(true);
  // Replays without the recorded index draw every shot.
  expect(tracerDrawn('ak47', false, undefined)).toBe(true);
  expect(tracerDrawn('taser', false, 0)).toBe(false);
});

test('a tracer moves at the game’s speed, fades by its envelope and dies on arrival', () => {
  const ak = tracerSystem('ak47')!;
  if (ak.renderer !== 'trails') throw new Error('trails');
  const speed = 20500 * INCH,
    stop = 20,
    life = stop / speed;
  // Invisible for the first 20% of its flight, full from 30% to 95%.
  expect(tracerState(life * 0.1, stop, ak, fixed)).toBeUndefined();
  const rising = tracerState(life * 0.25, stop, ak, fixed)!;
  const initial = (0.627451 + 0.686275) / 2;
  expect(rising.alpha).toBeCloseTo(initial * 0.5, 6);
  const mid = tracerState(life * 0.6, stop, ak, fixed)!;
  expect(mid.alpha).toBeCloseTo(initial, 6);
  expect(mid.head).toBeCloseTo(speed * life * 0.6, 6);
  // The trail: speed × trail time (1,900 in at the middle draw), capped at 1,200 in, growing
  // over each layer's own fade-in.
  expect(mid.layers[0].tail).toBeCloseTo(
    Math.max(0, mid.head - 1200 * INCH * Math.min(1, (life * 0.6) / 0.08)),
    6,
  );
  expect(mid.layers[1].tail).toBeCloseTo(
    Math.max(0, mid.head - 1200 * INCH * Math.min(1, (life * 0.6) / 0.095)),
    6,
  );
  // Width: the particle's radius (1 in) × the layer's radius scale, both sides.
  expect(mid.layers.map((layer) => layer.width)).toEqual([1 * INCH, 1.5 * INCH]);
  expect(mid.layers.map((layer) => [layer.minSize, layer.maxSize, layer.blend])).toEqual([
    [0.00075, 0.002, 'add'],
    [0.00075, 0.002, 'blend-add'],
  ]);
  expect(mid.color).toEqual([1, 1, 1]);
  expect(tracerState(life + 1e-6, stop, ak, fixed)).toBeUndefined();
  // Shots closer than 180 in live proportionally shorter (C_INIT_DistanceToCPInit).
  const near = 2;
  const nearLife = (near / speed) * (near / INCH / 180);
  expect(tracerState(nearLife * 0.5, near, ak, fixed)).toBeDefined();
  expect(tracerState(nearLife + 1e-6, near, ak, fixed)).toBeUndefined();
  // The AWP's warm range; each shot keeps its own draws.
  const awp = tracerSystem('awp')!;
  const warm = tracerState(0.02, 20, awp, (salt) => shotRandom('p', 100, salt))!;
  warm.color.forEach((value, i) =>
    expect(value * 255).toBeGreaterThanOrEqual([247, 188, 94][i] - 1e-6),
  );
  expect(shotRandom('p', 100, 1)).toBe(shotRandom('p', 100, 1));
  expect(shotRandom('p', 100, 1)).not.toBe(shotRandom('p', 101, 1));
  // The slowest official tracer still crosses the shared reach within the life window.
  expect(tracerMaxLife).toBeCloseTo(shotReach / (15500 * INCH), 6);
  // Reduced motion: a static short stroke at the impact, briefly.
  const still = tracerState(0.1, 20, ak, fixed, true)!;
  expect(still.head).toBe(20);
  expect(still.layers[0].tail).toBeCloseTo(18.5, 6);
  expect(tracerState(0.2, 20, ak, fixed, true)).toBeUndefined();
  expect(fadeFactor(ak.fade, 0.975)).toBeCloseTo(0.5, 6);
});

test('tracers are depth-tested, one pixel thin at the game’s screen size and hidden by smoke', async ({
  page,
}) => {
  test.skip(Boolean(process.env.E2E_PRIVATE) || Boolean(process.env.E2E_SETUP));
  const bundle = await build({
    stdin: {
      contents: `export { tracerDraw, writeTracer, finishTracers } from './src/components/ShotTracers'; export { tracerState, tracerSystem } from './src/shot-tracer'; export * as THREE from 'three';`,
      resolveDir: fileURLToPath(new URL('../', import.meta.url)),
      loader: 'ts',
    },
    bundle: true,
    write: false,
    format: 'esm',
    jsx: 'automatic',
    loader: { '.svg': 'empty', '.css': 'empty' },
  });
  await page.route('**/__tracers__/**', (route) =>
    route.fulfill(
      route.request().url().endsWith('.js')
        ? { contentType: 'text/javascript', body: bundle.outputFiles[0].text }
        : { contentType: 'text/html', body: '<canvas width="640" height="400"></canvas>' },
    ),
  );
  await page.goto('/__tracers__/');
  const result = await page.evaluate(async () => {
    const { tracerDraw, writeTracer, finishTracers, tracerState, tracerSystem, THREE } =
      await import('/__tracers__/lib.js' as string);
    const canvas = document.querySelector('canvas')!;
    const renderer = new THREE.WebGLRenderer({
      canvas,
      preserveDrawingBuffer: true,
      antialias: false,
    });
    renderer.setPixelRatio(1);
    renderer.setSize(640, 400, false);
    renderer.setClearColor(0x000000, 1);
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(60, 640 / 400, 0.1, 200);
    // An opaque wall in front of the left half of the near tracer.
    const wall = new THREE.Mesh(
      new THREE.PlaneGeometry(6, 3),
      new THREE.MeshBasicMaterial({ color: 0x303030 }),
    );
    wall.position.set(-3, 0, -6);
    scene.add(wall);
    const draw = tracerDraw();
    draw.resolution.set(640, 400);
    scene.add(draw.group);
    const ak = tracerSystem('ak47');
    // A mid-flight AK tracer.
    const state = tracerState(0.03, 40, ak, () => 0.5);
    const stroke = (from: number[], to: number[]) => (d: number) => {
      const t = (d - state.layers[1].tail) / (state.head - state.layers[1].tail);
      return from.map((v, i) => v + (to[i] - v) * t);
    };
    // Near (10 m) crossing behind the wall, far (80 m), and one running into smoke halfway.
    writeTracer(draw, 0, stroke([3, 0, -10], [-3, 0, -10]), state);
    writeTracer(draw, 1, stroke([-20, 25, -80], [20, 25, -80]), state);
    const half = (state.layers[1].tail + state.head) / 2;
    writeTracer(draw, 2, stroke([3, 4, -12], [-3, 4, -12]), state, (d: number) =>
      d < half ? 1 : 0,
    );
    // One wholly behind smoke.
    writeTracer(draw, 3, stroke([3, -4, -12], [-3, -4, -12]), state, () => 0);
    finishTracers(draw, 4);
    renderer.render(scene, camera);
    const gl = renderer.getContext();
    const read = (x: number, y: number) => {
      const out = new Uint8Array(4);
      gl.readPixels(x, 400 - y, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, out);
      return out[0] + out[1] + out[2];
    };
    const project = (x: number, y: number, z: number) => {
      const v = new THREE.Vector3(x, y, z).project(camera);
      return [Math.round((v.x + 1) * 320), Math.round((1 - v.y) * 200)];
    };
    // A column across the stroke: its lit rows and its peak.
    const column = (x: number, y: number, z: number) => {
      const [cx, cy] = project(x, y, z);
      const values = [];
      for (let row = cy - 6; row <= cy + 6; row++) values.push(read(cx, row));
      return { rows: values.filter((v) => v > 0).length, peak: Math.max(...values) };
    };
    const wallRow = project(-1.5, 0, -10);
    return {
      open: column(1.5, 0, -10),
      behind: read(wallRow[0], wallRow[1]),
      wall: read(10, wallRow[1]),
      far: column(0, 25, -80),
      beforeSmoke: column(1.5, 4, -12),
      inSmoke: column(-2.7, 4, -12),
      smoked: column(0, -4, -12),
      calls: renderer.info.render.calls,
    };
  });
  console.log('tracer render', JSON.stringify(result));
  // Thin as the game draws it (0.2% of the view height at most: under a pixel here), lit.
  expect(result.open.peak).toBeGreaterThan(60);
  expect(result.open.rows).toBeLessThanOrEqual(2);
  // Behind the wall only the wall: no laser through walls.
  expect(result.behind).toBe(result.wall);
  // 80 m away still one faint pixel, fainter than near.
  expect(result.far.peak).toBeGreaterThan(0);
  expect(result.far.peak).toBeLessThan(result.open.peak);
  expect(result.far.rows).toBeLessThanOrEqual(2);
  // Smoke hides what is behind it: a stroke wholly in smoke draws nothing, and one running into
  // smoke fades toward its hidden end (sampled at its tail, middle and head).
  expect(result.smoked.peak).toBe(0);
  expect(result.beforeSmoke.peak).toBeGreaterThan(60);
  expect(result.inSmoke.peak).toBeLessThan(result.beforeSmoke.peak / 3);
  // The wall and the two renderer layers.
  expect(result.calls).toBe(3);
});
