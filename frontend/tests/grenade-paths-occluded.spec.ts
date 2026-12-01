import { expect, test } from '@playwright/test';
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';

// A grenade path drawn with the viewer's own objects against an opaque wall: the visible part is
// solid; behind the wall it stays readable as a fainter dashed line, and a bounce behind the wall
// is a hollow ring.
test('a path behind a wall is dashed and faint, and its markers are rings', async ({ page }) => {
  test.skip(Boolean(process.env.E2E_PRIVATE) || Boolean(process.env.E2E_SETUP));
  const bundle = await build({
    stdin: {
      contents: `export { pathDraw, setPathTime } from './src/components/GrenadePaths'; export * as THREE from 'three';`,
      resolveDir: fileURLToPath(new URL('../', import.meta.url)),
      loader: 'ts',
    },
    bundle: true,
    write: false,
    format: 'esm',
    jsx: 'automatic',
    loader: { '.svg': 'empty', '.css': 'empty' },
  });
  await page.route('**/__grenade_paths__/**', (route) =>
    route.fulfill(
      route.request().url().endsWith('.js')
        ? { contentType: 'text/javascript', body: bundle.outputFiles[0].text }
        : { contentType: 'text/html', body: '<canvas width="640" height="400"></canvas>' },
    ),
  );
  await page.goto('/__grenade_paths__/');
  const result = await page.evaluate(async () => {
    const { pathDraw, setPathTime, THREE } = await import('/__grenade_paths__/lib.js' as string);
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
    const camera = new THREE.PerspectiveCamera(60, 640 / 400, 0.1, 50);
    // An opaque wall covering everything left of the view's centre, between camera and path.
    const wall = new THREE.Mesh(
      new THREE.PlaneGeometry(4, 4),
      new THREE.MeshBasicMaterial({ color: 0x404040 }),
    );
    wall.position.set(-2, 0, -3);
    scene.add(wall);
    // Source inches (y forward 5 m), a bounce behind the wall at x −100, then straight on.
    const y = 5 / 0.0254;
    const xs = [-110, -100, -60, -20, 20, 60, 100];
    const points = xs.map((x, i) => ({ tick: i * 4, x, y, z: i === 0 ? 30 : 0 }));
    const path = {
      id: 'qa',
      points,
      start: 0,
      end: 1000,
      color: '#4aa3df',
      marker: '#c1e0c7',
      bounces: [1],
    };
    const draw = pathDraw(path);
    draw.cssSize.set(640, 400);
    setPathTime(draw, path, 500, 64, true);
    scene.add(draw.group);
    renderer.render(scene, camera);
    const gl = renderer.getContext();
    const pixel = (x: number, y: number) => {
      const out = new Uint8Array(4);
      gl.readPixels(Math.round(x), Math.round(400 - y), 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, out);
      return [out[0], out[1], out[2]];
    };
    const screen = (sx: number, sz: number) => {
      const v = new THREE.Vector3(sx * 0.0254, sz * 0.0254, -5).project(camera);
      return [(v.x + 1) * 320, (1 - v.y) * 200];
    };
    // Blue-dominant pixels are the path's colour.
    const tinted = (p: number[]) => p[2] > p[0] + 30;
    const row = (from: number, to: number) => {
      const [x0, y0] = screen(from, 0),
        [x1] = screen(to, 0);
      const values = [];
      for (let x = Math.ceil(x0); x <= x1; x++) values.push(pixel(x, y0));
      return values;
    };
    const behind = row(-58, -22),
      open = row(22, 58);
    // Runs of path-coloured and wall-coloured pixels along the hidden stretch: dashes and gaps.
    let changes = 0;
    for (let i = 1; i < behind.length; i++)
      if (tinted(behind[i]) !== tinted(behind[i - 1])) changes++;
    const [bx, by] = screen(-100, 0);
    return {
      behindShare: behind.filter(tinted).length / behind.length,
      behindChanges: changes,
      behindPeak: Math.max(...behind.map((p) => p[2])),
      openShare: open.filter(tinted).length / open.length,
      openPeak: Math.max(...open.map((p) => p[2])),
      // Below the bounce (the path runs through it sideways): only the ring can tint the wall.
      ring: [pixel(bx - 1, by + 3), pixel(bx, by + 3)],
      outside: pixel(bx, by + 6),
      wall: pixel(40, 40),
    };
  });
  console.log('occluded path', JSON.stringify(result));
  // In the open the path is solid and bright.
  expect(result.openShare).toBeGreaterThan(0.95);
  // Behind the wall it is still drawn, dashed (several dash/gap changes) and fainter.
  expect(result.behindShare).toBeGreaterThan(0.25);
  expect(result.behindShare).toBeLessThan(0.85);
  expect(result.behindChanges).toBeGreaterThanOrEqual(4);
  expect(result.behindPeak).toBeLessThan(result.openPeak);
  // The bounce behind the wall is still marked by a ring 3 px out, nothing beyond it.
  // (Bounce markers take the path's colour.)
  expect(result.ring.every((p) => p[2] > p[0] + 30)).toBe(true);
  expect(result.outside).toEqual(result.wall);
});
