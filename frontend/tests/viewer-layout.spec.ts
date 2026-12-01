import { expect, test, type Page } from '@playwright/test';
import { fulfillReplayFixture } from './fixtures/streamed-replay';
import { installMapFixture } from './fixtures/map-assets';
import { recordedReplay } from './fixtures/review-playback';
import type { Playback } from '../../shared/playback';

test.use({ reducedMotion: 'reduce' });
test.beforeEach(() => {
  test.skip(Boolean(process.env.E2E_PRIVATE) || Boolean(process.env.E2E_SETUP));
});

/** A replay with two rounds, so the round lane has two targets. */
function twoRounds(): Playback {
  const replay = recordedReplay();
  return {
    ...replay,
    rounds: [
      { ...replay.rounds[0], number: 1, tick: 0, liveTick: 64, endTick: 640 },
      { ...replay.rounds[0], number: 2, tick: 640, liveTick: 704, endTick: 1280 },
    ],
  };
}

async function openViewer(page: Page, replay: () => Playback) {
  await page.addInitScript(() => {
    localStorage.setItem('theme', 'dark');
    localStorage.setItem('cswatch.language', 'en');
    for (const key of ['viewer-settings-v2', 'viewer-settings-v2-mobile'])
      localStorage.setItem(
        key,
        JSON.stringify({
          quality: 'low',
          trajectories: 'off',
          radar: false,
          autoHideControls: false,
        }),
      );
  });
  const id = 'viewer-layout-fixture';
  await page.route('**/api/demos/' + id, (route) =>
    route.fulfill({
      json: {
        id,
        name: 'Viewer layout fixture',
        source: 'synthetic-qa',
        status: 'ready',
        public: true,
        owned: false,
        size: 1024,
        created_at: 1700000000,
        map: replay().map,
        duration: 24,
        rounds: replay().rounds.length,
        error: null,
      },
    }),
  );
  await page.route('**/api/demos/' + id + '/playback', (route) =>
    fulfillReplayFixture(route, replay()),
  );
  await installMapFixture(page, replay().map, id);
  await page.route('**/api/assets/agents', (route) =>
    route.fulfill({ json: { ct: null, t: null } }),
  );
  await page.goto('/watch/' + id);
  await expect(page.locator('.viewer-stage canvas')).toBeVisible();
  await page.locator('.viewer-frame').waitFor();
  await expect(page.locator('.viewer-map-loading')).toHaveCount(0);
  if ((await page.locator('.viewer-frame').getAttribute('data-chrome-visible')) === 'false')
    await page.locator('.viewer-stage').press('h');
}

/** Visible viewer buttons closer than 8 px to a neighbour they line up with. */
function touchingViewerButtons() {
  const buttons = [
    ...document.querySelectorAll('.viewer-frame :is(button, a[href], [role="button"])'),
  ].filter((element) => {
    // Rounds and events sit at their time on the axis, so neighbours may meet.
    if (element.matches('.timeline-round-segment, .timeline-event-marker')) return false;
    const rect = element.getBoundingClientRect();
    return (
      rect.width > 0 &&
      rect.height > 0 &&
      element.checkVisibility({ visibilityProperty: true, opacityProperty: true })
    );
  });
  const name = (element: Element) =>
    (element.getAttribute('aria-label') || element.textContent || '').trim().slice(0, 40);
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
        touching.push(
          `${first.className} "${name(first)}" | ${second.className} "${name(second)}"`,
        );
    }
  return touching;
}

for (const [device, viewport, touch] of [
  ['wide', { width: 1920, height: 1080 }, false],
  ['desktop', { width: 1440, height: 900 }, false],
  ['laptop', { width: 1101, height: 760 }, false],
  ['tablet', { width: 820, height: 1180 }, true],
  ['phone', { width: 390, height: 844 }, true],
] as const)
  test.describe(`viewer controls on ${device}`, () => {
    test.use({ viewport, hasTouch: touch, isMobile: touch });
    test('adjacent viewer buttons, moment actions included, keep 8 px apart', async ({ page }) => {
      await openViewer(page, twoRounds);
      // The kill at this tick opens the moment card with its two replay actions.
      await page.getByRole('slider', { name: 'Playback position', exact: true }).fill('800');
      await expect(page.getByRole('button', { name: 'Replay kill', exact: true })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Replay death', exact: true })).toBeVisible();
      // The check itself must notice two touching buttons.
      const planted = await page.evaluate((source) => {
        const probe = document.createElement('div');
        probe.innerHTML = '<button>One</button><button>Two</button>';
        probe.style.cssText = 'position:fixed;top:40%;left:40%;display:flex;gap:0;z-index:99';
        document.querySelector('.viewer-frame')!.append(probe);
        const report = new Function('return (' + source + ')()')();
        probe.remove();
        return report;
      }, touchingViewerButtons.toString());
      expect(planted).toContain(' "One" |  "Two"');
      expect(await page.evaluate(touchingViewerButtons)).toEqual([]);
      // Event markers have rounded hover and focus zones.
      for (const radius of await page
        .locator('.timeline-event-marker')
        .evaluateAll((markers) => markers.map((marker) => getComputedStyle(marker).borderRadius)))
        expect(parseFloat(radius)).toBeGreaterThan(0);
    });
  });

test('a round marker seeks to the start of its round by pointer and keyboard', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openViewer(page, twoRounds);
  const position = page.getByRole('slider', { name: 'Playback position', exact: true });
  const second = page.getByRole('button', { name: 'Go to round 2', exact: true });
  const first = page.getByRole('button', { name: 'Go to round 1', exact: true });
  await second.click();
  await expect(position).toHaveValue('704');
  await expect(second).toHaveAttribute('aria-current', 'step');
  // One tab stop: the current round. Arrow keys move along the lane; Enter seeks.
  await expect(second).toHaveAttribute('tabindex', '0');
  await expect(first).toHaveAttribute('tabindex', '-1');
  await second.focus();
  await page.keyboard.press('ArrowLeft');
  await expect(first).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(position).toHaveValue('64');
  await expect(first).toHaveAttribute('aria-current', 'step');
  expect(await first.evaluate((element) => getComputedStyle(element).cursor)).toBe('pointer');
});
