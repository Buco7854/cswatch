import { chooseCameraControl } from './fixtures/viewer-transport';
import { fulfillReplayFixture, replayFixture } from './fixtures/streamed-replay';
import { expect, test, type Page, type Route } from '@playwright/test';
import { writeFile } from 'node:fs/promises';
import { installDemoMapDescriptor } from './fixtures/map-assets';
import { originalMapReplay, qaActor } from './fixtures/original-map';
import { nativeMap } from './fixtures/native-map';
import { installOriginalCameraProbe } from './fixtures/original-camera';
import { selectOptionsCategory } from './fixtures/viewer-options';
import { originalAnimatedAgentGLB } from './fixtures/original-agent';

const opponent = '76561198000000002',
  teammate = '76561198000000003';
// Viewer-space wall or roof added to the original floor rooms.
const occluder = (roof = false) =>
  roof
    ? [
        [
          [-60, 4, -60],
          [60, 4, -60],
          [60, 4, 60],
          [-60, 4, 60],
        ],
      ]
    : [
        [
          [-5, 0, 0],
          [5, 0, 0],
          [5, 4, 0],
          [-5, 4, 0],
        ],
      ];
async function fixture(
  page: Page,
  id: string,
  options: {
    wall?: boolean;
    death?: boolean;
    native?: boolean | 'head';
    flash?: boolean;
    crowded?: boolean;
    crosshair?: boolean;
  } = {},
) {
  const data = originalMapReplay();
  data.grenades = [];
  data.players.push({ id: teammate, name: 'Original QA teammate', team: 3 });
  data.frames = Array.from({ length: 21 }, (_, index) => ({
    tick: index * 32,
    players: [
      {
        ...data.frames[0].players[0],
        x: -200,
        y: options.crowded && index === 20 ? -1820 : 0,
        yaw: options.crowded && index === 20 ? 90 : 0,
        health: options.death && index >= 2 ? 0 : 75,
        alive: !(options.death && index >= 2),
        flash: options.flash ? (index === 1 || index === 2 ? 1.03 : 0) : undefined,
      },
      {
        ...data.frames[0].players[1],
        x: 200,
        // A head-height label straight ahead would sit on the reticle area.
        y: options.native === 'head' ? 80 : 0,
        health: 37,
        duck: options.native === 'head' && index >= 2 ? 1 : 0,
      },
      {
        ...data.frames[0].players[0],
        id: teammate,
        x: options.crowded ? 210 : -200,
        y: options.crowded ? 0 : 200,
        health: 64,
      },
    ],
  }));
  data.events = [
    {
      type: 'player_hurt',
      tick: 32,
      user_steamid: qaActor,
      attacker_steamid: opponent,
      dmg_health: 25,
    },
    ...(options.death
      ? [
          {
            type: 'player_death',
            tick: 64,
            user_steamid: qaActor,
            attacker_steamid: opponent,
            weapon: 'ak47',
          },
        ]
      : []),
  ];
  await page.addInitScript((crosshair) => {
    localStorage.setItem('cswatch.language', 'en');
    for (const key of ['viewer-settings-v3', 'viewer-settings-v3-mobile'])
      localStorage.setItem(
        key,
        JSON.stringify({
          quality: 'low',
          xray: true,
          playerLabels: true,
          economy: key === 'viewer-settings-v3',
          autoHideControls: false,
          killReplay: false,
          grenadeLanding: false,
          radar: false,
          killfeed: false,
          crosshair,
        }),
      );
  }, options.crosshair ?? true);
  await page.route(`**/api/demos/${id}`, (route) =>
    route.fulfill({
      json: {
        id,
        name: 'Original spectator QA positions',
        status: 'ready',
        public: true,
        owned: false,
        map: data.map,
      },
    }),
  );
  await page.route(`**/api/demos/${id}/playback`, (route) => fulfillReplayFixture(route, data));
  const world = nativeMap(
    data.map,
    options.wall || options.crowded ? occluder(options.crowded) : [],
  );
  const model = world.model(id);
  await installDemoMapDescriptor(page, id, {
    model,
    overview: null,
  });
  await world.route(page);
  if (options.native) {
    await page.route('**/api/assets/agents', (route) =>
      route.fulfill({ json: { ct: '/map-assets/agents/ct.glb', t: '/map-assets/agents/t.glb' } }),
    );
    await page.route('**/map-assets/agents/*.glb', (route) =>
      route.fulfill({
        contentType: 'model/gltf-binary',
        body: originalAnimatedAgentGLB(options.native === 'head' ? 'head_0' : undefined),
      }),
    );
  }
  return data;
}
/** Visible label footprints: a reduced label occupies only its chevron. */
function paintedLabels(page: Page) {
  return page.locator('.scene .actor-label').evaluateAll((nodes) =>
    nodes
      .filter((node) => getComputedStyle(node).visibility === 'visible')
      .map((node) =>
        ((node as HTMLElement).dataset.compact
          ? node.querySelector('.actor-label-marker')!
          : node
        ).getBoundingClientRect(),
      )
      .map(({ left, top, right, bottom }) => ({ left, top, right, bottom })),
  );
}
async function camera(page: Page, name: string) {
  await chooseCameraControl(page, name);
}
async function option(
  page: Page,
  category: 'Visuals' | 'Playback',
  name: string,
  checked: boolean,
) {
  await page.getByRole('button', { name: 'Options', exact: true }).click();
  await selectOptionsCategory(page, category);
  await page.getByRole('switch', { name: new RegExp('^' + name) }).setChecked(checked);
  await page.getByRole('button', { name: 'Close viewer options', exact: true }).click();
}

