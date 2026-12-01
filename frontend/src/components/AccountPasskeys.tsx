import { useId, useRef, useState } from 'react';
import { Fingerprint } from 'lucide-react';
import { passkeyNameMaxLength } from '../../../shared/passkey-name.mjs';
import { api } from '../api';
import {
  cancelPasskeyEnrollment,
  hasPasskeyEnrollmentAttempt,
  isPasskeyNameError,
  passkeyNameError,
  passkeySupported,
  reconcile,
  registerPasskey,
} from '../auth-actions';
import { useApp } from '../context';
import { t } from '../i18n';
import { useAction } from '../useAction';
import { AccountTime, ActionError, SecuritySection } from './AuthControls';
import { useConfirm } from './Confirmation';
import { SteamStepUpNotice, useStepUp } from './StepUp';
import type { SaveFactor, Passkey } from '../account-factors';

function PasskeyRow({ item, reload }: { item: Passkey; reload: () => void }) {
  const { refresh } = useApp();
  const task = useAction();
  const confirm = useConfirm();
  const verify = useStepUp('passkeys');
  const [editing, setEditing] = useState(false);
  const editTrigger = useRef<HTMLButtonElement>(null);
  const nameErrorId = useId();
  const invalidName = editing && isPasskeyNameError(task.error);
  function finishEdit() {
    task.clearError();
    setEditing(false);
    requestAnimationFrame(() => editTrigger.current?.focus());
  }
  return (
    <li className="security-list-row">
      <div>
        <strong>{item.name}</strong>
        <small>
          {t(
            item.backed_up
              ? 'Backed-up passkey'
              : item.device_type === 'multiDevice'
                ? 'Passkey can sync across devices'
                : 'Device-bound passkey',
          )}
        </small>
        <small>
          {t('Added')} <AccountTime value={item.created_at} />
        </small>
        {item.last_used_at !== null && (
          <small>
            {t('Last used')} <AccountTime value={item.last_used_at} />
          </small>
        )}
      </div>
      {editing ? (
        <form
          className="security-inline-form"
          onSubmit={(event) => {
            event.preventDefault();
            const name = String(new FormData(event.currentTarget).get('name')).trim();
            void task.run(async (active) => {
              const error = passkeyNameError(name, true);
              if (error) throw new Error(error);
              const csrf = await verify();
              if (!csrf || !active()) return;
              await reconcile(
                api(
                  '/api/auth/factors/passkeys/' + encodeURIComponent(item.id),
                  {
                    method: 'PATCH',
                    body: JSON.stringify({ name }),
                  },
                  csrf,
                ),
                refresh,
              );
              if (active()) {
                finishEdit();
                reload();
              }
            });
          }}
        >
          <label className="security-field">
            {t('Passkey name')}
            <input
              name="name"
              defaultValue={item.name}
              maxLength={passkeyNameMaxLength}
              required
              autoFocus
              readOnly={task.busy}
              onChange={invalidName ? task.clearError : undefined}
              aria-describedby={invalidName ? nameErrorId : undefined}
              aria-invalid={invalidName}
            />
          </label>
          {invalidName && <ActionError id={nameErrorId} error={task.error} />}
          <div className="actions">
            <button className="button primary" disabled={task.busy}>
              {t('Save name')}
            </button>
            <button className="button" type="button" disabled={task.busy} onClick={finishEdit}>
              {t('Cancel')}
            </button>
          </div>
        </form>
      ) : (
        <div className="actions">
          <button
            className="button"
            ref={editTrigger}
            type="button"
            disabled={task.busy}
            onClick={() => {
              task.clearError();
              setEditing(true);
            }}
          >
            {t('Rename')}
          </button>
          <button
            className="button"
            type="button"
            disabled={task.busy}
            onClick={async () => {
              if (
                !(await confirm({
                  title: t('Remove {{v0}}?', { v0: item.name }),
                  description: t('This passkey will stop working for sign-in and verification.'),
                  confirmLabel: t('Remove passkey'),
                  tone: 'danger',
                }))
              )
                return;
              void task.run(async (active) => {
                const csrf = await verify();
                if (!csrf || !active()) return;
                await reconcile(
                  api(
                    '/api/auth/factors/passkeys/' + encodeURIComponent(item.id),
                    {
                      method: 'DELETE',
                    },
                    csrf,
                  ),
                  refresh,
                );
                if (active()) reload();
              });
            }}
          >
            {t('Remove passkey')}
          </button>
        </div>
      )}
      {!invalidName && <ActionError error={task.error} />}
    </li>
  );
}

