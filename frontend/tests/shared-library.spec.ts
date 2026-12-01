import { expect, test } from '@playwright/test';
import { installMemberWorkspace, memberDemos } from './fixtures/member-workspace';
import { openRowMenu } from './fixtures/row-actions';
import type { Demo } from '../src/types';

const sharedDemo: Demo = {
  ...memberDemos[0],
  id: 'shared-with-member',
  name: 'Scrim shared by a teammate',
  map: 'de_inferno',
  source: 'upload',
  public: true,
  owned: false,
};

test('Shared with me lists opened shared demos and removes one from the list only', async ({
  page,
}) => {
  await installMemberWorkspace(page);
  let shared = [sharedDemo];
  const removed: string[] = [];
  await page.route('**/api/demos?**', (route) => {
    const scope = new URL(route.request().url()).searchParams.get('scope');
    const demos = scope === 'shared' ? shared : memberDemos;
    return route.fulfill({ json: { demos, total: demos.length } });
  });
  await page.route('**/api/shared-demos/*', (route) => {
    expect(route.request().method()).toBe('DELETE');
    removed.push(new URL(route.request().url()).pathname);
    shared = [];
    return route.fulfill({ json: { ok: true } });
  });

  await page.goto('/library');
  const mine = page.getByRole('tab', { name: 'My demos' });
  const sharedTab = page.getByRole('tab', { name: 'Shared with me' });
  await expect(mine).toHaveAttribute('aria-selected', 'true');
  // Only a demo the member shared carries a badge; a private row shows its source alone.
  const privateRow = page.locator('.demo-row-shell', { hasText: memberDemos[1].name });
  await expect(privateRow.locator('.source')).toHaveText('Upload');
  await expect(
    page.locator('.demo-row-shell', { hasText: memberDemos[0].name }).locator('.source'),
  ).toHaveText('FACEITPublic');

  await mine.focus();
  await page.keyboard.press('ArrowRight');
  await expect(sharedTab).toBeFocused();
  await expect(sharedTab).toHaveAttribute('aria-selected', 'true');
  await expect(page).toHaveURL(/\/library\?tab=shared$/);
  const row = page.locator('.demo-row-shell', { hasText: sharedDemo.name });
  await expect(row).toBeVisible();
  await expect(row.getByRole('link')).toHaveAttribute('href', '/watch/' + sharedDemo.id);
  // Being shared is the default on this tab, so the row has no badge.
  await expect(row.locator('.source')).toHaveText('Upload');

  const menu = await openRowMenu(row);
  await expect(menu.getByRole('menuitem')).toHaveText(['Remove from list']);
  await menu.getByRole('menuitem', { name: 'Remove from list' }).click();
  await expect(page.getByText('Removed from list.')).toBeVisible();
  expect(removed).toEqual(['/api/shared-demos/' + sharedDemo.id]);
  await expect(
    page.getByRole('heading', {
      name: 'Demos others share with you appear here once you open their link.',
    }),
  ).toBeVisible();

  await page.reload();
  await expect(sharedTab).toHaveAttribute('aria-selected', 'true');
  await page.evaluate(() => localStorage.setItem('cswatch.language', 'fr'));
  await page.reload();
  await expect(page.getByRole('tab', { name: 'Partagées avec moi' })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await expect(
    page.getByRole('heading', {
      name: 'Les démos que d’autres membres partagent avec vous apparaissent ici dès que vous ouvrez leur lien.',
    }),
  ).toBeVisible();
});
