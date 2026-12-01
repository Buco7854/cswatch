import { accountStatus } from './fixtures/account-status';
import { expect, test, type Page } from '@playwright/test';
import { installMemberWorkspace, memberUser } from './fixtures/member-workspace';

test.use({ reducedMotion: 'reduce' });

test.beforeEach(() => {
  test.skip(Boolean(process.env.E2E_PRIVATE) || Boolean(process.env.E2E_SETUP));
});

/** Visible buttons closer than 8 px to a neighbour they line up with, and containers that
    show more than one primary button. Runs in the page. */
function inspectActions() {
  const visible = (element: Element) => {
    const rect = element.getBoundingClientRect();
    // Content of a closed disclosure keeps a box but is not rendered.
    return (
      rect.width > 0 && rect.height > 0 && element.checkVisibility({ visibilityProperty: true })
    );
  };
  const name = (element: Element) =>
    (element.getAttribute('aria-label') || element.textContent || '').trim();
  const buttons = [...document.querySelectorAll('.button, .icon-button')].filter(visible);
  const touching: string[] = [];
  for (const [index, first] of buttons.entries())
    for (const second of buttons.slice(index + 1)) {
      if (first.contains(second) || second.contains(first)) continue;
      const a = first.getBoundingClientRect();
      const b = second.getBoundingClientRect();
      const columns = Math.min(a.right, b.right) - Math.max(a.left, b.left);
      const rows = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
      const vertical = Math.max(b.top - a.bottom, a.top - b.bottom);
      const horizontal = Math.max(b.left - a.right, a.left - b.right);
      if ((columns > 0 && vertical < 8) || (rows > 0 && horizontal < 8))
        touching.push(`${name(first)} | ${name(second)}`);
    }
  const groups = new Map<Element | null, string[]>();
  for (const primary of document.querySelectorAll('.button.primary')) {
    if (!visible(primary)) continue;
    let group = primary.parentElement;
    while (group?.tagName === 'LI') group = group.parentElement?.parentElement ?? null;
    groups.set(group, [...(groups.get(group) ?? []), name(primary)]);
  }
  const primaries = [...groups.values()].filter((names) => names.length > 1);
  // No button sits flush against the panel or row that holds it.
  const edges: string[] = [];
  for (const button of buttons) {
    const container = button.closest(
      '.demo-row-shell, .provider-match-row, .settings-panel, .library-section, .danger-zone',
    );
    if (!container) continue;
    const a = button.getBoundingClientRect();
    const b = container.getBoundingClientRect();
    const inset = Math.min(a.left - b.left, b.right - a.right, a.top - b.top, b.bottom - a.bottom);
    if (inset < 4) edges.push(`${name(button)} in ${container.className} (${Math.round(inset)})`);
  }
  return { touching, primaries, edges };
}

/** Panels that sit side by side in one row and differ in height by more than 1 px. A
    panel is a card-like box (its own background or a frame) or an overview group. */
function inspectPanels() {
  const panel = (element: Element) => {
    const rect = element.getBoundingClientRect();
    if (rect.width < 80 || rect.height < 40 || !element.checkVisibility()) return false;
    if (element.matches('.overview-group')) return true;
    const style = getComputedStyle(element);
    const parent = getComputedStyle(element.parentElement!).backgroundColor;
    const filled = style.backgroundColor !== 'rgba(0, 0, 0, 0)' && style.backgroundColor !== parent;
    const framed = ['Top', 'Right', 'Bottom', 'Left'].filter(
      (side) => parseFloat(style.getPropertyValue(`border-${side.toLowerCase()}-width`)) > 0,
    ).length;
    return filled || framed >= 3;
  };
  const uneven: string[] = [];
  let rows = 0;
  for (const parent of document.querySelectorAll('.app-shell *')) {
    const panels = [...parent.children].filter(panel);
    for (const [index, first] of panels.entries())
      for (const second of panels.slice(index + 1)) {
        const a = first.getBoundingClientRect();
        const b = second.getBoundingClientRect();
        const shared = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 0;
        if (!shared || !(a.right <= b.left + 1 || b.right <= a.left + 1)) continue;
        rows++;
        if (Math.abs(a.height - b.height) > 1)
          uneven.push(`${first.className} ${Math.round(a.height)} | ${Math.round(b.height)}`);
      }
  }
  return { rows, uneven };
}

