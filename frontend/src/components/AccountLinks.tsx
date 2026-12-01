import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { recoveryReceiptDeadline } from '../auth-actions';
import { useApp, useWorkspaceConcealed, useWorkspaceDialog } from '../context';
import { currentFocus, focusReturn } from '../focus-restore';
import { t } from '../i18n';
import { CopyValue } from './AuthControls';

export type SetupDelivery = 'sent' | 'failed' | 'uncertain';

export function AccountLinkDetails({
  kind,
  code,
  close,
  canCopy,
}: {
  kind: LinkKind;
  code: string;
  close: () => void;
  canCopy?: () => boolean;
}) {
  const link = new URL('/recover', window.location.origin);
  const setup = kind === 'setup';
  if (setup) link.searchParams.set('purpose', 'setup');
  link.hash = code;
  return (
    <>
      <p id={kind + '-link-description'}>
        {t(
          setup
            ? 'Share this link privately with the account owner. It works once, for up to 24 hours or until you replace or revoke it. Once opened, setup must be finished within 10 minutes. It is shown only now.'
            : 'Share this link privately with the account holder. It works for up to 10 minutes, until it is used or another reset is issued. It is shown only now.',
        )}
      </p>
      <CopyValue
        label={t(setup ? 'One-time setup link' : 'One-time recovery link')}
        value={link.href}
        canCopy={canCopy}
      />
      <button type="button" className="button primary" onClick={close}>
        {t('Done')}
      </button>
    </>
  );
}

type LinkKind = 'recovery' | 'setup';
type LinkReceipt = {
  kind: LinkKind;
  code: string;
  csrf: string;
  expiresAt: number;
  receivedAtVersion: number;
};

/** A one-time link stays in the issuing session, is shown only after a paired status read
 * verifies that session, and disappears at its deadline or when the session changes. */
export function useLinkReceipt() {
  const {
    user: actor,
    session,
    verifiedSessionVersion,
    captureSessionVersion,
    isAdminAvailable,
  } = useApp();
  const concealed = useWorkspaceConcealed();
  const [receipt, setReceipt] = useState<LinkReceipt>();
  useEffect(() => {
    if (!receipt) return;
    if (session.csrf !== receipt.csrf && verifiedSessionVersion > receipt.receivedAtVersion) {
      setReceipt(undefined);
      return;
    }
    const timer = window.setTimeout(
      () => setReceipt(undefined),
      receipt.expiresAt - performance.now(),
    );
    return () => window.clearTimeout(timer);
  }, [receipt, session.csrf, verifiedSessionVersion]);
  const visible =
    !concealed &&
    receipt &&
    verifiedSessionVersion > receipt.receivedAtVersion &&
    receipt.csrf === session.csrf &&
    receipt.expiresAt > performance.now() &&
    isAdminAvailable(actor?.id, receipt.csrf)
      ? receipt
      : undefined;
  return {
    receipt,
    visible,
    concealed,
    keep(
      kind: LinkKind,
      code: string,
      csrf: string,
      startedAt: number,
      remainingMs: number | undefined,
      active: () => boolean,
    ) {
      const expiresAt = recoveryReceiptDeadline(startedAt, remainingMs);
      const receivedAtVersion = captureSessionVersion(csrf);
      // Later paired status and configuration must validate this exact context.
      if (active() && expiresAt > performance.now() && receivedAtVersion !== undefined)
        setReceipt({ kind, code, csrf, expiresAt, receivedAtVersion });
    },
    clear: () => setReceipt(undefined),
    canCopy: () =>
      Boolean(
        visible &&
        visible.expiresAt > performance.now() &&
        isAdminAvailable(actor?.id, visible.csrf),
      ),
  };
}

export function IssuedLink({
  receipt,
  username,
  close,
  canCopy,
}: {
  receipt: LinkReceipt;
  username: string;
  close: () => void;
  canCopy: () => boolean;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => focusReturn(currentFocus()), []);
  useWorkspaceDialog(dialog, true, title);
  const setup = receipt.kind === 'setup';
  return (
    <dialog
      ref={dialog}
      className="confirmation-dialog security-dialog"
      aria-labelledby={setup ? 'setup-link-title' : 'recovery-link-title'}
      aria-describedby={setup ? 'setup-link-description' : 'recovery-link-description'}
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
    >
      <h2 ref={title} tabIndex={-1} id={setup ? 'setup-link-title' : 'recovery-link-title'}>
        {setup
          ? t('Setup link for {{v0}}', { v0: username })
          : t('Recovery link for {{v0}}', { v0: username })}
      </h2>
      <AccountLinkDetails kind={receipt.kind} code={receipt.code} close={close} canCopy={canCopy} />
    </dialog>
  );
}

export function setupDeliveryMessage(delivery: SetupDelivery, email: string) {
  switch (delivery) {
    case 'sent':
      return t('A setup link was sent to {{email}}.', { email });
    case 'uncertain':
      return t(
        'The mail relay did not confirm delivery, so the setup link may still arrive at {{email}}. If it does not, send a new one.',
        { email },
      );
    case 'failed':
      return t(
        'The setup email could not be sent, so this account has no working setup link. Show a new link or try email again.',
      );
  }
}
