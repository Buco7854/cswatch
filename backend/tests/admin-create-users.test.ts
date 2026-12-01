import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import type { InjectOptions } from 'fastify';
import { loadConfig } from '../src/config.js';
import { now, Store } from '../src/db.js';
import { accountSetupLifetime, passwordResetLifetime } from '../src/recovery.js';
import { canGrantRole } from '../src/roles.js';
import { COOKIE, digest, token, verifyPassword } from '../src/security.js';
import { createApp } from '../src/server.js';
import { browserBootstrap } from './fixtures/browser-bootstrap.js';

process.env.LOG_LEVEL = 'silent';
const host = 'localhost:8000';
const origin = 'http://' + host;
const chosenPassword = 'Chosen-setup-fixture-password-2026';

async function fixture(t: TestContext, env: NodeJS.ProcessEnv = {}) {
  const root = mkdtempSync(join(tmpdir(), 'cswatch-admin-create-'));
  const config = loadConfig({
    APP_URL: origin,
    COOKIE_SECURE: 'false',
    DATA_DIR: root,
    REGISTRATIONS_ENABLED: 'false',
    MFA_REQUIRED_ROLES: 'none',
    ...env,
  });
  const db = new Store(root);
  function user(username: string, role: 'admin' | 'member' = 'member') {
    const id = token().slice(0, 32);
    db.run(
      `INSERT INTO users(id,username,password_hash,role,created_at) VALUES(?,?,'fixture-password-marker',?,?)`,
      id,
      username,
      role,
      now(),
    );
    return id;
  }
  function session(userId: string, stage: 'challenge' | 'enroll' | 'full' = 'full', stale = false) {
    const raw = token();
    const csrf = token();
    db.run(
      `INSERT INTO sessions(id,token_hash,user_id,csrf,stage,generation,created_at,last_used_at,
        expires_at,proof_at,proof_kind,address,device)
       VALUES(?,?,?,?,?,(SELECT auth_generation FROM users WHERE id=?),?,?,?,?,'passkey',NULL,'Fixture browser')`,
      token().slice(0, 32),
      digest(raw),
      userId,
      csrf,
      stage,
      userId,
      now(),
      now(),
      now() + 600,
      now() - (stale ? 360 : 0),
    );
    return { cookie: COOKIE + '=' + raw, 'x-csrf-token': csrf };
  }
  const owner = user('operator', 'admin');
  const app = await createApp(config, db);
  // The acting administrator satisfies any second-factor policy under test.
  db.run(
    `INSERT INTO auth_passkeys(id,user_id,name,public_key,counter,device_type,backed_up,created_at)
     VALUES(?,?,'Fixture',?,0,'singleDevice',0,?)`,
    token(),
    owner,
    Buffer.from([1]),
    now(),
  );
  const admin = session(owner);
  t.after(async () => {
    await app.close();
    rmSync(root, { recursive: true, force: true });
  });
  const inject = (options: InjectOptions = {}) =>
    app.inject({ ...options, headers: { host, origin, ...options.headers } });
  const create = (payload: Record<string, unknown>, headers: object = admin) =>
    inject({ method: 'POST', url: '/api/admin/users', payload, headers });
  const action = (id: string, payload: Record<string, unknown>, headers: object = admin) =>
    inject({ method: 'POST', url: `/api/admin/users/${id}/actions`, payload, headers });
  const detail = async (id: string) =>
    (await inject({ url: '/api/admin/users/' + id, headers: admin })).json();
  const browser = () => browserBootstrap(app, config);
  const claim = async (headers: Awaited<ReturnType<typeof browser>>, code: string) =>
    app.inject({ method: 'POST', url: '/api/auth/recover/claim', headers, payload: { code } });
  const complete = async (headers: Awaited<ReturnType<typeof browser>>, claim_id: string) =>
    app.inject({
      method: 'POST',
      url: '/api/auth/recover/complete',
      headers,
      payload: { claim_id, password: chosenPassword },
    });
  const login = async (username: string, password = chosenPassword) =>
    app.inject({
      method: 'POST',
      url: '/api/auth/login',
      headers: await browser(),
      payload: { username, password },
    });
  const audit = (action: string, target?: string) =>
    db
      .all(
        `SELECT actor,action,target,outcome,scope FROM audit
         WHERE action=? AND outcome='success' AND (? IS NULL OR target=?) ORDER BY id`,
        action,
        target ?? null,
        target ?? null,
      )
      .map((row) => ({ ...row }));
  return {
    app,
    db,
    config,
    owner,
    admin,
    user,
    session,
    inject,
    create,
    action,
    detail,
    browser,
    claim,
    complete,
    login,
    audit,
  };
}

