import { useEffect, useRef, useState, type ReactNode } from 'react';
import { KeyRound } from 'lucide-react';
import { authPost, reconcile, type FactorResult } from '../auth-actions';
import { useApp, useWorkspaceConcealed } from '../context';
import { t } from '../i18n';
import { useAction } from '../useAction';
import { useResource } from '../useResource';
import { ActionError, CopyValue, PasswordField, SecuritySection } from './AuthControls';
import { useConfirm } from './Confirmation';
import { SteamStepUpNotice, useStepUp } from './StepUp';
import type { SecurityData, SaveFactor } from '../account-factors';
import { Passkeys } from './AccountPasskeys';
import { Authenticator } from './AccountAuthenticator';

function RecoveryCodes({
  codes,
  canCopy,
  children,
}: {
  codes: string[];
  canCopy: () => boolean;
  children: ReactNode;
}) {
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => title.current?.focus(), []);
  return (
    <section className="settings-panel security-codes" aria-labelledby="recovery-codes-title">
      <h2 id="recovery-codes-title" ref={title} tabIndex={-1}>
        {t('Save your recovery codes')}
      </h2>
      <p>
        {t(
          'Each code works once if you lose access to your second factor. Save these codes somewhere private. They are shown only now.',
        )}
      </p>
      <ul className="recovery-code-list">
        {codes.map((code) => (
          <li key={code}>
            <code>{code}</code>
          </li>
        ))}
      </ul>
      <CopyValue label={t('Recovery codes')} value={codes.join(', ')} canCopy={canCopy} />
      {children}
    </section>
  );
}

function PasswordChange() {
  const { refresh, notify } = useApp();
  const task = useAction();
  const verify = useStepUp('password');
  return (
    <SecuritySection
      title={t('Password')}
      description={t('Setting a new password signs out your other sessions.')}
    >
      <form
        className="settings-panel security-panel"
        aria-busy={task.busy}
        onSubmit={(event) => {
          event.preventDefault();
          const form = event.currentTarget;
          const new_password = new FormData(form).get('new_password');
          void task.run(async (active) => {
            const csrf = await verify();
            if (!csrf || !active()) return;
            const { status } = await reconcile(
              authPost('password', { new_password }, csrf),
              refresh,
            );
            if (active() && status.session.stage === 'full') {
              form.reset();
              notify('Password updated. Other sessions have been signed out.');
            }
          });
        }}
      >
        <SteamStepUpNotice action="password" />
        <PasswordField
          label={t('New password')}
          name="new_password"
          minLength={12}
          maxLength={128}
          required
          autoComplete="new-password"
          aria-describedby="new-password-help"
        />
        <small id="new-password-help">{t('12–128 characters. Use a unique password.')}</small>
        <ActionError error={task.error} />
        <button className="button primary" disabled={task.busy}>
          {t(task.busy ? 'Updating…' : 'Update password')}
        </button>
      </form>
    </SecuritySection>
  );
}

function RecoverySettings({ count, save }: { count: number; save: SaveFactor }) {
  const task = useAction();
  const confirm = useConfirm();
  const verify = useStepUp('recovery-codes');
  return (
    <SecuritySection
      title={t('Recovery codes')}
      description={t('Keep a set of one-time codes in case you lose your second factor.')}
    >
      <div className="settings-panel security-panel">
        <div className="panel-heading">
          <h3>{t('Backup access')}</h3>
          <KeyRound size={19} aria-hidden="true" />
        </div>
        <SteamStepUpNotice action="recovery-codes" />
        <p>
          {t('Unused codes')} <strong>{count}</strong>
        </p>
        <button
          className="button"
          type="button"
          disabled={task.busy}
          onClick={async () => {
            if (
              count > 0 &&
              !(await confirm({
                title: t('Replace your recovery codes?'),
                description: t('Any previously saved recovery codes will stop working.'),
                confirmLabel: t('Generate recovery codes'),
                tone: 'danger',
              }))
            )
              return;
            void task.run(async (active) => {
              const csrf = await verify();
              if (!csrf || !active()) return;
              await save(authPost<FactorResult>('factors/recovery/regenerate', {}, csrf), csrf);
            });
          }}
        >
          {t('Generate recovery codes')}
        </button>
        <ActionError error={task.error} />
      </div>
    </SecuritySection>
  );
}