test('actor labels avoid each other and HUD panels, and Overhead keeps a selected arrow visible over the roof', async ({
  page,
}) => {
  test.skip(Boolean(process.env.E2E_PRIVATE));
  await page.setViewportSize({ width: 1280, height: 720 });
  await fixture(page, 'spectator-overlay', { crowded: true });
  await page.goto('/watch/spectator-overlay?tick=0');
  const scene = page.locator('.scene');
  await expect(scene).toHaveAttribute('data-map-model-state', 'ready');
  const labels = scene.locator('.actor-label:visible');
  // The nearer player keeps the full label; the farther one, standing just
  // behind, cannot fit without covering it and is reduced or hidden.
  await expect(labels).not.toHaveCount(0);
  await expect(scene.locator(`.actor-label[data-player="${opponent}"]`)).toBeVisible();
  await expect(scene.locator(`.actor-label[data-player="${opponent}"]`)).not.toHaveAttribute(
    'data-compact',
  );
  const painted = await paintedLabels(page);
  for (const [index, box] of painted.entries())
    for (const other of painted.slice(index + 1))
      expect(
        box.right <= other.left ||
          box.left >= other.right ||
          box.bottom <= other.top ||
          box.top >= other.bottom,
      ).toBe(true);
  const crosshair = await page
    .locator('.viewer-stage [data-crosshair-source] > g')
    .first()
    .boundingBox();
  expect(crosshair).not.toBeNull();
  for (const label of painted)
    expect(
      label.bottom <= crosshair!.y - 2 || label.top >= crosshair!.y + crosshair!.height + 2,
    ).toBe(true);
  await expect(scene.locator('.overhead-player-marker')).toHaveCount(0);

  await page.locator('.viewer-stage').evaluate((stage) => {
    const label = [...stage.querySelectorAll('.actor-label')]
      .find((element) => getComputedStyle(element).visibility === 'visible')!
      .getBoundingClientRect();
    const bounds = stage.getBoundingClientRect();
    const uri = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(uri, 'svg');
    svg.id = 'qa-reticle';
    svg.classList.add('viewer-recorded-crosshair');
    svg.setAttribute('viewBox', `0 0 ${bounds.width} ${bounds.height}`);
    const glyph = document.createElementNS(uri, 'g');
    const ink = document.createElementNS(uri, 'rect');
    ink.setAttribute('x', String(label.x - bounds.x + 5));
    ink.setAttribute('y', String(label.y - bounds.y + 5));
    ink.setAttribute('width', '10');
    ink.setAttribute('height', '10');
    glyph.append(ink);
    svg.append(glyph);
    stage.append(svg);
  });
  await expect
    .poll(async () => {
      const reticle = await page.locator('#qa-reticle > g').boundingBox();
      return (await paintedLabels(page)).every(
        (label) =>
          label.right <= reticle!.x ||
          label.left >= reticle!.x + reticle!.width ||
          label.bottom <= reticle!.y ||
          label.top >= reticle!.y + reticle!.height,
      );
    })
    .toBe(true);
  await page.locator('#qa-reticle').evaluate((reticle) => reticle.remove());
  await expect(scene.locator(`.actor-label[data-player="${opponent}"]`)).not.toHaveAttribute(
    'data-compact',
  );

  await page.locator('.viewer-frame').evaluate((frame) => {
    const panel = document.createElement('div');
    panel.className = 'review-inputs-panel';
    panel.id = 'qa-hud-blocker';
    Object.assign(panel.style, {
      top: '35%',
      left: '40%',
      width: '20%',
      height: '30%',
      bottom: 'auto',
    });
    frame.append(panel);
  });
  await expect(labels).toHaveCount(0);
  await page.locator('#qa-hud-blocker').evaluate((panel) => panel.remove());
  await expect(scene.locator(`.actor-label[data-player="${opponent}"]`)).toBeVisible();

  await page.locator('.timeline-slider').fill('640');
  await option(page, 'Visuals', 'X-ray silhouettes', false);
  await camera(page, 'Overhead');
  const observed = scene.locator(`.overhead-player-marker[data-player="${qaActor}"]`);
  await expect(observed).toHaveAttribute('data-selected', 'true');
  await expect(observed).toHaveAttribute('data-team', '3');
  await expect(observed).toBeVisible();
  await expect(observed).toHaveCSS('--actor-heading', '-90deg');
  await expect(scene.locator('.overhead-player-marker[data-team="2"]')).toBeVisible();
  await expect(scene.locator(`.actor-label[data-player="${qaActor}"]`)).toBeHidden();
  const dock = await page.locator('.viewer-dock').boundingBox();
  const marker = await observed.boundingBox();
  expect(marker!.y + marker!.height).toBeLessThan(dock!.y);
  await camera(page, 'Free camera');
  await expect(scene.locator('.overhead-player-marker')).toHaveCount(0);
});
test('player names and real health render through an actual wall, obey X-ray and remain clear in both themes on desktop and phone', async ({
  page,
}, info) => {
  test.skip(Boolean(process.env.E2E_PRIVATE));
  await fixture(page, 'spectator-labels', { wall: true });
  await page.goto('/watch/spectator-labels');
  await expect(page.locator('.scene')).toHaveAttribute('data-map-model-state', 'ready');
  await camera(page, 'Player perspective');
  const label = page.locator(`.actor-label[data-player="${opponent}"]`);
  await expect(label).toBeVisible();
  await expect(label).toHaveAccessibleName('Original QA opponent, 37 health');
  // Through-wall labels stay readable but fainter than visible players.
  await expect(label).toHaveAttribute('data-occluded', 'true');
  expect(Number(await label.evaluate((node) => getComputedStyle(node).opacity))).toBeLessThan(0.8);
  await expect(label.locator('.actor-label-track > span')).toHaveAttribute('style', 'width: 37%;');
  const throughWall = await page.locator('.scene canvas').screenshot();
  await option(page, 'Visuals', 'X-ray silhouettes', false);
  await expect(label).toBeHidden();
  const occluded = await page.locator('.scene canvas').screenshot();
  const proxyPixels = await page.evaluate(
    async ({ on, off }) => {
      const read = async (bytes: number[]) => {
        const bitmap = await createImageBitmap(
          new Blob([new Uint8Array(bytes)], { type: 'image/png' }),
        );
        const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
        const ctx = canvas.getContext('2d')!;
        ctx.drawImage(bitmap, 0, 0);
        bitmap.close();
        return {
          width: canvas.width,
          height: canvas.height,
          pixels: ctx.getImageData(0, 0, canvas.width, canvas.height).data,
        };
      };
      const first = await read(on),
        last = await read(off);
      let count = 0;
      for (
        let y = Math.round(first.height / 2) + 20;
        y < Math.min(first.height, first.height / 2 + 140);
        y++
      )
        for (let x = Math.round(first.width / 2) - 30; x < first.width / 2 + 30; x++) {
          const at = (y * first.width + x) * 4;
          if (
            first.pixels[at] > first.pixels[at + 2] * 1.1 &&
            Math.abs(first.pixels[at] - last.pixels[at]) > 10
          )
            count++;
        }
      return count;
    },
    { on: [...throughWall], off: [...occluded] },
  );
  expect(
    proxyPixels,
    'Occluded player proxy must draw real pixels behind the wall',
  ).toBeGreaterThan(20);
  await option(page, 'Visuals', 'X-ray silhouettes', true);
  await expect(label).toBeVisible();
  for (const theme of ['dark', 'light'])
    for (const width of [1440, 768, 390]) {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      if ((await page.locator('html').getAttribute('data-theme')) !== theme) {
        await page.getByRole('button', { name: 'Viewer menu', exact: true }).click();
        await page.getByRole('menuitem', { name: `Switch to ${theme} theme`, exact: true }).click();
        await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      }
      await expect(label).toBeVisible();
      expect((await label.boundingBox())!.width).toBeLessThanOrEqual(144);
      await page.screenshot({
        path: info.outputPath(`spectator-${theme}-${width}.png`),
        animations: 'disabled',
      });
    }
  await option(page, 'Visuals', 'Player names and health', false);
  await expect(page.locator('.actor-label')).toHaveCount(0);
});
test('native labels project the posed head and restore the same placement on backward seeks', async ({
  page,
}) => {
  test.skip(Boolean(process.env.E2E_PRIVATE));
  await page.setViewportSize({ width: 1100, height: 800 });
  // Measure the projected head's movement, with reticle avoidance covered by
  // the crowded-label test above.
  await fixture(page, 'spectator-head-label', { wall: true, native: 'head', crosshair: false });
  await page.goto('/watch/spectator-head-label?tick=0');
  const scene = page.locator('.scene');
  await expect(scene).toHaveAttribute('data-map-model-state', 'ready');
  await camera(page, 'Player perspective');
  await expect(scene).toHaveAttribute('data-agent-ready-count', '2');
  const label = page.locator(`.actor-label[data-player="${opponent}"]`);
  const offset = async () => {
    const bounds = (await label.boundingBox())!;
    const canvas = (await scene.locator('canvas').boundingBox())!;
    return bounds.y + bounds.height - (canvas.y + canvas.height / 2);
  };
  // The label's bottom (its chevron) marks the posed head plus a small gap,
  // which lies below the viewer's fixed eye height.
  // The generic standing-height label would be above it.
  // Convert the original pixel thresholds to the wider default projection.
  const projectionScale = Math.tan((48 * Math.PI) / 360) / Math.tan((73.74 * Math.PI) / 360);
  await expect.poll(offset).toBeGreaterThan(5 * projectionScale);
  const standing = await offset();
  const slider = page.getByRole('slider', { name: 'Playback position' });
  await slider.fill('64');
  await expect.poll(offset).toBeGreaterThan(standing + 35 * projectionScale);
  await slider.fill('0');
  await expect.poll(async () => Math.abs((await offset()) - standing)).toBeLessThan(1);
});