test('only an administrator with fresh proof can create accounts, whatever the registration policy', async (t) => {
  const f = await fixture(t);
  assert.equal(f.db.flag(f.config, 'registrations_enabled'), false);
  const member = f.session(f.user('ordinary_member'));
  const enrolling = f.session(f.owner, 'enroll');
  const stale = f.session(f.owner, 'full', true);
  const payload = { username: 'invited_one', role: 'member', delivery: 'link' };
  const users = () => f.db.one('SELECT count(*) AS n FROM users')!.n;
  const before = users();
  for (const headers of [member, enrolling]) {
    const denied = await f.create(payload, headers);
    assert.equal(denied.statusCode, 403, denied.body);
  }
  assert.equal((await f.create(payload, {})).statusCode, 403);
  const unproven = await f.create(payload, stale);
  assert.equal(unproven.statusCode, 403);
  assert.match(unproven.body, /Confirm your identity/);
  const crossOrigin = await f.create(payload, { ...f.admin, origin: 'https://other.invalid' });
  assert.equal(crossOrigin.statusCode, 403);
  const noCsrf = await f.create(payload, { cookie: f.admin.cookie });
  assert.equal(noCsrf.statusCode, 403);
  const outside = await f.inject({
    method: 'POST',
    url: '/api/admin/users',
    payload,
    headers: f.admin,
    remoteAddress: '203.0.113.5',
  });
  assert.equal(outside.statusCode, 201, 'no administrative network is configured');
  assert.equal(users(), before + 1);

  const restricted = await fixture(t, { ADMIN_ALLOWED_IPS: '198.51.100.0/24' });
  const denied = await restricted.inject({
    method: 'POST',
    url: '/api/admin/users',
    payload,
    headers: restricted.admin,
    remoteAddress: '203.0.113.5',
  });
  assert.equal(denied.statusCode, 403);
  assert.equal(denied.json().code, 'admin_network_denied');
  assert.equal(restricted.db.one("SELECT 1 FROM users WHERE username='invited_one'"), undefined);
});

test('creation validates the username, role, address and delivery before writing', async (t) => {
  const f = await fixture(t);
  f.db.run("UPDATE users SET email='taken@example.test' WHERE id=?", f.owner);
  const users = () => f.db.one('SELECT count(*) AS n FROM users')!.n;
  const before = users();
  for (const payload of [
    { username: 'ab', role: 'member', delivery: 'link' },
    { username: 'has space', role: 'member', delivery: 'link' },
    { username: 'valid_name', role: 'owner', delivery: 'link' },
    { username: 'valid_name', role: 'member', delivery: 'email' },
    { username: 'valid_name', role: 'member', delivery: 'link', email: 'not-an-address' },
    { username: 'valid_name', role: 'member', delivery: 'link', password: 'Chosen-by-admin-123' },
  ])
    assert.equal((await f.create(payload)).statusCode, 400, JSON.stringify(payload));
  const duplicate = await f.create({ username: 'OPERATOR', role: 'member', delivery: 'link' });
  assert.equal(duplicate.statusCode, 409);
  assert.equal(duplicate.json().code, 'username_unavailable');
  const address = await f.create({
    username: 'second_name',
    role: 'member',
    delivery: 'link',
    email: 'TAKEN@example.test',
  });
  assert.equal(address.statusCode, 409);
  assert.equal(address.json().code, 'email_unavailable');
  const mail = await f.create({
    username: 'third_name',
    role: 'member',
    delivery: 'email',
    email: 'new@example.test',
  });
  assert.equal(mail.statusCode, 409);
  assert.equal(mail.json().code, 'email_delivery_unavailable');
  assert.equal(users(), before);
  assert.equal(f.audit('admin.user.create').length, 0);
});

test('roles can be granted only within the granting role', async (t) => {
  assert.equal(canGrantRole('admin', 'admin'), true);
  assert.equal(canGrantRole('admin', 'member'), true);
  assert.equal(canGrantRole('member', 'member'), false);
  assert.equal(canGrantRole(null, 'member'), false);
  assert.equal(canGrantRole('admin', 'owner' as never), false);
  const f = await fixture(t);
  for (const role of ['member', 'admin']) {
    const created = await f.create({ username: 'granted_' + role, role, delivery: 'link' });
    assert.equal(created.statusCode, 201, created.body);
    assert.equal(f.db.one('SELECT role FROM users WHERE id=?', created.json().id)!.role, role);
  }
});

