import type { SharedGameplaySoundCatalog } from '../../shared/gameplay-sounds';
import { gameplayAudioLimits, inspectGameplayAudio } from '../../shared/gameplay-sound-files.mjs';

const MiB = 1024 ** 2;
/** Shared container preflight runs before the browser's native decoder. */
export function validateSoundPCM(
  bytes: Uint8Array,
  item: SharedGameplaySoundCatalog['items'][string],
) {
  const actual = inspectGameplayAudio(bytes);
  if (
    bytes.byteLength !== item.bytes ||
    actual.mime !== item.mime ||
    actual.sampleRate !== item.sampleRate ||
    actual.channels !== item.channels ||
    Math.abs(actual.durationMs - item.durationMs) > 0.01
  )
    throw new Error('PCM descriptor mismatch');
}
/** The decoded form of a bank sample at the viewer's output rate: float samples per channel. */
export const decodedSoundLimits = Object.freeze({
  durationSeconds: gameplayAudioLimits.durationMs / 1000 + 0.02,
  bytes:
    Math.ceil((gameplayAudioLimits.durationMs / 1000 + 0.02) * gameplayAudioLimits.sampleRate) *
    gameplayAudioLimits.channels *
    4,
  // Samples fetched, checked and decoded at the same time, and queued requests waiting.
  decodes: 4,
  pending: 48,
  cacheBytes: 32 * MiB,
});

/** Private viewer cache: a few decodes at a time, nearest-due first, a bounded queue and LRU
 * memory. Samples decode at the output rate without the live context, so the upcoming window
 * can be ready before the first play. Canceled generations cannot publish decoded buffers or
 * retain a previous identity; a retarget drops only the queued requests of a previous window. */
