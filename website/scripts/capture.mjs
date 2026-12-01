// Captures the documentation screenshots from the production build.
//
//   npm run build                       # app: backend/dist and frontend/dist
//   npx --prefix frontend playwright install chromium
//   node website/scripts/capture.mjs [--only name,name] [--out dir]
//
// It starts the built server on a free port (16990-16999, or CAPTURE_PORT) with a temporary
// data directory and a throwaway administrator, signs in through the real pages and writes
// WebP images to docs/images. Content is the app's own: the original practice courtyard at
// /watch/sample and synthetic library and provider rows in the shape the browser tests use.
// Requests that could return game assets (map previews, agent, equipment, sound and effect
// banks) are answered empty, so no Valve content can appear even on a host that has some.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const { values: args } = parseArgs({
  options: { only: { type: 'string' }, out: { type: 'string' } },
});
const only = args.only ? new Set(args.only.split(',')) : null;
const out = resolve(args.out ?? join(root, 'docs/images'));
const { chromium } = createRequire(join(root, 'frontend/package.json'))('@playwright/test');

const admin = { username: 'coach', password: 'synthetic-docs-password-2026' };
const day = 86400;
const now = Math.floor(Date.UTC(2026, 10, 28, 18) / 1000);

for (const file of ['backend/dist/server.js', 'frontend/dist/index.html'])
  if (!existsSync(join(root, file))) throw new Error(`Missing ${file}: run npm run build first.`);

async function freePort() {
  const candidates = process.env.CAPTURE_PORT
    ? [Number(process.env.CAPTURE_PORT)]
    : Array.from({ length: 10 }, (_, i) => 16990 + i);
  for (const port of candidates) {
    const free = await new Promise((done) => {
      const server = createServer()
        .once('error', () => done(false))
        .listen(port, '127.0.0.1', () => server.close(() => done(true)));
    });
    if (free) return port;
  }
  throw new Error('No free port in 16990-16999; set CAPTURE_PORT.');
}

async function startServer(port, dataDir, withAdmin = true) {
  const origin = `http://localhost:${port}`;
  const server = spawn(process.execPath, [join(root, 'backend/dist/server.js')], {
    cwd: join(root, 'backend'),
    stdio: ['ignore', 'inherit', 'inherit'],
    env: {
      PATH: process.env.PATH,
      APP_URL: origin,
      PORT: String(port),
      COOKIE_SECURE: 'false',
      DATA_DIR: dataDir,
      FRONTEND_DIR: join(root, 'frontend/dist'),
      ...(withAdmin && { ADMIN_USERNAME: admin.username, ADMIN_PASSWORD: admin.password }),
      MFA_REQUIRED_ROLES: 'none',
      LOG_LEVEL: 'warn',
    },
  });
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    if (server.exitCode !== null) throw new Error('The server exited during start-up.');
    try {
      const response = await fetch(`${origin}/api/health`);
      if (response.ok) return { origin, server };
    } catch {}
    await new Promise((done) => setTimeout(done, 250));
  }
  server.kill();
  throw new Error('The server did not become healthy within 30 s.');
}

// ---------------------------------------------------------------------------------------
// Synthetic content, in the shape the browser test fixtures use.

const demo = (id, fields) => ({
  id,
  status: 'ready',
  source: 'upload',
  size: 180 * 1024 * 1024,
  public: false,
  owned: true,
  duration: 2400,
  error: null,
  ...fields,
});
const libraryDemos = [
  demo('docs-1', {
    name: 'Scrim vs Northside, second map',
    map: 'de_quarry',
    rounds: 24,
    created_at: now - 3600,
    source: 'faceit',
  }),
  demo('docs-2', {
    name: 'Practice: retake drills',
    map: 'de_quarry',
    rounds: 18,
    created_at: now - day,
  }),
  demo('docs-3', {
    name: 'League week 6',
    map: 'de_harbour',
    rounds: 30,
    created_at: now - 2 * day,
    source: 'steam',
  }),
  demo('docs-4', {
    name: 'Wingman warm-up',
    map: 'de_courtyard',
    rounds: null,
    status: 'processing',
    created_at: now - 120,
  }),
  demo('docs-5', {
    name: 'Anti-eco review',
    map: 'de_quarry',
    rounds: 21,
    created_at: now - 4 * day,
    public: true,
  }),
];

