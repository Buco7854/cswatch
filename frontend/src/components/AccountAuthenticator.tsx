import { useEffect, useRef, useState } from 'react';
import { Smartphone } from 'lucide-react';
import type { Role } from '../../../shared/roles.mjs';
import { api, ApiError } from '../api';
import { authPost, reconcile, type FactorResult } from '../auth-actions';
import { useApp, useWorkspaceConcealed } from '../context';
import { t } from '../i18n';
import { useAction } from '../useAction';
import { AccountTime, ActionError, CopyValue, SecuritySection } from './AuthControls';
import { useConfirm } from './Confirmation';
import { SteamStepUpNotice, useStepUp } from './StepUp';
import type { SaveFactor, SecurityData } from '../account-factors';

type Enrollment = { secret: string; uri: string; enrollment: string; expires_in_ms: number };

function TotpQr({ uri }: { uri: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [drawn, setDrawn] = useState(false);
  useEffect(() => {
    let active = true;
    const element = canvas.current;
    if (element)
      void import('qrcode')
        .then(async ({ toCanvas }) => {
          if (!active) return;
          await toCanvas(element, uri, { width: 184, margin: 4, errorCorrectionLevel: 'M' });
          if (active) setDrawn(true);
        })
        .catch(() => {});
    return () => {
      active = false;
      element?.getContext('2d')?.clearRect(0, 0, element.width, element.height);
    };
  }, [uri]);
  return (
    <canvas
      ref={canvas}
      className="security-qr"
      hidden={!drawn}
      role="img"
      aria-label={t('Authenticator setup QR code')}
    />
  );
}

export function Authenticator({
  totp,
  enroll,
  save,
  reload,
}: {
  totp: SecurityData['totp'];
  enroll: boolean;
  save: SaveFactor;
  reload: () => void;
}) {
  const { refresh, session, user, verifiedSessionVersion, captureSessionVersion } = useApp();
  const concealed = useWorkspaceConcealed();
  const [setup, setSetup] = useState<{
    secret: string;
    uri: string;
    enrollment: string;
    csrf: string;
    role: Role | undefined;
    expiresAt: number;
    verifyAfter?: number;
  }>();
  const heading = useRef<HTMLHeadingElement>(null);
  const start = useAction();
  const verifyCode = useAction();
  const verify = useStepUp('authenticator');
  const confirm = useConfirm();
  const enrolled = Boolean(totp || session.factors?.totp);
  const currentSetup =
    setup &&
    !enrolled &&
    session.csrf === setup.csrf &&
    session.proof_fresh &&
    user?.role === setup.role &&
    setup.expiresAt > performance.now() &&
    !concealed
      ? setup
      : undefined;
  const awaitingCheck =
    currentSetup?.verifyAfter !== undefined && verifiedSessionVersion <= currentSetup.verifyAfter;
  const showsSecret = Boolean(currentSetup && !awaitingCheck && !verifyCode.busy);
  useEffect(() => {
    if (!setup) return;
    if (
      enrolled ||
      user?.role !== setup.role ||
      captureSessionVersion(setup.csrf) === undefined ||
      (session.csrf === setup.csrf && !session.proof_fresh)
    ) {
      setSetup(undefined);
      return;
    }
    const expiration = window.setTimeout(
      () => setSetup(undefined),
      setup.expiresAt - performance.now(),
    );
    return () => window.clearTimeout(expiration);
  }, [captureSessionVersion, enrolled, session.csrf, session.proof_fresh, setup, user?.role]);
  useEffect(() => {
    if (session.factors?.totp && !totp) reload();
  }, [reload, session.factors?.totp, totp]);
  const setupId = currentSetup?.enrollment;
  useEffect(() => {
    if (setupId) heading.current?.focus();
  }, [setupId]);
  return (
    <SecuritySection
      title={t('Authenticator app')}
      description={t(
        'Use a six-digit code from an authenticator app when you verify your sign-in.',
      )}
    >
      <div className="settings-panel security-panel">
        <div className="panel-heading">
          <h3 ref={heading} tabIndex={-1}>
            {t(currentSetup ? 'Set up an authenticator app' : 'Authenticator codes')}
          </h3>
          <Smartphone size={19} aria-hidden="true" />
        </div>
        <SteamStepUpNotice action="authenticator" />
        {currentSetup ? (
          <form
            className="security-inline-form"
            aria-busy={verifyCode.busy}
            onSubmit={(event) => {
              event.preventDefault();
              const { csrf, enrollment } = currentSetup;
              if (
                !showsSecret ||
                currentSetup.expiresAt <= performance.now() ||
                captureSessionVersion(csrf) === undefined
              )
                return;
              const code = new FormData(event.currentTarget).get('code');
              void verifyCode.run(async (active) => {
                const proof = authPost<FactorResult>(
                  'factors/totp/verify',
                  { code, enrollment },
                  csrf,
                ).catch((error: unknown) => {
                  // An interrupted response can follow a committed enrollment.
                  // Only a later read may establish that this setup is still pending.
                  const verifyAfter = captureSessionVersion(csrf);
                  if (active() && error instanceof ApiError && error.code === 'totp_setup_expired')
                    setSetup((saved) => (saved?.enrollment === enrollment ? undefined : saved));
                  else if (active() && verifyAfter !== undefined)
                    setSetup((saved) =>
                      saved?.enrollment === enrollment ? { ...saved, verifyAfter } : saved,
                    );
                  throw error;
                });
                await save(proof, csrf);
                if (active()) setSetup(undefined);
              });
            }}
          >
            {showsSecret && (
              <>
                <p>
                  {t(
                    'Scan the QR code with your authenticator app or enter the setup key. Then enter the code from the app.',
                  )}
                </p>
                <TotpQr key={currentSetup.enrollment} uri={currentSetup.uri} />
                <CopyValue
                  label={t('Setup key')}
                  value={currentSetup.secret}
                  canCopy={() =>
                    currentSetup.expiresAt > performance.now() &&
                    captureSessionVersion(currentSetup.csrf) !== undefined
                  }
                />
              </>
            )}
            <label className="security-field">
              {t('Authenticator code')}
              <input
                name="code"
                disabled={!showsSecret}
                required
                autoComplete="one-time-code"
                inputMode="numeric"
                maxLength={6}
                pattern="[0-9]{6}"
              />
            </label>
            <ActionError error={verifyCode.error} />
            <div className="actions">
              {awaitingCheck ? (
                <button
                  className="button primary"
                  type="button"
                  disabled={verifyCode.busy}
                  onClick={() =>
                    void verifyCode.run(async () => {
                      await refresh();
                    })
                  }
                >
                  {t('Try again')}
                </button>
              ) : (
                <button className="button primary" disabled={!showsSecret}>
                  {t(verifyCode.busy ? 'Verifying…' : 'Activate authenticator')}
                </button>
              )}
              <button
                className="button"
                type="button"
                disabled={verifyCode.busy}
                onClick={() => setSetup(undefined)}
              >
                {t('Cancel')}
              </button>
            </div>
          </form>
        ) : enrolled ? (
          <>
            {totp && (
              <p>
                {t('Added')} <AccountTime value={totp.created_at} />
              </p>
            )}
            <button
              className="button"
              type="button"
              disabled={start.busy}
              onClick={async () => {
                if (
                  !(await confirm({
                    title: t('Remove authenticator app?'),
                    description: t('Codes from this app will stop working for this account.'),
                    confirmLabel: t('Remove authenticator'),
                    tone: 'danger',
                  }))
                )
                  return;
                void start.run(async (active) => {
                  const csrf = await verify();
                  if (!csrf || !active()) return;
                  await reconcile(
                    api('/api/auth/factors/totp', { method: 'DELETE' }, csrf),
                    refresh,
                  );
                  if (active()) reload();
                });
              }}
            >
              {t('Remove authenticator')}
            </button>
          </>
        ) : (
          <>
            <p>{t('No authenticator app added.')}</p>
            <button
              className="button"
              type="button"
              disabled={start.busy}
              onClick={() =>
                void start.run(async (active) => {
                  const csrf = enroll ? session.csrf : await verify();
                  if (!csrf || !active()) return;
                  const startedAt = performance.now();
                  const { secret, uri, enrollment, expires_in_ms } = await authPost<Enrollment>(
                    'factors/totp/options',
                    {},
                    csrf,
                  );
                  const expiresAt = startedAt + Math.min(expires_in_ms, 600_000);
                  if (
                    active() &&
                    expiresAt > performance.now() &&
                    captureSessionVersion(csrf) !== undefined
                  )
                    setSetup({ secret, uri, enrollment, expiresAt, csrf, role: user?.role });
                })
              }
            >
              {t(start.busy ? 'Working…' : 'Set up authenticator')}
            </button>
          </>
        )}
        <ActionError error={start.error} />
      </div>
    </SecuritySection>
  );
}
