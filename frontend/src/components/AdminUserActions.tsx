import { useEffect, useState } from 'react';
import { canGrantRole, roles, type Role } from '../../../shared/roles.mjs';
import { api, SessionChangedError } from '../api';
import { useApp } from '../context';
import { t } from '../i18n';
import { useAction } from '../useAction';
import { AccountNameEditor, nameActions, type NameAction } from './AccountNameEditor';
import { AccountTime, ActionError, EmailField, roleLabel } from './AuthControls';
import { useConfirm } from './Confirmation';
import { ActionRow, MoreActions, SelectControl } from './Controls';
import { SteamStepUpNotice, useStepUp } from './StepUp';
import {
  useLinkReceipt,
  IssuedLink,
  setupDeliveryMessage,
  type SetupDelivery,
} from './AccountLinks';
import type { UserDetails } from './AdminUsers';

const userActions = {
  'change-role': 'Change role',
  'change-email': 'Change email address',
  'verify-email': 'Mark email verified',
  'unverify-email': 'Mark email unverified',
  'sign-out': 'Sign out everywhere',
  'reset-password': 'Reset password',
  'reset-totp': 'Reset authenticator',
  'reset-passkeys': 'Reset passkeys',
  'reset-recovery': 'Reset recovery codes',
  'unlink-steam': 'Unlink Steam',
  'unlink-faceit': 'Unlink FACEIT',
  delete: 'Delete account',
  'issue-setup-link': 'Show new setup link',
  'email-setup-link': 'Email new setup link',
  'revoke-setup-link': 'Revoke setup link',
} as const;
type UserAction = keyof typeof userActions;
const setupActions = ['issue-setup-link', 'email-setup-link', 'revoke-setup-link'] as const;
type SetupAction = (typeof setupActions)[number];
const isSetupAction = (action: UserAction): action is SetupAction =>
  (setupActions as readonly string[]).includes(action);

function userActionDescription(action: UserAction, role: Role, email: string, pending: boolean) {
  let effect: string;
  switch (action) {
    case 'verify-email':
      return t('Reset links can be sent to {{email}}.', { email });
    case 'unverify-email':
      return t('Verification and recovery links sent to {{email}} will stop working.', { email });
    case 'change-email':
      return pending
        ? t(
            'Change the address to {{email}}. The current setup link stops working, so issue a new one afterwards.',
            { email },
          )
        : t(
            'Change the address to {{email}} and end all sessions for this account. The new address must be verified before it can receive reset links.',
            { email },
          );
    case 'change-role':
      if (pending)
        return t(
          'Change this account to {{v0}}. The current setup link stops working, so issue a new one afterwards.',
          { v0: roleLabel(role) },
        );
      effect = t('Change this account to {{v0}} and end all of its active sessions.', {
        v0: roleLabel(role),
      });
      break;
    case 'sign-out':
      return t('All sessions for this account will end.');
    case 'reset-password':
      return t(
        'The current password and any earlier reset link stop working. All sessions end. Give the new one-time recovery link privately to the account owner.',
      );
    case 'reset-totp':
      effect = t(
        'The authenticator app is removed from this account and all sessions end. If no passkey remains, existing recovery codes are also removed.',
      );
      break;
    case 'reset-passkeys':
      effect = t(
        'All passkeys are removed from this account and all sessions end. If no authenticator app remains, existing recovery codes are also removed.',
      );
      break;
    case 'reset-recovery':
      effect = t('Existing recovery codes stop working and all sessions end.');
      break;
    case 'unlink-steam':
      effect = t(
        'Steam sign-in stops and any linked FACEIT profile is disconnected. Saved Steam sync codes and synced matches are cleared. Imported demos stay in the library. All sessions end.',
      );
      break;
    case 'unlink-faceit':
      effect =
        t('FACEIT match access will stop for this account.') +
        ' ' +
        t('All sessions for this account will end.');
      break;
    case 'delete':
      return t(
        'This permanently deletes the account and its demos. Demo files are queued for deletion. Copies may remain in backups.',
      );
    case 'issue-setup-link':
      return t(
        'Any earlier setup link for this account stops working. The new link is shown only once, here.',
      );
    case 'email-setup-link':
      return t(
        'Any earlier setup link for this account stops working. A new link is sent to {{email}}.',
        {
          email,
        },
      );
    case 'revoke-setup-link':
      return t(
        'The current setup link stops working. The account stays pending until you issue a new one.',
      );
  }
  return (
    effect +
    ' ' +
    t(
      'Any earlier password reset link stops working. If the account has no sign-in method left, give its owner the new one-time recovery link privately.',
    )
  );
}