// ---------------------------------------------------------------------------------------
// Browser helpers

async function context(browser, origin, { theme = 'dark', phone = false } = {}) {
  const ctx = await browser.newContext({
    baseURL: origin,
    locale: 'en-GB',
    colorScheme: theme,
    reducedMotion: 'reduce',
    ...(phone
      ? {
          viewport: { width: 390, height: 844 },
          deviceScaleFactor: 2,
          isMobile: true,
          hasTouch: true,
        }
      : { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 }),
  });
  await ctx.addInitScript((theme) => {
    localStorage.setItem('theme', theme);
    localStorage.setItem('cswatch.language', 'en');
  }, theme);
  // Nothing derived from game files may reach a capture.
  await ctx.route(/\/api\/map-preview(\/|$|\?)/, (route) => route.fulfill({ status: 404 }));
  await ctx.route('**/api/assets/agents', (route) =>
    route.fulfill({ json: { ct: null, t: null } }),
  );
  await ctx.route('**/api/assets/equipment', (route) => route.fulfill({ json: { icons: {} } }));
  await ctx.route('**/api/assets/viewmodels', (route) => route.fulfill({ status: 404 }));
  await ctx.route('**/api/sound-assets**', (route) => route.fulfill({ status: 404 }));
  await ctx.route('**/api/effect-assets**', (route) => route.fulfill({ status: 404 }));
  return ctx;
}

async function signIn(page) {
  await page.goto('/login?returnTo=%2Flibrary');
  await page.getByLabel('Username or email', { exact: true }).fill(admin.username);
  await page.getByLabel('Password', { exact: true }).fill(admin.password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await page.waitForURL('**/library');
}

async function settle(page) {
  // A focus ring left by the scripted click is not part of the view being documented.
  await page.evaluate(() => {
    if (!document.activeElement?.closest('dialog,[role="dialog"]')) document.activeElement?.blur();
    return document.fonts.ready.then(() => null);
  });
  await page.waitForTimeout(400);
}

let converter;
/** Saves a page or locator screenshot as WebP. */
async function save(target, name, { quality = 0.8, ...options } = {}) {
  if (only && !only.has(name)) return;
  await settle(typeof target.page === 'function' ? target.page() : target);
  const png = await target.screenshot({ type: 'png', animations: 'disabled', ...options });
  const webp = await converter.evaluate(
    async ({ data, quality }) => {
      const bitmap = await createImageBitmap(
        new Blob([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))], { type: 'image/png' }),
      );
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
      canvas.getContext('2d').drawImage(bitmap, 0, 0);
      const blob = await canvas.convertToBlob({ type: 'image/webp', quality });
      const bytes = new Uint8Array(await blob.arrayBuffer());
      let binary = '';
      for (let i = 0; i < bytes.length; i += 0x8000)
        binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      return btoa(binary);
    },
    { data: png.toString('base64'), quality },
  );
  const file = join(out, `${name}.webp`);
  writeFileSync(file, Buffer.from(webp, 'base64'));
  console.log(`${name}.webp  ${(Buffer.byteLength(webp, 'base64') / 1024).toFixed(0)} KiB`);
}

async function camera(page, name) {
  const direct = page.getByRole('group', { name: 'Camera mode', exact: true });
  if (await direct.isVisible()) {
    await direct.getByRole('button', { name, exact: true }).click();
  } else {
    await page.getByRole('combobox', { name: 'Camera mode', exact: true }).click();
    await page.getByRole('option', { name, exact: true }).click();
  }
}