test('first-person hurt feedback follows recorded ticks, remains optional and leaves no stale effect after seeking', async ({
  page,
}, info) => {
  test.skip(Boolean(process.env.E2E_PRIVATE));
  await fixture(page, 'spectator-damage');
  await page.goto('/watch/spectator-damage');
  await expect(page.locator('.scene')).toHaveAttribute('data-map-model-state', 'ready');
  await camera(page, 'Player perspective');
  const slider = page.getByRole('slider', { name: 'Playback position' });
  await slider.fill('32');
  await expect(page.locator('.spectator-damage')).toBeVisible();
  await page.screenshot({
    path: info.outputPath('spectator-recorded-hurt.png'),
    animations: 'disabled',
  });
  await slider.fill('0');
  await expect(page.locator('.spectator-damage')).toHaveCount(0);
  await slider.fill('48');
  await expect(page.locator('.spectator-damage')).toBeVisible();
  await option(page, 'Visuals', 'Damage feedback', false);
  await expect(page.locator('.spectator-damage')).toHaveCount(0);
});

test('first-person flash feedback follows recorded pawn state, presentation and reduced motion', async ({
  page,
}) => {
  test.skip(Boolean(process.env.E2E_PRIVATE));
  await fixture(page, 'spectator-flash', { flash: true });
  await page.goto('/watch/spectator-flash');
  await expect(page.locator('.scene')).toHaveAttribute('data-map-model-state', 'ready');
  await camera(page, 'Player perspective');
  const slider = page.getByRole('slider', { name: 'Playback position' });
  await slider.fill('32');
  const indicator = page.getByText('Flashed', { exact: true });
  const tint = page.locator('.spectator-flash-tint');
  await expect(indicator).toBeVisible();
  await expect(tint).toBeVisible();
  await expect(tint).toHaveAttribute('data-strength', 'reduced');
  await page.getByRole('button', { name: 'Options', exact: true }).click();
  await page.getByRole('combobox', { name: 'Flashbang feedback', exact: true }).click();
  await page.getByRole('option', { name: 'Indicator only', exact: true }).click();
  await page.getByRole('button', { name: 'Close viewer options', exact: true }).click();
  await expect(tint).toHaveCount(0);
  await page.getByRole('button', { name: 'Options', exact: true }).click();
  await page.getByRole('combobox', { name: 'Flashbang feedback', exact: true }).click();
  await page.getByRole('option', { name: 'Strong tint', exact: true }).click();
  await page.getByRole('button', { name: 'Close viewer options', exact: true }).click();
  await expect(tint).toBeVisible();
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect(tint).toBeHidden();
  await expect(indicator).toBeVisible();
  await slider.fill('96');
  await expect(indicator).toHaveCount(0);
  await slider.fill('32');
  await expect(indicator).toBeVisible();
  await camera(page, 'Overhead');
  await expect(indicator).toHaveCount(0);
});