test('a created account has no credential and activates once through its setup link', async (t) => {
  const f = await fixture(t);
  const created = await f.create({
    username: 'New_Reviewer',
    role: 'member',
    delivery: 'link',
    email: 'Reviewer@Example.test',
  });
  assert.equal(created.statusCode, 201, created.body);
  const {
    id,
    username,
    setup_code: code,
    setup_expires_in_ms: remaining,
    ...rest
  } = created.json();
  assert.deepEqual(rest, { ok: true });
  assert.equal(username, 'New_Reviewer');
  assert.match(code, /^[a-f0-9]{64}$/);
  assert.ok(
    remaining > (accountSetupLifetime - 60) * 1000 && remaining <= accountSetupLifetime * 1000,
  );
  const row = f.db.one('SELECT * FROM users WHERE id=?', id)!;
  assert.equal(row.password_hash, null);
  assert.equal(row.setup_pending, 1);
  assert.equal(row.email, 'reviewer@example.test');
  assert.equal(row.email_verified_at, null);
  assert.equal(row.email_verification_required, 0);
  // Only the verifier is stored; the raw code exists in the response alone.
  const stored = f.db.one('SELECT * FROM password_resets WHERE user_id=?', id)!;
  assert.equal(stored.verifier, digest(code));
  assert.equal(stored.purpose, 'setup');
  assert.equal(stored.email_revision, null);
  assert.ok(!JSON.stringify(f.db.all('SELECT * FROM audit')).includes(code));
  assert.deepEqual(f.audit('admin.user.create'), [
    {
      actor: f.owner,
      action: 'admin.user.create',
      target: id,
      outcome: 'success',
      scope: 'operator',
    },
  ]);

  const pending = await f.inject({ url: '/api/admin/users?status=pending', headers: f.admin });
  assert.deepEqual(
    pending
      .json()
      .users.map((user: { id: string; setup_pending: number }) => [user.id, user.setup_pending]),
    [[id, 1]],
  );
  assert.equal(pending.json().total, 1);
  const listed = await f.detail(id);
  assert.equal(listed.user.setup_pending, 1);
  assert.equal(listed.setup.link.opened, false);
  assert.equal(listed.setup.link.emailed, false);
  assert.equal((await f.detail(f.owner)).setup, null);

  assert.equal((await f.login('New_Reviewer', 'anything-at-all-123')).statusCode, 401);
  const browser = await f.browser();
  const claimed = await f.claim(browser, code);
  assert.equal(claimed.statusCode, 200, claimed.body);
  assert.equal(claimed.json().purpose, 'setup');
  assert.ok(claimed.json().recovery_expires_in_ms <= passwordResetLifetime * 1000);
  assert.ok(
    f.db.one('SELECT expires_at FROM password_resets WHERE user_id=?', id)!.expires_at <=
      now() + passwordResetLifetime,
  );
  assert.equal((await f.detail(id)).setup.link.opened, true);
  const status = await f.app.inject({
    url: '/api/auth/recover/status',
    headers: { ...browser, 'x-recovery-claim': claimed.json().claim_id },
  });
  assert.equal(status.json().purpose, 'setup');
  // Another browser cannot take over an opened link.
  assert.equal((await f.claim(await f.browser(), code)).statusCode, 400);
  const completed = await f.complete(browser, claimed.json().claim_id);
  assert.equal(completed.statusCode, 200, completed.body);
  assert.deepEqual(completed.json(), { ok: true, username: 'New_Reviewer', purpose: 'setup' });
  const active = f.db.one('SELECT * FROM users WHERE id=?', id)!;
  assert.equal(active.setup_pending, 0);
  assert.equal(active.email_verified_at, null, 'a shown link does not prove the mailbox');
  assert.ok(await verifyPassword(active.password_hash, chosenPassword));
  assert.equal(f.audit('account.setup_completed', id).length, 1);
  assert.equal(f.audit('account.password_recovered', id).length, 0);
  const receipt = await f.app.inject({
    url: '/api/auth/recover/status',
    headers: { ...browser, 'x-recovery-claim': claimed.json().claim_id },
  });
  assert.equal(receipt.json().username, 'New_Reviewer');
  assert.equal(receipt.json().purpose, 'setup');
  assert.equal((await f.claim(await f.browser(), code)).statusCode, 400, 'single use');
  assert.equal((await f.complete(browser, claimed.json().claim_id)).statusCode, 400);
  const signedIn = await f.login('new_reviewer');
  assert.equal(signedIn.statusCode, 200, signedIn.body);
  assert.equal(signedIn.json().session.stage, 'full');
  assert.equal((await f.detail(id)).setup, null);
  const already = await f.action(id, { action: 'issue-setup-link' });
  assert.equal(already.statusCode, 409);
  assert.equal(already.json().code, 'account_setup_complete');
});

