import { installMemberWorkspace } from './fixtures/member-workspace';
import { choosePlaybackSpeed } from './fixtures/viewer-transport';
import { expect, test } from '@playwright/test';
import { installGameSoundFixture, observeActualAudio } from './fixtures/game-sound';

test.beforeEach(() =>
  test.skip(Boolean(process.env.E2E_PRIVATE) || Boolean(process.env.E2E_SETUP)),
);

test('gameplay and voice share real decoded audio under CSP, flush on pause/seek/mute and close on identity change', async ({
  page,
}) => {
  await installGameSoundFixture(page);
  await observeActualAudio(page);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('/watch/game-sound-a');
  const slider = page.getByRole('slider', { name: 'Playback position' });
  await expect(slider).toBeVisible();
  expect(await page.evaluate(() => (window as any).__audioQA.contexts)).toBe(0);
  await page.getByRole('button', { name: 'Options', exact: true }).click();
  await page.getByRole('tab', { name: 'Playback', exact: true }).click();
  await page.getByRole('switch', { name: 'Recorded voice', exact: true }).check();
  expect(await page.evaluate(() => (window as any).__audioQA.contexts)).toBe(1);
  expect(
    await page.evaluate(
      () => (window as any).__audioQA.game.length + (window as any).__audioQA.voice,
    ),
  ).toBe(0);
  await page.getByRole('button', { name: 'Close viewer options' }).click();
  await page.getByRole('button', { name: 'Play', exact: true }).click();
  await expect
    .poll(() => page.evaluate(() => (window as any).__audioQA.game.length))
    .toBeGreaterThan(0);
  await expect.poll(() => page.evaluate(() => (window as any).__audioQA.voice)).toBeGreaterThan(0);
  await expect
    .poll(() => page.evaluate(() => (window as any).__audioQA.peakRMS))
    .toBeGreaterThan(0.0001);
  expect(await page.evaluate(() => (window as any).__audioQA.contexts)).toBe(1);
  expect(await page.evaluate(() => (window as any).__audioQA.game[0].sampleRate)).toBe(48000);
  expect(await page.evaluate(() => (window as any).__audioQA.panners)).toBeGreaterThan(0);
  const stopsBeforePause = await page.evaluate(() => (window as any).__audioQA.stops);
  await page.getByRole('button', { name: 'Pause', exact: true }).click();
  const beforeSeek = await page.evaluate(() => ({
    starts: (window as any).__audioQA.game.length,
    stops: (window as any).__audioQA.stops,
  }));
  expect(beforeSeek.stops).toBeGreaterThan(stopsBeforePause);
  await slider.fill('200');
  await page.getByRole('button', { name: 'Play', exact: true }).click();
  await expect
    .poll(() => page.evaluate(() => (window as any).__audioQA.game.length))
    .toBe(beforeSeek.starts + 1);
  await page.waitForTimeout(300);
  expect(await page.evaluate(() => (window as any).__audioQA.game.length)).toBe(
    beforeSeek.starts + 1,
  );
  await page.getByRole('button', { name: 'Pause', exact: true }).click();
  await slider.fill('400');
  await choosePlaybackSpeed(page, '2×');
  await page.getByRole('button', { name: 'Play', exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as any).__audioQA.game.at(-1)?.rate)).toBe(2);
  await page.getByRole('button', { name: 'Options', exact: true }).click();
  await page.getByRole('tab', { name: 'Playback', exact: true }).click();
  await page.getByText('Sound settings', { exact: true }).click();
  await expect
    .poll(() => page.evaluate(() => (window as any).__audioRMS()), { intervals: [16] })
    .toBeGreaterThan(0.0001);
  await page.getByRole('switch', { name: /Mute all audio/ }).check();
  await expect.poll(() => page.evaluate(() => (window as any).__audioRMS())).toBeLessThan(0.0001);
  await page.getByRole('button', { name: 'Close viewer options' }).click();
  await page.evaluate(() => {
    history.pushState({}, '', '/watch/game-sound-b');
    dispatchEvent(new PopStateEvent('popstate'));
  });
  await expect.poll(() => page.evaluate(() => (window as any).__audioQA.closed)).toBe(1);
  await expect(page.getByRole('button', { name: 'Play', exact: true })).toBeVisible();
  expect(await page.evaluate(() => (window as any).__audioQA.contexts)).toBe(1);
  expect(await page.evaluate(() => (window as any).__audioQA.violations)).toEqual([]);
  expect(errors).toEqual([]);
});

