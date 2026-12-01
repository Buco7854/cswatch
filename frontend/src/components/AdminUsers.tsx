import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { ArrowLeft, ChevronRight, UserPlus } from 'lucide-react';
import { roles, type Role } from '../../../shared/roles.mjs';
import { t } from '../i18n';
import { useResource } from '../useResource';
import { AccountTime, roleLabel } from './AuthControls';
import { OffsetPagination, SelectControl } from './Controls';
import { formatBytes } from '../format-bytes';
import { anyValue, FetchStatus } from './AdminResults';
import { CreateAccount } from './CreateAccount';
import { UserActions } from './AdminUserActions';

type UserRow = {
  id: string;
  username: string;
  display_name?: string;
  role: Role;
  created_at: number;
  setup_pending: number;
};
type SetupState = { link: { expires_at: number; opened: boolean; emailed: boolean } | null };

export type UserDetails = {
  user: UserRow & {
    last_active: number | null;
    email: string | null;
    email_verified_at: number | null;
  };
  identities: { provider: string; subject: string }[];
  factors: { passkeys: number; totp: boolean; recovery_codes: number };
  setup: SetupState | null;
  sessions: { id: string; device: string; address: string | null; last_used_at: number }[];
  storage: { demos: number; bytes: number };
};

type UsersPage = { users: UserRow[]; total: number };

function OverviewGroup({ title, children }: { title: string; children: ReactNode }) {
  const id = useId();
  return (
    <section className="overview-group" aria-labelledby={id}>
      <h4 id={id}>{title}</h4>
      {children}
    </section>
  );
}

const pendingStatus = 'pending';

