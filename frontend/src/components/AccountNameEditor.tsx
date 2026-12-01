import { useEffect, useRef, useState } from 'react';
import { api, SessionChangedError } from '../api';
import { reconcile } from '../auth-actions';
import { useApp } from '../context';
import { t } from '../i18n';
import { useAction } from '../useAction';
import { ActionError, DisplayNameField } from './AuthControls';
import { SteamStepUpNotice, useStepUp } from './StepUp';

export type NameAction = 'change-username' | 'change-display-name';
export const nameActions = {
  'change-display-name': 'Change display name',
  'change-username': 'Change username',
} as const;

export function AccountNameEditor({
  action,
  account,
  admin = false,
  close,
  reload,
}: {
  action: NameAction;
  account: { id: string; username: string; display_name?: string | null };
  admin?: boolean;
  close: () => void;
  reload?: () => void;
}) {
  const { user, session, refresh, signOut, isAdminAvailable } = useApp();
  const task = useAction();
  const username = action === 'change-username';
  const step = admin ? 'user-action' : 'username';
  const verify = useStepUp(step);
  const [original] = useState(
    username ? account.username : account.display_name || account.username,
  );
  const [name, setName] = useState(original);
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => {
    field.current?.focus();
  }, []);
  return (
    <form
      className="security-inline-form"
      onSubmit={(event) => {
        event.preventDefault();
        void task.run(async (active) => {
          const csrf = username || admin ? await verify() : session.csrf;
          if (!csrf || !active()) return;
          if (admin && !isAdminAvailable(user?.id, csrf)) throw new SessionChangedError();
          const path = admin
            ? '/api/admin/users/' + encodeURIComponent(account.id) + '/actions'
            : '/api/auth/name';
          const options = {
            method: 'POST',
            body: JSON.stringify({ action, name, expected_name: original }),
          };
          if (admin && username && user?.id === account.id) {
            await signOut({ sessionContext: csrf, request: { path, options } });
            return;
          }
          try {
            await reconcile(api(path, options, csrf), refresh);
          } finally {
            if (admin && active() && isAdminAvailable(user?.id)) reload?.();
          }
          if (active()) close();
        });
      }}
    >
      {username ? (
        <label className="security-field">
          {t('Username')}
          <input
            ref={field}
            required
            minLength={3}
            maxLength={32}
            pattern="[A-Za-z0-9_\-]{3,32}"
            autoCapitalize="none"
            autoComplete="off"
            spellCheck={false}
            value={name}
            onChange={(e) => setName(e.target.value)}
            readOnly={task.busy}
          />
        </label>
      ) : (
        <DisplayNameField
          ref={field}
          value={name}
          onChange={(e) => setName(e.target.value)}
          readOnly={task.busy}
        />
      )}
      {username && (
        <p className="field-help">
          {t(
            admin
              ? 'Changing the username ends this account’s sessions.'
              : 'Changing your username signs out your other sessions.',
          )}
        </p>
      )}
      {!admin && username && <SteamStepUpNotice action="username" />}
      <ActionError error={task.error} />
      <div className="action-group">
        <button
          className="button primary"
          disabled={task.busy || !name.trim() || name.trim() === original}
        >
          {t('Save name')}
        </button>
        <button className="button ghost" type="button" disabled={task.busy} onClick={close}>
          {t('Cancel')}
        </button>
      </div>
    </form>
  );
}
