import { useCallback, useEffect, useRef, useState } from 'react';
import { LoaderCircle, RefreshCw, Trash2 } from 'lucide-react';
import type { ManagedMap, ManagedMaps } from '../../../shared/map-acquisition';
import { api } from '../api';
import { useApp } from '../context';
import { locale, t } from '../i18n';
import { formatBytes } from '../format-bytes';
import { useConfirm } from './Confirmation';
import { OffsetPagination } from './Controls';
import { SteamStepUpNotice, useStepUp } from './StepUp';
import './admin-maps.css';

const reliefReasons = {
  disk: 'The disk was nearly full.',
  storage_cap: 'Prepared maps had reached their 32 GiB limit.',
  records: 'The map preparation list was full.',
} as const;

/** When and why the asset worker last removed older snapshots to make room. */
function StorageRelief({ relief }: { relief: NonNullable<ManagedMaps['storageRelief']> }) {
  const time = new Date(relief.at * 1000).toLocaleString(locale());
  return (
    <p className="managed-map-relief">
      {relief.snapshots
        ? t('Space last freed {{time}}: {{count}} older map snapshots removed ({{size}}).', {
            time,
            count: relief.snapshots,
            size: formatBytes(relief.freedBytes),
          })
        : t('Space last freed {{time}}: {{count}} failed map preparations cleared.', {
            time,
            count: relief.records,
          })}{' '}
      {t(reliefReasons[relief.reason])}
    </p>
  );
}