export function AdminUsers() {
  const { search } = useLocation();
  const navigate = useNavigate();
  const [query, setQuery] = useState({ q: '', role: '', status: '' });
  const [roleFilter, setRoleFilter] = useState(query.role);
  const [statusFilter, setStatusFilter] = useState(query.status);
  const [offset, setOffset] = useState(0);
  const [creating, setCreating] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  const selected = new URLSearchParams(search).get('user');
  const params = new URLSearchParams({ q: query.q, offset: String(offset) });
  if (query.role) params.set('role', query.role);
  if (query.status) params.set('status', query.status);
  const result = useResource<UsersPage>(selected ? null : '/api/admin/users?' + params);
  if (selected)
    return (
      <UserDetail
        key={selected}
        id={selected}
        onRemove={() => {
          setOffset(0);
          result.reload();
          navigate('/admin?section=users', { replace: true });
        }}
      />
    );
  return (
    <section
      className="settings-panel security-panel admin-results stack"
      aria-labelledby="admin-users-title"
    >
      <div className="panel-header admin-users-heading">
        <h2 id="admin-users-title">{t('Users')}</h2>
        {!creating && (
          <button
            ref={opener}
            type="button"
            className="button primary"
            aria-controls="admin-create-account"
            aria-expanded={false}
            onClick={() => setCreating(true)}
          >
            <UserPlus size={16} aria-hidden="true" />
            {t('Create account')}
          </button>
        )}
      </div>
      {creating && (
        <CreateAccount
          onCreated={() => {
            setOffset(0);
            result.reload();
          }}
          onClose={() => {
            setCreating(false);
            window.requestAnimationFrame(() => opener.current?.focus());
          }}
        />
      )}
      <form
        className="field-row admin-filters"
        aria-label={t('Find an account')}
        onSubmit={(event) => {
          event.preventDefault();
          const fields = new FormData(event.currentTarget);
          setOffset(0);
          setQuery({ q: String(fields.get('q')).trim(), role: roleFilter, status: statusFilter });
          result.reload();
        }}
      >
        <label className="security-field">
          {t('Username or display name')}
          <input name="q" type="search" defaultValue={query.q} maxLength={64} />
        </label>
        <div className="security-field narrow">
          <span aria-hidden="true">{t('Role')}</span>
          <SelectControl
            label={t('Role')}
            value={roleFilter || anyValue}
            onValueChange={(value) => setRoleFilter(value === anyValue ? '' : value)}
            options={[
              { value: anyValue, label: t('All roles') },
              ...roles.map((role) => ({ value: role, label: roleLabel(role) })),
            ]}
          />
        </div>
        <div className="security-field narrow">
          <span aria-hidden="true">{t('Status')}</span>
          <SelectControl
            label={t('Status')}
            value={statusFilter || anyValue}
            onValueChange={(value) => setStatusFilter(value === anyValue ? '' : value)}
            options={[
              { value: anyValue, label: t('All accounts') },
              { value: pendingStatus, label: t('Pending setup') },
            ]}
          />
        </div>
        <button className="button">{t('Search')}</button>
      </form>
      <FetchStatus {...result} />
      {result.data && !result.loading && (
        <>
          {result.data.users.length ? (
            <ul className="security-list admin-user-list">
              {result.data.users.map((user) => (
                <li key={user.id}>
                  <Link
                    to={'/admin?' + new URLSearchParams({ section: 'users', user: user.id })}
                    className="admin-user-link"
                  >
                    <span>
                      <strong>{user.username}</strong>
                      {user.display_name && user.display_name !== user.username && (
                        <small>{user.display_name}</small>
                      )}
                    </span>
                    <span className="admin-user-badges">
                      {Boolean(user.setup_pending) && (
                        <span className="member-role admin-pending">{t('Pending setup')}</span>
                      )}
                      <span className="member-role">{roleLabel(user.role)}</span>
                    </span>
                    <ChevronRight size={17} aria-hidden="true" />
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            <p role="status">{t('No accounts match these filters.')}</p>
          )}
          <OffsetPagination offset={offset} total={result.data.total} change={setOffset} />
        </>
      )}
    </section>
  );
}

function UserDetail({ id, onRemove }: { id: string; onRemove: () => void }) {
  const { data, error, loading, reload } = useResource<UserDetails>(
    '/api/admin/users/' + encodeURIComponent(id),
  );
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (data) title.current?.focus({ preventScroll: true });
  }, [Boolean(data)]);
  return (
    <section className="admin-user-detail" aria-labelledby={data ? 'admin-user-title' : undefined}>
      <Link className="button ghost small admin-back" to="/admin?section=users">
        <ArrowLeft size={16} aria-hidden="true" />
        {t('Back to users')}
      </Link>
      <FetchStatus error={error} loading={loading} reload={reload} />
      {data && (
        <>
          <div className="admin-user-heading">
            <div>
              <h2 ref={title} id="admin-user-title" tabIndex={-1}>
                {data.user.username}
              </h2>
              {data.user.display_name && data.user.display_name !== data.user.username && (
                <p>{data.user.display_name}</p>
              )}
            </div>
            <span className="admin-user-badges">
              {data.setup && (
                <span className="member-role admin-pending">{t('Pending setup')}</span>
              )}
              <span className="member-role">{roleLabel(data.user.role)}</span>
            </span>
          </div>
          <section
            className="settings-panel security-panel admin-user-overview"
            aria-labelledby="admin-user-overview-title"
          >
            <h3 id="admin-user-overview-title">{t('Overview')}</h3>
            <div className="overview-groups">
              <OverviewGroup title={t('Account activity')}>
                <dl className="security-metadata">
                  <div>
                    <dt>{t('Created')}</dt>
                    <dd>
                      <AccountTime value={data.user.created_at} />
                    </dd>
                  </div>
                  <div>
                    <dt>{t('Last active')}</dt>
                    <dd>
                      <AccountTime value={data.user.last_active} />
                    </dd>
                  </div>
                  <div>
                    <dt>{t('Stored demos')}</dt>
                    <dd>{data.storage.demos}</dd>
                  </div>
                  <div>
                    <dt>{t('Storage used')}</dt>
                    <dd>{formatBytes(data.storage.bytes)}</dd>
                  </div>
                </dl>
              </OverviewGroup>
              {data.setup ? null : (
                <>
                  <OverviewGroup title={t('Second factors')}>
                    <dl className="security-metadata">
                      <div>
                        <dt>{t('Passkeys')}</dt>
                        <dd>{data.factors.passkeys}</dd>
                      </div>
                      <div>
                        <dt>{t('Authenticator app')}</dt>
                        <dd>{t(data.factors.totp ? 'Set up' : 'Not set up')}</dd>
                      </div>
                      <div>
                        <dt>{t('Unused recovery codes')}</dt>
                        <dd>{data.factors.recovery_codes}</dd>
                      </div>
                    </dl>
                  </OverviewGroup>
                  <OverviewGroup title={t('Connected identities')}>
                    {data.identities.length ? (
                      <dl className="security-metadata">
                        {data.identities.map((identity) => (
                          <div key={identity.provider}>
                            <dt>{t(identity.provider === 'steam' ? 'Steam' : 'FACEIT')}</dt>
                            <dd>{identity.subject}</dd>
                          </div>
                        ))}
                      </dl>
                    ) : (
                      <p>{t('No external accounts linked.')}</p>
                    )}
                  </OverviewGroup>
                  <OverviewGroup title={t('Sessions')}>
                    {data.sessions.length ? (
                      <ul className="security-list">
                        {data.sessions.map((session) => (
                          <li key={session.id} className="security-list-row">
                            <div>
                              <strong>{session.device || t('Unknown device')}</strong>
                              <small>
                                {session.address || t('Unavailable')} ·{' '}
                                <AccountTime value={session.last_used_at} />
                              </small>
                            </div>
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <p>{t('No active sessions.')}</p>
                    )}
                  </OverviewGroup>
                </>
              )}
            </div>
          </section>
          <UserActions data={data} reload={reload} onRemove={onRemove} refreshing={loading} />
        </>
      )}
    </section>
  );
}
