import { useSyncExternalStore } from 'react';
import { Download, Trash2 } from 'lucide-react';
import { Link, useLocation } from 'react-router-dom';
import { faceitRoomUrl, steamMatchLink } from '../provider-match-links';
import { folderPicker } from '../steam-replay-folder';
import type { useSteamReplayImport } from '../useSteamReplayImport';
import { locale, t } from '../i18n';
import type { MatchActivity, MatchDemo, ProviderMatch, MatchSource } from '../match-activity';
import { MapThumbnail, MatchDetails, mapName } from './MatchDetails';
import { MoreActions, type MenuAction } from './Controls';

function matchLabel(source: MatchSource, id: string) {
  return t(source === 'steam' ? 'Steam match {{v0}}' : 'FACEIT match {{v0}}', { v0: id });
}

function statusLabel(status: string) {
  return t(
    status === 'ready'
      ? 'Ready'
      : status === 'failed'
        ? 'Parse failed'
        : status === 'processing'
          ? 'Processing…'
          : 'In queue',
  );
}

function OpenDemo({
  demo,
  returnTo,
  label,
}: {
  demo: MatchDemo;
  returnTo: string;
  label?: string;
}) {
  const location = useLocation();
  return (
    <Link
      className="button small match-open"
      to={'/watch/' + demo.id}
      state={{ from: returnTo, fromState: location.state }}
    >
      {label ?? t('Open')}
      <span className={'match-demo-state status-' + demo.status}>{statusLabel(demo.status)}</span>
    </Link>
  );
}