/** Opens the original practice scene on player `key` (number-key shortcut) at `tick`. */
async function openSample(page, tick, key = '3') {
  await page.goto('/watch/sample');
  await page.getByRole('heading', { name: 'Training courtyard' }).waitFor();
  await page.locator('.viewer-stage canvas').first().waitFor();
  await page.waitForTimeout(1500);
  await page.keyboard.press(key);
  await page.getByRole('slider', { name: 'Playback position', exact: true }).fill(String(tick));
  await page.evaluate(() => document.activeElement?.blur());
  await page.waitForTimeout(2500);
}

// ---------------------------------------------------------------------------------------
// Scenes. Each writes one or more images; `--only` limits which are written.

async function signedIn(browser, origin, options) {
  const ctx = await context(browser, origin, options);
  const page = await ctx.newPage();
  await signIn(page);
  return page;
}

/** Calls the real API as the signed-in page, with its CSRF token. */
async function call(page, path, body) {
  return page.evaluate(
    async ({ path, body }) => {
      const me = await (await fetch('/api/auth/me')).json();
      const response = await fetch(path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': me.session.csrf },
        body: JSON.stringify(body),
      });
      if (!response.ok) throw new Error(`${path}: ${response.status} ${await response.text()}`);
      return response.json();
    },
    { path, body },
  );
}

const providerMatches = {
  steam: {
    next: null,
    server_import_available: false,
    auto_import: false,
    items: [
      {
        match_id: '3100000000000000001',
        share_code: 'CSGO-SYNTH-ETICA-AAAAA-BBBBB-CCCCC',
        demos: [],
      },
      {
        match_id: '3100000000000000002',
        share_code: 'CSGO-SYNTH-ETICA-DDDDD-EEEEE-FFFFF',
        demos: [
          {
            id: 'docs-3',
            status: 'ready',
            map: 'de_courtyard',
            score: [13, 11],
            performance: {
              kills: 21,
              deaths: 15,
              assists: 6,
              headshotKills: 11,
              rank: { mode: 'Premier', value: 15280, change: 280 },
            },
          },
        ],
      },
      {
        match_id: '3100000000000000003',
        share_code: 'CSGO-SYNTH-ETICA-GGGGG-HHHHH-JJJJJ',
        demos: [{ id: 'docs-4', status: 'processing' }],
      },
    ],
  },
  faceit: {
    next: null,
    items: [
      ['room-docs-1', 'Northside', 13, 'Harbour Five', 9, 'win', 'de_quarry', 'docs-1'],
      ['room-docs-2', 'Northside', 10, 'Amber City', 13, 'loss', 'de_courtyard', null],
      ['room-docs-3', 'Northside', 13, 'Tidewater', 7, 'win', 'de_courtyard', null],
    ].map(([id, us, ours, them, theirs, result, map, demo]) => ({
      match_id: id,
      competition: 'Synthetic League',
      faceit_level: 8,
      played_at: now - 3 * day,
      teams: [
        { name: us, score: ours },
        { name: them, score: theirs },
      ],
      result,
      map,
      demos: demo ? [{ id: demo, status: 'ready', map }] : [],
    })),
  },
};

/** Shows the Steam and FACEIT tabs as for a member who linked both, with synthetic matches. */
async function withProviders(page) {
  await page.route('**/api/config', async (route) => {
    const config = await (await route.fetch()).json();
    await route.fulfill({ json: { ...config, steam_enabled: true, faceit_enabled: true } });
  });
  await page.route('**/api/auth/me', async (route) => {
    const status = await (await route.fetch()).json();
    status.user.match_sources = {
      steam: true,
      faceit: true,
      faceit_download: true,
      faceit_verification: 'ready',
    };
    status.user.identities = [
      { provider: 'steam', subject: '76561190000000000' },
      { provider: 'faceit', subject: 'synthetic' },
    ];
    await route.fulfill({ json: status });
  });
  await page.route('**/api/connections/steam/matches?*', (route) =>
    route.fulfill({ json: providerMatches.steam }),
  );
  await page.route('**/api/connections/faceit/matches?*', (route) =>
    route.fulfill({ json: providerMatches.faceit }),
  );
}

