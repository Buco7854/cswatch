import { t, locale } from '../i18n';
import { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useSearchParams } from 'react-router-dom';
import { Search, RefreshCw, Globe, Upload, Play, Trash2, X, ListX } from 'lucide-react';
import { api } from '../api';
import { useApp } from '../context';
import { useDeleteDemo } from '../demo-deletion';
import { captureFocusReturn, focusMovedSince, type FocusReturnContext } from '../focus-return';
import type { Demo } from '../types';
import { useDemoLibrary } from '../useDemoLibrary';
import { MapThumbnail, MatchDetails, mapName } from './MatchDetails';
import { ProviderLogo } from './ProviderBrand';
import ProviderMatches from './ProviderMatches';
import type { MatchSource } from '../match-activity';
import type { MatchActivity } from '../match-activity';
import UploadDialog from './UploadDialog';
import { MoreActions, SelectControl } from './Controls';

function returnFocus(target: HTMLElement | null, context: FocusReturnContext) {
  requestAnimationFrame(() => {
    if (
      target?.isConnected &&
      !target.closest('[inert]') &&
      !document.querySelector('dialog[open], [role="dialog"][aria-modal="true"]') &&
      !focusMovedSince(context)
    )
      target.focus({ preventScroll: true });
  });
}
export default function Library({ activity }: { activity: MatchActivity }) {
  const { user } = useApp();
  const location = useLocation();
  const [params, setParams] = useSearchParams();
  const addDemo = useRef<HTMLButtonElement>(null);
  const uploadTrigger = useRef<HTMLElement | null>(null);
  const [uploadOpen, setUploadOpen] = useState(false);
  const tabs: ('mine' | 'shared' | MatchSource)[] = ['mine', 'shared'];
  if (user?.match_sources?.faceit) tabs.push('faceit');
  if (user?.match_sources?.steam) tabs.push('steam');
  const requested = params.get('source');
  const active =
    requested === 'faceit' && tabs.includes('faceit')
      ? 'faceit'
      : requested === 'steam' && tabs.includes('steam')
        ? 'steam'
        : !requested && params.get('tab') === 'shared'
          ? 'shared'
          : 'mine';
  const unavailable = !!requested && active === 'mine';
  function selectTab(tab: typeof active) {
    if (tab === active && !unavailable) return;
    setParams(tab === 'mine' ? {} : tab === 'shared' ? { tab } : { source: tab });
  }
  const uploadRequested = params.get('upload') === '1';
  useEffect(() => {
    if (uploadRequested) {
      const focused = document.activeElement;
      uploadTrigger.current =
        focused instanceof HTMLElement && focused.matches('a[href]') ? focused : addDemo.current;
    }
    setUploadOpen(uploadRequested);
  }, [uploadRequested, location.key]);
  const steamId = params.get('steamMatch') ?? '';
  const faceitId = params.get('faceitMatch') ?? '';
  const match =
    active === 'steam' && /^[1-9]\d{0,19}$/.test(steamId)
      ? { source: 'steam' as const, id: steamId }
      : active === 'faceit' && /^[A-Za-z0-9_-]{1,128}$/.test(faceitId)
        ? { source: 'faceit' as const, id: faceitId }
        : undefined;
  const back = new URLSearchParams(params);
  back.delete('upload');
  back.delete('steamMatch');
  back.delete('faceitMatch');
  function closeUpload() {
    const focus = captureFocusReturn();
    const trigger = uploadTrigger.current;
    setUploadOpen(false);
    if (uploadRequested) setParams(back, { replace: true, state: location.state });
    returnFocus(trigger?.isConnected ? trigger : addDemo.current, focus);
  }
  return (
    <>
      <header className="page-heading">
        <h1 id="matches-heading">{t('Demo library')}</h1>
        <button
          ref={addDemo}
          className="button primary library-add"
          onClick={() => {
            uploadTrigger.current = addDemo.current;
            setUploadOpen(true);
          }}
        >
          <Upload size={16} /> {t('Add a demo')}
        </button>
      </header>
      <div
        className="library-tabs"
        role="tablist"
        aria-label={t('Match sources')}
        onKeyDown={(event) => {
          const index = tabs.indexOf(active);
          const next =
            event.key === 'Home'
              ? 0
              : event.key === 'End'
                ? tabs.length - 1
                : event.key === 'ArrowRight'
                  ? (index + 1) % tabs.length
                  : event.key === 'ArrowLeft'
                    ? (index - 1 + tabs.length) % tabs.length
                    : undefined;
          if (next === undefined) return;
          event.preventDefault();
          selectTab(tabs[next]);
          event.currentTarget.querySelectorAll('button')[next]?.focus();
        }}
      >
        {tabs.map((tab) => (
          <button
            type="button"
            key={tab}
            role="tab"
            id={'tab-' + tab}
            aria-controls={'panel-' + tab}
            aria-selected={tab === active}
            tabIndex={tab === active ? 0 : -1}
            onClick={() => selectTab(tab)}
          >
            {tab !== 'mine' && tab !== 'shared' && <ProviderLogo provider={tab} />}
            {t(
              tab === 'mine'
                ? 'My demos'
                : tab === 'shared'
                  ? 'Shared with me'
                  : tab === 'steam'
                    ? 'Steam'
                    : 'FACEIT',
            )}
          </button>
        ))}
      </div>
      {unavailable && (
        <div className="library-source-notice" role="status">
          <p>{t('This match source is unavailable for your account.')}</p>
          <Link to="/account/connections">{t('Connected accounts')}</Link>
        </div>
      )}
      {tabs.map((tab) => (
        <div
          key={tab}
          id={'panel-' + tab}
          role="tabpanel"
          aria-labelledby={'tab-' + tab}
          hidden={tab !== active}
        >
          {tab === active &&
            (tab === 'mine' || tab === 'shared' ? (
              <DemoList list={tab} />
            ) : (
              <ProviderMatches
                source={tab}
                activity={activity}
                uploadMatch={
                  uploadOpen && match?.source === tab
                    ? { id: match.id, close: closeUpload }
                    : undefined
                }
              />
            ))}
        </div>
      ))}
      {uploadOpen && !match && (
        <UploadDialog close={closeUpload} returnTo={'/library' + (back.size ? '?' + back : '')} />
      )}
    </>
  );
}