const pendingUser = {
  user: {
    id: 'pending-user',
    username: 'pending_owner',
    role: 'member',
    created_at: 1794930000,
    setup_pending: 1,
    last_active: null,
    email: 'pending@example.test',
    email_verified_at: null,
  },
  identities: [],
  factors: { passkeys: 0, totp: false, recovery_codes: 0 },
  setup: { link: { expires_at: 1795016400, opened: false, emailed: false } },
  sessions: [],
  storage: { demos: 0, bytes: 0 },
};
const activeUser = {
  ...pendingUser,
  user: {
    ...pendingUser.user,
    id: 'active-user',
    username: 'active_owner',
    setup_pending: 0,
    last_active: 1794930000,
    email_verified_at: 1794930000,
  },
  identities: [
    { provider: 'steam', subject: '76561190000000000' },
    { provider: 'faceit', subject: 'fixture-player' },
  ],
  factors: { passkeys: 2, totp: true, recovery_codes: 8 },
  setup: null,
  sessions: [
    { id: 'one', device: 'Firefox · Linux', address: '203.0.113.0/24', last_used_at: 1794930000 },
  ],
  storage: { demos: 3, bytes: 3 * 1024 * 1024 },
};
const session = (id: string, current: boolean) => ({
  id,
  device: 'Firefox · Linux',
  address: '203.0.113.0/24',
  created_at: 1794930000,
  last_used_at: 1794930000,
  expires_at: 1795530000,
  current,
});

async function install(page: Page) {
  await installMemberWorkspace(page);
  await page.route('**/api/auth/me', (route) =>
    route.fulfill({
      json: accountStatus({
        ...memberUser,
        match_sources: {
          steam: true,
          faceit: true,
          faceit_download: true,
          faceit_verification: 'ready',
        },
        identities: [...memberUser.identities, { provider: 'faceit', subject: 'fixture' }],
      }),
    }),
  );
  await page.route('**/api/admin/users/pending-user', (route) =>
    route.fulfill({ json: pendingUser }),
  );
  await page.route('**/api/admin/users/active-user', (route) =>
    route.fulfill({ json: activeUser }),
  );
  await page.route('**/api/auth/sessions', (route) =>
    route.fulfill({ json: { sessions: [session('a', true), session('b', false)] } }),
  );
  const demos = [
    { id: 'member-design-0', status: 'ready', map: 'de_ancient' },
    { id: 'member-design-1', status: 'processing' },
    { id: 'member-design-3', status: 'failed' },
  ];
  await page.route('**/api/connections/faceit/matches?*', (route) =>
    route.fulfill({
      json: {
        items: [
          { match_id: 'room-1', played_at: 1794930000, map: 'de_mirage', demos: [] },
          ...demos.map((demo, index) => ({
            match_id: 'room-' + (index + 2),
            played_at: 1794930000,
            map: null,
            demos: [demo],
          })),
        ],
      },
    }),
  );
  await page.route('**/api/connections/steam/matches?*', (route) =>
    route.fulfill({
      json: {
        items: [
          { match_id: '3100000000000000001', demos: [] },
          ...demos.map((demo, index) => ({
            match_id: '281112347561300000' + index,
            demos: [demo],
          })),
        ],
      },
    }),
  );
}

const pages = [
  ['/library', '.demo-row:not(.table-head)'],
  ['/library?source=faceit', '.provider-match-row'],
  ['/library?source=steam', '.provider-match-row'],
  ['/account', 'input[name="new_password"]'],
  ['/account/sessions', '.session-row'],
  ['/admin', 'form[aria-labelledby="instance-access-heading"]'],
  ['/admin?section=users', '.admin-user-link'],
  ['/admin?section=users&user=pending-user', '#user-setup-title'],
  ['/admin?section=users&user=active-user', '#user-actions-title'],
  ['/admin?section=audit', '.audit-event'],
] as const;

