import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  adminAccess,
  adminAccountReadRecorder,
  auditAdmin,
  setAdminAuditAction,
  setAdminAuditTarget,
} from './admin-access.js';
import { emailDeliveryEnabled, type Config } from './config.js';
import type { AccountMail, SetupDelivery } from './account-mail.js';
import { changeName, nameChange, auditUsernameValues } from './account-names.js';
import { accountEmail, accountName } from './credentials.js';
import { auditOutcomes, now, type Store } from './db.js';
import { enqueueUserDemoDeletion } from './demo-deletion.js';
import { changeAccountEmail, requireAvailableEmail } from './email-identity.js';
import { issuedResetLifetimeMs, issuePasswordReset } from './recovery.js';
import { canGrantRole, roles, type Role } from './roles.js';
import {
  activeUserSessions,
  canSignIn,
  chargeBudgets,
  unlinkSteamIdentity,
  signableAdminExists,
  hasSecondFactor,
  HttpError,
  rateLimit,
  revokeUserSessions,
  rotateSession,
  sendSession,
  token,
} from './security.js';

const pageSize = 25;
const offset = z.coerce.number().int().min(0).max(100000).default(0);
const accountId = z.string().regex(/^[a-f0-9]{32}$/);
const role = z.enum(roles);
const accountProjection = 'id, username, display_name, role, created_at, setup_pending';
const accountScope = 'NOT EXISTS (SELECT 1 FROM guest_sessions g WHERE g.owner_id=u.id)';
const actions = [
  'change-role',
  'change-email',
  'verify-email',
  'unverify-email',
  'sign-out',
  'reset-password',
  'reset-totp',
  'reset-passkeys',
  'reset-recovery',
  'unlink-steam',
  'unlink-faceit',
  'delete',
  'issue-setup-link',
  'email-setup-link',
  'revoke-setup-link',
] as const;
type Action = (typeof actions)[number];
const setupActions: readonly Action[] = [
  'issue-setup-link',
  'email-setup-link',
  'revoke-setup-link',
];
// A pending account has no credential to reset and no session or identity to end.
const pendingActions: readonly Action[] = [
  'change-role',
  'change-email',
  'verify-email',
  'unverify-email',
  'delete',
  ...setupActions,
];
const creation = z
  .strictObject({
    username: accountName,
    role,
    email: accountEmail.optional(),
    delivery: z.enum(['link', 'email']),
  })
  .refine((body) => body.delivery === 'link' || body.email !== undefined);
const actionBody = z
  .object({
    action: z.enum(actions),
    role: role.optional(),
    email: accountEmail.optional(),
    expected_email: accountEmail.nullable().optional(),
  })
  .strict()
  .refine((body) => (body.action === 'change-role') === (body.role !== undefined))
  .refine((body) => (body.action === 'change-email') === (body.email !== undefined))
  .refine(
    (body) =>
      ['change-email', 'verify-email', 'unverify-email'].includes(body.action) ===
      (body.expected_email !== undefined),
  );

function account(db: Store, id: string) {
  const user = db.one(
    `SELECT ${accountProjection},last_active,email,email_verified_at FROM users u WHERE id=? AND ${accountScope}`,
    id,
  );
  if (!user) throw new HttpError(404, 'This account no longer exists.');
  return user;
}

function requireGrant(actor: Role, granted: Role) {
  if (!canGrantRole(actor, granted))
    throw new HttpError(403, 'Your role cannot grant this role.', undefined, 'role_not_grantable');
}

/** Shares the account mail budgets so setup links cannot flood a relay or a mailbox. */
function chargeSetupMail(db: Store, c: Config, email: string | null) {
  if (!emailDeliveryEnabled(db, c))
    throw new HttpError(
      409,
      'Email delivery is unavailable.',
      undefined,
      'email_delivery_unavailable',
    );
  if (!email)
    throw new HttpError(409, 'This account has no email address.', undefined, 'email_missing');
  chargeBudgets(db, { ip: 'unknown' }, [
    ['account-mail-delivery', 60, 3600, 'instance'],
    ['account-mail-recipient', 5, 3600, email],
  ]);
}

function setupState(db: Store, id: string) {
  const link = db.one(
    `SELECT p.expires_at,p.claimed_by IS NOT NULL AS opened,p.email_revision IS NOT NULL AS emailed
     FROM password_resets p JOIN users u ON u.id=p.user_id
     WHERE p.user_id=? AND p.purpose='setup' AND p.generation=u.auth_generation AND p.expires_at>?
     AND (p.email_revision IS NULL OR p.email_revision=u.email_revision)`,
    id,
    now(),
  );
  return {
    link: link
      ? {
          expires_at: link.expires_at,
          opened: Boolean(link.opened),
          emailed: Boolean(link.emailed),
        }
      : null,
  };
}