export function Passkeys({
  passkeys,
  enroll,
  save,
  reload,
}: {
  passkeys: Passkey[];
  enroll: boolean;
  save: SaveFactor;
  reload: () => void;
}) {
  const { session, captureSessionVersion } = useApp();
  const verify = useStepUp('passkeys');
  const task = useAction();
  const [adding, setAdding] = useState(false);
  const [stagedGrant, setStagedGrant] = useState<string>();
  const addTrigger = useRef<HTMLButtonElement>(null);
  const setupHint = useId();
  const nameErrorId = useId();
  const staged = stagedGrant === session.csrf;
  const invalidName = !staged && isPasskeyNameError(task.error);
  function closeForm() {
    setAdding(false);
    setStagedGrant(undefined);
    requestAnimationFrame(() => addTrigger.current?.focus());
  }
  return (
    <SecuritySection
      title={t('Passkeys')}
      description={t('Sign in or verify with your fingerprint, face, device PIN, or security key.')}
    >
      <div className="settings-panel security-panel">
        <div className="panel-heading">
          <h3>{t('Your passkeys')}</h3>
          <Fingerprint size={19} aria-hidden="true" />
        </div>
        <SteamStepUpNotice action="passkeys" />
        {passkeys.length ? (
          <ul className="security-list">
            {passkeys.map((item) => (
              <PasskeyRow item={item} key={item.id} reload={reload} />
            ))}
          </ul>
        ) : (
          <p>{t('No passkeys added.')}</p>
        )}
        <p role="status" className={staged ? undefined : 'visually-hidden'}>
          {staged &&
            t(
              'Confirm with the passkey you created to finish setup. You can rename it afterwards.',
            )}
        </p>
        {adding ? (
          <form
            className="security-inline-form"
            aria-busy={task.busy}
            onSubmit={(event) => {
              event.preventDefault();
              const name = staged
                ? ''
                : String(new FormData(event.currentTarget).get('name') ?? '').trim();
              void task.run(async (active) => {
                const error = passkeyNameError(name);
                if (error && !(await hasPasskeyEnrollmentAttempt(session.csrf))) {
                  if (active()) setStagedGrant(undefined);
                  throw new Error(error);
                }
                if (!active()) return;
                const csrf = enroll ? session.csrf : await verify();
                if (!csrf || !active()) return;
                await save(
                  registerPasskey(
                    name,
                    () => active() && captureSessionVersion(csrf) !== undefined,
                    (phase) => setStagedGrant(phase === 'possession' ? csrf : undefined),
                    csrf,
                  ),
                  csrf,
                );
                if (active()) closeForm();
              });
            }}
          >
            <div hidden={staged}>
              <label className="security-field">
                {t('Name for a new passkey')}
                <input
                  name="name"
                  maxLength={passkeyNameMaxLength}
                  autoFocus
                  readOnly={task.busy}
                  aria-describedby={invalidName ? `${setupHint} ${nameErrorId}` : setupHint}
                  onChange={invalidName ? task.clearError : undefined}
                  aria-invalid={invalidName}
                />
              </label>
              <small id={setupHint}>
                {t(
                  'Already created the passkey? Leave this blank. It keeps its original name, and you can rename it after setup.',
                )}
              </small>
              {invalidName && <ActionError id={nameErrorId} error={task.error} />}
            </div>
            {!invalidName && <ActionError error={task.error} />}
            <div className="actions">
              <button className="button primary" disabled={task.busy}>
                {t(task.busy ? 'Working…' : 'Continue setup')}
              </button>
              <button
                className="button"
                type="button"
                disabled={task.busy}
                onClick={() => {
                  void task.run(async (active) => {
                    try {
                      if (session.csrf) await cancelPasskeyEnrollment(session.csrf);
                    } finally {
                      if (active()) closeForm();
                    }
                  });
                }}
              >
                {t('Cancel')}
              </button>
            </div>
          </form>
        ) : passkeySupported() ? (
          <button
            className="button"
            ref={addTrigger}
            type="button"
            onClick={() => {
              task.clearError();
              setAdding(true);
            }}
          >
            {t('Add passkey')}
          </button>
        ) : (
          <p>{t('Passkeys are unavailable on this browser or connection.')}</p>
        )}
        {!adding && <ActionError error={task.error} />}
      </div>
    </SecuritySection>
  );
}
