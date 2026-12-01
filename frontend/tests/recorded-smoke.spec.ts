import { expect, test } from '@playwright/test';
import { build } from 'esbuild';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Vite's ?raw imports, as the shader modules use them.
const rawText = {
  name: 'raw-text',
  setup(plugin: import('esbuild').PluginBuild) {
    plugin.onResolve({ filter: /\?raw$/ }, ({ path, resolveDir }) => ({
      path: resolve(resolveDir, path.slice(0, -'?raw'.length)),
      namespace: 'raw-text',
    }));
    plugin.onLoad({ filter: /.*/, namespace: 'raw-text' }, async ({ path }) => ({
      contents: await readFile(path, 'utf8'),
      loader: 'text',
      resolveDir: dirname(path),
    }));
  },
};

// Label occlusion marches the same four-inch samples, noise and per-sample alpha as the volume shader.
test('label occlusion matches the drawn opacity of dense and dilute journal smoke', async ({
  page,
}) => {
  const bundle = await build({
    stdin: {
      contents: `
        export * as T from 'three';
        export { GRID, densityField, smokeTransmittance } from './src/smoke-field';
        export { SmokeVolumePass } from './src/smoke-volume';
      `,
      resolveDir: fileURLToPath(new URL('../', import.meta.url)),
    },
    bundle: true,
    plugins: [rawText],
    write: false,
    format: 'esm',
  });
  await page.route('**/__recorded_smoke__/**', (route) =>
    route.fulfill(
      route.request().url().endsWith('.js')
        ? { contentType: 'text/javascript', body: bundle.outputFiles[0].text }
        : { contentType: 'text/html', body: '<canvas></canvas>' },
    ),
  );
  await page.goto('/__recorded_smoke__/');
  const results = await page.evaluate(async () => {
    const { T, GRID, densityField, SmokeVolumePass, smokeTransmittance } = await import(
      '/__recorded_smoke__/lib.js' as string
    );
    const renderer = new T.WebGLRenderer({ canvas: document.querySelector('canvas'), alpha: true });
    renderer.setSize(64, 64);
    const camera = new T.PerspectiveCamera(60, 1, 0.1, 60);
    camera.position.z = 8;
    camera.updateMatrixWorld();
    const lighting = { sunDirection: new T.Vector3(0, 1, 0), sunColor: new T.Color(1, 1, 1) };
    const draw = (value: number) => {
      const density = new Uint8Array(GRID ** 3);
      for (let z = 12; z < 20; z++)
        for (let y = 12; y < 20; y++)
          for (let x = 12; x < 20; x++) density[x + GRID * (y + GRID * z)] = value;
      const field = densityField(density);
      const cloud = {
        key: 'journal-' + value,
        recorded: true,
        origin: [0, 0, 0],
        previous: field,
        current: field,
        bounds: field.bounds,
        amount: 1,
        scale: 1,
        mix: 1,
        age: 4,
        holes: [],
      };
      const scene = new T.Scene();
      const group = new T.Group();
      scene.add(group);
      const pass = new SmokeVolumePass(group);
      try {
        renderer.setClearColor(0x000000, 0);
        renderer.clear();
        if (!pass.render(renderer, scene, camera, [cloud], lighting, false, 1))
          throw new Error('Smoke render target unavailable');
        renderer.render(scene, camera);
        const pixel = new Uint8Array(4);
        const gl = renderer.getContext();
        gl.readPixels(32, 32, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
        return {
          alpha: pixel[3] / 255,
          expected: 1 - smokeTransmittance(cloud, [0, 0, 8], [0, 0, -8]),
        };
      } finally {
        pass.dispose();
      }
    };
    try {
      // 3/255 is a cloud's faint outer rim. Values at the noise-erosion
      // threshold speckle per pixel and are not compared one pixel at a time.
      return { dense: draw(255), dilute: draw(3) };
    } finally {
      renderer.dispose();
    }
  });
  // A saturated journal hides what lies behind it.
  expect(results.dense.expected).toBeGreaterThan(0.95);
  expect(Math.abs(results.dense.alpha - results.dense.expected)).toBeLessThan(0.04);
  // A dilute edge erodes into the noise and leaves the sightline mostly clear.
  expect(results.dilute.expected).toBeLessThan(0.5);
  expect(Math.abs(results.dilute.alpha - results.dilute.expected)).toBeLessThan(0.04);
});

// Smoke covers an actor like the world; with x-ray on, only the outline shows through it.
test('smoke hides an x-ray actor by depth and density and leaves only its outline', async ({
  page,
}) => {
  const bundle = await build({
    stdin: {
      contents: `
        export * as T from 'three';
        export { GRID, densityField, smokeTransmittance } from './src/smoke-field';
        export { SmokeVolumePass } from './src/smoke-volume';
        export { smokeHidesActor } from './src/smoke-render-state';
        export { agentXray, setXrayViewportHeight } from './src/agent-xray';
      `,
      resolveDir: fileURLToPath(new URL('../', import.meta.url)),
    },
    bundle: true,
    plugins: [rawText],
    write: false,
    format: 'esm',
  });
  await page.route('**/__smoked_actor__/**', (route) =>
    route.fulfill(
      route.request().url().endsWith('.js')
        ? { contentType: 'text/javascript', body: bundle.outputFiles[0].text }
        : { contentType: 'text/html', body: '<canvas></canvas>' },
    ),
  );
  await page.goto('/__smoked_actor__/');
  const results = await page.evaluate(async () => {
    const lib = await import('/__smoked_actor__/lib.js' as string);
    const { T, GRID, densityField, SmokeVolumePass, smokeTransmittance } = lib;
    const size = 128;
    const renderer = new T.WebGLRenderer({
      canvas: document.querySelector('canvas'),
      alpha: true,
      stencil: true,
    });
    renderer.setSize(size, size);
    lib.setXrayViewportHeight(size);
    const camera = new T.PerspectiveCamera(60, 1, 0.1, 60);
    camera.position.z = 8;
    camera.updateMatrixWorld();
    const lighting = { sunDirection: new T.Vector3(0, 1, 0), sunColor: new T.Color(1, 1, 1) };
    const density = new Uint8Array(GRID ** 3);
    for (let z = 12; z < 20; z++)
      for (let y = 12; y < 20; y++)
        for (let x = 12; x < 20; x++) density[x + GRID * (y + GRID * z)] = 255;
    const field = densityField(density);
    const cloud = {
      key: 'journal',
      recorded: true,
      origin: [0, 0, 0],
      previous: field,
      current: field,
      bounds: field.bounds,
      amount: 1,
      scale: 1,
      mix: 1,
      age: 4,
      holes: [],
    };
    const gl = renderer.getContext();
    const read = (x: number, y: number) => {
      const pixel = new Uint8Array(4);
      gl.readPixels(x, y, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
      return [...pixel].map((v) => v / 255);
    };
    // A red one-metre body whose feet are 1 m below the cloud's centre, at depth `z`.
    const shot = (z: number, xray: boolean) => {
      const scene = new T.Scene();
      const group = new T.Group();
      const actor = new T.Group();
      actor.position.set(0, -1, z);
      const body = new T.Mesh(
        new T.BoxGeometry(1, 2, 1),
        new T.MeshBasicMaterial({ color: 0xff0000 }),
      );
      body.position.y = 1;
      actor.add(body);
      scene.add(actor, group);
      const xrayPass = lib.agentXray(actor);
      const release = xrayPass.acquire();
      const pass = new SmokeVolumePass(group);
      try {
        scene.updateMatrixWorld(true);
        const hidden = lib.smokeHidesActor([cloud], camera.position, actor);
        xrayPass.sample(xray ? '#00ff00' : undefined, hidden);
        renderer.setClearColor(0x000000, 0);
        renderer.clear();
        if (!pass.render(renderer, scene, camera, [cloud], lighting, false, 1))
          throw new Error('Smoke render target unavailable');
        renderer.render(scene, camera);
        // The smoke is grey: red above green is the body, green above red the outline.
        const centre = read(size / 2, size / 2);
        let ring = 0;
        for (let x = 0; x < size; x++) {
          const [r, g] = read(x, size / 2);
          ring = Math.max(ring, g - r);
        }
        return {
          hidden,
          ring,
          red: centre[0] - centre[1],
          expected: smokeTransmittance(cloud, [0, 0, 8], [0, 0, z + 0.5]),
        };
      } finally {
        pass.dispose();
        release();
        body.geometry.dispose();
        body.material.dispose();
      }
    };
    try {
      return {
        inside: shot(0, true),
        insidePlain: shot(0, false),
        behind: shot(-5, true),
        before: shot(4, true),
      };
    } finally {
      renderer.dispose();
    }
  });
  for (const smoked of [results.inside, results.insidePlain, results.behind]) {
    // The body shows only as much as the smoke in front of it transmits.
    expect(smoked.expected).toBeLessThan(0.2);
    expect(smoked.red).toBeLessThan(smoked.expected + 0.06);
  }
  // Hidden actors keep their outline above the smoke, only with x-ray on.
  expect(results.inside.hidden).toBeGreaterThan(0.9);
  expect(results.inside.ring).toBeGreaterThan(0.8);
  expect(results.behind.ring).toBeGreaterThan(0.8);
  expect(results.insidePlain.ring).toBeLessThan(0.02);
  // An actor in front of the smoke is drawn whole, and is not outlined.
  expect(results.before.hidden).toBe(0);
  expect(results.before.red).toBeGreaterThan(0.95);
  expect(results.before.ring).toBeLessThan(0.02);
});