export function MatchRow({
  source,
  match,
  activity,
  canDownload,
  returnTo,
  inspect,
  download,
  steamImport,
  serverImport,
  remove,
}: {
  source: MatchSource;
  match: ProviderMatch;
  activity: MatchActivity;
  canDownload: boolean;
  returnTo: string;
  inspect: (id: string) => void;
  download: (id: string, resource: string) => void;
  steamImport?: ReturnType<typeof useSteamReplayImport>;
  serverImport?: (id: string) => void;
  /** Deletes one of the member's imported demos for this match. */
  remove?: (key: string, demo: MatchDemo, name: string) => void;
}) {
  const location = useLocation();
  const id = match.match_id;
  const key = source === 'faceit' ? id : 'steam:' + id;
  const state = useSyncExternalStore(activity.subscribe, () => activity.get(key));
  const steamLink = source === 'steam' ? steamMatchLink(id, match.share_code) : undefined;
  const replay = steamLink && folderPicker() ? steamLink.identity : undefined;
  const feedback = steamImport?.feedback?.id === id ? steamImport.feedback : undefined;
  const canImportOnServer = Boolean(serverImport && match.share_code);
  const folderPending = feedback && feedback.phase !== 'error';
  const demos =
    state?.added && !match.demos.some((demo) => demo.id === state.added!.id)
      ? [state.added, ...match.demos]
      : match.demos;
  const unavailable = Boolean(state?.unavailable || match.no_demo);
  // A member can always pair their own file, whether or not an automatic download exists.
  const needsDemo = demos.every((demo) => demo.status === 'failed');
  const ready = match.demos.filter((demo) => demo.status === 'ready');
  const recorded = ready.length === 1 ? ready[0] : undefined;
  const map = match.map ?? recorded?.map;
  const time = match.played_at;
  const title = match.teams?.some((team) => team.name)
    ? match.teams.map((team) => team.name ?? t('Unknown team')).join(t(' vs '))
    : matchLabel(source, id);
  const scores =
    match.teams?.length === 2 && match.teams.every((team) => team.score !== null)
      ? match.teams.map((team) => team.score)
      : undefined;
  const upload = new URLSearchParams(returnTo.split('?')[1]);
  upload.set('upload', '1');
  upload.set(source === 'steam' ? 'steamMatch' : 'faceitMatch', id);

  const busy = !!state?.busy;
  const openable = demos.filter((demo) => demo.status !== 'failed');
  const failedOnly = demos.length > 0 && !openable.length;
  const demoLabel = (demo: MatchDemo) =>
    demos.length > 1 && demo.map
      ? t('Open {{v0}}', { v0: demo.map.replace(/^de_/, '') })
      : t('Open');
  const uploadTo =
    needsDemo && (source === 'faceit' || match.share_code) ? '/library?' + upload : undefined;
  const uploadLabel = t(
    source === 'steam'
      ? replay || canImportOnServer
        ? 'Upload this demo'
        : 'Import'
      : 'Upload demo',
  );
  const faceitDownload = source === 'faceit' && canDownload && !unavailable;
  const folderImport = replay && steamImport && needsDemo;
  const waitingForCs2 = Boolean(steamLink && feedback?.phase === 'download');
  // The row's one visible action, then everything else in its menu.
  let primary:
    'cs2' | 'open' | 'server-import' | 'folder-import' | 'faceit-download' | 'upload' | undefined;
  if (waitingForCs2) primary = 'cs2';
  else if (openable.length) primary = 'open';
  else if (canImportOnServer && needsDemo) primary = 'server-import';
  else if (folderImport) primary = 'folder-import';
  else if (faceitDownload) primary = 'faceit-download';
  else if (uploadTo) primary = 'upload';
  const main =
    primary === 'cs2' && steamLink ? (
      <a
        className="button small"
        onClick={(event) => {
          if (event.isTrusted) steamImport?.download(id);
        }}
        href={steamLink.url}
      >
        <Download size={16} aria-hidden="true" /> {t('Download in CS2')}
      </a>
    ) : primary === 'open' ? (
      <OpenDemo demo={openable[0]} returnTo={returnTo} label={demoLabel(openable[0])} />
    ) : primary === 'server-import' ? (
      <button
        className="button small"
        disabled={busy || !!folderPending}
        onClick={() => serverImport?.(id)}
      >
        {t('Import')}
      </button>
    ) : primary === 'folder-import' && replay && steamImport ? (
      <button
        className="button small"
        disabled={steamImport.busy || busy}
        onClick={() => void steamImport.start(replay)}
      >
        {t('Import')}
      </button>
    ) : primary === 'faceit-download' ? (
      <button className="button small" disabled={busy} onClick={() => inspect(id)}>
        <Download size={16} aria-hidden="true" />
        {t(demos.length ? 'More demo files' : 'Download')}
      </button>
    ) : primary === 'upload' && uploadTo ? (
      <Link className="button small" to={uploadTo} state={location.state}>
        {uploadLabel}
      </Link>
    ) : null;
  const menu: MenuAction[] = [
    ...demos
      .filter((demo) => primary !== 'open' || demo !== openable[0])
      .map((demo) => ({
        id: 'open-' + demo.id,
        label: demoLabel(demo) + ' · ' + statusLabel(demo.status),
        to: '/watch/' + demo.id,
        state: { from: returnTo, fromState: location.state },
      })),
    ...(primary !== 'folder-import' && folderImport
      ? [
          {
            id: 'folder-import',
            label: t(canImportOnServer ? 'Import from folder' : 'Import'),
            onSelect: () => void steamImport.start(replay),
            disabled: steamImport.busy || busy,
          },
        ]
      : []),
    ...(primary !== 'faceit-download' && faceitDownload
      ? [
          {
            id: 'faceit-download',
            label: t(demos.length ? 'More demo files' : 'Download'),
            icon: <Download size={16} aria-hidden="true" />,
            onSelect: () => inspect(id),
            disabled: busy,
          },
        ]
      : []),
    ...(primary !== 'upload' && uploadTo
      ? [{ id: 'upload', label: uploadLabel, to: uploadTo, state: location.state }]
      : []),
    ...(primary !== 'cs2' && steamLink
      ? [
          {
            id: 'cs2',
            label: t('Download in CS2'),
            icon: <Download size={16} aria-hidden="true" />,
            href: steamLink.url,
          },
        ]
      : []),
    ...(source === 'faceit'
      ? [
          {
            id: 'faceit-room',
            label: t('Open on FACEIT'),
            href: faceitRoomUrl(id),
            newTab: true,
            separatorBefore: true,
          },
        ]
      : []),
    // The member's imported demos can be deleted here as in My demos; the row then
    // offers its import again.
    ...(remove
      ? demos.map((demo, index) => ({
          id: 'delete-' + demo.id,
          label: t('Delete demo') + (demos.length > 1 && demo.map ? ' · ' + mapName(demo.map) : ''),
          icon: <Trash2 size={16} aria-hidden="true" />,
          danger: true,
          separatorBefore: index === 0,
          disabled: busy || demo.status === 'processing' || demo.status === 'uploading',
          onSelect: () => remove(key, demo, title),
        }))
      : []),
  ];

  return (
    <li className="provider-match-row" data-outcome={match.result ?? undefined}>
      <div className="provider-match-identity">
        <MapThumbnail map={map} />
        <div className="provider-match-info">
          <strong>{title}</strong>
          <div className="provider-match-meta">
            {scores?.length === 2 && (
              <span className="provider-match-score">{scores.join('–')}</span>
            )}
            {match.result && (
              <span className="provider-match-result" data-outcome={match.result}>
                {t(match.result === 'win' ? 'Win' : 'Loss')}
              </span>
            )}
            {match.competition && <span>{match.competition}</span>}
            {time != null && (
              <time dateTime={new Date(time * 1000).toISOString()}>
                {new Date(time * 1000).toLocaleDateString(locale(), { dateStyle: 'medium' })}
              </time>
            )}
            <span className="match-map">{mapName(map) || t('Unknown map')}</span>
          </div>
          <MatchDetails
            performance={recorded?.performance}
            faceitLevel={match.faceit_level}
            score={scores ? undefined : recorded?.score}
          />
        </div>
      </div>
      <div className="provider-match-actions">
        {failedOnly && <span className="status-label status-failed">{statusLabel('failed')}</span>}
        {main}
        <MoreActions label={t('More actions for {{v0}}', { v0: title })} items={menu} />
      </div>
      {feedback && (
        <div className="provider-match-feedback steam-import-feedback">
          <span
            className={feedback.phase === 'error' ? 'error' : undefined}
            role={feedback.phase === 'error' ? 'alert' : 'status'}
          >
            {feedback.message}
          </span>
          {feedback.phase !== 'error' && (
            <button className="button" onClick={steamImport?.cancel}>
              {t('Cancel')}
            </button>
          )}
        </div>
      )}
      {(state?.busy || unavailable) && (
        <p className="provider-match-feedback" role="status">
          {t(
            unavailable
              ? 'No demo available'
              : state?.busy === 'details'
                ? 'Checking demo files…'
                : 'Downloading…',
          )}
        </p>
      )}
      {state?.error && (
        <p className="provider-match-feedback error" role="alert">
          {t(state.error)}
        </p>
      )}
      {!!state?.files?.length && (
        <div className="provider-match-files">
          <strong>{t('Choose a demo file')}</strong>
          <div className="provider-match-actions">
            {state.files.map((file) => {
              const demo = demos.find((entry) => entry.id === file.demo?.id) ?? file.demo;
              const label = t('Demo file {{v0}}', { v0: file.file });
              return demo ? (
                <OpenDemo key={file.id} demo={demo} label={label} returnTo={returnTo} />
              ) : (
                <button
                  className="button"
                  key={file.id}
                  disabled={!!state.busy}
                  onClick={() => download(id, file.id)}
                >
                  {label}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </li>
  );
}
