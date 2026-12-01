// Captures the documentation screenshots from the production build.
//
//   npm run build                       # app: backend/dist and frontend/dist
//   npx --prefix frontend playwright install chromium
//   node scripts/fetch-test-demo.mjs    # the checksum-pinned public Mirage demo
//   node website/scripts/capture.mjs --install <dir> [--demo file] [--only name,name] [--out dir]
//
// `--install` (or CAPTURE_INSTALL) is a prepared instance's map output: `maps/` (packs,
// presentation banks, previews), `jobs/` and `catalog.json`, with Mirage ready. Its `maps/` is
// served read-only; `jobs/` and `catalog.json` are copied into a temporary directory, so the
// install is never changed and no preparation starts.
//
// It starts the built server and a parser worker on a free port (16990-16999, or CAPTURE_PORT)
// with a temporary data directory and a throwaway administrator, uploads the public fixture,
// signs in through the real pages and writes WebP images to docs/images. The viewer shows the
// real replay on the official map; library, provider and administration pages use synthetic
// accounts and rows in the shape the browser tests use. Only the rendered app is captured:
// no extracted game file is written anywhere.
import { spawn } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const { values: args } = parseArgs({
  options: {
    only: { type: 'string' },
    out: { type: 'string' },
    install: { type: 'string' },
    demo: { type: 'string' },
  },
});
const only = args.only ? new Set(args.only.split(',')) : null;
const out = resolve(args.out ?? join(root, 'docs/images'));
const { chromium } = createRequire(join(root, 'frontend/package.json'))('@playwright/test');

const admin = { username: 'coach', password: 'synthetic-docs-password-2026' };
const day = 86400;
const now = Math.floor(Date.UTC(2026, 10, 28, 18) / 1000);

for (const file of ['backend/dist/server.js', 'frontend/dist/index.html'])
  if (!existsSync(join(root, file))) throw new Error(`Missing ${file}: run npm run build first.`);
const install = args.install ?? process.env.CAPTURE_INSTALL;
if (!install || !existsSync(join(install, 'maps/packs')))
  throw new Error('Pass --install <dir> with a prepared maps/, jobs/ and catalog.json.');
const fixture = resolve(args.demo ?? join(root, 'var/fixture/input.dem'));
if (!existsSync(fixture))
  throw new Error(`Missing ${fixture}: run node scripts/fetch-test-demo.mjs or pass --demo.`);

// Moments of the public Mirage fixture: [tick, Steam ID of the watched player].
const moments = {
  kill: [30860, '76561198265366770'],
  smoke: [18142, '76561198265366770'],
  shot: [43193, '76561197964020430'],
};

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
  // The install's maps are read in place; job records and the catalog are private copies.
  const jobs = join(dataDir, 'map-jobs');
  cpSync(join(install, 'jobs'), jobs, { recursive: true });
  cpSync(join(install, 'catalog.json'), join(dataDir, 'map-catalog.json'));
  const env = {
    PATH: process.env.PATH,
    APP_URL: origin,
    PORT: String(port),
    COOKIE_SECURE: 'false',
    DATA_DIR: dataDir,
    FRONTEND_DIR: join(root, 'frontend/dist'),
    MAP_ASSETS_DIR: join(resolve(install), 'maps'),
    MAP_JOBS_DIR: jobs,
    MAP_CATALOG_FILE: join(dataDir, 'map-catalog.json'),
    AUTO_OFFICIAL_MAPS_ENABLED: 'false',
    ...(withAdmin && { ADMIN_USERNAME: admin.username, ADMIN_PASSWORD: admin.password }),
    MFA_REQUIRED_ROLES: 'none',
    LOG_LEVEL: 'warn',
  };
  const server = spawn(process.execPath, [join(root, 'backend/dist/server.js')], {
    cwd: join(root, 'backend'),
    stdio: ['ignore', 'inherit', 'inherit'],
    env,
  });
  const worker = spawn(process.execPath, [join(root, 'backend/dist/worker.js')], {
    cwd: join(root, 'backend'),
    stdio: ['ignore', 'inherit', 'inherit'],
    env: { ...env, WORKER_ROLE: 'parse' },
  });
  // Stops both processes; called before the script exits, also on failure.
  const stop = () => {
    server.kill();
    worker.kill();
  };
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    if (server.exitCode !== null) {
      stop();
      throw new Error('The server exited during start-up.');
    }
    try {
      const response = await fetch(`${origin}/api/health`);
      if (response.ok) return { origin, stop };
    } catch {}
    await new Promise((done) => setTimeout(done, 250));
  }
  stop();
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
    map: 'de_mirage',
    rounds: 24,
    created_at: now - 3600,
    source: 'faceit',
  }),
  demo('docs-2', {
    name: 'Practice: retake drills',
    map: 'de_inferno',
    rounds: 18,
    created_at: now - day,
  }),
  demo('docs-3', {
    name: 'League week 6',
    map: 'de_ancient',
    rounds: 30,
    created_at: now - 2 * day,
    source: 'steam',
  }),
  demo('docs-4', {
    name: 'Wingman warm-up',
    map: 'de_nuke',
    rounds: null,
    status: 'processing',
    created_at: now - 120,
  }),
  demo('docs-5', {
    name: 'Anti-eco review',
    map: 'de_mirage',
    rounds: 21,
    created_at: now - 4 * day,
    public: true,
  }),
];