test('the opening window decodes before the first play, without an audio context, and is not downloaded again', async ({
  page,
}) => {
  const fixture = await installGameSoundFixture(page);
  await observeActualAudio(page);
  await page.goto('/watch/game-sound-a');
  await expect(page.getByRole('slider', { name: 'Playback position' })).toBeVisible();
  // The first cue is within the decode-ahead window, so its sample is fetched while paused.
  await expect.poll(() => fixture.requests.filter((url) => url.endsWith('.wav')).length).toBe(1);
  expect(await page.evaluate(() => (window as any).__audioQA.contexts)).toBe(0);
  await page.getByRole('button', { name: 'Play', exact: true }).click();
  await expect
    .poll(() => page.evaluate(() => (window as any).__audioQA.game.length))
    .toBeGreaterThan(0);
  // Already decoded: no second download when playback reaches it.
  expect(fixture.requests.filter((url) => url.endsWith('.wav'))).toHaveLength(1);
});

test('an initially empty sound bank is rediscovered without reload and unsupported source data never reaches a decoder', async ({
  page,
}) => {
  const fixture = await installGameSoundFixture(page);
  await observeActualAudio(page);
  let published = false;
  await page.route('**/api/assets/readiness', (route) =>
    route.fulfill({
      json: {
        agents: 'ready',
        equipment: 'ready',
        viewmodels: 'ready',
        'agent-models': 'ready',
        effects: 'ready',
        sound: published ? 'ready' : 'waiting',
        'equipment-models': published ? 'ready' : 'preparing',
      },
    }),
  );
  let catalogs = 0;
  await page.route('**/api/sound-assets', (route) =>
    route.fulfill({
      json: {
        schemaVersion: 1,
        items: ++catalogs === 1 ? {} : { 'ak47-fire': fixture.descriptor },
      },
    }),
  );
  await page.goto('/watch/game-sound-a');
  await expect(page.getByText('Waiting for sound and weapon models.')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Open Administration' })).toHaveCount(0);
  published = true;
  await expect(page.locator('.viewer-asset-notice')).toHaveCount(0);
  await expect.poll(() => catalogs).toBe(2);
  expect(await page.evaluate(() => (window as any).__audioQA.contexts)).toBe(0);
  await page.getByRole('button', { name: 'Play', exact: true }).click();
  await expect
    .poll(() => page.evaluate(() => (window as any).__audioQA.game.length))
    .toBeGreaterThan(0);
  await page.getByRole('button', { name: 'Pause', exact: true }).click();
  const starts = await page.evaluate(() => (window as any).__audioQA.game.length);
  const bad = Buffer.from(fixture.wave);
  bad.writeUInt16LE(85, 20);
  await page.route('**/api/sound-assets/*.wav', (route) =>
    route.fulfill({ contentType: 'audio/wav', body: bad }),
  );
  await page.getByRole('button', { name: 'Options', exact: true }).click();
  await page.getByRole('tab', { name: 'Playback', exact: true }).click();
  await page.getByText('Sound settings', { exact: true }).click();
  // Retry recreates the private failed/decoded cache without another context.
  await page.getByRole('switch', { name: /Game sounds/ }).uncheck();
  await page.getByRole('button', { name: 'Close viewer options' }).click();
  await page.evaluate(() => {
    history.pushState({}, '', '/watch/game-sound-b');
    dispatchEvent(new PopStateEvent('popstate'));
  });
  await page.getByRole('button', { name: 'Options', exact: true }).click();
  await page.getByRole('tab', { name: 'Playback', exact: true }).click();
  await page.getByRole('switch', { name: /Game sounds/ }).check();
  await page.getByRole('button', { name: 'Close viewer options' }).click();
  await page.getByRole('button', { name: 'Play', exact: true }).click();
  await page.getByRole('button', { name: 'Options', exact: true }).click();
  await page.getByRole('tab', { name: 'Playback', exact: true }).click();
  await page.getByText('Sound settings', { exact: true }).click();
  await expect(
    page.getByText('Some game sounds could not be decoded or verified.', { exact: true }),
  ).toBeVisible();
  expect(await page.evaluate(() => (window as any).__audioQA.game.length)).toBe(starts);
});

test.describe('phone audio', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  test('a touch playback gesture unlocks one context and French progressive audio controls fit both themes', async ({
    page,
  }) => {
    await installGameSoundFixture(page);
    await observeActualAudio(page);
    await page.addInitScript(() => localStorage.setItem('cswatch.language', 'fr'));
    await page.goto('/watch/game-sound-a');
    expect(await page.evaluate(() => (window as any).__audioQA.contexts)).toBe(0);
    await page.getByRole('button', { name: 'Lire', exact: true }).tap();
    await expect
      .poll(() => page.evaluate(() => (window as any).__audioQA.game.length))
      .toBeGreaterThan(0);
    expect(await page.evaluate(() => (window as any).__audioQA.contexts)).toBe(1);
    await page.getByRole('button', { name: 'Pause', exact: true }).tap();
    await page.getByRole('button', { name: 'Options', exact: true }).tap();
    await page.getByRole('tab', { name: 'Lecture', exact: true }).tap();
    await page.getByText('Réglages audio', { exact: true }).tap();
    await expect(page.getByText('Couverture enregistrée partielle', { exact: true })).toBeVisible();
    for (const theme of ['light', 'dark']) {
      await page.evaluate((theme) => (document.documentElement.dataset.theme = theme), theme);
      for (const width of [320, 390, 768, 1440]) {
        await page.setViewportSize({ width, height: 844 });
        const panel = page.locator('.viewer-game-sounds');
        expect(await panel.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
          true,
        );
        await page.getByRole('switch', { name: /Signaux de manche/ }).scrollIntoViewIfNeeded();
        await expect(page.getByRole('switch', { name: /Signaux de manche/ })).toBeInViewport({
          ratio: 1,
        });
      }
    }
    expect(await page.evaluate(() => (window as any).__audioQA.violations)).toEqual([]);
  });
});