export default function AccountSecurity({
  enrollment,
  onComplete,
}: {
  enrollment: boolean;
  onComplete: () => void;
}) {
  const { refresh, session, user, captureSessionVersion } = useApp();
  const concealed = useWorkspaceConcealed();
  const account = useResource<SecurityData>('/api/auth/security');
  const writes = useRef({ started: 0, accepted: 0 });
  const [receipt, setReceipt] = useState<{
    write: number;
    codes: string[];
    synced: boolean;
    retired?: boolean;
    userId: string;
    issuedCsrf: string;
    startedCsrf: string;
  }>();
  const sync = useAction();
  const limited = session.stage === 'enroll';
  const superseded = Boolean(
    receipt &&
    (receipt.retired ||
      (receipt.issuedCsrf !== session.csrf &&
        (receipt.synced || receipt.startedCsrf !== session.csrf))),
  );
  const verified = Boolean(
    receipt &&
    !concealed &&
    !superseded &&
    session.stage === 'full' &&
    session.csrf === receipt.issuedCsrf &&
    user?.id === receipt.userId,
  );
  const reload = account.reload;
  useEffect(() => {
    if (!receipt || receipt.retired || receipt.write !== writes.current.accepted) return;
    if (superseded) {
      setReceipt((current) =>
        current === receipt ? { ...receipt, codes: [], retired: true } : current,
      );
    } else if (verified && !receipt.synced) {
      reload();
      const synced = receipt.codes.length || enrollment ? { ...receipt, synced: true } : undefined;
      setReceipt((current) => (current === receipt ? synced : current));
    }
  }, [enrollment, receipt, reload, superseded, verified]);

  async function reconcileReceipt() {
    await sync.run(async () => {
      await refresh();
    });
  }

  const save: SaveFactor = async (request, startedCsrf) => {
    const write = ++writes.current.started;
    let result;
    try {
      result = await request;
    } catch (failure) {
      // The write may have committed even if its response was interrupted.
      await refresh().catch(() => {});
      throw failure;
    }
    if (!result) return;
    const userId = result.user?.id;
    if (!userId) throw new Error('Session expired. Refresh the page and try again.');
    const issuedCsrf = result.session.csrf;
    // A later successful write can supersede a response whose body is still in flight.
    // Only the request's initiating grant or the grant it issued can accept its receipt.
    if (
      write > writes.current.accepted &&
      (captureSessionVersion(startedCsrf) !== undefined ||
        captureSessionVersion(issuedCsrf) !== undefined)
    ) {
      writes.current.accepted = write;
      const next = {
        write,
        codes: result.recovery_codes ?? [],
        synced: false,
        userId,
        issuedCsrf,
        startedCsrf,
      };
      setReceipt((current) => (current && current.write > write ? current : next));
    }
    await reconcileReceipt();
  };

  if (receipt) {
    const dismiss = (reloadAccount = false) => {
      if (receipt.write !== writes.current.accepted) return;
      setReceipt((current) => (current?.write === receipt.write ? undefined : current));
      if (reloadAccount) reload();
      if (enrollment) onComplete();
    };
    if (superseded)
      return (
        <section className="settings-panel security-codes">
          <p role="status">
            {t(
              'Your security session changed. Check your recovery codes before relying on a saved copy.',
            )}
          </p>
          <button className="button" type="button" onClick={() => dismiss(true)}>
            {t('Done')}
          </button>
        </section>
      );
    const actions = (
      <>
        {sync.busy && <p role="status">{t('Checking your session…')}</p>}
        <ActionError error={sync.error} />
        {verified ? (
          <button className="button primary" type="button" onClick={() => dismiss()}>
            {t('Done')}
          </button>
        ) : (
          <button
            className="button primary"
            type="button"
            disabled={sync.busy}
            onClick={() => void reconcileReceipt()}
          >
            {t('Try again')}
          </button>
        )}
      </>
    );
    return verified && receipt.codes.length ? (
      <RecoveryCodes
        codes={receipt.codes}
        canCopy={() =>
          receipt.write === writes.current.accepted &&
          captureSessionVersion(receipt.issuedCsrf) !== undefined
        }
      >
        {actions}
      </RecoveryCodes>
    ) : (
      <section className="settings-panel security-codes" aria-labelledby="security-method-saved">
        <h2 id="security-method-saved">{t('Security method saved')}</h2>
        {actions}
      </section>
    );
  }
  if (enrollment && !limited)
    return (
      <div className="settings-panel security-panel">
        <p role="status">{t('Your second factor is ready.')}</p>
        <button className="button primary" onClick={onComplete}>
          {t('Continue')}
        </button>
      </div>
    );
  return (
    <>
      {account.loading && <p role="status">{t('Loading account security…')}</p>}
      {account.error && (
        <div className="settings-panel">
          <ActionError error={account.error} />
          <button className="button" onClick={account.reload}>
            {t('Try again')}
          </button>
        </div>
      )}
      {account.data && (
        <>
          <Passkeys
            passkeys={account.data.passkeys}
            enroll={limited}
            save={save}
            reload={account.reload}
          />
          <Authenticator
            totp={account.data.totp}
            enroll={limited}
            save={save}
            reload={account.reload}
          />
          {!limited && (account.data.passkeys.length > 0 || account.data.totp) && (
            <RecoverySettings count={account.data.recovery_codes_remaining} save={save} />
          )}
        </>
      )}
      {!limited && <PasswordChange />}
    </>
  );
}
