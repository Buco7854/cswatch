import type { Locator } from '@playwright/test';

/** Opens a list row's More actions menu, where actions other than the row's main one live,
    and returns the menu. */
export async function openRowMenu(row: Locator) {
  await row.getByRole('button', { name: /^(More actions for|Plus d’actions pour) / }).click();
  return row.page().getByRole('menu');
}