test('prepared actors draw their skinned silhouette behind real geometry and release it when X-ray is disabled', async ({
  page,
}, info) => {
  test.skip(Boolean(process.env.E2E_PRIVATE));
  await page.setViewportSize({ width: 1100, height: 800 });
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await fixture(page, 'spectator-native-xray', { wall: true, native: true });
  await page.goto('/watch/spectator-native-xray');
  const scene = page.locator('.scene');
  await expect(scene).toHaveAttribute('data-map-model-state', 'ready');
  await camera(page, 'Player perspective');
  await expect(scene).toHaveAttribute('data-agent-ready-count', '2');
  await expect(scene).toHaveAttribute('data-agent-fallback-count', '0');
  const canvas = scene.locator('canvas');
  const on = await canvas.screenshot();
  await option(page, 'Visuals', 'X-ray silhouettes', false);
  const off = await canvas.screenshot();
  const changed = await page.evaluate(
    async ({ on, off }) => {
      const pixels = async (bytes: number[]) => {
        const image = await createImageBitmap(
          new Blob([new Uint8Array(bytes)], { type: 'image/png' }),
        );
        const surface = new OffscreenCanvas(image.width, image.height),
          context = surface.getContext('2d')!;
        context.drawImage(image, 0, 0);
        image.close();
        return {
          width: surface.width,
          height: surface.height,
          data: context.getImageData(0, 0, surface.width, surface.height).data,
        };
      };
      const a = await pixels(on),
        b = await pixels(off);
      let amber = 0;
      for (let y = Math.floor(a.height * 0.4); y < a.height * 0.75; y++)
        for (let x = Math.floor(a.width * 0.4); x < a.width * 0.6; x++) {
          const at = (y * a.width + x) * 4;
          if (a.data[at] > a.data[at + 2] * 1.1 && Math.abs(a.data[at] - b.data[at]) > 10) amber++;
        }
      return amber;
    },
    { on: [...on], off: [...off] },
  );
  expect(
    changed,
    'The prepared body must produce actual team-colored occluded pixels',
  ).toBeGreaterThan(20);
  await option(page, 'Visuals', 'X-ray silhouettes', true);
  await page.getByRole('slider', { name: 'Playback position' }).fill('96');
  await expect(scene).toHaveAttribute('data-agent-error-count', '0');
  await page.screenshot({ path: info.outputPath('native-body-xray.png') });
  expect(errors).toEqual([]);
});
test('French spectator controls fit the phone options panel and reduced motion does not animate the damage cue', async ({
  page,
}, info) => {
  test.skip(Boolean(process.env.E2E_PRIVATE));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await fixture(page, 'spectator-fr');
  await page.goto('/watch/spectator-fr');
  await expect(page.locator('.scene')).toHaveAttribute('data-map-model-state', 'ready');
  await camera(page, 'Player perspective');
  await page.getByRole('button', { name: 'Viewer menu', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Français', exact: true }).click();
  await expect(page.locator(`.actor-label[data-player="${opponent}"]`)).toHaveAccessibleName(
    'Original QA opponent, 37 points de vie',
  );
  await page.getByRole('slider', { name: 'Position de lecture' }).fill('32');
  await expect(page.locator('.spectator-damage')).toBeVisible();
  expect(
    await page
      .locator('.spectator-damage')
      .evaluate((element) => element.getAnimations({ subtree: true }).length),
  ).toBe(0);
  await page.getByRole('button', { name: 'Options', exact: true }).click();
  await expect(page.getByRole('switch', { name: /^Noms et vie des joueurs/ })).toBeChecked();
  await expect(page.getByRole('switch', { name: /^Indicateur de dégâts/ })).toBeChecked();
  const dialog = page.locator('.viewer-options-dialog');
  expect(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  await selectOptionsCategory(page, 'Playback');
  await expect(
    page.getByRole('switch', { name: /^Suivre un autre joueur après la mort/ }),
  ).toBeChecked();
  await page.screenshot({
    path: info.outputPath('spectator-french-phone-options.png'),
    animations: 'disabled',
  });
});

test('native X-ray does not tint a fully visible character with its own hidden surfaces', async ({
  page,
}, info) => {
  test.skip(Boolean(process.env.E2E_PRIVATE));
  const data = await fixture(page, 'spectator-native-visible', { wall: true, native: true });
  // Both actors stand before the actual wall. No part of the prepared body
  // should be painted as occluded merely because it has rear-facing surfaces.
  data.players = data.players.slice(0, 2);
  for (const frame of data.frames) {
    frame.players = frame.players.slice(0, 2);
    frame.players[1].x = -150;
  }
  await page.goto('/watch/spectator-native-visible');
  const scene = page.locator('.scene');
  await expect(scene).toHaveAttribute('data-map-model-state', 'ready');
  await camera(page, 'Player perspective');
  await expect(scene).toHaveAttribute('data-agent-ready-count', '1');
  // A locator screenshot also includes DOM drawn above the canvas. Isolate
  // actual rendered pixels so focus restoration/roster transitions cannot
  // masquerade as a change to the native artwork.
  const capture = () =>
    scene.locator('canvas').screenshot({
      style: 'body :not(canvas):not(:has(canvas)) { visibility: hidden !important; }',
    });
  const on = await capture();
  await option(page, 'Visuals', 'X-ray silhouettes', false);
  const off = await capture();
  await info.attach('visible-native-xray-on', { body: on, contentType: 'image/png' });
  await info.attach('visible-native-xray-off', { body: off, contentType: 'image/png' });
  await writeFile(info.outputPath('visible-native-xray-on.png'), on);
  await writeFile(info.outputPath('visible-native-xray-off.png'), off);
  expect(
    on.equals(off),
    'Visible native geometry must retain its actual artwork with X-ray enabled',
  ).toBe(true);
});
test('three seconds after a watched death POV follows a living teammate and a later explicit seek does not trigger another switch', async ({
  page,
}) => {
  test.skip(Boolean(process.env.E2E_PRIVATE));
  await page.clock.install();
  await fixture(page, 'spectator-follow', { death: true });
  await page.goto('/watch/spectator-follow?tick=0');
  await expect(page.locator('.scene')).toHaveAttribute('data-map-model-state', 'ready');
  await camera(page, 'Player perspective');
  const selected = page.getByRole('button', {
    name: 'Select player Original QA reviewer',
    exact: true,
  });
  await selected.click();
  const position = page.getByRole('slider', { name: 'Playback position' });
  await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1000));
  await page.getByRole('button', { name: 'Play', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Pause', exact: true })).toBeVisible();
  // Advance between recorded checkpoints without rendering every intervening
  // animation frame in software. Check the actual transport tick after each jump.
  await page.clock.fastForward(1250);
  await expect(position).toHaveValue('80');
  await page.clock.fastForward(2250);
  await expect(position).toHaveValue('224');
  await expect(selected).toHaveAttribute('aria-pressed', 'true');
  await page.clock.fastForward(700);
  await expect(position).toHaveValue('269');
  await expect(
    page.getByRole('button', { name: 'Select player Original QA teammate', exact: true }),
  ).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: 'Pause', exact: true }).click();
  await selected.click();
  await position.fill('400');
  await expect(position).toHaveValue('400');
  await page.getByRole('button', { name: 'Play', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Pause', exact: true })).toBeVisible();
  await page.clock.fastForward(1000);
  await expect(position).toHaveValue('464');
  await expect(selected).toHaveAttribute('aria-pressed', 'true');
});

test('a chunk stall after the watched death freezes its camera delay and resumes the same pending follow', async ({
  page,
}) => {
  test.skip(Boolean(process.env.E2E_PRIVATE));
  await page.clock.install();
  const data = await fixture(page, 'spectator-buffer', { death: true });
  const { frames } = data;
  const { manifest } = await replayFixture(data);
  const chunks = [
    {
      version: 3 as const,
      index: 0,
      frames: frames.filter((frame) => frame.tick <= 128),
      grenades: [],
      voice: [],
      sounds: [],
      itemSamples: [],
    },
    {
      version: 3 as const,
      index: 1,
      frames: frames.filter((frame) => frame.tick >= 128),
      grenades: [],
      voice: [],
      sounds: [],
      itemSamples: [],
    },
  ];
  await page.route('**/api/demos/spectator-buffer/playback', (route) =>
    route.fulfill({
      json: {
        ...manifest,
        firstTick: 0,
        lastTick: 640,
        chunks: chunks.map((chunk, index) => ({
          index,
          startTick: index === 0 ? 0 : 128,
          firstFrameTick: chunk.frames[0].tick,
          endTick: chunk.frames.at(-1)!.tick,
          frames: chunk.frames.length,
          bytes: Buffer.byteLength(JSON.stringify(chunk)),
        })),
      },
    }),
  );
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route('**/api/demos/spectator-buffer/playback/chunks/*', async (route) => {
    const index = Number(new URL(route.request().url()).pathname.split('/').at(-1));
    if (index === 1) await held;
    await route.fulfill({ json: chunks[index] }).catch(() => {});
  });
  try {
    await page.goto('/watch/spectator-buffer?tick=0');
    await expect(page.locator('.scene')).toHaveAttribute('data-map-model-state', 'ready');
    await camera(page, 'Player perspective');
    const selected = page.getByRole('button', {
      name: 'Select player Original QA reviewer',
      exact: true,
    });
    const position = page.getByRole('slider', { name: 'Playback position' });
    await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1000));
    await page.getByRole('button', { name: 'Play', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Pause', exact: true })).toBeVisible();
    await page.clock.fastForward(1250);
    await expect(position).toHaveValue('80');
    await expect(selected).toHaveAttribute('aria-pressed', 'true');
    await page.clock.fastForward(3750);
    await expect(page.locator('.replay-buffer')).toBeVisible();
    await expect(position).toHaveValue('128');
    await page.clock.fastForward(1000);
    await expect(position).toHaveValue('128');
    release();
    await expect
      .poll(async () => {
        await page.clock.runFor(25);
        return page.locator('.replay-buffer').count();
      })
      .toBe(0);
    await expect(selected).toHaveAttribute('aria-pressed', 'true');
    await page.clock.fastForward(1000);
    await expect.poll(async () => Number(await position.inputValue())).toBeGreaterThanOrEqual(192);
    expect(Number(await position.inputValue())).toBeLessThan(256);
    await expect(selected).toHaveAttribute('aria-pressed', 'true');
    await page.clock.fastForward(1500);
    await expect.poll(async () => Number(await position.inputValue())).toBeGreaterThanOrEqual(288);
    await expect(
      page.getByRole('button', { name: 'Select player Original QA teammate', exact: true }),
    ).toHaveAttribute('aria-pressed', 'true');
  } finally {
    release();
  }
});

/** Serves the fixture as two slices that share tick 128, each through `serve`. */
async function twoChunks(
  page: Page,
  id: string,
  data: Awaited<ReturnType<typeof fixture>>,
  serve: (index: number, route: Route, chunk: unknown) => Promise<void>,
) {
  const { manifest } = await replayFixture(data);
  const chunks = [0, 1].map((index) => ({
    version: 3 as const,
    index,
    frames: data.frames.filter((frame) => (index === 0 ? frame.tick <= 128 : frame.tick >= 128)),
    grenades: [],
    voice: [],
    sounds: [],
    itemSamples: [],
  }));
  await page.route(`**/api/demos/${id}/playback`, (route) =>
    route.fulfill({
      json: {
        ...manifest,
        firstTick: 0,
        lastTick: 640,
        chunks: chunks.map((chunk, index) => ({
          index,
          startTick: index === 0 ? 0 : 128,
          firstFrameTick: chunk.frames[0].tick,
          endTick: chunk.frames.at(-1)!.tick,
          frames: chunk.frames.length,
          bytes: Buffer.byteLength(JSON.stringify(chunk)),
        })),
      },
    }),
  );
  await page.route(`**/api/demos/${id}/playback/chunks/*`, (route) => {
    const index = Number(new URL(route.request().url()).pathname.split('/').at(-1));
    return serve(index, route, chunks[index]);
  });
}

test('a slice that fails to load is a wait: it is asked for again and playback resumes by itself', async ({
  page,
}) => {
  test.skip(Boolean(process.env.E2E_PRIVATE));
  await page.clock.install();
  const data = await fixture(page, 'chunk-retry');
  // The next slice fails (a dropped connection) until the network is back.
  let requests = 0,
    online = false;
  await twoChunks(page, 'chunk-retry', data, async (index, route, chunk) => {
    if (index === 1) {
      requests++;
      if (!online) return route.abort('connectionreset');
    }
    await route.fulfill({ json: chunk }).catch(() => {});
  });
  await page.goto('/watch/chunk-retry?tick=0');
  await expect(page.locator('.scene')).toHaveAttribute('data-map-model-state', 'ready');
  const position = page.getByRole('slider', { name: 'Playback position' });
  const buffer = page.locator('.replay-buffer');
  await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1000));
  await page.getByRole('button', { name: 'Play', exact: true }).click();
  await page.clock.fastForward(2500);
  await expect(position).toHaveValue('128');
  await expect(buffer).toContainText('This moment could not be loaded.');
  // The viewer's choice to play stands while it waits, and the slice is asked for again.
  await expect(page.getByRole('button', { name: 'Pause', exact: true })).toBeVisible();
  const failed = requests;
  await expect
    .poll(async () => {
      await page.clock.runFor(250);
      return requests;
    })
    .toBeGreaterThan(failed);
  await expect(buffer).toBeVisible();
  await expect(position).toHaveValue('128');
  // Back online: the next request (at most 8 s later) brings it and playback goes on by itself.
  online = true;
  await expect
    .poll(
      async () => {
        await page.clock.runFor(1000);
        return buffer.count();
      },
      { timeout: 30000 },
    )
    .toBe(0);
  await page.clock.fastForward(1000);
  await expect.poll(async () => Number(await position.inputValue())).toBeGreaterThanOrEqual(176);
  await expect(page.getByRole('button', { name: 'Pause', exact: true })).toBeVisible();
});

test('a seek during a wait ends it, and a pause during a wait stays paused when the slice arrives', async ({
  page,
}) => {
  test.skip(Boolean(process.env.E2E_PRIVATE));
  await page.clock.install();
  const data = await fixture(page, 'chunk-wait');
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await twoChunks(page, 'chunk-wait', data, async (index, route, chunk) => {
    if (index === 1) await held;
    await route.fulfill({ json: chunk }).catch(() => {});
  });
  try {
    await page.goto('/watch/chunk-wait?tick=0');
    await expect(page.locator('.scene')).toHaveAttribute('data-map-model-state', 'ready');
    const position = page.getByRole('slider', { name: 'Playback position' });
    const buffer = page.locator('.replay-buffer');
    await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1000));
    await page.getByRole('button', { name: 'Play', exact: true }).click();
    await page.clock.fastForward(2500);
    await expect(position).toHaveValue('128');
    await expect(buffer).toBeVisible();
    // Seeking back into the loaded slice ends the wait; playing on reaches the same edge.
    await position.fill('64');
    await expect(buffer).toHaveCount(0);
    await page.getByRole('button', { name: 'Play', exact: true }).click();
    await page.clock.fastForward(1500);
    await expect(position).toHaveValue('128');
    await expect(buffer).toBeVisible();
    // The viewer pauses while it waits: the slice arriving does not start playback again.
    await page.getByRole('button', { name: 'Pause', exact: true }).click();
    release();
    await expect
      .poll(async () => {
        await page.clock.runFor(25);
        return buffer.count();
      })
      .toBe(0);
    await page.clock.fastForward(1000);
    await expect(position).toHaveValue('128');
    await expect(page.getByRole('button', { name: 'Play', exact: true })).toBeVisible();
  } finally {
    release();
  }
});

