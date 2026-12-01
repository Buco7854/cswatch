import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from './api';
import { firstPovTick, openingTick } from './replay-opening';
import { sample } from './sample';
import { ReplayCache, chunkIndex, validateManifest } from './replay-cache';
import type { Demo, Playback } from './types';
import type { PlaybackChunk, PlaybackManifest } from '../../shared/playback';

export function useReplay(
  id: string | undefined,
  tick: number,
  onReady: (data: Playback, first: number) => void,
  userId?: string,
  linkedTick?: number,
) {
  const [data, setData] = useState<Playback | null>(id === 'sample' ? sample : null);
  const [demo, setDemo] = useState<Demo | null>(null);
  const [error, setError] = useState('');
  const [chunkError, setChunkError] = useState('');
  const [buffering, setBuffering] = useState(false);
  const [bounds, setBounds] = useState({ first: 0, last: 0 });
  const [manifest, setManifest] = useState<PlaybackManifest | null>(null);
  const [retry, setRetry] = useState(0);
  const cache = useRef<ReplayCache | null>(null);
  const callback = useRef(onReady);
  const position = useRef(tick);
  position.current = tick;
  const previous = useRef<{ id?: string; linkedTick?: number; key: string }>(undefined);
  const identity = `${id || ''}:${userId || ''}`;
  const positionKey = 'cswatch.replay-position:' + identity;
  const [loadedFor, setLoadedFor] = useState(identity);
  const [metadataFor, setMetadataFor] = useState(identity);
  const savedPosition = useRef<{ key: string; tick: number }>(undefined);
  if (manifest && loadedFor === identity) savedPosition.current = { key: positionKey, tick };
  callback.current = onReady;

  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const prior = previous.current;
    const sameLocation = prior && prior.id === id && prior.linkedTick === linkedTick;
    const hasOpenPosition = id === 'sample' || savedPosition.current?.key === prior?.key;
    const resumeTick = sameLocation && hasOpenPosition ? position.current : undefined;
    previous.current = { id, linkedTick, key: positionKey };
    cache.current?.close();
    cache.current = null;
    setManifest(null);
    setDemo(null);
    setMetadataFor(identity);
    setError('');
    setChunkError('');
    setBuffering(false);
    setData(id === 'sample' ? sample : null);
    if (id === 'sample') {
      const first = sample.frames[0].tick;
      const last = sample.frames.at(-1)!.tick;
      const start =
        linkedTick !== undefined && Number.isSafeInteger(linkedTick)
          ? linkedTick
          : (resumeTick ?? 400);
      setBounds({ first, last });
      setLoadedFor(identity);
      callback.current(sample, Math.max(first, Math.min(last, start)));
      return () => controller.abort();
    }
    const options = { signal: controller.signal };
    let savedTick: number | undefined;
    try {
      const saved = sessionStorage.getItem(positionKey);
      if (saved && /^\d+$/.test(saved)) savedTick = Number(saved);
    } catch {}
    async function load() {
      try {
        const detail = await api<Demo>(`/api/demos/${id}`, options);
        if (controller.signal.aborted) return;
        setDemo(detail);
        if (detail.status !== 'ready') {
          // A one-row read: the viewer opens within a second of the parser finishing.
          if (detail.status !== 'failed') timer = setTimeout(load, 1000);
          return;
        }
        const replay = await api<PlaybackManifest>(`/api/demos/${id}/playback`, options);
        if (controller.signal.aborted) return;
        const metadata = validateManifest(replay);
        const next = new ReplayCache(metadata, (index, signal) =>
          api<PlaybackChunk>(`/api/demos/${id}/playback/chunks/${index}`, { signal }),
        );
        cache.current = next;
        const requested = linkedTick ?? resumeTick ?? savedTick;
        const start = openingTick(metadata, requested);
        const initial = await next.at(start);
        if (controller.signal.aborted) {
          next.close();
          return;
        }
        setData(initial);
        setBounds({ first: metadata.firstTick, last: metadata.lastTick });
        setManifest(metadata);
        setLoadedFor(identity);
        callback.current(initial, requested === undefined ? firstPovTick(initial, start) : start);
      } catch (e) {
        if (!controller.signal.aborted) setError((e as Error).message);
      }
    }
    void load();
    return () => {
      controller.abort();
      clearTimeout(timer);
      cache.current?.close();
      cache.current = null;
    };
  }, [id, userId, linkedTick]);

  useEffect(() => {
    if (!id || id === 'sample' || !manifest || loadedFor !== identity) return;
    function save() {
      const value = savedPosition.current;
      if (value?.key !== positionKey) return;
      try {
        sessionStorage.setItem(positionKey, String(Math.floor(value.tick)));
      } catch {}
    }
    window.addEventListener('pagehide', save);
    return () => {
      window.removeEventListener('pagehide', save);
      save();
    };
  }, [id, manifest, loadedFor, identity, positionKey]);

  const index = manifest ? chunkIndex(manifest, tick) : -1;
  useEffect(() => {
    const current = cache.current;
    if (!current || !manifest || index < 0 || loadedFor !== identity) return;
    let disposed = false,
      timer: ReturnType<typeof setTimeout> | undefined;
    setBuffering(!current.has(tick));
    setChunkError('');
    // A wait, never a stop: a failed slice is asked for again (1, 2, 4, then every 8 s) for as
    // long as this moment is needed, and playback the viewer left running continues once it
    // arrives. "Try again" asks at once; a seek elsewhere ends this wait.
    const attempt = (failures: number) => {
      void current
        .at(position.current)
        .then((next) => {
          if (!disposed && cache.current === current) {
            setData(next);
            setChunkError('');
            setBuffering(false);
          }
        })
        .catch((e) => {
          if (disposed || cache.current !== current || e.name === 'AbortError') return;
          setChunkError('This moment could not be loaded. Check your connection and try again.');
          setBuffering(true);
          timer = setTimeout(() => attempt(failures + 1), Math.min(8000, 1000 * 2 ** failures));
        });
    };
    attempt(0);
    return () => {
      disposed = true;
      clearTimeout(timer);
    };
  }, [manifest, index, retry, identity, loadedFor]);

  const availableUntil = useCallback(
    (at: number) => {
      if (loadedFor !== identity) return at;
      return cache.current ? cache.current.readyUntil(at) : (data?.frames.at(-1)?.tick ?? at);
    },
    [identity, loadedFor, data],
  );
  const currentData = loadedFor === identity ? cache.current?.peek(tick) || data : null;
  const missingCurrent = Boolean(manifest && loadedFor === identity && !cache.current?.has(tick));
  return {
    data: currentData,
    demo: metadataFor === identity ? demo : null,
    setDemo,
    error,
    chunkError,
    buffering: buffering || missingCurrent,
    availableUntil,
    ...bounds,
    retryChunk: () => setRetry((n) => n + 1),
  };
}
