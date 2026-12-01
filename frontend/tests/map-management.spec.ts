import { test, expect } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import {
  managedSnapshot as snapshot,
  installMapManagement as install,
} from './fixtures/map-management';

test('map deletion names its snapshot in the reusable confirmation, queues exactly that reviewed version and preserves operator maps', async ({
  page,
}) => {
  const state = await install(page);
  await page.goto('/admin');
  const button = page.getByRole('button', { name: 'Delete de_ancient', exact: true });
  await button.click();
  const dialog = page.getByRole('dialog', { name: 'Delete de_ancient?' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Cancel', exact: true })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(button).toBeFocused();
  expect(state.requests).toEqual([]);
  await button.click();
  await dialog.getByRole('button', { name: 'Delete map', exact: true }).click();
  await expect(page.getByText('Waiting for the assets service to delete this map.')).toBeVisible();
  await expect(button).toBeDisabled();
  expect(state.requests).toEqual([
    { path: `/api/admin/maps/${snapshot.packId}`, body: { version: snapshot.version } },
  ]);
  state.maps = [];
  await page.getByRole('button', { name: 'Refresh installed maps', exact: true }).click();
  await expect(page.locator('.managed-map-list > li')).toHaveCount(0);
  await expect(
    page.locator('.operator-map-list').getByText('de_cache', { exact: true }),
  ).toBeVisible();
  await expect(page.getByText('No managed maps installed yet.')).toHaveCount(0);
});

test('shared asset retry preserves unsaved policy edits and displays the authoritative preparation state', async ({
  page,
}) => {
  const state = await install(page);
  await page.goto('/admin');
  for (const label of ['Game sounds', 'Effect textures', 'First-person rigs']) {
    await expect(
      page.locator('.shared-artwork-status dt').filter({ hasText: label }).locator('+ dd'),
    ).toHaveText('Waiting');
  }
  const registrations = page.getByRole('switch', { name: 'New registrations' });
  await registrations.check();
  await page.getByRole('button', { name: 'Retry Player models', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Retry Player models', exact: true })).toHaveCount(
    0,
  );
  await expect(
    page.locator('.shared-artwork-status').getByText('ct', { exact: true }),
  ).toBeVisible();
  await expect(registrations).toBeChecked();
  expect(state.requests).toEqual([
    { path: '/api/admin/assets/presentation/agents/retry', body: {} },
  ]);
});

test('leaving the admin page cancels an open deletion confirmation without submitting a late destructive action', async ({
  page,
}) => {
  const state = await install(page);
  await page.goto('/admin');
  await page.getByRole('button', { name: 'Delete de_ancient', exact: true }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.evaluate(() => {
    history.pushState({}, '', '/account');
    dispatchEvent(new PopStateEvent('popstate'));
  });
  await expect(page.getByRole('heading', { name: 'Account settings', exact: true })).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(state.requests).toEqual([]);
});

test('asset retry cooldown enables at its recorded deadline and integrity failures remain terminal', async ({
  page,
}) => {
  const clock = new Date('2026-11-19T16:00:00Z');
  await page.clock.install({ time: clock });
  const state = await install(page);
  state.retryAt = clock.getTime() / 1000 + 300;
  await page.goto('/admin');
  const retry = page.getByRole('button', { name: 'Retry Player models', exact: true });
  await expect(retry).toBeDisabled();
  await page.clock.fastForward(300001);
  await expect(retry).toBeEnabled();
  expect(state.requests).toEqual([]);
  state.terminal = true;
  await page.getByRole('button', { name: 'Refresh map status', exact: true }).click();
  await expect(retry).toHaveCount(0);
  await expect(
    page.getByText('Integrity failed. Review the source.', { exact: true }),
  ).toBeVisible();
});

test('map actions, pending failures and shared asset diagnostics fit EN/FR at desktop, tablet and phone sizes in both themes', async ({
  page,
}) => {
  await install(page, [
    snapshot,
    { ...snapshot, packId: 'c'.repeat(64), map: 'de_dust2', removal: 'queued' },
    { ...snapshot, packId: 'd'.repeat(64), map: 'de_mirage', removal: 'failed' },
  ]);
  const capture = process.env.CSWATCH_ADMIN_MAP_CAPTURE_DIR;
  if (capture) await mkdir(capture, { recursive: true });
  for (const [width, height] of [
    [1440, 1000],
    [768, 1024],
    [390, 844],
  ]) {
    await page.setViewportSize({ width, height });
    for (const language of ['en', 'fr'])
      for (const theme of ['dark', 'light']) {
        await page.goto('/admin');
        await page.evaluate(
          ({ language, theme }) => {
            localStorage.setItem('cswatch.language', language);
            localStorage.setItem('theme', theme);
          },
          { language, theme },
        );
        await page.reload();
        const section = page.locator('.managed-maps-section');
        await expect(section.getByText('de_ancient', { exact: true })).toBeVisible();
        await section.scrollIntoViewIfNeeded();
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
          true,
        );
        // Compact with a mouse, a full touch target on touch screens.
        const target = (await page.evaluate(() => matchMedia('(pointer: coarse)').matches))
          ? 44
          : 40;
        for (const button of await section.getByRole('button').all()) {
          const bounds = await button.boundingBox();
          expect(bounds?.height).toBeGreaterThanOrEqual(target);
        }
        if (capture)
          await section.screenshot({
            path: join(capture, `${width}-${language}-${theme}-maps.png`),
          });
        const artwork = page.locator('.shared-artwork-status');
        await artwork.scrollIntoViewIfNeeded();
        await expect(artwork.getByText('67 / 67', { exact: false })).toBeVisible();
        if (capture)
          await artwork.screenshot({
            path: join(capture, `${width}-${language}-${theme}-assets.png`),
          });
        await page
          .getByRole('button', {
            name: language === 'fr' ? 'Supprimer de_ancient' : 'Delete de_ancient',
            exact: true,
          })
          .click();
        const dialog = page.getByRole('dialog');
        await expect(dialog).toBeVisible();
        const bounds = await dialog.boundingBox();
        expect(bounds!.width).toBeLessThanOrEqual(width);
        expect(bounds!.x).toBeGreaterThanOrEqual(0);
        if (capture)
          await page.screenshot({
            path: join(capture, `${width}-${language}-${theme}-confirmation.png`),
          });
        await page.keyboard.press('Escape');
      }
  }
});

test('installed maps page 25 snapshots at a time and filter by map name', async ({ page }) => {
  test.skip(Boolean(process.env.E2E_PRIVATE) || Boolean(process.env.E2E_SETUP));
  // 62 snapshots: 42 maps and 20 later Mirage snapshots after game updates.
  const snapshots = [
    ...Array.from({ length: 42 }, (_, index) => ({
      ...snapshot,
      packId: index.toString(16).padStart(64, '0'),
      map: 'de_map' + String(index).padStart(2, '0'),
    })),
    ...Array.from({ length: 20 }, (_, index) => ({
      ...snapshot,
      packId: (100 + index).toString(16).padStart(64, '0'),
      map: 'de_mirage',
      manifest: '80000000000000' + String(index).padStart(4, '0'),
    })),
  ];
  await install(page, snapshots);
  await page.goto('/admin');
  const section = page.getByRole('region', { name: 'Installed maps' });
  const rows = section.locator('.managed-map-list > li');
  await expect(rows).toHaveCount(25);
  await expect(section.getByText('Showing 1–25 of 62')).toBeVisible();
  await section.getByRole('button', { name: 'Next page' }).click();
  await expect(section.getByText('Showing 26–50 of 62')).toBeVisible();
  await section.getByRole('button', { name: 'Next page' }).click();
  await expect(rows).toHaveCount(12);
  await expect(section.getByRole('button', { name: 'Next page' })).toBeDisabled();
  await section.getByLabel('Map name').fill('mirage');
  await section.getByRole('button', { name: 'Search', exact: true }).click();
  await expect(rows).toHaveCount(20);
  await expect(section.locator('.managed-map-identity strong')).toHaveText(
    Array(20).fill('de_mirage'),
  );
  await expect(section.locator('.pagination')).toHaveCount(0);
  await section.getByLabel('Map name').fill('de_nuke');
  await section.getByRole('button', { name: 'Search', exact: true }).click();
  await expect(section.getByText('No maps match this name.')).toBeVisible();
});

test('installed maps say when and why the instance last freed space, and nothing before it ever did', async ({
  page,
}) => {
  const state = await install(page);
  await page.goto('/admin');
  const panel = page.locator('.managed-maps-panel');
  await expect(panel.getByRole('heading', { name: 'Prepared snapshots' })).toBeVisible();
  await expect(panel.locator('.managed-map-relief')).toHaveCount(0);
  state.storageRelief = {
    at: 1795090000,
    reason: 'disk',
    snapshots: 2,
    records: 0,
    freedBytes: 812 * 1024 ** 2,
  };
  await page.getByRole('button', { name: 'Refresh installed maps', exact: true }).click();
  const relief = panel.locator('.managed-map-relief');
  await expect(relief).toContainText('2 older map snapshots removed');
  await expect(relief).toContainText('The disk was nearly full.');
  state.storageRelief = { ...state.storageRelief, reason: 'records', snapshots: 0, records: 5 };
  await page.getByRole('button', { name: 'Refresh installed maps', exact: true }).click();
  await expect(relief).toContainText('5 failed map preparations cleared');
  await expect(relief).toContainText('The map preparation list was full.');
  await page.evaluate(() => localStorage.setItem('cswatch.language', 'fr'));
  await page.reload();
  await expect(page.locator('.managed-map-relief')).toContainText(
    'La liste de préparation des cartes était pleine.',
  );
});