function SetupPanel({
  setup,
  email,
  busy,
  disabled,
  chosen,
  error,
  delivery,
  act,
}: {
  setup: NonNullable<UserDetails['setup']>;
  email: string | null;
  busy: boolean;
  disabled: boolean;
  chosen?: UserAction;
  error: string;
  delivery?: SetupDelivery;
  act: (action: SetupAction) => void;
}) {
  const { config } = useApp();
  const { link } = setup;
  const canEmail = config.email_delivery_enabled && Boolean(email);
  return (
    <section className="settings-panel security-panel stack" aria-labelledby="user-setup-title">
      <h3 id="user-setup-title">{t('Account setup')}</h3>
      <p>
        {link
          ? link.opened
            ? t('The setup link was opened in a browser. Setup must be finished by')
            : link.emailed
              ? t('A setup link was emailed to the account address. It works until')
              : t('A setup link is active until')
          : t('No setup link is active. Issue a new one so the owner can choose a password.')}
        {link && (
          <>
            {' '}
            <AccountTime value={link.expires_at} />.
          </>
        )}
      </p>
      {delivery && (
        <p role={delivery === 'failed' ? 'alert' : 'status'}>
          {setupDeliveryMessage(delivery, email ?? '')}
        </p>
      )}
      <div className="stack compact">
        <div className="action-group">
          <button
            type="button"
            className="button primary"
            disabled={busy || disabled}
            onClick={() => act('issue-setup-link')}
          >
            {t(userActions['issue-setup-link'])}
          </button>
          {canEmail && (
            <button
              type="button"
              className="button"
              disabled={busy || disabled}
              onClick={() => act('email-setup-link')}
            >
              {t(userActions['email-setup-link'])}
            </button>
          )}
        </div>
        {(chosen === 'issue-setup-link' || chosen === 'email-setup-link') && (
          <ActionError error={error} />
        )}
        {!canEmail && (
          <p className="field-help">
            {t(
              !config.email_delivery_enabled
                ? 'Email delivery is off on this instance, so setup links can only be shown here.'
                : 'Add an email address to this account to send its setup link by email.',
            )}
          </p>
        )}
      </div>
      {link && (
        <ul className="action-rows panel-footer">
          <ActionRow
            title={t('Current setup link')}
            description={t(
              'Stop the link now. The account stays pending until you issue a new one.',
            )}
            error={chosen === 'revoke-setup-link' ? <ActionError error={error} /> : undefined}
          >
            <button
              type="button"
              className="button small danger ghost"
              disabled={busy || disabled}
              onClick={() => act('revoke-setup-link')}
            >
              {t(userActions['revoke-setup-link'])}
            </button>
          </ActionRow>
        </ul>
      )}
    </section>
  );
}

