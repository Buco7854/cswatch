import {
  acceptsHtml,
  connectionTimeoutMs,
  firstPartyRequest,
  requireMutationRequest,
} from './request-security.js';
import Fastify, { type FastifyInstance, type FastifyRequest, type FastifyReply } from 'fastify';
import cookie from '@fastify/cookie';
import multipart from '@fastify/multipart';
import helmet from '@fastify/helmet';
import staticFiles from '@fastify/static';
import { createReadStream, existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z, ZodError } from 'zod';
import {
  emailDeliveryEnabled,
  loadConfig,
  flagDefaults,
  type Config,
  type Flag,
} from './config.js';
import { AccountMail, accountMailRoutes, retireAccountMail } from './account-mail.js';
import { Store, openStoreForStartup } from './db.js';
import { buildInfo } from './build-info.js';
import {
  HttpError,
  accountOnboardingError,
  accountOnboardingRequired,
  browserCookieName,
  sessionCookieName,
  currentSession,
  equal,
  signableAdminExists,
  hasSteamOnlyAccounts,
  currentUser,
  rateLimit,
  requireUser,
  safeReturnPath,
  sessionUser,
  touchSession,
} from './security.js';
import { linkedSteamId, matchEvidence } from './match-library.js';
import { accessDemo, canOpenDemo } from './ingestion.js';
import { forgetSharedDemo, rememberSharedDemo } from './shared-demos.js';
import {
  adminAccess,
  adminDenialRecorder,
  adminApi,
  adminPage,
  adminPublicationAccountedFor,
} from './admin-access.js';
import { adminRoutes } from './admin-routes.js';
import {
  cleanupDeletedDemos,
  demoWriteTimeoutMs,
  enqueueUserDemoDeletion,
} from './demo-deletion.js';
import { adminClientAddress, adminNetworkDenial, trustProxyAddress } from './admin-network.js';
import { hasPermission } from './roles.js';
import { authRoutes } from './auth.js';
import {
  accountEntry,
  allowedAccountOnboarding,
  allowedAnonymous,
  allowedBeforeSetup,
  allowedPending,
  authShellRoute,
  isRead,
} from './auth-routes.js';
import { registerFactorRoutes } from './factors.js';
import { recoveryRoutes } from './recovery.js';
import { ProviderRequests } from './provider-requests.js';
import { createSteamCoordinator } from './steam-coordinator.js';
import { steamImportRoutes } from './steam-import.js';
import { prepareSteamImports, SteamAutoImporter } from './steam-auto-import.js';
import { steamHistoryRoutes } from './steam-history.js';
import { openEncryptionKey, openEncryptionKeyForStartup } from './encryption-key.js';
import { providerRoutes } from './providers.js';
import { gameplaySoundAssetRoutes } from './gameplay-sound-assets.js';
import { effectAssetRoutes } from './effect-assets.js';
import { equipmentAssetRoutes } from './equipment-assets.js';
import { equipmentModelAssetRoutes } from './equipment-model-assets.js';
import { viewmodelAssetRoutes } from './viewmodel-assets.js';
import { mapAssetRoutes } from './map-assets.js';
import { mapModelFileRoutes } from './model-files.js';
import { mapPreviewRoutes } from './map-preview.js';
import { mapManagementRoutes, startMapEvictionAudit } from './map-management.js';
import { demoMapAssetRoutes } from './demo-map-assets.js';
import { cleanupMapRequestTemps } from './map-jobs.js';
import { viewerAssetReadiness } from './viewer-asset-readiness.js';
import { cleanupPresentationRetryTemps } from './presentation-assets.js';
import { cleanupAgentModelRequestTemps, syncAgentModelRequests } from './agent-model-requests.js';
import { startMapAutoPreparation } from './map-auto-preparation.js';
import { confirmGuestDelivery, currentGuest, guestRoutes, guestUploadsEnabled } from './guest.js';
import { prepareSetup, provisionAdmin, setupRequired, setupRoutes } from './setup.js';
import { requestLogger } from './request-logger.js';
import { demoUploadRoute } from './demo-upload-route.js';
import { demoPlaybackRoutes } from './demo-playback-routes.js';
import { bookmarkRoutes } from './bookmark-routes.js';

