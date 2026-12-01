import { useLayoutEffect, useRef, useState } from 'react';
import { roles, type Role } from '../../../shared/roles.mjs';
import { api, ApiError, sessionDeadline, SessionChangedError } from '../api';
import { useApp } from '../context';
import { t } from '../i18n';
import { useAction } from '../useAction';
import { ActionError, roleLabel, SecuritySection } from './AuthControls';
import { useConfirm } from './Confirmation';
import { SwitchRow } from './Controls';
import { SteamStepUpNotice, useStepUp } from './StepUp';

export type Policy = { value: Role[]; locked: boolean };

type PolicyOutcome = 'accepted' | 'interrupted' | 'conflict';
type PolicyWrite = { csrf: string; roles: Role[]; outcome: PolicyOutcome };
type PolicyResult =
  { outcome: 'conflict' } | { outcome: 'accepted' | 'interrupted'; matches: boolean };
type PolicyDraft = { expected: Role[]; roles: Role[] };

function sameRoles(left: Role[], right: Role[]) {
  return roles.every((role) => left.includes(role) === right.includes(role));
}

function isPolicyConflict(error: unknown) {
  return error instanceof ApiError && error.status === 409 && error.code === 'mfa_policy_conflict';
}

export function MfaPolicy({
  policy,
  reload,
}: {
  policy: Policy;
  reload: (csrf: string) => Promise<Policy | undefined>;
}) {
  const { user, session, refresh, isAdminAvailable, signOut, notify } = useApp();
  const [draft, setDraft] = useState<PolicyDraft>();
  const [pending, setPending] = useState<PolicyWrite>();
  const [result, setResult] = useState<PolicyResult>();
  const currentPolicy = useRef(policy);
  const task = useAction();
  const confirm = useConfirm();
  const verify = useStepUp('mfa-policy');
  const currentDraft =
    draft && !policy.locked && sameRoles(policy.value, draft.expected) ? draft : undefined;
  const selected = currentDraft?.roles ?? policy.value;
  const dirty = !sameRoles(policy.value, selected);
  const disabled = policy.locked || task.busy || Boolean(pending);
  const delivery = pending ?? result;
  useLayoutEffect(() => {
    currentPolicy.current = policy;
    if (draft && !currentDraft) {
      setDraft(undefined);
      if (!task.busy && !pending && !sameRoles(draft.roles, draft.expected))
        setResult({ outcome: 'conflict' });
    }
  }, [policy, draft, currentDraft, task.busy, pending]);

  function discardStaleDraft(expected: Role[]) {
    const current = currentPolicy.current;
    if (!current.locked && sameRoles(current.value, expected)) return false;
    setDraft(undefined);
    setResult({ outcome: 'conflict' });
    return true;
  }

  async function checkPolicy(update: PolicyWrite, csrf: string, active: () => boolean) {
    await refresh();
    const live = () => active() && isAdminAvailable(user?.id, csrf);
    if (!live()) return;
    const current = await reload(csrf);
    if (!live() || !current) return;
    setDraft(undefined);
    setPending(undefined);
    if (update.outcome === 'conflict') {
      setResult({ outcome: 'conflict' });
      return;
    }
    const matches = sameRoles(current.value, update.roles);
    if (update.outcome === 'accepted' && matches && csrf === update.csrf)
      notify('Second-factor policy saved.');
    else setResult({ outcome: update.outcome, matches });
  }

  return (
    <SecuritySection
      title={t('Required second factor')}
      description={t(
        'Members in the selected roles must set up a passkey or an authenticator app.',
      )}
    >
      <form
        className="settings-panel admin-policy-panel security-panel"
        onSubmit={async (event) => {
          event.preventDefault();
          if (!currentDraft || !dirty || disabled || !isAdminAvailable(user?.id)) return;
          const expected = currentDraft.expected;
          if (
            !(await confirm({
              title: t('Change second-factor policy?'),
              description: t(
                'Accounts affected by the new requirement may need to sign in and set up a second factor.',
              ),
              confirmLabel: t('Save policy'),
            }))
          )
            return;
          void task.run(async (active) => {
            setResult(undefined);
            if (discardStaleDraft(expected)) return;
            const csrf = await verify();
            if (!csrf) return;
            const live = () => active() && isAdminAvailable(user?.id, csrf);
            if (!live() || discardStaleDraft(expected)) return;
            const path = '/api/admin/mfa-policy';
            const options = {
              method: 'PUT',
              body: JSON.stringify({ roles: selected, expected_roles: expected }),
            };
            const retiresSession =
              user &&
              selected.includes(user.role) &&
              session.factors &&
              !session.factors.passkey &&
              !session.factors.totp;
            let outcome: PolicyOutcome = 'interrupted';
            try {
              if (retiresSession) {
                await signOut({
                  sessionContext: csrf,
                  request: {
                    path,
                    options,
                    reconcileSessionOnly: true,
                  },
                });
                if (!live()) return;
                outcome = 'accepted';
              } else {
                const response = await api<{ ok: boolean }>(
                  path,
                  { ...options, signal: sessionDeadline() },
                  csrf,
                );
                if (response?.ok === true) outcome = 'accepted';
              }
            } catch (error) {
              // A lost reply or gateway failure can follow a committed change.
              if (isPolicyConflict(error)) outcome = 'conflict';
              else if (
                error instanceof SessionChangedError ||
                (error instanceof ApiError && error.status < 500 && error.status !== 408)
              ) {
                if (!retiresSession) await refresh().catch(() => {});
                throw error;
              }
            }
            const update = { csrf, roles: selected, outcome };
            if (active()) {
              if (outcome === 'conflict') setDraft(undefined);
              setPending(update);
            }
            await checkPolicy(update, csrf, active);
          });
        }}
      >
        <SteamStepUpNotice action="mfa-policy" />
        <div className="admin-policy-rows">
          {roles.map((role) => (
            <SwitchRow
              key={role}
              label={roleLabel(role)}
              locked={policy.locked}
              checked={selected.includes(role)}
              disabled={disabled}
              onChange={(checked) => {
                setResult(undefined);
                setDraft({
                  expected: currentDraft?.expected ?? policy.value,
                  roles: checked
                    ? [...selected, role]
                    : selected.filter((selectedRole) => selectedRole !== role),
                });
              }}
            />
          ))}
        </div>
        {!pending && <ActionError error={task.error} />}
        {delivery && (
          <p role={delivery.outcome === 'conflict' ? 'alert' : 'status'}>
            {t(
              delivery.outcome === 'conflict'
                ? 'The second-factor policy changed while you were editing.'
                : delivery.outcome === 'accepted'
                  ? 'The server accepted the policy change.'
                  : 'The save response was interrupted.',
            )}{' '}
            {result
              ? t(
                  result.outcome === 'conflict'
                    ? 'Review the current policy before saving again.'
                    : result.matches
                      ? 'The current policy matches your selection.'
                      : 'The current policy differs from your selection.',
                )
              : t(
                  task.busy
                    ? 'Checking the current policy…'
                    : 'The current policy could not be checked.',
                )}
          </p>
        )}
        {(!policy.locked || pending) && (
          <div className="form-actions">
            {!policy.locked && (
              <button className="button primary" disabled={!dirty || disabled}>
                {t(task.busy && !pending ? 'Saving…' : 'Save policy')}
              </button>
            )}
            {pending && (
              <button
                type="button"
                className="button"
                disabled={task.busy}
                onClick={() =>
                  void task.run((active) => checkPolicy(pending, session.csrf, active))
                }
              >
                {t('Check current policy')}
              </button>
            )}
          </div>
        )}
      </form>
    </SecuritySection>
  );
}