/** Check the effective result under the same write lock as a credential, role or policy change. */
export function requireSignableAdmin(db: Store, config: Config) {
  if (!signableAdminExists(db, config))
    throw new HttpError(409, 'Keep at least one administrator who can sign in.');
}

function applyAccountAction(
  db: Store,
  c: Config,
  actor: Role,
  id: string,
  body: z.infer<typeof actionBody>,
) {
  const prior = account(db, id);
  const pending = Boolean(prior.setup_pending);
  if (pending && !pendingActions.includes(body.action))
    throw new HttpError(
      409,
      'This account has not been set up yet.',
      undefined,
      'account_setup_pending',
    );
  if (!pending && setupActions.includes(body.action))
    throw new HttpError(
      409,
      'This account is already set up.',
      undefined,
      'account_setup_complete',
    );
  if (body.action === 'change-role') {
    requireGrant(actor, prior.role);
    requireGrant(actor, body.role!);
  }
  if (body.action === 'change-role' && body.role === prior.role) return { ok: true };
  if (body.action === 'revoke-setup-link') {
    db.run("DELETE FROM password_resets WHERE user_id=? AND purpose='setup'", id);
    return { ok: true };
  }
  if (body.action === 'issue-setup-link' || body.action === 'email-setup-link') {
    const emailed = body.action === 'email-setup-link';
    if (emailed) chargeSetupMail(db, c, prior.email);
    const code = issuePasswordReset(db, id, { purpose: 'setup', emailed });
    return { ok: true, setup: { code, emailed, expiresInMs: issuedResetLifetimeMs(db, id) } };
  }
  if (
    body.action === 'change-email' ||
    body.action === 'verify-email' ||
    body.action === 'unverify-email'
  ) {
    if (prior.email !== body.expected_email)
      throw new HttpError(
        409,
        'The account email changed. Review the current address before trying again.',
        undefined,
        'email_changed',
      );
    if (body.action !== 'change-email') {
      requireGrant(actor, prior.role);
      if (!prior.email)
        throw new HttpError(409, 'This account has no email address.', undefined, 'email_missing');
      const verified = body.action === 'verify-email';
      if (verified === (prior.email_verified_at !== null)) return { ok: true };
      db.run('DELETE FROM email_verifications WHERE user_id=?', id);
      if (verified) {
        // Limited signup sessions cannot inherit full access from an operator's proof.
        if (db.one('SELECT 1 FROM users WHERE id=? AND email_verification_required=1', id))
          revokeUserSessions(db, id);
        db.run(
          'UPDATE users SET email_verified_at=?,email_verification_required=0 WHERE id=?',
          now(),
          id,
        );
      } else {
        db.run(
          'UPDATE users SET email_verified_at=NULL,email_revision=email_revision+1 WHERE id=?',
          id,
        );
        db.run('DELETE FROM email_recovery_codes WHERE user_id=?', id);
        db.run('DELETE FROM password_resets WHERE user_id=? AND email_revision IS NOT NULL', id);
      }
      return { ok: true };
    }
    const emailChanged = changeAccountEmail(db, id, body.email!);
    if (emailChanged) revokeUserSessions(db, id);
    return { ok: true, email_changed: emailChanged };
  }

  let recoveryCode: string | undefined;
  switch (body.action) {
    case 'change-role':
      db.run('UPDATE users SET role=? WHERE id=?', body.role, id);
      break;
    case 'reset-password':
      db.run('UPDATE users SET password_hash=NULL WHERE id=?', id);
      break;
    case 'reset-totp':
      db.run('DELETE FROM auth_totp WHERE user_id=?', id);
      break;
    case 'reset-passkeys':
      db.run('DELETE FROM auth_passkeys WHERE user_id=?', id);
      break;
    case 'reset-recovery':
      db.run('DELETE FROM auth_recovery_codes WHERE user_id=?', id);
      break;
    case 'unlink-steam':
      unlinkSteamIdentity(db, id);
      break;
    case 'unlink-faceit':
      db.run("DELETE FROM identities WHERE provider='faceit' AND user_id=?", id);
      break;
    case 'delete':
      enqueueUserDemoDeletion(db, c, id);
      db.run('DELETE FROM users WHERE id=?', id);
      break;
  }
  if (prior.role === 'admin' || body.role === 'admin') requireSignableAdmin(db, c);
  if (body.action !== 'delete') {
    // Sign-out keeps a valid operator recovery exchange for a stranded account.
    const signingOut = body.action === 'sign-out';
    if (signingOut)
      db.run(
        `UPDATE password_resets SET generation=generation+1 WHERE user_id=? AND email_revision IS NULL
         AND generation=(SELECT auth_generation FROM users WHERE id=?) AND expires_at>?`,
        id,
        id,
        now(),
      );
    revokeUserSessions(db, id);
    if (
      (body.action === 'reset-totp' || body.action === 'reset-passkeys') &&
      !hasSecondFactor(db, id)
    )
      db.run('DELETE FROM auth_recovery_codes WHERE user_id=?', id);
    // A pending account keeps waiting for a setup link; a role or address change retires the old one.
    if (!pending && (body.action === 'reset-password' || (!signingOut && !canSignIn(db, c, id))))
      recoveryCode = issuePasswordReset(db, id);
  }
  return {
    ok: true,
    recovery_code: recoveryCode,
    recovery_expires_in_ms: recoveryCode ? issuedResetLifetimeMs(db, id) : undefined,
  };
}