for (const [device, viewport, touch] of [
  ['desktop', { width: 1440, height: 900 }, false],
  ['phone', { width: 390, height: 844 }, true],
] as const)
  test.describe(`action layout on ${device}`, () => {
    test.use({ viewport, hasTouch: touch, isMobile: touch });

    test('buttons keep their spacing and each group has at most one primary action', async ({
      page,
    }) => {
      await install(page);
      await page.goto('/library');
      await expect(page.locator('.demo-row:not(.table-head)').first()).toBeVisible();
      // The check itself must notice two touching buttons.
      const planted = await page.evaluate((source) => {
        const probe = document.createElement('div');
        probe.innerHTML =
          '<button class="button primary">One</button><button class="button primary">Two</button>';
        probe.style.cssText = 'position:fixed;top:0;left:0;display:flex;gap:0;z-index:9';
        document.body.append(probe);
        const report = new Function('return (' + source + ')()')();
        probe.remove();
        return report;
      }, inspectActions.toString());
      expect(planted.touching).toContain('One | Two');
      // And a button flush against its row.
      const flush = await page.evaluate((source) => {
        const row = document.createElement('div');
        row.className = 'demo-row-shell';
        row.innerHTML = '<button class="icon-button" aria-label="Flush">x</button>';
        row.style.cssText =
          'position:fixed;top:200px;left:200px;display:flex;padding:0;width:200px';
        document.querySelector('.app-shell')!.append(row);
        const report = new Function('return (' + source + ')()')();
        row.remove();
        return report;
      }, inspectActions.toString());
      expect(flush.edges).toContain('Flush in demo-row-shell (0)');
      expect(planted.primaries).toContainEqual(['One', 'Two']);
      // And two panels of different heights in one row.
      const plantedPanels = await page.evaluate((source) => {
        const row = document.createElement('div');
        row.innerHTML =
          '<div class="probe-panel" style="height:120px"></div><div class="probe-panel" style="height:90px"></div>';
        row.style.cssText = 'display:flex;gap:8px;align-items:start';
        for (const cell of row.children as HTMLCollectionOf<HTMLElement>)
          cell.style.cssText += ';width:200px;background:rgb(1, 2, 3)';
        document.querySelector('.app-shell .main')!.append(row);
        const report = new Function('return (' + source + ')()')();
        row.remove();
        return report;
      }, inspectPanels.toString());
      expect(plantedPanels.uneven).toEqual(['probe-panel 120 | 90']);

      for (const [path, ready] of pages) {
        await page.goto(path);
        await expect(page.locator(ready).first()).toBeVisible();
        const report = await page.evaluate(inspectActions);
        expect(report.touching, path).toEqual([]);
        expect(report.primaries, path).toEqual([]);
        expect(report.edges, path).toEqual([]);
        // Panels sharing a row have one height; the account overview has such rows on wide screens.
        const panels = await page.evaluate(inspectPanels);
        expect(panels.uneven, path).toEqual([]);
        if (path.endsWith('active-user') && !touch) expect(panels.rows).toBeGreaterThan(0);
        // Every button reaches the target size of this pointer.
        const target = touch ? 44 : 32;
        const small = await page.locator('.app-shell :is(.button, .icon-button)').evaluateAll(
          (elements, target) =>
            elements
              .filter((element) => element.getBoundingClientRect().width > 0)
              .filter((element) => element.getBoundingClientRect().height < target - 0.5)
              .map((element) => element.textContent || element.getAttribute('aria-label')),
          target,
        );
        expect(small, path).toEqual([]);
      }
    });
  });

test('a provider row keeps its other actions in a keyboard-operable menu', async ({ page }) => {
  await install(page);
  await page.goto('/library?source=faceit');
  const row = page.locator('.provider-match-row').first();
  await expect(row.getByRole('button', { name: 'Download', exact: true })).toBeVisible();
  const more = row.getByRole('button', { name: /^More actions for / });
  await more.focus();
  await page.keyboard.press('Enter');
  const menu = page.getByRole('menu');
  await expect(menu.getByRole('menuitem', { name: 'Upload demo' })).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(menu.getByRole('menuitem', { name: 'Open on FACEIT' })).toBeFocused();
  await expect(menu.getByRole('menuitem', { name: 'Open on FACEIT' })).toHaveAttribute(
    'target',
    '_blank',
  );
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  await expect(more).toBeFocused();
});

test('a one-item row menu opens without a bar above its item', async ({ page }) => {
  await install(page);
  // Without automatic FACEIT downloads.
  await page.route('**/api/auth/me', (route) =>
    route.fulfill({
      json: accountStatus({
        ...memberUser,
        match_sources: {
          steam: true,
          faceit: true,
          faceit_download: false,
          faceit_verification: 'ready',
        },
        identities: [...memberUser.identities, { provider: 'faceit', subject: 'fixture' }],
      }),
    }),
  );
  await page.goto('/library?source=faceit');
  // A match without an imported demo: uploading is the row's action, the menu holds one link.
  const row = page.locator('.provider-match-row').first();
  await row.getByRole('button', { name: /^More actions for / }).click();
  const menu = page.getByRole('menu');
  await expect(menu.getByRole('menuitem')).toHaveCount(1);
  await expect(menu.getByRole('menuitem', { name: 'Open on FACEIT' })).toBeVisible();
  await expect(menu.getByRole('separator')).toHaveCount(0);
});