test.describe('shared asset status on a phone', () => {
  test.use({ hasTouch: true, viewport: { width: 320, height: 740 } });
  test('an administrator can open the shared asset status in French from the viewer', async ({
    page,
  }) => {
    await installGameSoundFixture(page);
    await installMemberWorkspace(page);
    await page.addInitScript(() => {
      localStorage.setItem('cswatch.language', 'fr');
      localStorage.setItem('theme', 'light');
    });
    await page.route('**/api/assets/readiness', (route) =>
      route.fulfill({
        json: {
          agents: 'ready',
          equipment: 'ready',
          viewmodels: 'failed',
          'equipment-models': 'failed',
          'agent-models': 'ready',
          sound: 'failed',
          effects: 'ready',
        },
      }),
    );
    await page.goto('/watch/game-sound-a');
    const notice = page.locator('.viewer-asset-notice');
    await expect(notice).toContainText('Sons et modèles d’armes indisponibles.');
    const admin = notice.getByRole('link', { name: 'Ouvrir l’administration' });
    await expect(admin).toBeInViewport();
    await expect(admin).toHaveAttribute('href', '/admin');
    await expect
      .poll(() => notice.evaluate((el) => el.getBoundingClientRect().right <= innerWidth))
      .toBe(true);
    expect((await notice.boundingBox())!.height).toBeLessThanOrEqual(22);
    await admin.click();
    await expect(page).toHaveURL(/\/admin$/);
  });
});