test('a new administrator must enrol a second factor at first sign-in', async (t) => {
  const f = await fixture(t, { MFA_REQUIRED_ROLES: 'admin' });
  const created = await f.create({ username: 'second_operator', role: 'admin', delivery: 'link' });
  assert.equal(created.statusCode, 201, created.body);
  // A pending administrator cannot sign in, so it never counts as a usable operator.
  const demotion = await f.action(f.owner, { action: 'change-role', role: 'member' });
  assert.equal(demotion.statusCode, 409);
  assert.match(demotion.body, /Keep at least one administrator who can sign in/);
  const browser = await f.browser();
  const claimed = await f.claim(browser, created.json().setup_code);
  assert.equal((await f.complete(browser, claimed.json().claim_id)).statusCode, 200);
  const signedIn = await f.login('second_operator');
  assert.equal(signedIn.statusCode, 200, signedIn.body);
  assert.equal(signedIn.json().session.stage, 'enroll');
});

test('setup links can be revoked, replaced, expire and follow the account generation', async (t) => {
  const f = await fixture(t);
  const created = await f.create({ username: 'pending_member', role: 'member', delivery: 'link' });
  const { id, setup_code: first } = created.json();

  const revoked = await f.action(id, { action: 'revoke-setup-link' });
  assert.deepEqual(revoked.json(), { ok: true });
  assert.equal((await f.detail(id)).setup.link, null);
  assert.equal((await f.claim(await f.browser(), first)).statusCode, 400);
  assert.equal(f.audit('admin.user.revoke-setup-link', id).length, 1);

  const reissued = await f.action(id, { action: 'issue-setup-link' });
  assert.equal(reissued.statusCode, 200, reissued.body);
  const second = reissued.json().setup_code;
  assert.match(second, /^[a-f0-9]{64}$/);
  assert.ok(reissued.json().setup_expires_in_ms > 0);
  assert.equal(reissued.json().recovery_code, undefined);
  const replacement = await f.action(id, { action: 'issue-setup-link' });
  const third = replacement.json().setup_code;
  assert.equal((await f.claim(await f.browser(), second)).statusCode, 400, 'replaced');
  assert.equal(f.audit('admin.user.issue-setup-link', id).length, 2);

  // An opened claim fails once the administrator replaces the link.
  const opener = await f.browser();
  const opened = await f.claim(opener, third);
  assert.equal(opened.statusCode, 200);
  const fourth = (await f.action(id, { action: 'issue-setup-link' })).json().setup_code;
  assert.equal((await f.complete(opener, opened.json().claim_id)).statusCode, 400);

  f.db.run('UPDATE password_resets SET expires_at=? WHERE user_id=?', now() - 1, id);
  assert.equal((await f.claim(await f.browser(), fourth)).statusCode, 400, 'expired');

  // A role or address change ends the account generation the link was bound to.
  const fifth = (await f.action(id, { action: 'issue-setup-link' })).json().setup_code;
  const promoted = await f.action(id, { action: 'change-role', role: 'admin' });
  assert.equal(promoted.statusCode, 200, promoted.body);
  assert.equal(promoted.json().recovery_code, undefined);
  assert.equal((await f.claim(await f.browser(), fifth)).statusCode, 400);
  const sixth = (await f.action(id, { action: 'issue-setup-link' })).json().setup_code;
  const moved = await f.action(id, {
    action: 'change-email',
    email: 'moved@example.test',
    expected_email: null,
  });
  assert.equal(moved.statusCode, 200, moved.body);
  assert.equal((await f.claim(await f.browser(), sixth)).statusCode, 400);
  assert.equal(f.db.one('SELECT setup_pending FROM users WHERE id=?', id)!.setup_pending, 1);
  assert.equal(f.db.one('SELECT password_hash FROM users WHERE id=?', id)!.password_hash, null);
});

test('pending accounts accept only setup, role, address and deletion actions', async (t) => {
  const f = await fixture(t);
  const { id } = (
    await f.create({ username: 'unopened', role: 'member', delivery: 'link' })
  ).json();
  for (const action of [
    'sign-out',
    'reset-password',
    'reset-totp',
    'reset-passkeys',
    'reset-recovery',
    'unlink-steam',
    'unlink-faceit',
  ]) {
    const refused = await f.action(id, { action });
    assert.equal(refused.statusCode, 409, action);
    assert.equal(refused.json().code, 'account_setup_pending');
  }
  const emailed = await f.action(id, { action: 'email-setup-link' });
  assert.equal(emailed.statusCode, 409);
  assert.equal(emailed.json().code, 'email_delivery_unavailable');
  const member = f.session(f.user('plain_member'));
  assert.equal((await f.action(id, { action: 'delete' }, member)).statusCode, 403);
  const removed = await f.action(id, { action: 'delete' });
  assert.equal(removed.statusCode, 200, removed.body);
  assert.equal(f.db.one('SELECT 1 FROM users WHERE id=?', id), undefined);
  assert.equal(f.db.one('SELECT 1 FROM password_resets WHERE user_id=?', id), undefined);
  assert.equal(f.audit('admin.user.delete', id).length, 1);
});