test('recorded-map free camera turns in place, moves with ZQSD, preserves its view and ignores gestures while Options is open', async ({
  page,
}) => {
  test.skip(Boolean(process.env.E2E_PRIVATE));
  await installOriginalCameraProbe(page);
  await page.addInitScript(() => {
    const host = window as unknown as { qaFreeView: unknown; qaOriginalCamera: unknown };
    Object.defineProperty(host, 'qaFreeView', { get: () => host.qaOriginalCamera });
  });
  await fixture(page, 'spectator-free');
  await page.goto('/watch/spectator-free?tick=0');
  await expect(page.locator('.scene')).toHaveAttribute('data-map-model-state', 'ready');
  await camera(page, 'Free camera');
  const view = () =>
    page.evaluate(
      () =>
        (window as unknown as { qaFreeView: { position: number[]; matrix: number[] } }).qaFreeView,
    );
  await expect.poll(async () => (await view()).position[1]).toBeCloseTo(1.65, 3);
  const before = await view(),
    canvas = page.locator('.scene canvas'),
    bounds = (await canvas.boundingBox())!;
  const x = bounds.x + bounds.width * 0.45,
    y = bounds.y + bounds.height * 0.6;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 80, y + 25, { steps: 4 });
  await page.mouse.up();
  await expect
    .poll(async () => JSON.stringify((await view()).matrix))
    .not.toBe(JSON.stringify(before.matrix));
  const turned = await view();
  for (let axis = 0; axis < 3; axis++)
    expect(turned.position[axis]).toBeCloseTo(before.position[axis], 4);
  await expect(page.locator('.viewer-frame')).toHaveAttribute('data-chrome-visible', 'true');
  await page.keyboard.down('z');
  try {
    await expect
      .poll(async () => JSON.stringify((await view()).position))
      .not.toBe(JSON.stringify(turned.position));
  } finally {
    await page.keyboard.up('z');
  }
  const moved = await view();
  await page.mouse.wheel(0, 80);
  await expect
    .poll(async () => JSON.stringify((await view()).position))
    .not.toBe(JSON.stringify(moved.position));
  const saved = await view();
  await camera(page, 'Player perspective');
  await expect.poll(async () => (await view()).position[0]).toBeCloseTo(-5.08, 3);
  await camera(page, 'Free camera');
  await expect
    .poll(async () =>
      (await view()).position.every(
        (part, index) => Math.abs(part - saved.position[index]) < 0.0001,
      ),
    )
    .toBe(true);
  await page.getByRole('button', { name: 'Options', exact: true }).click();
  const frozen = await view();
  await canvas.dispatchEvent('pointerdown', {
    pointerId: 71,
    pointerType: 'mouse',
    button: 0,
    clientX: x,
    clientY: y,
    bubbles: true,
  });
  await canvas.dispatchEvent('pointermove', {
    pointerId: 71,
    pointerType: 'mouse',
    buttons: 1,
    clientX: x + 300,
    clientY: y + 100,
    bubbles: true,
  });
  await canvas.dispatchEvent('pointerup', {
    pointerId: 71,
    pointerType: 'mouse',
    button: 0,
    clientX: x + 300,
    clientY: y + 100,
    bubbles: true,
  });
  expect((await view()).position).toEqual(frozen.position);
  expect((await view()).matrix).toEqual(frozen.matrix);
  await page.evaluate(() => {
    const request = window.requestAnimationFrame.bind(window),
      cancel = window.cancelAnimationFrame.bind(window);
    const callbacks = new Map<number, FrameRequestCallback>();
    let sequence = 0;
    window.requestAnimationFrame = (callback) => {
      const id = --sequence;
      callbacks.set(id, callback);
      return id;
    };
    window.cancelAnimationFrame = (id) => {
      if (!callbacks.delete(id)) cancel(id);
    };
    (window as unknown as { releaseFreeFocusFrame: () => Promise<number> }).releaseFreeFocusFrame =
      () => {
        window.requestAnimationFrame = request;
        window.cancelAnimationFrame = cancel;
        const pending = [...callbacks.values()];
        callbacks.clear();
        return new Promise((resolve) =>
          request((time) => {
            for (const callback of pending) callback(time);
            request(() => resolve(pending.length));
          }),
        );
      };
  });
  await page.getByRole('button', { name: 'Close viewer options', exact: true }).click();
  const orientation = (await view()).matrix.filter((_, index) =>
    [0, 1, 2, 4, 5, 6, 8, 9, 10].includes(index),
  );
  await canvas.dispatchEvent('pointerdown', {
    pointerId: 101,
    pointerType: 'touch',
    button: 0,
    clientX: x,
    clientY: y,
    bubbles: true,
  });
  // Release the old dialog's deferred focus while the first camera finger is
  // already held. It must yield to that newer visible focus destination.
  expect(
    await page.evaluate(() =>
      (
        window as unknown as { releaseFreeFocusFrame: () => Promise<number> }
      ).releaseFreeFocusFrame(),
    ),
  ).toBeGreaterThan(0);
  await expect(page.locator('.viewer-stage')).toBeFocused();
  await canvas.dispatchEvent('pointerdown', {
    pointerId: 102,
    pointerType: 'touch',
    button: 0,
    clientX: x + 100,
    clientY: y,
    bubbles: true,
  });
  await canvas.dispatchEvent('pointermove', {
    pointerId: 101,
    pointerType: 'touch',
    buttons: 1,
    clientX: x - 20,
    clientY: y + 20,
    bubbles: true,
  });
  await canvas.dispatchEvent('pointermove', {
    pointerId: 102,
    pointerType: 'touch',
    buttons: 1,
    clientX: x + 140,
    clientY: y + 20,
    bubbles: true,
  });
  await canvas.dispatchEvent('pointerup', {
    pointerId: 101,
    pointerType: 'touch',
    button: 0,
    clientX: x - 20,
    clientY: y + 20,
    bubbles: true,
  });
  await canvas.dispatchEvent('pointerup', {
    pointerId: 102,
    pointerType: 'touch',
    button: 0,
    clientX: x + 140,
    clientY: y + 20,
    bubbles: true,
  });
  await expect
    .poll(async () => JSON.stringify((await view()).position))
    .not.toBe(JSON.stringify(frozen.position));
  expect(
    (await view()).matrix.filter((_, index) => [0, 1, 2, 4, 5, 6, 8, 9, 10].includes(index)),
  ).toEqual(orientation);
  await expect(page.locator('.viewer-frame')).toHaveAttribute('data-chrome-visible', 'true');
});

test('the POV shows fatal damage after the ordinary hit has faded and restores it on a rewind', async ({
  page,
}) => {
  test.skip(Boolean(process.env.E2E_PRIVATE));
  await fixture(page, 'fatal-only-at-death', { death: true });
  await page.goto('/watch/fatal-only-at-death?tick=0&player=' + qaActor);
  await expect(page.locator('.scene')).toHaveAttribute('data-map-model-state', 'ready');
  const slider = page.getByRole('slider', { name: 'Playback position' });
  const tint = page.locator('.spectator-damage');
  await slider.fill('92');
  await expect(tint).toBeVisible();
  await expect(tint.locator('svg')).toHaveCount(0);
  await slider.fill('142');
  await expect(tint).toBeVisible();
  await expect(tint).toHaveAttribute('data-strength', 'reduced');
  await page.getByRole('button', { name: 'Options', exact: true }).click();
  await page.getByRole('combobox', { name: 'Flashbang feedback', exact: true }).click();
  await page.getByRole('option', { name: 'Indicator only', exact: true }).click();
  await page.getByRole('button', { name: 'Close viewer options', exact: true }).click();
  await expect(tint).toHaveCount(0);
  await slider.fill('92');
  await expect(tint).toBeVisible();
});
