import type { MatchSource } from '../match-activity';
import { t } from '../i18n';
import { useEffect, useId, useRef, useState } from 'react';
import { ArrowUpRight, Download, FileUp, LockKeyhole } from 'lucide-react';
import { useLocation, useNavigate } from 'react-router-dom';
import { prepareGuestUpload, uploadFile } from '../api';
import { faceitRoomUrl, steamMatchLink } from '../provider-match-links';
import { useApp } from '../context';
import './upload.css';

export type UploadMatch = { source: MatchSource; id: string; shareCode?: string | null };

export default function Upload({
  compact = false,
  match,
  returnTo,
}: {
  compact?: boolean;
  match?: UploadMatch;
  returnTo?: string;
}) {
  const { config, user, signIn, refresh } = useApp();
  const steam = match?.source === 'steam';
  const faceit = match?.source === 'faceit';
  const steamLink = steam ? steamMatchLink(match.id, match.shareCode) : undefined;
  const nav = useNavigate();
  const location = useLocation();
  const input = useRef<HTMLInputElement>(null);
  const pending = useRef<AbortController | null>(null);
  const mounted = useRef(true);
  const hint = useId();
  const [busy, setBusy] = useState(false),
    [progress, setProgress] = useState(0),
    [error, setError] = useState(''),
    [drag, setDrag] = useState(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      pending.current?.abort();
    };
  }, []);
  function chooseFile() {
    if (!busy) {
      if (user || config.guest_uploads_enabled) input.current?.click();
      else signIn();
    }
  }
  async function upload(file?: File) {
    if (!user && !config.guest_uploads_enabled) {
      signIn();
      return;
    }
    if (!file || busy || pending.current) return;
    setError('');
    const supported =
      /\.dem(\.zst)?$/i.test(file.name) ||
      (steam && /\.dem\.bz2$/i.test(file.name)) ||
      (faceit && /\.dem\.gz$/i.test(file.name));
    if (!supported) {
      setError(
        t(
          steam
            ? 'Choose a .dem, .dem.zst or .dem.bz2 file.'
            : faceit
              ? 'Choose a .dem, .dem.zst or .dem.gz file.'
              : /\.(?:bz2|gz|zip|rar|7z)$/i.test(file.name)
                ? 'Extract this download first, then choose its .dem file. You can upload .dem.zst directly.'
                : 'Choose a .dem or .dem.zst file.',
        ),
      );
      return;
    }
    if (file.size > config.max_upload_mb * 1024 ** 2) {
      setError(t('Maximum file size is {{v0}} MB.', { v0: config.max_upload_mb }));
      return;
    }
    setBusy(true);
    setProgress(0);
    const controller = new AbortController();
    pending.current = controller;
    try {
      let session: { csrf: string; expires_at: number } | undefined;
      if (!user) {
        session = await prepareGuestUpload(controller.signal);
        if (session === undefined) {
          await refresh();
          return;
        }
        if (!session || typeof session.csrf !== 'string' || !session.csrf)
          throw new Error(t('Could not start a private upload. Try again.'));
      }
      if (controller.signal.aborted || !mounted.current) return;
      const result = await uploadFile(
        file,
        (value) => {
          if (mounted.current && !controller.signal.aborted) setProgress(value);
        },
        controller.signal,
        session?.csrf,
        match,
      );
      if (controller.signal.aborted || !mounted.current) return;
      // The guest cookie already exists. Update the app's CSRF with the current
      // session before navigation so the viewer's owner actions can use it.
      if (session) await refresh().catch(() => {});
      if (controller.signal.aborted || !mounted.current) return;
      nav('/watch/' + result.id, {
        state: { from: returnTo ?? (user ? '/library' : '/'), fromState: location.state },
      });
    } catch (e) {
      if (mounted.current && !controller.signal.aborted) setError((e as Error).message);
    } finally {
      if (pending.current === controller) pending.current = null;
      if (mounted.current && !controller.signal.aborted) {
        setBusy(false);
        if (input.current) input.current.value = '';
      }
    }
  }
  const uploadStatus =
    progress === 100 ? t('Adding to processing queue…') : t('Uploading {{v0}}%', { v0: progress });
  return (
    <section
      className="upload-panel"
      aria-labelledby={compact ? undefined : 'upload-title'}
      aria-label={compact ? t('Choose a CS2 demo') : undefined}
    >
      {!compact && <h2 id="upload-title">{t('Upload a demo')}</h2>}
      {match && (
        <div className="paired-upload-guide">
          <strong>
            {t(steam ? 'Steam match {{v0}}' : 'FACEIT match {{v0}}', { v0: match.id })}
          </strong>
          <p>
            {t(
              steam
                ? 'Download this match in CS2, then choose its demo from game/csgo/replays.'
                : 'Download the demo from this FACEIT match room, then choose the file here.',
            )}
          </p>
          {steam ? (
            steamLink && (
              <a className="button" href={steamLink.url}>
                <Download size={16} aria-hidden="true" /> {t('Download in CS2')}
              </a>
            )
          ) : (
            <a className="button" href={faceitRoomUrl(match.id)} target="_blank" rel="noreferrer">
              {t('Open on FACEIT')} <ArrowUpRight size={16} aria-hidden="true" />
            </a>
          )}
        </div>
      )}
      <div
        className={'demo-drop-target' + (drag ? ' is-dragging' : '')}
        onDragOver={(event) => {
          event.preventDefault();
          if (!busy) setDrag(true);
        }}
        onDragLeave={(event) => {
          if (
            !(event.relatedTarget instanceof Node) ||
            !event.currentTarget.contains(event.relatedTarget)
          )
            setDrag(false);
        }}
        onDrop={(event) => {
          event.preventDefault();
          setDrag(false);
          void upload(event.dataTransfer.files[0]);
        }}
      >
        <button
          type="button"
          className="demo-file-picker"
          disabled={busy}
          aria-describedby={hint}
          onClick={chooseFile}
        >
          <span className="demo-file-action">
            <FileUp size={18} aria-hidden="true" />
            {t('Choose demo file')}
          </span>
        </button>
        {busy ? (
          <div className="demo-upload-status" id={hint}>
            <span role="status">{uploadStatus}</span>
            <progress max={100} value={progress} aria-label={t('Upload progress')} />
          </div>
        ) : (
          <p className="demo-file-hint" id={hint}>
            {t(
              steam
                ? 'Drop a .dem, .dem.zst or .dem.bz2 file · {{size}} MB max'
                : faceit
                  ? 'Drop a .dem, .dem.zst or .dem.gz file · {{size}} MB max'
                  : 'Drop a .dem or .dem.zst file · {{size}} MB max',
              {
                size: config.max_upload_mb,
              },
            )}
          </p>
        )}
      </div>
      <input
        ref={input}
        type="file"
        accept={steam ? '.dem,.zst,.bz2' : faceit ? '.dem,.zst,.gz' : '.dem,.zst'}
        hidden
        aria-label={t('Choose a CS2 demo')}
        onChange={(e) => void upload(e.target.files?.[0])}
        disabled={busy}
      />
      {error && (
        <p role="alert" className="error demo-upload-error">
          {t(error)}
        </p>
      )}
      {(!compact || busy) && (
        <p className="demo-upload-note">
          {!busy && <LockKeyhole size={15} aria-hidden="true" />}
          {t(
            busy
              ? compact
                ? 'Keep this window open.'
                : 'Closing this dialog cancels the upload.'
              : 'Private by default.',
          )}
        </p>
      )}
    </section>
  );
}
