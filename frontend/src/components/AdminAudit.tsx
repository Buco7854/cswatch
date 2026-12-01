import { useState } from 'react';
import { t } from '../i18n';
import { useResource } from '../useResource';
import { AccountTime } from './AuthControls';
import { OffsetPagination, SelectControl } from './Controls';
import { anyValue, FetchStatus } from './AdminResults';

const outcomes = {
  success: 'Succeeded',
  denied: 'Denied',
  authorized: 'Authorized',
  unknown: 'Outcome unknown',
} as const;
type SecurityEvent = {
  id: number;
  actor: string | null;
  action: string;
  target: string | null;
  address: string | null;
  outcome: keyof typeof outcomes;
  previous_username?: string | null;
  new_username?: string | null;
  intent_id?: number | null;
  created_at: number;
};

type EventsPage = { events: SecurityEvent[]; total: number };

export function AdminAudit() {
  const [filters, setFilters] = useState({ action: '', outcome: '', target: '' });
  const [outcomeFilter, setOutcomeFilter] = useState(filters.outcome);
  const [offset, setOffset] = useState(0);
  const params = new URLSearchParams({ offset: String(offset) });
  for (const [key, value] of Object.entries(filters)) if (value) params.set(key, value);
  const result = useResource<EventsPage>('/api/admin/audit?' + params);
  return (
    <section
      className="settings-panel security-panel admin-results stack"
      aria-labelledby="admin-audit-title"
    >
      <h2 id="admin-audit-title">{t('Security events')}</h2>
      <form
        className="field-row admin-filters"
        aria-label={t('Filter security events')}
        onSubmit={(event) => {
          event.preventDefault();
          const fields = new FormData(event.currentTarget);
          setOffset(0);
          setFilters({
            action: String(fields.get('action')).trim(),
            outcome: outcomeFilter,
            target: String(fields.get('target')).trim(),
          });
          result.reload();
        }}
      >
        <label className="security-field">
          {t('Action')}
          <input name="action" maxLength={64} autoCapitalize="none" spellCheck={false} />
        </label>
        <div className="security-field narrow">
          <span aria-hidden="true">{t('Outcome')}</span>
          <SelectControl
            label={t('Outcome')}
            value={outcomeFilter || anyValue}
            onValueChange={(value) => setOutcomeFilter(value === anyValue ? '' : value)}
            options={[
              { value: anyValue, label: t('All outcomes') },
              ...Object.entries(outcomes).map(([value, label]) => ({ value, label: t(label) })),
            ]}
          />
        </div>
        <label className="security-field">
          {t('Target ID')}
          <input name="target" maxLength={64} autoCapitalize="none" spellCheck={false} />
        </label>
        <button className="button">{t('Apply filters')}</button>
      </form>
      <FetchStatus {...result} />
      {result.data && !result.loading && (
        <>
          {result.data.events.length ? (
            <ul className="security-list audit-events">
              {result.data.events.map((event) => (
                <li className="audit-event" key={event.id}>
                  <div className="audit-event-title">
                    <strong>{event.action}</strong>
                    <span className="member-role audit-outcome" data-outcome={event.outcome}>
                      {t(outcomes[event.outcome])}
                    </span>
                  </div>
                  <dl className="audit-event-meta">
                    <div>
                      <dt>{t('Time')}</dt>
                      <dd>
                        <AccountTime value={event.created_at} />
                      </dd>
                    </div>
                    <div>
                      <dt>{t('Actor ID')}</dt>
                      <dd>{event.actor ?? t('Unavailable')}</dd>
                    </div>
                    <div>
                      <dt>{t('Target ID')}</dt>
                      <dd>{event.target ?? t('Unavailable')}</dd>
                    </div>
                    <div>
                      <dt>{t('Network address')}</dt>
                      <dd>{event.address ?? t('Unavailable')}</dd>
                    </div>
                    {event.new_username && (
                      <div>
                        <dt>{t('Username')}</dt>
                        <dd>
                          {event.previous_username} → {event.new_username}
                        </dd>
                      </div>
                    )}
                    {event.intent_id != null && (
                      <div>
                        <dt>{t('Authorization event ID')}</dt>
                        <dd>{event.intent_id}</dd>
                      </div>
                    )}
                  </dl>
                </li>
              ))}
            </ul>
          ) : (
            <p role="status">{t('No security events match these filters.')}</p>
          )}
          <OffsetPagination offset={offset} total={result.data.total} change={setOffset} />
        </>
      )}
    </section>
  );
}