/** The response carries a setup code only when it is shown; an emailed code stays in the message. */
async function deliverSetup(
  mail: AccountMail | undefined,
  id: string,
  setup: { code: string; emailed: boolean; expiresInMs: number },
  locale: string | undefined,
): Promise<{ setup_code?: string; setup_expires_in_ms?: number; setup_email?: SetupDelivery }> {
  if (!setup.emailed) return { setup_code: setup.code, setup_expires_in_ms: setup.expiresInMs };
  const delivery = mail
    ? await mail.sendAccountSetup({ userId: id, code: setup.code, locale })
    : 'failed';
  return { setup_email: delivery };
}

export function adminUserRoutes(app: FastifyInstance, db: Store, c: Config, mail?: AccountMail) {
  const recordAccountRead = adminAccountReadRecorder(db, c);

  app.post('/api/admin/users', async (r, reply) => {
    const body = creation.parse(r.body);
    const actor = adminAccess(db, c, r, true);
    rateLimit(db, r, 'admin-user-create', 30, 3600, actor.user_id);
    const created = db.transaction(() => {
      const session = adminAccess(db, c, r, true);
      requireGrant(session.role, body.role);
      if (db.one('SELECT 1 FROM users WHERE username=?', body.username))
        throw new HttpError(
          409,
          'That username is unavailable.',
          undefined,
          'username_unavailable',
        );
      if (body.email) requireAvailableEmail(db, body.email);
      const emailed = body.delivery === 'email';
      if (emailed) chargeSetupMail(db, c, body.email!);
      const id = token().slice(0, 32);
      // No credential exists until the owner opens the setup link and chooses a password.
      db.run(
        `INSERT INTO users(id,username,role,created_at,email,setup_pending) VALUES(?,?,?,?,?,1)`,
        id,
        body.username,
        body.role,
        now(),
        body.email ?? null,
      );
      const code = issuePasswordReset(db, id, { purpose: 'setup', emailed });
      setAdminAuditTarget(r, id);
      auditAdmin(db, c, r, 'success');
      return { id, setup: { code, emailed, expiresInMs: issuedResetLifetimeMs(db, id) } };
    });
    const delivery = await deliverSetup(
      mail,
      created.id,
      created.setup,
      r.headers['accept-language'],
    );
    reply.code(201);
    return { ok: true, id: created.id, username: body.username, ...delivery };
  });

  app.get('/api/admin/users', (r) => {
    return db.transaction(() => {
      adminAccess(db, c, r, false);
      const query = z
        .object({
          q: z.string().trim().max(120).default(''),
          role: role.optional(),
          status: z.enum(['pending']).optional(),
          offset,
        })
        .strict()
        .parse(r.query);
      const clauses = [accountScope];
      if (query.status === 'pending') clauses.push('setup_pending=1');
      const args: string[] = [];
      if (query.role) {
        clauses.push('role=?');
        args.push(query.role);
      }
      if (query.q) {
        const term = '%' + query.q.replace(/[\\%_]/g, '\\$&') + '%';
        clauses.push("(username LIKE ? ESCAPE '\\' OR display_name LIKE ? ESCAPE '\\')");
        args.push(term, term);
      }
      const where = clauses.join(' AND ');
      return {
        users: db.all(
          `SELECT ${accountProjection} FROM users u WHERE ${where}
           ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`,
          ...args,
          pageSize,
          query.offset,
        ),
        total: db.one(`SELECT count(*) AS total FROM users u WHERE ${where}`, ...args)!.total,
      };
    });
  });

  app.get<{ Params: { id: string } }>('/api/admin/users/:id', (r) => {
    const { details, commitAuditSample } = db.transaction(() => {
      adminAccess(db, c, r, false);
      const id = accountId.parse(r.params.id);
      const user = account(db, id);
      const details = {
        user,
        identities: db.all(
          'SELECT provider,subject FROM identities WHERE user_id=? ORDER BY provider',
          id,
        ),
        factors: {
          passkeys: db.one('SELECT count(*) AS count FROM auth_passkeys WHERE user_id=?', id)!
            .count,
          totp: Boolean(db.one('SELECT 1 FROM auth_totp WHERE user_id=?', id)),
          recovery_codes: db.one(
            'SELECT count(*) AS count FROM auth_recovery_codes WHERE user_id=?',
            id,
          )!.count,
        },
        setup: user.setup_pending ? setupState(db, id) : null,
        sessions: activeUserSessions(db, id).map(({ id, device, address, last_used_at }) => ({
          id,
          device,
          address,
          last_used_at,
        })),
        storage: db.one(
          'SELECT count(*) AS demos,coalesce(sum(size),0) AS bytes FROM demos WHERE owner_id=?',
          id,
        ),
      };
      return { details, commitAuditSample: recordAccountRead(r, id) };
    });
    commitAuditSample?.();
    return details;
  });

  app.post<{ Params: { id: string } }>('/api/admin/users/:id/actions', async (r, reply) => {
    const id = accountId.parse(r.params.id);
    const body = z.union([actionBody, nameChange]).parse(r.body);
    setAdminAuditAction(r, 'admin.user.' + body.action);
    const actor = adminAccess(db, c, r, true);
    rateLimit(db, r, 'admin-user-action', 60, 60, actor.user_id);
    const { result, anonymous } = db.transaction(() => {
      const session = adminAccess(db, c, r, true);
      let result: ReturnType<typeof applyAccountAction>;
      if (body.action === 'change-username' || body.action === 'change-display-name') {
        const target = account(db, id);
        requireGrant(session.role, target.role);
        if (changeName(db, id, body)) {
          const event = auditAdmin(db, c, r, 'success');
          if (body.action === 'change-username') {
            auditUsernameValues(db, event, body);
            if (!target.setup_pending) revokeUserSessions(db, id);
          }
        }
        result = { ok: true };
      } else {
        result = applyAccountAction(db, c, session.role, id, body);
        auditAdmin(db, c, r, 'success');
      }
      const endedOwnSession =
        id === actor.user_id &&
        !db.one('SELECT 1 FROM sessions WHERE token_hash=?', actor.token_hash);
      const anonymous = endedOwnSession
        ? rotateSession(db, c, r, { userId: null, stage: 'anonymous' })
        : null;
      return { result, anonymous };
    });
    if (result.email_changed) mail?.queueVerification(id, r.headers['accept-language']);
    if (result.setup) {
      const { setup, ...rest } = result;
      return { ...rest, ...(await deliverSetup(mail, id, setup, r.headers['accept-language'])) };
    }
    return anonymous ? { ...result, ...sendSession(c, reply, anonymous) } : result;
  });

  app.get('/api/admin/audit', (r) => {
    return db.transaction(() => {
      adminAccess(db, c, r, false);
      const { offset: start, ...filters } = z
        .object({
          offset,
          action: z
            .string()
            .regex(/^[a-z][a-z0-9_.-]{0,63}$/)
            .optional(),
          outcome: z.enum(auditOutcomes).optional(),
          target: z
            .string()
            .regex(/^[a-z0-9][a-z0-9_.-]{0,63}$/)
            .optional(),
        })
        .strict()
        .parse(r.query);
      const clauses = Object.entries(filters)
        .filter(([, value]) => value !== undefined)
        .map(([key]) => key + '=?');
      clauses.push("action NOT IN ('username.previous','username.new')");
      const scope = 'WHERE ' + clauses.join(' AND ');
      const args = Object.values(filters).filter((value) => value !== undefined);
      return {
        events: db.all(
          `SELECT id,actor,action,target,address,outcome,created_at,intent_id,
             (SELECT target FROM audit v WHERE v.intent_id=a.id AND v.action='username.previous') AS previous_username,
             (SELECT target FROM audit v WHERE v.intent_id=a.id AND v.action='username.new') AS new_username
             FROM audit a ${scope}
           ORDER BY id DESC LIMIT ? OFFSET ?`,
          ...args,
          pageSize,
          start,
        ),
        total: db.one(`SELECT count(*) AS total FROM audit ${scope}`, ...args)!.total,
      };
    });
  });
}