const sharedDemos = [
  demo('docs-shared-1', {
    name: 'Retake practice from Saturday',
    map: 'de_inferno',
    rounds: 19,
    created_at: now - 2 * day,
    owned: false,
    public: true,
  }),
  demo('docs-shared-2', {
    name: 'Cup qualifier, map two',
    map: 'de_ancient',
    rounds: 26,
    created_at: now - 5 * day,
    source: 'faceit',
    owned: false,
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
    // Highest quality on every profile; captures show what a capable device draws.
    for (const key of ['viewer-settings-v3', 'viewer-settings-v3-mobile'])
      localStorage.setItem(key, JSON.stringify({ quality: 'high' }));
  }, theme);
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
  // A software-rendered 3D frame can take well over the default 30 s.
  const png = await target.screenshot({
    type: 'png',
    animations: 'disabled',
    timeout: 300000,
    ...options,
  });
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

let demoId;

/** Uploads the public fixture as the administrator and waits for the worker to parse it. */
async function uploadFixture(browser, origin) {
  const page = await signedIn(browser, origin);
  const { session } = await (await page.request.get('/api/auth/me')).json();
  const headers = { Origin: origin, 'X-CSRF-Token': session.csrf };
  const upload = await page.request.post('/api/demos', {
    headers,
    multipart: {
      file: {
        name: 'Premier - Mirage review.dem',
        mimeType: 'application/octet-stream',
        buffer: readFileSync(fixture),
      },
    },
  });
  if (upload.status() !== 202) throw new Error(`Upload: ${upload.status()} ${await upload.text()}`);
  demoId = (await upload.json()).id;
  const deadline = Date.now() + 600000;
  for (;;) {
    const demo = await (await page.request.get(`/api/demos/${demoId}`)).json();
    if (demo.status === 'ready') break;
    if (demo.status === 'failed' || Date.now() > deadline)
      throw new Error(`The fixture did not parse: ${demo.status} ${demo.error ?? ''}`);
    await page.waitForTimeout(2000);
  }
  await page.context().close();
}

/** Opens the fixture at a moment and waits until the map, agents and equipment are drawn. */
async function openDemo(page, [tick, player], wait = 2500) {
  await page.goto(`/watch/${demoId}?tick=${tick}&player=${player}`);
  await ready(page);
  await page.evaluate(() => document.activeElement?.blur());
  await page.waitForTimeout(wait);
}

async function ready(page) {
  await page.waitForFunction(
    () => {
      const scene = document.querySelector('.scene');
      return (
        scene?.dataset.mapModelState === 'ready' &&
        scene.dataset.equipmentPendingCount === '0' &&
        Number(scene.dataset.agentPendingCount ?? 0) === 0
      );
    },
    null,
    { timeout: 600000 },
  );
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
            map: 'de_mirage',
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
      ['room-docs-1', 'Northside', 13, 'Harbour Five', 9, 'win', 'de_mirage', 'docs-1'],
      ['room-docs-2', 'Northside', 10, 'Amber City', 13, 'loss', 'de_inferno', null],
      ['room-docs-3', 'Northside', 13, 'Tidewater', 7, 'win', 'de_ancient', null],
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

/** Installed maps as a busy instance shows them, with synthetic snapshots. */
async function withInstalledMaps(page) {
  const maps = [
    snapshot('de_mirage', 1),
    snapshot('de_mirage', 2),
    snapshot('de_inferno', 3),
    snapshot('de_ancient', 4),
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
        assetReadiness: {
          agents: 'ready',
          equipment: 'ready',
          'equipment-models': 'ready',
          viewmodels: 'waiting',
          'agent-models': 'waiting',
          sound: 'waiting',
          effects: 'waiting',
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
    const { origin, stop } = await startServer(await freePort(), dataDir, false);
    try {
      const page = await (await context(browser, origin, { theme: 'light' })).newPage();
      await page.goto('/setup');
      await page.getByRole('heading', { level: 1 }).waitFor();
      await save(page, 'setup');
      await page.context().close();
    } finally {
      stop();
      rmSync(dataDir, { recursive: true, force: true });
    }
  },

  async landing(browser, origin) {
    const page = await (await context(browser, origin)).newPage();
    await page.goto('/');
    await page.getByRole('heading', { level: 1 }).waitFor();
    await page.locator('[data-preview-pending]').waitFor({ state: 'detached' });
    await save(page, 'landing');
    await page.context().close();
  },

  async viewer(browser, origin) {
    for (const theme of ['dark', 'light']) {
      const page = await signedIn(browser, origin, { theme });
      // A kill in first person, with the watched player's weapon.
      await openDemo(page, moments.kill);
      await save(page, `viewer-pov-${theme}`);
      if (theme === 'dark') {
        await openDemo(page, moments.smoke);
        await camera(page, 'Third-person follow');
        await ready(page);
        await page.waitForTimeout(2500);
        await save(page, 'viewer-follow');
        await camera(page, 'Free camera');
        await ready(page);
        await page.waitForTimeout(2500);
        await save(page, 'viewer-free');
        await openDemo(page, moments.shot);
        await camera(page, 'Overhead');
        await ready(page);
        await page.waitForTimeout(2500);
        await save(page, 'viewer-overhead');
        await page.locator('.viewer-stage').first().focus();
        await page.keyboard.down('Tab');
        await page.getByRole('dialog').first().waitFor();
        await save(page, 'viewer-scoreboard');
        await page.keyboard.up('Tab');
        await camera(page, '2D tactical · low power');
        await page.waitForTimeout(2500);
        await save(page, 'viewer-2d');
      }
      await page.context().close();
    }
  },

  async 'viewer-options'(browser, origin) {
    const page = await signedIn(browser, origin, { theme: 'dark' });
    await openDemo(page, moments.shot);
    await page.getByRole('button', { name: 'Options', exact: true }).click();
    await page.getByRole('tab', { name: 'Visuals', exact: true }).waitFor();
    await save(page, 'viewer-options');
    await page.context().close();
  },

  async library(browser, origin) {
    for (const theme of ['dark', 'light']) {
      const page = await signedIn(browser, origin, { theme });
      await withProviders(page);
      await page.route('**/api/demos?**', async (route) => {
        if (new URL(route.request().url()).searchParams.get('scope') !== 'shared')
          return route.fulfill({ json: { demos: libraryDemos, total: libraryDemos.length } });
        // The uploaded fixture, as a teammate who opened its link sees it, among synthetic rows.
        const real = (
          await (
            await route.fetch({ url: new URL('/api/demos?scope=mine', route.request().url()).href })
          ).json()
        ).demos;
        const demos = [
          ...real.map((row) => ({ ...row, owned: false, public: true })),
          ...sharedDemos,
        ];
        return route.fulfill({ json: { demos, total: demos.length } });
      });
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
        await page.getByRole('tab', { name: 'Shared with me', exact: true }).click();
        await page.getByText('Retake practice', { exact: false }).waitFor();
        await save(page, 'library-shared');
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
    await openDemo(page, moments.kill);
    await save(page, 'phone-viewer', { quality: 0.72 });
    await page.context().close();
  },
};

mkdirSync(out, { recursive: true });
const dataDir = mkdtempSync(join(tmpdir(), 'cswatch-docs-capture-'));
const { origin, stop } = await startServer(await freePort(), dataDir);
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
  await uploadFixture(browser, origin);
  const sceneFor = (image) =>
    image === 'viewer-options'
      ? image
      : image.startsWith('admin-')
        ? 'administration'
        : image.split('-')[0];
  const selected = only && new Set([...only].map(sceneFor));
  for (const [name, scene] of Object.entries(scenes)) {
    if (selected && !selected.has(name)) continue;
    console.log(`# ${name}`);
    await scene(browser, origin);
  }
} finally {
  await browser.close();
  stop();
  rmSync(dataDir, { recursive: true, force: true });
}
