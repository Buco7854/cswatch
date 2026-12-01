import { createHash } from 'node:crypto';
import { fulfillReplayFixture } from './fixtures/streamed-replay';
import { chooseCameraControl } from './fixtures/viewer-transport';
import { test, expect, type Page } from '@playwright/test';
import { originalMapReplay } from './fixtures/original-map';
import { installMapFixture } from './fixtures/map-assets';

/** Players stand still; one grenade crosses the courtyard. Only the grenade can change a frame. */
async function fixture(page: Page, id: string) {
  const data = originalMapReplay('de_scene_time_qa');
  data.events = [];
  data.rounds = [];
  data.frames = [0, 4, 8, 1280].map((tick) => ({
    tick,
    players: data.frames[0].players.map((p, i) => ({
      ...p,
      x: i ? 512 : -512,
      y: 256,
      z: 0,
      yaw: 0,
      pitch: 0,
      duck: 0,
      weapon: 'ak47',
    })),
  }));
  // A grenade crossing 2.8 m in front of the followed player, about 5 cm per 60 Hz frame.
  data.grenades = [
    {
      id: 'qa-grenade',
      kind: 'smokegrenade',
      points: [
        { tick: 0, x: -400, y: 856, z: 60 },
        { tick: 640, x: -400, y: -344, z: 60 },
      ],
    },
  ];
  await page.addInitScript(() => {
    localStorage.setItem('cswatch.language', 'en');
    for (const key of ['viewer-settings-v2', 'viewer-settings-v2-mobile'])
      localStorage.setItem(
        key,
        JSON.stringify({
          quality: 'low',
          autoHideControls: false,
          matchScore: false,
          economy: false,
          xray: false,
          crosshair: false,
          killReplay: false,
          playerLabels: false,
          trajectories: 'off',
          grenadeLanding: false,
        }),
      );
  });
  await page.route(`**/api/demos/${id}`, (route) =>
    route.fulfill({
      json: {
        id,
        name: 'Original scene-time QA, not a CS2 recording',
        status: 'ready',
        owned: false,
        public: true,
        map: data.map,
      },
    }),
  );
  await page.route(`**/api/demos/${id}/playback`, (route) => fulfillReplayFixture(route, data));
  await installMapFixture(page, data.map, id);
  await page.route('**/api/assets/agents', (route) =>
    route.fulfill({ json: { ct: null, t: null } }),
  );
  await page.route('**/api/assets/equipment-models', (route) =>
    route.fulfill({ json: { schemaVersion: 2, items: {} } }),
  );
  return data;
}

test('every rendered frame of playback advances the 3D scene, not only the ten-per-second published tick', async ({
  page,
}) => {
  test.skip(Boolean(process.env.E2E_PRIVATE));
  await page.setViewportSize({ width: 480, height: 360 });
  await fixture(page, 'scene-time');
  await page.goto('/watch/scene-time?tick=300');
  const scene = page.locator('.scene');
  await expect(scene).toHaveAttribute('data-map-model-state', 'ready');
  await chooseCameraControl(page, 'Third-person follow');
  await expect(scene).toHaveAttribute('data-projectile-count', '1');
  const canvas = scene.locator('canvas');
  const fingerprint = async () =>
    createHash('sha256')
      .update(await canvas.screenshot())
      .digest('hex');
  const start = await page.evaluate(() => Date.now());
  await page.clock.install({ time: start });
  await page.clock.pauseAt(start + 1000);
  await page.getByRole('button', { name: 'Play', exact: true }).click();
  // Let playback start, then step a simulated 60 Hz display.
  for (let i = 0; i < 6; i++) await page.clock.runFor(1000 / 60);
  const prints: string[] = [];
  for (let frame = 0; frame < 24; frame++) {
    await page.clock.runFor(1000 / 60);
    prints.push(await fingerprint());
  }
  const unchanged = prints.slice(1).filter((print, i) => print === prints[i]).length;
  // Stepped scene time repeats five frames out of six; continuous time changes every frame.
  expect(unchanged, `${unchanged} of 23 frames repeated the previous one`).toBeLessThanOrEqual(2);
});
