import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { canGrantRole, roles, type Role } from '../../../shared/roles.mjs';
import { api, SessionChangedError } from '../api';
import { useApp } from '../context';
import { t } from '../i18n';
import { useAction } from '../useAction';
import { ActionError, roleLabel } from './AuthControls';
import { SelectControl } from './Controls';
import { SteamStepUpNotice, useStepUp } from './StepUp';
import {
  useLinkReceipt,
  IssuedLink,
  setupDeliveryMessage,
  type SetupDelivery,
} from './AccountLinks';

type Created = { id: string; username: string; email: string; delivery: SetupDelivery | 'shown' };

export function CreateAccount({
  onCreated,
  onClose,
}: {
  onCreated: () => void;
  onClose: () => void;
}) {
  const { user: actor, config, refresh, isAdminAvailable } = useApp();
  const task = useAction();
  const verify = useStepUp('user-action');
  const links = useLinkReceipt();
  const grantable = roles.filter((role) => canGrantRole(actor?.role, role));
  const [role, setRole] = useState<Role>(grantable[0] ?? 'member');
  const [email, setEmail] = useState('');
  const [delivery, setDelivery] = useState<'link' | 'email'>('link');
  const [created, setCreated] = useState<Created>();
  const title = useRef<HTMLHeadingElement>(null);
  const outcome = useRef<HTMLDivElement>(null);
  const mail = config.email_delivery_enabled;
  const effectiveDelivery = mail ? delivery : 'link';
  useEffect(() => title.current?.focus({ preventScroll: false }), []);
  useEffect(() => {
    if (created && !links.receipt) outcome.current?.focus();
  }, [created, Boolean(links.receipt)]);

  async function submit(form: HTMLFormElement) {
    const fields = new FormData(form);
    const username = String(fields.get('username')).trim();
    const address = email.trim();
    await task.run(async (active) => {
      const csrf = await verify();
      if (!csrf || !active()) return;
      if (!isAdminAvailable(actor?.id, csrf)) throw new SessionChangedError();
      const startedAt = performance.now();
      let response: {
        id: string;
        username: string;
        setup_code?: string;
        setup_expires_in_ms?: number;
        setup_email?: SetupDelivery;
      };
      try {
        response = await api(
          '/api/admin/users',
          {
            method: 'POST',
            body: JSON.stringify({
              username,
              role,
              delivery: effectiveDelivery,
              ...(address ? { email: address } : {}),
            }),
          },
          csrf,
        );
      } catch (error) {
        // A lost reply may follow a committed account, so show the current list.
        await refresh().catch(() => {});
        if (active()) onCreated();
        throw error;
      }
      if (response.setup_code)
        links.keep(
          'setup',
          response.setup_code,
          csrf,
          startedAt,
          response.setup_expires_in_ms,
          active,
        );
      await refresh();
      if (!active()) return;
      setCreated({
        id: response.id,
        username: response.username,
        email: address,
        delivery: response.setup_email ?? 'shown',
      });
      onCreated();
    });
  }

  return (
    <section
      id="admin-create-account"
      className="admin-create-account"
      aria-labelledby="admin-create-title"
    >
      <h3 id="admin-create-title" ref={title} tabIndex={-1}>
        {t('Create an account')}
      </h3>
      {created ? (
        <div className="admin-create-outcome" ref={outcome} tabIndex={-1}>
          <p role={created.delivery === 'failed' ? 'alert' : 'status'}>
            {t('{{v0}} was created and is waiting for setup.', { v0: created.username })}{' '}
            {created.delivery === 'shown'
              ? links.receipt
                ? ''
                : t(
                    'Give the setup link to its owner privately. If it was lost, open the account to issue a new one.',
                  )
              : setupDeliveryMessage(created.delivery, created.email)}
          </p>
          {links.receipt && !links.visible && !links.concealed && (
            <button
              type="button"
              className="button"
              disabled={task.busy}
              onClick={() =>
                void task.run(async () => {
                  await refresh();
                })
              }
            >
              {t('Try again')}
            </button>
          )}
          <div className="form-actions">
            <Link
              className="button primary"
              to={'/admin?' + new URLSearchParams({ section: 'users', user: created.id })}
            >
              {t('Open account')}
            </Link>
            <button
              type="button"
              className="button"
              onClick={() => {
                links.clear();
                setCreated(undefined);
                setEmail('');
                setDelivery('link');
                window.requestAnimationFrame(() => title.current?.focus());
              }}
            >
              {t('Create another account')}
            </button>
            <button type="button" className="button" onClick={onClose}>
              {t('Close')}
            </button>
          </div>
        </div>
      ) : (
        <form
          className="admin-create-form"
          aria-busy={task.busy}
          onSubmit={(event) => {
            event.preventDefault();
            if (!task.busy) void submit(event.currentTarget);
          }}
        >
          <SteamStepUpNotice action="user-action" />
          <p className="muted">
            {t(
              'The account starts without a password. Its owner chooses one with a one-time setup link, then sets up a second factor if their role requires it.',
            )}
          </p>
          <div className="admin-create-fields">
            <div className="security-field">
              <label htmlFor="admin-create-username">{t('Username')}</label>
              <input
                id="admin-create-username"
                name="username"
                required
                minLength={3}
                maxLength={32}
                pattern="[A-Za-z0-9_\-]{3,32}"
                autoCapitalize="none"
                autoComplete="off"
                spellCheck={false}
                readOnly={task.busy}
                aria-describedby="admin-create-username-hint"
              />
              <small id="admin-create-username-hint">
                {t('3 to 32 letters, numbers, hyphens or underscores. The owner signs in with it.')}
              </small>
            </div>
            <div className="security-field">
              <span aria-hidden="true">{t('Role')}</span>
              <SelectControl
                label={t('Role')}
                value={role}
                disabled={task.busy}
                onValueChange={(value) => setRole(value as Role)}
                options={grantable.map((value) => ({ value, label: roleLabel(value) }))}
              />
            </div>
            <label className="security-field">
              {t(effectiveDelivery === 'email' ? 'Email address' : 'Email address (optional)')}
              <input
                name="email"
                type="email"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                required={effectiveDelivery === 'email'}
                maxLength={254}
                autoCapitalize="none"
                autoComplete="off"
                spellCheck={false}
                readOnly={task.busy}
              />
            </label>
          </div>
          <fieldset className="admin-create-delivery" disabled={task.busy}>
            <legend>{t('Setup link')}</legend>
            <label>
              <input
                type="radio"
                name="delivery"
                value="link"
                checked={effectiveDelivery === 'link'}
                onChange={() => setDelivery('link')}
              />
              {t('Show it here so I can share it privately')}
            </label>
            <label>
              <input
                type="radio"
                name="delivery"
                value="email"
                checked={effectiveDelivery === 'email'}
                disabled={!mail}
                aria-describedby={mail ? undefined : 'admin-create-mail-off'}
                onChange={() => setDelivery('email')}
              />
              {t('Send it to the email address')}
            </label>
            {!mail && (
              <small id="admin-create-mail-off">
                {t('Email delivery is off on this instance, so the link can only be shown here.')}
              </small>
            )}
          </fieldset>
          <ActionError error={task.error} />
          <div className="form-actions">
            <button className="button primary" disabled={task.busy}>
              {t(task.busy ? 'Creating…' : 'Create account')}
            </button>
            <button type="button" className="button" disabled={task.busy} onClick={onClose}>
              {t('Cancel')}
            </button>
          </div>
        </form>
      )}
      {created && links.visible && (
        <IssuedLink
          receipt={links.visible}
          username={created.username}
          canCopy={links.canCopy}
          close={() => {
            links.clear();
            void refresh().catch(() => {});
          }}
        />
      )}
    </section>
  );
}
