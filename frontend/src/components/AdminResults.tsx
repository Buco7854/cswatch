import { t } from '../i18n';
import { ActionError } from './AuthControls';

export function FetchStatus({
  loading,
  error,
  reload,
}: {
  loading: boolean;
  error?: string;
  reload: () => void;
}) {
  return (
    <>
      {loading && <p role="status">{t('Loading…')}</p>}
      {error && (
        <div className="security-panel">
          <ActionError error={error} />
          <button type="button" className="button" onClick={reload}>
            {t('Try again')}
          </button>
        </div>
      )}
    </>
  );
}

/** Dropdown value for an unfiltered list; menu values cannot be empty. */
export const anyValue = 'any';