export class GameplaySoundBuffers {
  private cache = new Map<string, AudioBuffer>();
  private pending = new Map<string, Promise<AudioBuffer>>();
  private failed = new Set<string>();
  private controllers = new Set<AbortController>();
  private active = 0;
  private waiting: { id: string; queue: number; wake: () => void }[] = [];
  // When each pending sample is first needed, on the performance.now() clock.
  private due = new Map<string, number>();
  private generation = 0;
  private queue = 0;
  private bytes = 0;
  private closed = false;
  private decoder: BaseAudioContext | null = null;
  constructor(
    private catalog: SharedGameplaySoundCatalog,
    private context: () => AudioContext | null,
  ) {}
  updateCatalog(catalog: SharedGameplaySoundCatalog) {
    this.catalog = catalog;
  }
  /** Decoded and ready now, without waiting. */
  ready(id: string) {
    return this.cache.has(id);
  }
  private decodingContext() {
    if (this.decoder) return this.decoder;
    // An offline context decodes at the output rate before any user gesture.
    if (typeof OfflineAudioContext !== 'undefined')
      try {
        return (this.decoder = new OfflineAudioContext(1, 1, gameplayAudioLimits.sampleRate));
      } catch {}
    return this.context();
  }
  private next() {
    // The waiting request whose sample is due first takes the free slot.
    let best = -1;
    for (let i = 0; i < this.waiting.length; i++)
      if (
        best < 0 ||
        (this.due.get(this.waiting[i].id) ?? Infinity) <
          (this.due.get(this.waiting[best].id) ?? Infinity)
      )
        best = i;
    if (best >= 0) this.waiting.splice(best, 1)[0].wake();
  }
  /** Decode ahead: queue the sample for `due` unless it is ready, failed or the queue is full. */
  warm(id: string, due: number) {
    if (this.cache.has(id) || this.failed.has(id) || !this.catalog.items[id] || this.closed) return;
    if (!this.pending.has(id) && this.pending.size >= decodedSoundLimits.pending) return;
    void this.get(id, due).catch(() => {});
  }
  get(id: string, due = performance.now()): Promise<AudioBuffer> {
    const cached = this.cache.get(id);
    if (cached) {
      this.cache.delete(id);
      this.cache.set(id, cached);
      return Promise.resolve(cached);
    }
    if (due < (this.due.get(id) ?? Infinity)) this.due.set(id, due);
    const existing = this.pending.get(id);
    if (existing) return existing;
    const item = this.catalog.items[id];
    if (
      !item ||
      this.closed ||
      this.failed.has(id) ||
      this.pending.size >= decodedSoundLimits.pending
    ) {
      if (!this.pending.has(id)) this.due.delete(id);
      return Promise.reject(new Error('Game sound unavailable'));
    }
    const generation = this.generation,
      queue = this.queue;
    const promise = (async () => {
      // A wake-up does not reserve capacity against a newly arriving request.
      while (this.active >= decodedSoundLimits.decodes) {
        await new Promise<void>((wake) => this.waiting.push({ id, queue, wake }));
        if (this.closed || generation !== this.generation || queue !== this.queue)
          throw new DOMException('Sound canceled', 'AbortError');
      }
      if (this.closed || generation !== this.generation || queue !== this.queue)
        throw new DOMException('Sound canceled', 'AbortError');
      this.active++;
      const controller = new AbortController();
      this.controllers.add(controller);
      const deadline = setTimeout(() => controller.abort(), 10000);
      try {
        let response!: Response;
        for (let attempt = 0; attempt < 3; attempt++) {
          response = await fetch(item.url, {
            signal: controller.signal,
            credentials: 'same-origin',
            redirect: 'error',
          });
          if (![429, 503].includes(response.status) || attempt === 2) break;
          await response.body?.cancel().catch(() => {});
          const seconds = Number(response.headers.get('Retry-After'));
          const delay =
            Number.isFinite(seconds) && seconds > 0
              ? Math.min(2000, seconds * 1000)
              : 200 * 3 ** attempt;
          await new Promise<void>((resolve, reject) => {
            const abort = () => {
              clearTimeout(timer);
              controller.signal.removeEventListener('abort', abort);
              reject(new DOMException('Sound canceled', 'AbortError'));
            };
            const timer = setTimeout(() => {
              controller.signal.removeEventListener('abort', abort);
              resolve();
            }, delay);
            controller.signal.addEventListener('abort', abort, { once: true });
            if (controller.signal.aborted) abort();
          });
        }
        if (
          !response.ok ||
          (response.headers.get('Content-Type') || '').split(';')[0] !== item.mime ||
          Number(response.headers.get('Content-Length')) > item.bytes
        )
          throw new Error('Game sound download failed');
        // A declared, uncompressed length within the bound is enforced by the browser's framing,
        // so the body is read in one step; otherwise it streams under the same bound. One step
        // matters on a device whose main thread is mostly busy: each read waits for a turn.
        const declared = Number(response.headers.get('Content-Length') ?? NaN);
        const encoding = (response.headers.get('Content-Encoding') || 'identity').toLowerCase();
        let bytes: Uint8Array<ArrayBuffer>;
        if (Number.isSafeInteger(declared) && declared === item.bytes && encoding === 'identity')
          bytes = new Uint8Array(await response.arrayBuffer());
        else {
          const reader = response.body?.getReader();
          if (!reader) throw new Error('Missing sound bytes');
          const parts: Uint8Array[] = [];
          let length = 0;
          try {
            while (true) {
              const result = await reader.read();
              if (result.done) break;
              length += result.value.length;
              if (length > item.bytes) throw new Error('Sound exceeds its bound');
              parts.push(result.value);
            }
          } catch (error) {
            await reader.cancel().catch(() => {});
            throw error;
          } finally {
            reader.releaseLock();
          }
          bytes = new Uint8Array(length);
          let offset = 0;
          for (const part of parts) {
            bytes.set(part, offset);
            offset += part.length;
          }
        }
        if (bytes.byteLength !== item.bytes) throw new Error('Incomplete sound');
        validateSoundPCM(bytes, item);
        const digest = await crypto.subtle.digest('SHA-256', bytes.buffer);
        if (
          [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('') !==
          item.sha256
        )
          throw new Error('Sound content mismatch');
        const context = this.decodingContext();
        if (!context || generation !== this.generation || this.closed)
          throw new DOMException('Sound canceled', 'AbortError');
        const buffer = await context.decodeAudioData(bytes.buffer);
        if (
          buffer.duration > decodedSoundLimits.durationSeconds ||
          Math.abs(buffer.duration - item.durationMs / 1000) > 0.02 ||
          buffer.numberOfChannels !== item.channels ||
          buffer.sampleRate !== gameplayAudioLimits.sampleRate ||
          buffer.length * buffer.numberOfChannels * 4 > decodedSoundLimits.bytes
        )
          throw new Error('Decoded sound exceeds its bound');
        if (generation !== this.generation || this.closed)
          throw new DOMException('Sound canceled', 'AbortError');
        const size = buffer.length * buffer.numberOfChannels * 4;
        while (this.bytes + size > decodedSoundLimits.cacheBytes && this.cache.size) {
          const [key, old] = this.cache.entries().next().value!;
          this.cache.delete(key);
          this.bytes -= old.length * old.numberOfChannels * 4;
        }
        this.cache.set(id, buffer);
        this.bytes += size;
        return buffer;
      } finally {
        clearTimeout(deadline);
        this.controllers.delete(controller);
        this.active--;
        this.next();
      }
    })()
      .catch((error) => {
        if (!this.closed && generation === this.generation && error?.name !== 'AbortError')
          this.failed.add(id);
        throw error;
      })
      .finally(() => {
        if (this.pending.get(id) === promise) {
          this.pending.delete(id);
          this.due.delete(id);
        }
      });
    this.pending.set(id, promise);
    return promise;
  }
  /** A seek or pause: queued requests of the previous window give up their place; the two
   * decodes in progress finish into the cache. */
  retarget() {
    this.queue++;
    // Synchronously, so a request for the new window never joins a request being dropped.
    for (const { id } of this.waiting) this.pending.delete(id);
    for (const { wake } of this.waiting.splice(0)) wake();
    this.due.clear();
  }
  cancel() {
    this.generation++;
    for (const controller of this.controllers) controller.abort();
    for (const { wake } of this.waiting.splice(0)) wake();
    this.pending.clear();
    this.due.clear();
  }
  close() {
    this.closed = true;
    this.cancel();
    this.cache.clear();
    this.failed.clear();
    this.bytes = 0;
  }
}