export function UserActions({
  refreshing,
  data,
  reload,
  onRemove,
}: {
  refreshing: boolean;
  data: UserDetails;
  reload: () => void;
  onRemove: () => void;
}) {
  const { user: actor, session, refresh, isAdminAvailable, signOut, notify } = useApp();
  const { user } = data;
  const pending = Boolean(data.setup);
  const task = useAction();
  const confirm = useConfirm();
  const verify = useStepUp('user-action');
  const links = useLinkReceipt();
  const { receipt, visible: visibleReceipt, concealed } = links;
  const [role, setRole] = useState(user.role);
  const [email, setEmail] = useState(user.email || '');
  useEffect(() => setEmail(user.email || ''), [user.email]);
  const [editingName, setEditingName] = useState<NameAction | null>(null);
  const [chosen, setChosen] = useState<UserAction>();
  const [delivery, setDelivery] = useState<SetupDelivery>();
  useEffect(() => setRole(user.role), [user.role]);
  const grantable = roles.filter((value) => canGrantRole(actor?.role, value));
  const sessions = data.sessions.length;
  const access: { action: UserAction; title: string; description: string }[] = pending
    ? []
    : [
        sessions > 0 && {
          action: 'sign-out' as const,
          title: t('Sessions'),
          description: t('session_count', { count: sessions }),
        },
        {
          action: 'reset-password' as const,
          title: t('Password'),
          description: t('Replace the password with a one-time recovery link for the owner.'),
        },
        data.factors.totp && {
          action: 'reset-totp' as const,
          title: t('Authenticator app'),
          description: t('Remove the authenticator app so the owner can set it up again.'),
        },
        data.factors.passkeys > 0 && {
          action: 'reset-passkeys' as const,
          title: t('Passkeys'),
          description: t('passkey_count', { count: data.factors.passkeys }),
        },
        data.factors.recovery_codes > 0 && {
          action: 'reset-recovery' as const,
          title: t('Recovery codes'),
          description: t('unused_code_count', { count: data.factors.recovery_codes }),
        },
        ...data.identities
          .filter(({ provider }) => provider === 'steam' || provider === 'faceit')
          .map(({ provider }) => ({
            action: (provider === 'steam' ? 'unlink-steam' : 'unlink-faceit') as UserAction,
            title: t(provider === 'steam' ? 'Steam' : 'FACEIT'),
            description: t(
              provider === 'steam'
                ? 'Stop Steam sign-in and match sync for this account.'
                : 'Stop FACEIT match access for this account.',
            ),
          })),
      ].filter((entry): entry is { action: UserAction; title: string; description: string } =>
        Boolean(entry),
      );
  async function act(action: UserAction) {
    if (action === 'change-email' && (refreshing || email.trim().toLowerCase() === user.email))
      return;
    if (
      receipt ||
      !isAdminAvailable(actor?.id, session.csrf) ||
      (action === 'change-role' && role === user.role)
    )
      return;
    const verification = action === 'verify-email' || action === 'unverify-email';
    const label = t(userActions[action]);
    if (
      !(await confirm({
        title: t('{{v0}} for {{v1}}?', { v0: label, v1: user.username }),
        description: userActionDescription(
          action,
          role,
          verification || action === 'email-setup-link' ? (user.email ?? '') : email.trim(),
          pending,
        ),
        confirmLabel: label,
        tone:
          action === 'change-role' ||
          action === 'change-email' ||
          action === 'verify-email' ||
          action === 'issue-setup-link' ||
          action === 'email-setup-link'
            ? 'normal'
            : 'danger',
      }))
    )
      return;
    setChosen(action);
    setDelivery(undefined);
    await task.run(async (active) => {
      const csrf = await verify();
      if (!csrf || !active()) return;
      const live = () => active() && isAdminAvailable(actor?.id, csrf);
      if (!live()) throw new SessionChangedError();
      const path = '/api/admin/users/' + encodeURIComponent(user.id) + '/actions';
      const options = {
        method: 'POST',
        body: JSON.stringify(
          action === 'change-role'
            ? { action, role }
            : action === 'change-email'
              ? { action, email: email.trim(), expected_email: user.email }
              : verification
                ? { action, expected_email: user.email }
                : { action },
        ),
      };
      if (actor?.id === user.id && !verification) {
        await signOut({
          sessionContext: csrf,
          request: { path, options },
          selfRecoveryName: actor.username,
        });
        return;
      }
      const startedAt = performance.now();
      let response: {
        ok: true;
        recovery_code?: string;
        recovery_expires_in_ms?: number;
        setup_code?: string;
        setup_expires_in_ms?: number;
        setup_email?: SetupDelivery;
      };
      try {
        response = await api(path, options, csrf);
      } catch (error) {
        await refresh().catch(() => {});
        if ((verification || action === 'change-email' || isSetupAction(action)) && live())
          reload();
        throw error;
      }
      const code = response.recovery_code ?? response.setup_code;
      if (code) {
        links.keep(
          response.setup_code ? 'setup' : 'recovery',
          code,
          csrf,
          startedAt,
          response.setup_code ? response.setup_expires_in_ms : response.recovery_expires_in_ms,
          active,
        );
        await refresh();
        return;
      }
      await refresh();
      if (!live()) return;
      if (action === 'delete') onRemove();
      else reload();
      if (response.setup_email) setDelivery(response.setup_email);
      else notify(action === 'revoke-setup-link' ? 'Setup link revoked.' : 'Account updated.');
    });
  }
  const menuId = 'account-actions-' + user.id;
  const verificationAction = user.email_verified_at === null ? 'verify-email' : 'unverify-email';
  const busy = task.busy || Boolean(receipt);
  return (
    <>
      {data.setup && (
        <SetupPanel
          setup={data.setup}
          email={user.email}
          busy={task.busy}
          disabled={Boolean(receipt) || refreshing}
          chosen={chosen}
          error={task.error}
          delivery={chosen === 'email-setup-link' ? delivery : undefined}
          act={(action) => void act(action)}
        />
      )}
      <section
        className="settings-panel security-panel stack user-actions"
        aria-labelledby="user-actions-title"
      >
        <div className="panel-header">
          <h3 id="user-actions-title">{t('Account actions')}</h3>
          {grantable.includes(user.role) && (
            <MoreActions
              id={menuId}
              label={t('More actions for {{v0}}', { v0: user.username })}
              items={[
                ...(['change-display-name', 'change-username'] as const).map((action) => ({
                  id: action,
                  label: t(nameActions[action]),
                  disabled: busy || refreshing || editingName !== null,
                  onSelect: () => setEditingName(action),
                })),
                ...(user.email
                  ? [
                      {
                        id: verificationAction,
                        label: t(userActions[verificationAction]),
                        disabled:
                          busy ||
                          refreshing ||
                          editingName !== null ||
                          email.trim().toLowerCase() !== user.email,
                        onSelect: () => {
                          document.getElementById(menuId)?.focus();
                          void act(verificationAction);
                        },
                      },
                    ]
                  : []),
              ]}
            />
          )}
        </div>
        {editingName && (
          <AccountNameEditor
            key={editingName}
            action={editingName}
            account={user}
            admin
            close={() => {
              setEditingName(null);
              document.getElementById(menuId)?.focus();
            }}
            reload={reload}
          />
        )}
        <SteamStepUpNotice action="user-action" />
        <form
          className="stack compact"
          onSubmit={(event) => {
            event.preventDefault();
            void act('change-role');
          }}
        >
          <div className="field-row">
            <div className="security-field narrow">
              <span aria-hidden="true">{t('Role')}</span>
              <SelectControl
                label={t('Role')}
                value={role}
                onValueChange={(value) => setRole(value as Role)}
                options={roles.map((value) => ({
                  value,
                  label: roleLabel(value),
                  disabled: !grantable.includes(value),
                }))}
              />
            </div>
            <button className="button" disabled={busy || role === user.role}>
              {t('Change role')}
            </button>
          </div>
          {chosen === 'change-role' && <ActionError error={task.error} />}
        </form>
        <form
          className="stack compact"
          onSubmit={(event) => {
            event.preventDefault();
            void act('change-email');
          }}
        >
          <div className="field-row">
            <EmailField
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              readOnly={task.busy || refreshing}
            />
            <button
              className="button"
              disabled={
                busy || refreshing || !email.trim() || email.trim().toLowerCase() === user.email
              }
            >
              {t('Change email address')}
            </button>
          </div>
          {user.email && email.trim().toLowerCase() === user.email && (
            <p className="field-help">
              {t(user.email_verified_at ? 'Verified email address' : 'Unverified email address')}
            </p>
          )}
          <ActionError
            error={
              chosen === 'change-email' || chosen === 'verify-email' || chosen === 'unverify-email'
                ? task.error
                : ''
            }
          />
        </form>
        {access.length > 0 && (
          <section className="stack compact" aria-labelledby="user-access-title">
            <h4 id="user-access-title">{t('Sign-in and recovery')}</h4>
            <ul className="action-rows">
              {access.map(({ action, title, description }) => (
                <ActionRow
                  key={action}
                  title={title}
                  description={description}
                  error={chosen === action ? <ActionError error={task.error} /> : undefined}
                >
                  <button
                    type="button"
                    className="button small"
                    disabled={busy}
                    onClick={() => void act(action)}
                  >
                    {t(userActions[action])}
                  </button>
                </ActionRow>
              ))}
            </ul>
          </section>
        )}
        <section className="danger-zone" aria-labelledby="user-danger-title">
          <h4 id="user-danger-title">{t('Danger zone')}</h4>
          <ul className="action-rows">
            <ActionRow
              title={t('Delete this account')}
              description={t(
                pending
                  ? 'Removes the account before its owner sets it up.'
                  : 'Removes the account and its demos permanently.',
              )}
              error={chosen === 'delete' ? <ActionError error={task.error} /> : undefined}
            >
              <button
                type="button"
                className="button small danger"
                disabled={busy}
                onClick={() => void act('delete')}
              >
                {t(userActions.delete)}
              </button>
            </ActionRow>
          </ul>
        </section>
        {!concealed && receipt && !visibleReceipt && !task.busy && (
          <button
            type="button"
            className="button"
            onClick={() =>
              void task.run(async () => {
                await refresh();
              })
            }
          >
            {t('Try again')}
          </button>
        )}
        {visibleReceipt && (
          <IssuedLink
            receipt={visibleReceipt}
            username={user.username}
            canCopy={links.canCopy}
            close={() => {
              links.clear();
              void task.run(async (active) => {
                await refresh();
                if (active() && isAdminAvailable(actor?.id)) reload();
              });
            }}
          />
        )}
      </section>
    </>
  );
}