export default function AdminMaps() {
  const { user, config, isAdminAvailable, notify } = useApp();
  const confirm = useConfirm();
  const verify = useStepUp('maps');
  const [data, setData] = useState<ManagedMaps>();
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState<string>();
  const [query, setQuery] = useState({ q: '', offset: 0 });
  const page = useRef(query);
  page.current = query;
  const scope = useRef({ active: true });
  const currentIdentity = useRef(user?.id);
  currentIdentity.current = user?.id;
  const request = useRef<AbortController | null>(null);
  const mutation = useRef<AbortController | null>(null);
  const action = useRef<object | null>(null);
  const polls = useRef(0);
  const load = useCallback(async () => {
    const current = scope.current,
      identity = currentIdentity.current;
    if (!current.active || !isAdminAvailable(identity)) return;
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    const live = () =>
      current.active &&
      currentIdentity.current === identity &&
      isAdminAvailable(identity) &&
      request.current === controller;
    setLoading(true);
    try {
      const { q, offset } = page.current;
      const params = new URLSearchParams({ offset: String(offset) });
      if (q) params.set('q', q);
      const result = await api<ManagedMaps>('/api/admin/maps?' + params, {
        signal: controller.signal,
      });
      if (!live()) return;
      setData(result);
      setError('');
    } catch (failure) {
      if (live() && !controller.signal.aborted) setError((failure as Error).message);
    } finally {
      if (live()) {
        request.current = null;
        setLoading(false);
      }
    }
  }, [isAdminAvailable]);
  useEffect(() => {
    const current = { active: true };
    scope.current = current;
    action.current = null;
    polls.current = 0;
    setData(undefined);
    setError('');
    setBusy(undefined);
    if (config.admin_access) void load();
    return () => {
      current.active = false;
      request.current?.abort();
      mutation.current?.abort();
    };
  }, [user?.id, config.admin_access, load]);
  useEffect(() => {
    if (!data?.removalsQueued || polls.current >= 12) return;
    const timer = setTimeout(() => {
      polls.current++;
      void load();
    }, 5000);
    return () => clearTimeout(timer);
  }, [data, load]);
  const firstQuery = useRef(true);
  useEffect(() => {
    if (firstQuery.current) {
      firstQuery.current = false;
      return;
    }
    if (config.admin_access) void load();
  }, [query, config.admin_access, load]);
  async function remove(map: ManagedMap) {
    if (action.current || !user || !isAdminAvailable(user.id)) return;
    const current = scope.current,
      identity = user.id,
      attempt = {};
    action.current = attempt;
    const live = (csrf?: string) =>
      current.active &&
      currentIdentity.current === identity &&
      isAdminAvailable(identity, csrf) &&
      action.current === attempt;
    try {
      const accepted = await confirm({
        title: t('Delete {{map}}?', { map: map.map }),
        description: t(
          'This removes the map, radar and landscape for every demo using this snapshot. Demo recordings are kept.',
        ),
        confirmLabel: t('Delete map'),
        tone: 'danger',
      });
      if (!accepted || !live()) return;
      setBusy(map.packId);
      setError('');
      const csrf = await verify();
      if (!csrf || !live(csrf)) return;
      const controller = new AbortController();
      mutation.current = controller;
      await api(
        `/api/admin/maps/${map.packId}`,
        {
          method: 'DELETE',
          body: JSON.stringify({ version: map.version }),
          signal: controller.signal,
        },
        csrf,
      );
      if (!live(csrf)) return;
      polls.current = 0;
      notify(t('Map deletion queued.'));
      await load();
    } catch (failure) {
      if (live()) setError((failure as Error).message);
    } finally {
      if (live()) {
        action.current = null;
        mutation.current = null;
        setBusy(undefined);
      }
    }
  }
  return (
    <section
      className="settings-section managed-maps-section"
      aria-labelledby="installed-maps-title"
    >
      <div>
        <h2 id="installed-maps-title">{t('Installed maps')}</h2>
        <SteamStepUpNotice action="maps" />
        <p>
          {t(
            'Manage map snapshots prepared by this instance. Deleting a map keeps your demo recordings.',
          )}
        </p>
      </div>
      <div className="settings-panel managed-maps-panel" aria-busy={loading}>
        <div className="panel-heading">
          <h3>{t('Prepared snapshots')}</h3>
          <button
            type="button"
            className="icon-button"
            aria-label={t('Refresh installed maps')}
            disabled={loading || Boolean(busy)}
            onClick={() => {
              polls.current = 0;
              void load();
            }}
          >
            <RefreshCw size={16} className={loading ? 'spin' : undefined} />
          </button>
        </div>
        {data?.storageRelief && <StorageRelief relief={data.storageRelief} />}
        {error && (
          <p className="error" role="alert">
            {t(error)}
          </p>
        )}
        {/* The name filter appears once there is something to filter. */}
        {(query.q || (data?.total ?? 0) > 0) && (
          <form
            className="field-row managed-map-filter"
            role="search"
            aria-label={t('Find a map')}
            onSubmit={(event) => {
              event.preventDefault();
              const q = String(new FormData(event.currentTarget).get('q') ?? '').trim();
              setQuery({ q, offset: 0 });
            }}
          >
            <label className="security-field">
              {t('Map name')}
              <input
                name="q"
                type="search"
                maxLength={80}
                autoCapitalize="none"
                spellCheck={false}
                defaultValue={query.q}
              />
            </label>
            <button className="button">{t('Search')}</button>
          </form>
        )}
        {!data ? (
          <p role="status">
            {t(
              loading
                ? 'Loading installed maps…'
                : 'Map management is unavailable. Check the assets service.',
            )}
          </p>
        ) : (
          <>
            {data.maps.length ? (
              <ul className="managed-map-list">
                {data.maps.map((map) => (
                  <li key={map.packId}>
                    <div className="managed-map-identity">
                      <strong>{map.map}</strong>
                      <span title={t('Steam snapshot {{manifest}}', { manifest: map.manifest })}>
                        Steam <span className="managed-map-manifest">{map.manifest}</span>
                      </span>
                      {map.removal === 'queued' && (
                        <small role="status">
                          {t('Waiting for the assets service to delete this map.')}
                        </small>
                      )}
                      {map.removal === 'failed' && (
                        <small className="error">
                          {t('Map deletion failed. Check the assets service, then try again.')}
                        </small>
                      )}
                    </div>
                    <button
                      type="button"
                      className="button danger ghost managed-map-delete"
                      aria-label={t('Delete {{map}}', { map: map.map })}
                      disabled={Boolean(busy) || map.removal === 'queued' || !data.workerAvailable}
                      onClick={() => void remove(map)}
                    >
                      {busy === map.packId || map.removal === 'queued' ? (
                        <LoaderCircle size={16} className="spin" aria-hidden="true" />
                      ) : (
                        <Trash2 size={16} aria-hidden="true" />
                      )}
                      <span className="managed-map-delete-label">
                        {t(
                          map.removal === 'queued'
                            ? 'Deleting…'
                            : map.removal === 'failed'
                              ? 'Try again'
                              : 'Delete',
                        )}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            ) : query.q ? (
              <p role="status">{t('No maps match this name.')}</p>
            ) : !data.operatorMaps?.length ? (
              <p>{t('No managed maps installed yet.')}</p>
            ) : null}
            <OffsetPagination
              offset={query.offset}
              total={data.total}
              change={(offset) => setQuery((current) => ({ ...current, offset }))}
            />
            {Boolean(data.operatorMaps?.length) && (
              <div className="operator-map-list">
                <h4>{t('Operator-managed maps')}</h4>
                <p>
                  {t('Manual installations are managed on the server to preserve operator files.')}
                </p>
                <ul>
                  {data.operatorMaps!.map(({ map }) => (
                    <li key={map}>
                      <strong>{map}</strong>
                      <span>{t('Managed on the server')}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {!data.workerAvailable && data.maps.length > 0 && (
              <p className="managed-map-worker-note">
                {t('Start the assets service before deleting a map.')}
              </p>
            )}
          </>
        )}
      </div>
    </section>
  );
}