/** Files a viewer fetches by the dozen or hundred: replay chunks, world payloads, sounds,
 * models, icons and the application bundle. Their successful fetches stay out of the request
 * log; failures are still logged at warn and above. */
export const bulkFileRoutes: ReadonlySet<string> = new Set([
  '/api/demos/:id/playback/chunks/:index',
  '/api/demos/:id/world/:generation/:hash/:file',
  '/api/sound-assets/:filename',
  '/api/effect-assets/:filename',
  '/api/assets/equipment/:filename',
  '/api/assets/equipment-models/:id.glb',
  '/api/assets/viewmodels/:id/:sha.glb',
  '/assets/*',
]);
const logSeverity = { trace: 10, debug: 20, info: 30, warn: 40, error: 50, fatal: 60, silent: 99 };
type LogLevel = keyof typeof logSeverity;
function quietBulkFileRoutes(app: FastifyInstance) {
  const configured = app.log.level as LogLevel;
  // Never more verbose than the operator's LOG_LEVEL.
  const level: LogLevel = (logSeverity[configured] ?? 0) > logSeverity.warn ? configured : 'warn';
  app.addHook('onRoute', (route) => {
    if (bulkFileRoutes.has(route.url)) route.logLevel = level;
  });
}

export async function createApp(
  c: Config,
  db = new Store(c.dataDir),
  providerDownload?: Parameters<typeof providerRoutes>[4],
  steam: {
    steamCoordinator?: Parameters<typeof steamImportRoutes>[3];
    steamDownload?: Parameters<typeof steamImportRoutes>[5];
    /** Queue official maps from new demos in the background (the server process does). */
    mapAutoPreparation?: boolean;
  } = {},
) {
  process.umask(0o077);
  const key = openEncryptionKey(c, db);
  if (Boolean(c.adminUsername) !== Boolean(c.adminPassword))
    throw new Error('ADMIN_USERNAME and ADMIN_PASSWORD must be configured together.');
  if (c.adminEmail && !c.adminUsername)
    throw new Error('ADMIN_EMAIL requires ADMIN_USERNAME and ADMIN_PASSWORD.');
  await provisionAdmin(db, c);
  const lockedSteamOnlyAccounts = db.transaction(() => {
    if (!setupRequired(db) && !signableAdminExists(db, c))
      throw new Error(
        'No administrator can sign in with the configured providers. Run create-admin in the local account CLI.',
      );
    db.bindRelyingParty(c);
    db.retireIneligibleSessions(c);
    if (!emailDeliveryEnabled(db, c)) retireAccountMail(db);
    return c.flags.steam_enabled === false && hasSteamOnlyAccounts(db);
  });
  prepareSetup(db);
  // One web process owns request publication. Reclaim only its recognized
  // orphan temporary files before any HTTP request can begin a live write.
  await cleanupMapRequestTemps(c.mapJobsDir);
  await cleanupPresentationRetryTemps(c.mapJobsDir);
  await cleanupAgentModelRequestTemps(c.mapJobsDir);
  const app = Fastify({
    logger: requestLogger(),
    bodyLimit: 65536,
    requestTimeout: demoWriteTimeoutMs,
    connectionTimeout: connectionTimeoutMs,
    trustProxy: c.trustProxy ? (ip) => trustProxyAddress(c, ip) : false,
  });
  quietBulkFileRoutes(app);
  const mail = new AccountMail(db, c, () => app.log.warn('Account email submission failed.'));
  const recordAdminDenial = adminDenialRecorder(db, c);
  app.decorateRequest('user', null);
  app.decorateRequest('authSession', null);
  app.decorateRequest('clientAddress', null);
  app.decorateRequest('guest', null);
  await app.register(cookie);
  await app.register(helmet, {
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'", "'wasm-unsafe-eval'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", 'data:', 'blob:'],
        fontSrc: ["'self'"],
        // Embedded glTF textures use ImageBitmapLoader.fetch(blob:). These
        // browser-local objects do not authorize any additional network host.
        connectSrc: ["'self'", 'blob:'],
        workerSrc: ["'self'", 'blob:'],
        objectSrc: ["'none'"],
        baseUri: ["'none'"],
        frameAncestors: ["'none'"],
        formAction: ["'self'"],
        upgradeInsecureRequests: c.cookieSecure ? [] : null,
      },
    },
    hsts: c.cookieSecure ? { maxAge: 31536000 } : false,
    referrerPolicy: { policy: 'no-referrer' },
  });
  if (lockedSteamOnlyAccounts)
    app.log.warn(
      'STEAM_ENABLED=false blocks sign-in for accounts that rely on Steam. Restore Steam until members add another sign-in method or use individual password recovery in Administration.',
    );
  await app.register(multipart, {
    limits: { files: 1, fields: 0, parts: 1, fileSize: c.maxUploadMb * 1024 ** 2 },
    throwFileSizeLimit: true,
  });
  function sessionChanged(reply: FastifyReply) {
    reply.header('X-Session-Changed', '1');
    return new HttpError(409, 'Session expired. Refresh the page and try again.');
  }
  function checkReadContext(r: FastifyRequest, reply: FastifyReply) {
    revalidatePrincipal(r);
    const context = r.headers['x-session-context'];
    const guest = r.headers['x-guest-context'];
    if (
      context !== undefined &&
      (typeof context !== 'string' || !equal(context, currentSession(db, r, c)?.csrf ?? ''))
    )
      throw sessionChanged(reply);
    if (
      guest !== undefined &&
      (typeof guest !== 'string' || !equal(guest, currentGuest(db, r, c)?.csrf ?? ''))
    )
      throw sessionChanged(reply);
  }
  app.addHook('onRequest', async (r, reply) => {
    reply
      .header('Cache-Control', 'no-store')
      .header(
        'Permissions-Policy',
        'camera=(), microphone=(), geolocation=(), publickey-credentials-get=(self), publickey-credentials-create=(self)',
      );
    if (r.headers.host !== c.host) throw new HttpError(400, 'Invalid host.');
    r.clientAddress = adminClientAddress(r, c)?.ip ?? null;
    const session = currentSession(db, r, c);
    r.authSession = session;
    const onboarding = accountOnboardingRequired(db, c, session);
    r.user = session?.stage === 'full' && !onboarding ? sessionUser(session) : null;
    const path = r.url.split('?')[0];
    const route = r.routeOptions.url ?? '';
    const apiRoute = route.startsWith('/api/') || path.startsWith('/api/');
    // A browser view may still hold another tab's old account context. Bind
    // its opt-in reads to the session before any private response is selected.
    const context = r.headers['x-session-context'];
    if (
      (isRead(r) || adminApi(route)) &&
      apiRoute &&
      context !== undefined &&
      (typeof context !== 'string' || !session || !equal(context, session.csrf))
    ) {
      throw sessionChanged(reply);
    }
    if (isRead(r) && adminPage(r.url)) {
      let destination: string | undefined;
      if (setupRequired(db)) destination = '/setup';
      else if (onboarding) destination = '/account?returnTo=%2Fadmin';
      else if (!r.user) destination = '/login?returnTo=%2Fadmin';
      if (destination) {
        recordAdminDenial(r);
        return reply.redirect(destination);
      }
      adminAccess(db, c, r, false);
    }
    const pending =
      session?.stage === 'challenge' || session?.stage === 'enroll' ? session.stage : null;
    if (setupRequired(db) && apiRoute && !allowedBeforeSetup(r))
      throw new HttpError(503, 'Instance setup is required.');
    if (pending && !allowedPending(r, pending) && !authShellRoute(r, path, true)) {
      if (authShellRoute(r, path, false)) {
        const entry = pending === 'enroll' ? '/account' : '/login';
        return reply.redirect(
          entry + '?' + new URLSearchParams({ returnTo: safeReturnPath(r.url) }),
          303,
        );
      }
      throw new HttpError(403, 'Complete sign-in to continue.');
    }
    if (onboarding && !allowedAccountOnboarding(r) && !authShellRoute(r, path, true)) {
      if (authShellRoute(r, path, false))
        return reply.redirect(
          '/account?' + new URLSearchParams({ returnTo: safeReturnPath(r.url) }),
          303,
        );
      throw accountOnboardingError();
    }
    if (
      !db.flag(c, 'public_access') &&
      !r.user &&
      !pending &&
      !onboarding &&
      !allowedAnonymous(r) &&
      !authShellRoute(r, path, false)
    )
      throw new HttpError(401, 'This instance is private. Sign in to continue.');
    r.guest = pending || onboarding || r.user ? null : currentGuest(db, r, c);
    if (!isRead(r) && r.method !== 'OPTIONS') {
      // A request that supplied a retired browser grant cannot silently switch
      // to capability-only authority while a successor cookie is in transit.
      if (
        r.guest &&
        !session &&
        (r.cookies[browserCookieName(c)] !== undefined ||
          r.cookies[sessionCookieName(c)] !== undefined)
      )
        throw sessionChanged(reply);
      const accountRoute =
        route.startsWith('/api/auth/') ||
        route === '/api/setup' ||
        route === '/api/account/email/verification/request';
      const csrf = accountRoute ? session?.csrf : (r.user?.csrf ?? r.guest?.csrf ?? session?.csrf);
      const hasBody =
        r.method !== 'DELETE' ||
        ['content-type', 'content-length', 'transfer-encoding'].some(
          (name) => r.headers[name] !== undefined,
        );
      requireMutationRequest(
        r,
        c,
        csrf,
        (accountRoute || route === '/api/guest/session') && hasBody,
      );
    }
    if (route === '/api/demos' && r.method === 'POST') {
      if (r.user) rateLimit(db, r, 'upload', 15, 3600, r.user.id);
      else {
        if (!r.guest || !guestUploadsEnabled(db, c))
          throw new HttpError(401, 'Sign in to continue.');
        confirmGuestDelivery(db, r.guest);
        rateLimit(db, r, 'guest-upload-ip', 6, 3600);
      }
    }
  });
  app.addHook('onRequest', async (r) => {
    if (adminApi(r.routeOptions.url)) adminAccess(db, c, r, !isRead(r));
  });
  function revalidatePrincipal(r: FastifyRequest) {
    if (r.authSession && currentSession(db, r, c)?.token_hash !== r.authSession.token_hash)
      throw new HttpError(401, 'Session expired. Refresh the page and try again.');
    if (r.guest && !r.user && currentGuest(db, r, c)?.csrf !== r.guest.csrf)
      throw new HttpError(401, 'Session expired. Refresh the page and try again.');
  }
  app.addHook('preHandler', async (r) => {
    if (adminApi(r.routeOptions.url) || adminPage(r.url)) adminAccess(db, c, r, !isRead(r));
    // Body parsing may yield after the request gate accepted a credential.
    if (r.authSession && firstPartyRequest(r, c)) touchSession(db, r.authSession, c);
    revalidatePrincipal(r);
    if (r.guest && r.routeOptions.url === '/api/auth/me' && firstPartyRequest(r, c))
      confirmGuestDelivery(db, r.guest);
  });
  app.addHook('onSend', async (r, reply, payload) => {
    const route = r.routeOptions.url ?? '';
    if (
      reply.statusCode < 400 &&
      isRead(r) &&
      (route === '/map-assets/*' ||
        /^\/api\/(?:assets|maps|map-preview|sound-assets|effect-assets)(?:\/|$)/.test(route))
    ) {
      try {
        revalidatePrincipal(r);
        if (!db.flag(c, 'public_access') && !currentUser(db, r, c))
          throw new HttpError(401, 'This instance is private. Sign in to continue.');
      } catch (error) {
        if (
          payload &&
          typeof payload === 'object' &&
          'destroy' in payload &&
          typeof payload.destroy === 'function'
        )
          payload.destroy();
        for (const name of [
          'ETag',
          'Content-Length',
          'Content-Type',
          'Content-Range',
          'Accept-Ranges',
          'Content-Encoding',
          'X-File-Size',
          'Last-Modified',
        ])
          reply.removeHeader(name);
        reply.header('Cache-Control', 'no-store');
        throw error;
      }
    }
    return payload;
  });
  app.addHook('onError', async (r) => {
    if (adminPublicationAccountedFor(r) || (!adminApi(r.routeOptions.url) && !adminPage(r.url)))
      return;
    try {
      recordAdminDenial(r);
    } catch {
      r.log.error('Administration denial could not be recorded');
    }
  });
  const frontendIndex = join(c.frontendDir, 'index.html');
  function sendAppShell(reply: FastifyReply) {
    if (!existsSync(frontendIndex)) throw new HttpError(503, 'Build the frontend first.');
    return reply.type('text/html').send(createReadStream(frontendIndex));
  }
  app.setErrorHandler((error, r, reply) => {
    let e = error as Error & { statusCode?: number; code?: string };
    const { code } = e;
    const context = r.headers['x-session-context'];
    const guestContext = r.headers['x-guest-context'];
    const adminRequest = adminApi(r.routeOptions.url);
    if (
      e instanceof HttpError &&
      (e.statusCode === 401 || e.statusCode === 403) &&
      (isRead(r) || adminRequest) &&
      (context !== undefined || guestContext !== undefined)
    ) {
      const live = currentSession(db, r, c);
      const changed =
        (context !== undefined &&
          (typeof context !== 'string' || !live || !equal(live.csrf, context))) ||
        (guestContext !== undefined &&
          (typeof guestContext !== 'string' ||
            !equal(currentGuest(db, r, c)?.csrf ?? '', guestContext))) ||
        (adminRequest && (!live || live.stage !== 'full' || !hasPermission(live.role, 'admin')));
      if (changed) e = sessionChanged(reply);
    }
    if (
      r.routeOptions.url === '/api/auth/steam/callback' &&
      r.headers.host === c.host &&
      (e instanceof HttpError || e instanceof ZodError) &&
      acceptsHtml(r)
    ) {
      // A browser may return after its account or state expired. Only an
      // already authenticated, bound callback may use its saved destination.
      return reply.redirect('/login?steam=verification-failed', 303);
    }
    if (e instanceof ZodError)
      return reply.code(400).send({ detail: 'Check the form fields and try again.' });
    if (code === 'FST_REQ_FILE_TOO_LARGE' || code === 'FST_ERR_CTP_BODY_TOO_LARGE')
      return reply.code(413).send({ detail: 'Request exceeds the configured upload limit.' });
    const status = e.statusCode && e.statusCode >= 400 && e.statusCode < 600 ? e.statusCode : 500;
    // The static application shell contains no private data. Keep the denial
    // on the requested page while privileged API responses stay independent.
    if (status === 403 && r.user && isRead(r) && adminPage(r.url) && acceptsHtml(r))
      return sendAppShell(reply.code(403));
    if (status >= 500) r.log.error({ err: { code, statusCode: status } }, 'Request failed');
    if (
      (status === 429 || (status === 503 && e instanceof HttpError && e.retryAfter)) &&
      !reply.hasHeader('retry-after')
    )
      reply.header('Retry-After', String(e instanceof HttpError ? (e.retryAfter ?? 60) : 60));
    return reply.code(status).send({
      ...(e instanceof HttpError && e.code ? { code: e.code } : {}),
      detail:
        e instanceof HttpError
          ? e.message
          : status < 500
            ? 'Invalid request. Check the fields and try again.'
            : 'The request could not be completed. Try again later.',
    });
  });
  const requests = new ProviderRequests(db, c.providerLimits);
  const providers = await providerRoutes(app, db, c, requests, providerDownload);
  await authRoutes(app, db, c, requests, providers.invalidate, mail);
  await registerFactorRoutes(app, db, c, key);
  await recoveryRoutes(app, db, c);
  accountMailRoutes(app, db, c, mail);
  await setupRoutes(app, db, c);
  await guestRoutes(app, db, c);
  prepareSteamImports(db);
  const coordinator =
    steam.steamCoordinator ??
    createSteamCoordinator(c, requests, {
      onFailure: (diagnostic) => app.log.warn(diagnostic, 'Steam Coordinator request failed'),
    });
  const imports = steamImportRoutes(app, db, c, coordinator, requests, steam.steamDownload);
  const sync = steamHistoryRoutes(app, db, c, key, requests, (userId) =>
    autoImports.cancel(userId),
  );
  const autoImports = new SteamAutoImporter(db, c, sync, imports.importAutomatic);
  let stopAgentModelRequests: (() => void) | undefined;
  app.addHook('onReady', async () => {
    autoImports.start(() => app.log.error('Steam automatic import queue could not be checked'));
    // Official agents recorded by ready demos, for the asset worker to prepare.
    const agentRequests = syncAgentModelRequests(db, c.mapJobsDir, () =>
      app.log.error('Agent model requests could not be published'),
    );
    // Official maps start preparing as soon as a demo's header names one.
    const stopMaps = steam.mapAutoPreparation
      ? startMapAutoPreparation(db, c, {
          log: (event) => app.log.info(event),
          onReady: agentRequests.sync,
        })
      : () => {};
    // Evictions the asset worker made under storage pressure enter the audit log.
    const stopEvictionAudit = startMapEvictionAudit(db, c.mapJobsDir, () =>
      app.log.error('Map evictions could not be audited'),
    );
    stopAgentModelRequests = () => {
      agentRequests.stop();
      stopMaps();
      stopEvictionAudit();
    };
  });
  app.get('/api/assets/readiness', async (_request, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    return viewerAssetReadiness(c);
  });
  await equipmentAssetRoutes(app, db.root, c.mapAssetsDir, c.mapJobsDir);
  await gameplaySoundAssetRoutes(app, db.root, c.mapAssetsDir);
  await effectAssetRoutes(app, c.mapAssetsDir);
  await equipmentModelAssetRoutes(app, db.root, c.mapAssetsDir, c.mapJobsDir);
  viewmodelAssetRoutes(app, c.mapAssetsDir, c.mapJobsDir);
  const manualMapLocation = {
    root: c.mapAssetsDir,
    parts: [],
    key: 'manual',
    apiPrefix: '/api/maps',
    modelPrefix: '/map-assets',
  };
  const maps = await mapAssetRoutes(app, db.root, manualMapLocation);
  await mapModelFileRoutes(app, db.root, { resolveLocation: async () => manualMapLocation });
  await demoMapAssetRoutes(app, db, c, maps);
  await mapManagementRoutes(app, db, c, maps);
  await mapPreviewRoutes(app, db.root, c.mapAssetsDir);
  const visible = (row: Record<string, any>, uid?: string, guestId?: string) => ({
    ...Object.fromEntries(
      [
        'id',
        'name',
        'source',
        'status',
        'size',
        'created_at',
        'public',
        'map',
        'duration',
        'rounds',
        'error',
      ].map((k) => [k, row[k]]),
    ),
    source: row.source_ref?.startsWith('steam:') ? 'steam' : row.source,
    public: Boolean(row.public),
    owned: row.owner_id === uid,
    guest_owned: row.owner_id === guestId,
    expires_at:
      db.one('SELECT expires_at FROM guest_sessions WHERE owner_id=?', row.owner_id)?.expires_at ??
      null,
  });
  app.get('/api/health', accountEntry('setup'), async () => {
    db.one('SELECT 1');
    return { status: 'ok' };
  });
  app.get('/api/config', accountEntry('status'), async (r, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    return db.transaction(() => {
      checkReadContext(r, reply);
      const administrator = hasPermission(r.user?.role, 'admin');
      const denial = administrator ? adminNetworkDenial(r, c) : null;
      const adminAccess = administrator && !denial;
      return {
        build: buildInfo,
        admin_access: adminAccess,
        ...(denial
          ? { admin_network_denial: denial.reason, admin_network_diagnostic: denial.diagnostic }
          : {}),
        ...Object.fromEntries(Object.keys(flagDefaults).map((k) => [k, db.flag(c, k as Flag)])),
        guest_uploads_enabled: guestUploadsEnabled(db, c),
        email_delivery_enabled: emailDeliveryEnabled(db, c),
        guest_retention_hours: c.guestRetentionHours,
        setup_required: setupRequired(db),
        max_upload_mb:
          !r.user && guestUploadsEnabled(db, c)
            ? Math.min(c.maxUploadMb, c.guestStorageMb)
            : c.maxUploadMb,
        retention_days: c.retentionDays,
        ...(adminAccess ? { steam_discovery: Boolean(c.steamApiKey) } : {}),
        transcription_configured: Boolean(c.transcriptionModelDir),
      };
    });
  });
  app.get('/api/demos', async (r) => {
    const q = z
      .object({
        scope: z.enum(['mine', 'shared']).default('mine'),
        offset: z.coerce.number().int().min(0).max(100000).default(0),
        q: z.string().trim().max(120).default(''),
        source: z.enum(['upload', 'faceit', 'steam']).optional(),
      })
      .parse(r.query);
    const member = requireUser(r).id;
    const shared = q.scope === 'shared';
    // Shared entries list only demos this member can still open: the same rule as
    // accessDemo, checked again per row below.
    const from = shared ? 'shared_demo_visits v JOIN demos d ON d.id=v.demo_id' : 'demos d';
    const filter = shared ? 'v.user_id=? AND d.owner_id!=? AND d.public=1' : 'd.owner_id=?';
    const args: (string | number)[] = shared ? [member, member] : [member];
    const search = q.q
      ? " AND (d.name LIKE ? ESCAPE '\\' OR coalesce(d.map,'') LIKE ? ESCAPE '\\')"
      : '';
    if (q.q) {
      const pattern = '%' + q.q.replace(/[\\%_]/g, '\\$&') + '%';
      args.push(pattern, pattern);
    }
    const source = q.source
      ? " AND CASE WHEN d.source_ref LIKE 'steam:%' THEN 'steam' ELSE d.source END=?"
      : '';
    if (q.source) args.push(q.source);
    const where = `WHERE ${filter}${search}${source}`;
    const rows = db
      .all(
        `SELECT d.* FROM ${from} ${where} ORDER BY ${shared ? 'v.opened_at DESC,' : ''}d.created_at DESC,d.id DESC LIMIT 50 OFFSET ?`,
        ...args,
        q.offset,
      )
      .filter((row) => !shared || canOpenDemo(row, { id: member }));
    const total = db.one(`SELECT count(*) AS count FROM ${from} ${where}`, ...args)!.count;
    const subject = linkedSteamId(db, member);
    const faceitSubject = db.one(
      "SELECT subject FROM identities WHERE user_id=? AND provider='faceit'",
      member,
    )?.subject;
    return {
      demos: rows.map((row) => ({
        ...visible(row, member),
        ...matchEvidence(row, subject, faceitSubject),
      })),
      total,
    };
  });
  demoUploadRoute(app, db, c, providers);
  app.get<{ Params: { id: string } }>('/api/demos/:id', (r, reply) =>
    db.transaction(() => {
      checkReadContext(r, reply);
      const demo = accessDemo(db, r.params.id, r.user, false, r.guest);
      // A member who opens someone else's shared demo finds it again under Shared with me.
      // Guests keep nothing, and a cross-site read cannot add entries.
      if (r.user && firstPartyRequest(r, c)) rememberSharedDemo(db, r.user, demo);
      return visible(demo, r.user?.id, r.guest?.id);
    }),
  );
  demoPlaybackRoutes(app, db, c, revalidatePrincipal);
  app.patch<{ Params: { id: string } }>('/api/demos/:id', (r) =>
    db.transaction(() => {
      revalidatePrincipal(r);
      const u = requireUser(r),
        d = accessDemo(db, r.params.id, u, true),
        b = z
          .object({
            name: z.string().trim().min(1).max(120).optional(),
            public: z.boolean().optional(),
          })
          .strict()
          .parse(r.body);
      db.run(
        'UPDATE demos SET name=?,public=? WHERE id=?',
        b.name ?? d.name,
        b.public === undefined ? d.public : Number(b.public),
        d.id,
      );
      if (b.public === false) forgetSharedDemo(db, d.id);
      db.audit(u.id, b.public === undefined ? 'demo.renamed' : 'demo.visibility_changed');
      return { ok: true };
    }),
  );
  app.delete<{ Params: { id: string } }>('/api/shared-demos/:id', (r) =>
    db.transaction(() => {
      revalidatePrincipal(r);
      // Removes the entry from this member's list only; the demo itself is untouched.
      db.run(
        'DELETE FROM shared_demo_visits WHERE user_id=? AND demo_id=?',
        requireUser(r).id,
        r.params.id,
      );
      return { ok: true };
    }),
  );
  app.delete<{ Params: { id: string } }>('/api/demos/:id', async (r) => {
    db.transaction(() => {
      revalidatePrincipal(r);
      const owner = r.user || r.guest || requireUser(r);
      const d = accessDemo(db, r.params.id, r.user, true, r.guest);
      if (['uploading', 'processing'].includes(d.status))
        throw new HttpError(409, 'Wait for processing to finish before deleting.');
      enqueueUserDemoDeletion(db, c, owner.id, d.id);
      db.run('DELETE FROM demos WHERE id=?', d.id);
      db.audit(r.user?.id ?? null, 'demo.deleted');
    });
    cleanupDeletedDemos(db, r.params.id);
    return { ok: true };
  });
  bookmarkRoutes(app, db, revalidatePrincipal);
  adminRoutes(app, db, c, mail);
  if (existsSync(join(c.frontendDir, 'assets')))
    await app.register(staticFiles, {
      root: join(c.frontendDir, 'assets'),
      prefix: '/assets/',
      preCompressed: true,
      setHeaders(reply, path) {
        // Only Vite's fingerprinted application files are immutable across deployments.
        if (/-[A-Za-z0-9_-]{8}\.(?:js|css|woff2?|svg)(?:\.(?:br|gz))?$/.test(path))
          reply.header('Cache-Control', 'private, max-age=31536000, immutable');
      },
      decorateReply: false,
      dotfiles: 'deny',
      cacheControl: false,
    });
  app.route({
    method: ['GET', 'HEAD'],
    url: '/licenses/provider-brands.txt',
    handler: async (_request, reply) => {
      const notice = join(c.frontendDir, 'licenses/provider-brands.txt');
      if (!existsSync(notice)) throw new HttpError(404, 'Not found.');
      return reply.type('text/plain; charset=utf-8').send(createReadStream(notice));
    },
  });
  app.setNotFoundHandler(async (r, reply) => {
    if (
      r.url.startsWith('/api/') ||
      r.url.startsWith('/assets/') ||
      r.url.startsWith('/map-assets/')
    )
      throw new HttpError(404, 'Not found.');
    return sendAppShell(reply);
  });
  app.addHook('onClose', async () => {
    stopAgentModelRequests?.();
    await autoImports.close();
    await coordinator.close();
    await mail.close();
    db.close();
  });
  return app;
}
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const c = loadConfig();
  const db = openStoreForStartup(c.dataDir);
  openEncryptionKeyForStartup(c, db);
  const app = await createApp(c, db, undefined, { mapAutoPreparation: true });
  await app.listen({ port: c.port, host: '0.0.0.0' });
  const shutdown = async () => {
    await app.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