const snapshot = (map, index, fields = {}) => ({
  packId: String(index).repeat(64).slice(0, 64),
  map,
  manifest: String(8073922178249108 + index * 7919),
  preparedAt: now - index * 9 * day,
  version: 'f'.repeat(63) + index,
  removal: 'none',
  ...fields,
});

/** Installed maps as a busy instance shows them, with synthetic map names. */
async function withInstalledMaps(page) {
  const maps = [
    snapshot('de_courtyard', 1),
    snapshot('de_courtyard', 2),
    snapshot('de_harbour', 3),
    snapshot('de_quarry', 4),
  ];
  await page.route('**/api/admin/maps**', (route) =>
    route.fulfill({
      json: { maps, total: maps.length, removalsQueued: false, workerAvailable: true },
    }),
  );
  await page.route('**/api/admin', async (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    const data = await (await route.fetch()).json();
    const ready = (count) => ({
      manifest: '8073922178249108',
      generation: 'c'.repeat(24),
      attempts: 1,
      updatedAt: now - day,
      status: 'ready',
      ...(count ? { counts: { ready: count, unavailable: 0, total: count } } : {}),
    });
    await route.fulfill({
      json: {
        ...data,
        mapReadiness: {
          enabled: true,
          worker: { available: true },
          inventory: { status: 'fresh', mapCount: 22, updatedAt: now - 3600 },
          catalog: { status: 'empty', entries: 0 },
        },
        presentationAssets: {
          schemaVersion: 1,
          categories: { agents: ready(), equipment: ready(67), 'equipment-models': ready(67) },
        },
      },
    });
  });
}