/** My demos, or the shared demos this member has opened ("Shared with me"). */
function DemoList({ list }: { list: 'mine' | 'shared' }) {
  const { user, config, notify } = useApp();
  const shared = list === 'shared';
  const [source, setSource] = useState('');
  const [search, setSearch] = useState('');
  const [deleting, setDeleting] = useState(false);
  const searchInput = useRef<HTMLInputElement>(null);
  const { demos, total, loading, error, more, load } = useDemoLibrary(
    user?.id,
    search,
    source,
    list,
  );
  const deleteDemo = useDeleteDemo();
  const latestLoad = useRef(load);
  latestLoad.current = load;
  const deletion = useRef({ active: true, pending: false });
  useEffect(() => {
    const scope = { active: true, pending: false };
    deletion.current = scope;
    setDeleting(false);
    return () => {
      scope.active = false;
    };
  }, [user?.id]);
  async function remove(demo: Demo) {
    const scope = deletion.current;
    if (!demo.owned || scope.pending) return;
    scope.pending = true;
    const focusReturn = captureFocusReturn();
    try {
      if (
        !(await deleteDemo(
          demo,
          () => scope.active,
          () => setDeleting(true),
        ))
      )
        return;
      notify(t('Demo deleted.'));
      await latestLoad.current();
      if (scope.active) returnFocus(searchInput.current, focusReturn);
    } catch (error) {
      if (scope.active) notify(t((error as Error).message));
    } finally {
      scope.pending = false;
      if (scope.active) setDeleting(false);
    }
  }
  /** Removes a shared demo from this member's list; the demo itself is untouched. */
  async function forget(demo: Demo) {
    const scope = deletion.current;
    if (demo.owned || scope.pending) return;
    scope.pending = true;
    setDeleting(true);
    const focusReturn = captureFocusReturn();
    try {
      await api('/api/shared-demos/' + demo.id, { method: 'DELETE' });
      if (!scope.active) return;
      notify(t('Removed from list.'));
      await latestLoad.current();
      if (scope.active) returnFocus(searchInput.current, focusReturn);
    } catch (error) {
      if (scope.active) notify(t((error as Error).message));
    } finally {
      scope.pending = false;
      if (scope.active) setDeleting(false);
    }
  }
  return (
    <section className="library-section" aria-labelledby="matches-heading" aria-busy={loading}>
      <div className="library-controls">
        <div className="library-sources">
          <span className="library-total">
            {t('demo_count', { count: total })}
            {more ? ' · ' + t('{{v0}} shown', { v0: demos.length }) : ''}
          </span>
          <SelectControl
            label={t('Demo source')}
            value={source || 'all'}
            onValueChange={(value) => setSource(value === 'all' ? '' : value)}
            options={[
              { value: 'all', label: t('All sources') },
              { value: 'upload', label: t('Upload') },
              { value: 'faceit', label: t('FACEIT') },
              { value: 'steam', label: t('Steam') },
            ]}
          />
        </div>
        <div className="library-tools">
          <label className="search">
            <Search size={16} aria-hidden="true" />
            <input
              ref={searchInput}
              aria-label={t('Search demos')}
              placeholder={t('Search demos')}
              value={search}
              maxLength={120}
              onChange={(event) => setSearch(event.target.value)}
            />
          </label>
          {search && (
            <button
              className="icon-button"
              aria-label={t('Clear search')}
              title={t('Clear search')}
              onClick={() => {
                setSearch('');
                searchInput.current?.focus();
              }}
            >
              <X size={16} />
            </button>
          )}
          <button
            className="icon-button"
            onClick={() => void load()}
            aria-label={t('Refresh demos')}
            title={t('Refresh demos')}
            disabled={loading}
          >
            <RefreshCw size={16} className={loading ? 'spin' : ''} />
          </button>
        </div>
      </div>
      {error && (
        <div className="inline-state" role="alert">
          <p>{t(error)}</p>
          <button className="text-button" onClick={() => void load()}>
            {t('Try again')}
          </button>
        </div>
      )}
      {demos.length ? (
        <>
          <div className="demo-table">
            <div className="demo-row table-head">
              <span>{t('Match')}</span>
              <span>{t('Source')}</span>
              <span className="rounds-heading">{t('Rounds')}</span>
              <span className="added-heading">{t('Added')}</span>
              <span className="playback-heading">{t('Status')}</span>
            </div>
            {demos.map((demo) => (
              <div className="demo-row-shell" key={demo.id}>
                <Link
                  className="demo-row"
                  to={'/watch/' + demo.id}
                  state={{ from: shared ? '/library?tab=shared' : '/library' }}
                >
                  <div className="match-name">
                    <MapThumbnail map={demo.map} />
                    <span>
                      <strong className={demo.map ? 'match-map' : undefined}>
                        {mapName(demo.map) ||
                          t(demo.status === 'ready' ? 'Unknown map' : 'Demo processing')}
                      </strong>
                      <small title={demo.name}>{demo.name}</small>
                      <MatchDetails
                        faceitLevel={demo.faceit_level}
                        performance={demo.performance}
                        score={demo.score}
                      />
                    </span>
                  </div>
                  <div className="demo-details">
                    <span className="source">
                      {t(
                        demo.source === 'faceit'
                          ? 'FACEIT'
                          : demo.source === 'steam'
                            ? 'Steam'
                            : 'Upload',
                      )}
                      {/* Private is the default; only a demo you shared carries a badge. */}
                      {demo.public && demo.owned && (
                        <small>
                          <Globe size={12} aria-hidden="true" />
                          {t(config.public_access ? 'Public' : 'Shared')}
                        </small>
                      )}
                    </span>
                    <span className="num rounds-count">
                      <span className="desktop-round-count">{demo.rounds ?? '-'}</span>
                      <span className="mobile-round-count">
                        {demo.rounds === null ? '-' : t('round_count', { count: demo.rounds })}
                      </span>
                    </span>
                    <span className="added">
                      {new Date(demo.created_at * 1000).toLocaleDateString(locale(), {
                        month: 'short',
                        day: 'numeric',
                      })}
                    </span>
                  </div>
                  <span className={'demo-state status-' + demo.status}>
                    {demo.status === 'ready' ? (
                      <>
                        {t('Watch')}
                        <Play size={15} aria-hidden="true" />
                      </>
                    ) : (
                      t(
                        demo.status === 'failed'
                          ? 'Parse failed'
                          : demo.status === 'processing'
                            ? 'Processing…'
                            : demo.status === 'uploading'
                              ? 'uploading'
                              : 'In queue',
                      )
                    )}
                  </span>
                </Link>
                {shared && !demo.owned ? (
                  <MoreActions
                    className="demo-more"
                    id={'demo-more-' + demo.id}
                    label={t('More actions for {{v0}}', { v0: demo.name })}
                    items={[
                      {
                        id: 'forget',
                        label: t('Remove from list'),
                        icon: <ListX size={16} aria-hidden="true" />,
                        disabled: deleting,
                        onSelect: () => {
                          document.getElementById('demo-more-' + demo.id)?.focus();
                          void forget(demo);
                        },
                      },
                    ]}
                  />
                ) : (
                  demo.owned && (
                    <MoreActions
                      className="demo-more"
                      id={'demo-more-' + demo.id}
                      label={t('More actions for {{v0}}', { v0: demo.name })}
                      items={[
                        {
                          id: 'delete',
                          label: t('Delete demo'),
                          icon: <Trash2 size={16} aria-hidden="true" />,
                          danger: true,
                          disabled:
                            deleting || demo.status === 'uploading' || demo.status === 'processing',
                          onSelect: () => {
                            // The confirmation returns to the row's menu button; when the row
                            // goes away, focus moves on to search.
                            document.getElementById('demo-more-' + demo.id)?.focus();
                            void remove(demo);
                          },
                        },
                      ]}
                    />
                  )
                )}
              </div>
            ))}
          </div>
          {more && (
            <button className="button load-more" disabled={loading} onClick={() => void load(true)}>
              {t(loading ? 'Loading matches…' : 'Load more demos')}
            </button>
          )}
        </>
      ) : (
        !error && (
          <div className="library-empty">
            <div>
              <h2>
                {t(
                  loading
                    ? 'Loading matches…'
                    : search || source
                      ? 'No matching demos.'
                      : shared
                        ? 'Demos others share with you appear here once you open their link.'
                        : 'No demos yet.',
                )}
              </h2>
              {!loading && (search || source || !shared) && (
                <p>
                  {t(
                    source
                      ? 'Try a different source or search.'
                      : search
                        ? 'Try a different map or match name.'
                        : 'Choose a .dem or .dem.zst file to add your first recording.',
                  )}
                </p>
              )}
            </div>
          </div>
        )
      )}
      <div className="library-meta">
        <span>
          {config.retention_days > 0
            ? t('retention_count', { count: config.retention_days })
            : t('Demos retained until deleted')}{' '}
          {t('· CS2 only')}
        </span>
      </div>
    </section>
  );
}