const scenes = {
  async setup(browser) {
    // A second instance without an administrator shows first-run enrollment.
    const dataDir = mkdtempSync(join(tmpdir(), 'cswatch-docs-setup-'));
    const { origin, server } = await startServer(await freePort(), dataDir, false);
    try {
      const page = await (await context(browser, origin, { theme: 'light' })).newPage();
      await page.goto('/setup');
      await page.getByRole('heading', { level: 1 }).waitFor();
      await save(page, 'setup');
      await page.context().close();
    } finally {
      server.kill();
      rmSync(dataDir, { recursive: true, force: true });
    }
  },

  async landing(browser, origin) {
    const page = await (await context(browser, origin)).newPage();
    await page.goto('/');
    await page.getByRole('heading', { level: 1 }).waitFor();
    await save(page, 'landing');
    await page.context().close();
  },

  async viewer(browser, origin) {
    for (const theme of ['dark', 'light']) {
      const page = await (await context(browser, origin, { theme })).newPage();
      await openSample(page, 560);
      await save(page, `viewer-pov-${theme}`);
      if (theme === 'dark') {
        for (const [mode, name] of [
          ['Overhead', 'viewer-overhead'],
          ['Free camera', 'viewer-free'],
          ['2D tactical · low power', 'viewer-2d'],
        ]) {
          await camera(page, mode);
          await page.waitForTimeout(2000);
          await save(page, name);
        }
        await camera(page, 'Overhead');
        await page.waitForTimeout(1500);
        await page.locator('.viewer-stage').first().focus();
        await page.keyboard.down('Tab');
        await page.getByRole('dialog').first().waitFor();
        await save(page, 'viewer-scoreboard');
        await page.keyboard.up('Tab');
        await page.getByRole('button', { name: 'Options', exact: true }).click();
        await page.getByRole('tab', { name: 'Visuals', exact: true }).waitFor();
        await save(page, 'viewer-options');
      }
      await page.context().close();
    }
  },

  async library(browser, origin) {
    for (const theme of ['dark', 'light']) {
      const page = await signedIn(browser, origin, { theme });
      await withProviders(page);
      await page.route('**/api/demos?**', (route) =>
        route.fulfill({ json: { demos: libraryDemos, total: libraryDemos.length } }),
      );
      await page.goto('/library');
      await page.getByText('Scrim vs Northside', { exact: false }).first().waitFor();
      await save(page, `library-${theme}`);
      if (theme === 'dark') {
        await page.getByRole('tab', { name: 'Steam', exact: true }).click();
        await page.getByText('13–11').waitFor();
        await save(page, 'library-steam');
        await page.getByRole('tab', { name: 'FACEIT', exact: true }).click();
        await page.getByText('Harbour Five', { exact: false }).waitFor();
        await save(page, 'library-faceit');
      } else {
        await page.getByRole('tab', { name: /^My demos/ }).click();
        await page.getByRole('button', { name: 'Add a demo', exact: true }).click();
        await page.getByRole('dialog').waitFor();
        await save(page, 'library-upload');
      }
      await page.context().close();
    }
  },

  async administration(browser, origin) {
    const page = await signedIn(browser, origin, { theme: 'dark' });
    for (const [username, role] of [
      ['marlow', 'member'],
      ['sable_review', 'member'],
      ['north_coach', 'admin'],
    ])
      await call(page, '/api/admin/users', { username, role, delivery: 'link' });
    await withInstalledMaps(page);
    await page.goto('/admin');
    await page.getByRole('heading', { name: 'Access & providers' }).waitFor();
    await save(page, 'admin-settings');
    await save(page.locator('[aria-labelledby="installed-maps-title"]'), 'admin-maps');
    await page.goto('/admin?section=users');
    await page.getByText('sable_review').first().waitFor();
    await save(page, 'admin-users');
    await page.goto('/admin?section=audit');
    await page.waitForTimeout(800);
    await save(page, 'admin-audit');
    await page.context().close();
  },

  async account(browser, origin) {
    const page = await signedIn(browser, origin, { theme: 'light' });
    await page.goto('/account');
    await page.getByRole('heading', { name: 'Passkeys', exact: true }).waitFor();
    await page.evaluate(() => {
      const heading = [...document.querySelectorAll('h2')].find(
        (h) => h.textContent === 'Passkeys',
      );
      window.scrollTo(0, heading.getBoundingClientRect().top + window.scrollY - 32);
    });
    await save(page, 'account');
    await page.context().close();
  },

  async phone(browser, origin) {
    const page = await signedIn(browser, origin, { theme: 'dark', phone: true });
    await page.route('**/api/demos?**', (route) =>
      route.fulfill({ json: { demos: libraryDemos, total: libraryDemos.length } }),
    );
    await page.goto('/library');
    await page.getByText('Scrim vs Northside', { exact: false }).first().waitFor();
    await save(page, 'phone-library', { quality: 0.72 });
    await openSample(page, 560);
    await camera(page, 'Overhead');
    await page.waitForTimeout(2000);
    await save(page, 'phone-viewer', { quality: 0.72 });
    await page.context().close();
  },
};

mkdirSync(out, { recursive: true });
const dataDir = mkdtempSync(join(tmpdir(), 'cswatch-docs-capture-'));
const { origin, server } = await startServer(await freePort(), dataDir);
const browser = await chromium.launch({
  args: [
    '--no-sandbox',
    '--disable-dev-shm-usage',
    '--use-gl=angle',
    '--use-angle=swiftshader',
    '--enable-unsafe-swiftshader',
  ],
});
try {
  converter = await (await browser.newContext()).newPage();
  for (const [name, scene] of Object.entries(scenes)) {
    console.log(`# ${name}`);
    await scene(browser, origin);
  }
} finally {
  await browser.close();
  server.kill();
  rmSync(dataDir, { recursive: true, force: true });
}
