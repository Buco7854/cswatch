import { createHash } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { cueTiming, lateCueLimits, LateStartGate } from '../src/late-cues';
import { warmWindow, warmLimits } from '../src/gameplay-audio-timeline';
import { decodedSoundLimits, GameplaySoundBuffers } from '../src/gameplay-sound-buffers';
import type { GameplaySoundCue, SharedGameplaySoundCatalog } from '../../shared/gameplay-sounds';

// Rules for recorded cues whose sample is ready after the cue was due, and the decode-ahead
// cache that keeps that rare. Pure logic: no browser.

test('a sample ready in time starts at its cue; a late one starts at its elapsed offset', () => {
  // Ready 0.4 s before the cue.
  expect(cueTiming({ start: 10, now: 9.6, duration: 1.2, rate: 1, loop: false })).toEqual({
    at: 10,
    offset: 0,
    late: false,
  });
  // Within the tolerance it plays from its elapsed offset, as before.
  const near = cueTiming({ start: 10, now: 10.05, duration: 1.2, rate: 1, loop: false });
  expect(near).toMatchObject({ at: 10.05, late: false });
  expect((near as { offset: number }).offset).toBeCloseTo(0.05, 9);
  // 0.5 s late: skip only the half second that has passed, start now.
  const late = cueTiming({ start: 10, now: 10.5, duration: 1.2, rate: 1, loop: false });
  expect(late).toMatchObject({ at: 10.5, late: true });
  expect((late as { offset: number }).offset).toBeCloseTo(0.5, 9);
  // At 2× the sample has advanced twice as far.
  const fast = cueTiming({ start: 10, now: 10.5, duration: 1.2, rate: 2, loop: false });
  expect((fast as { offset: number }).offset).toBeCloseTo(1, 9);
});

test('a cue is dropped only once it would already be over', () => {
  expect(cueTiming({ start: 10, now: 11.15, duration: 1.2, rate: 1, loop: false })).toMatchObject({
    late: true,
  });
  // Less than the minimum tail left: over.
  expect(cueTiming({ start: 10, now: 11.19, duration: 1.2, rate: 1, loop: false })).toEqual({
    drop: 'over',
  });
  expect(cueTiming({ start: 10, now: 11.2, duration: 1.2, rate: 1, loop: false })).toEqual({
    drop: 'over',
  });
  expect(cueTiming({ start: 10, now: 10.7, duration: 1.2, rate: 2, loop: false })).toEqual({
    drop: 'over',
  });
  // A recorded stop that has passed ends the cue, loop or not.
  expect(
    cueTiming({ start: 10, now: 10.3, duration: 1.2, rate: 1, loop: false, end: 10.3 }),
  ).toEqual({ drop: 'over' });
  // A loop resumes at its offset within the sample until its recorded stop.
  const loop = cueTiming({ start: 10, now: 13.5, duration: 1.2, rate: 1, loop: true, end: 20 });
  expect(loop).toMatchObject({ at: 13.5 });
  expect((loop as { offset: number }).offset).toBeCloseTo(3.5 % 1.2, 9);
});

test('late starts never stack: the newest cue of each sound and actor, a few at a time', () => {
  const gate = new LateStartGate();
  // A stall makes ten shots of one spray and three other sounds ready at the same moment.
  const spray = Array.from({ length: 10 }, (_, i) => ({
    key: 'ak47-fire:7',
    elapsed: 1 - i * 0.1,
  }));
  const others = [
    { key: 'footstep:7', elapsed: 0.6 },
    { key: 'ak47-fire:9', elapsed: 0.3 },
    { key: 'reload:7', elapsed: 0.9 },
  ];
  const admitted = [...gate.admit([...spray, ...others], 50)];
  // Only the newest shot of the spray (0.1 s late), then the nearest other sounds.
  expect(admitted.length).toBe(lateCueLimits.batch);
  expect(admitted).toContain(9);
  expect(admitted).toContain(11);
  expect(admitted).toContain(10);
  expect(admitted).not.toContain(12);
  // The window bound holds across batches finishing within it.
  const more = gate.admit(
    Array.from({ length: 6 }, (_, i) => ({ key: `k${i}`, elapsed: 0.2 })),
    50.1,
  );
  expect(more.size).toBe(lateCueLimits.perWindow - lateCueLimits.batch);
  expect(gate.admit([{ key: 'x', elapsed: 0.2 }], 50.2).size).toBe(0);
  // Once the window has passed, late cues start again.
  expect(gate.admit([{ key: 'x', elapsed: 0.2 }], 50.1 + lateCueLimits.window).size).toBe(1);
});

const cue = (tick: number, soundId: string, extra: Partial<GameplaySoundCue> = {}) =>
  ({
    id: `${soundId}-${tick}`,
    tick,
    soundId,
    category: 'weapon',
    evidence: 'game-event',
    selection: 'recorded',
    ...extra,
  }) as GameplaySoundCue;

test('the warm window lists each upcoming sample once, nearest first, at its first cue', () => {
  const cues = [
    cue(10, 'old'),
    cue(40, 'loop', { category: 'utility', eventName: 'inferno.loop', endTick: 400 }),
    cue(100, 'b'),
    cue(110, 'a'),
    cue(120, 'b'),
    cue(130, 'muted', { volume: 0 }),
    cue(200, 'c'),
    cue(100 + 64 * 4 + 1, 'beyond'),
  ];
  const warm = warmWindow(cues, 100, 64, 1, (item) => item.volume !== 0);
  // The loop already sounding needs its sample now; cues behind the tick do not.
  expect(warm.map((item) => item.soundId)).toEqual(['loop', 'b', 'a', 'c']);
  expect(warm.map((item) => item.delay)).toEqual([0, 0, 10 / 64, 100 / 64]);
  // At 2× the same wall-time window covers twice the ticks.
  expect(warmWindow(cues, 100, 64, 2).map((item) => item.soundId)).toContain('beyond');
  // Bounded.
  const many = Array.from({ length: 100 }, (_, i) => cue(i, `s${i}`));
  expect(warmWindow(many, 0, 64, 1)).toHaveLength(warmLimits.samples);
});

/** A PCM16 WAV of silence marked by its first sample; channels and rate as given. */
function wav(seconds: number, channels: number, sampleRate: number, mark: number) {
  const frames = Math.round(seconds * sampleRate),
    bytes = Buffer.alloc(44 + frames * 2 * channels);
  bytes.write('RIFF', 0);
  bytes.writeUInt32LE(bytes.length - 8, 4);
  bytes.write('WAVEfmt ', 8);
  bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20);
  bytes.writeUInt16LE(channels, 22);
  bytes.writeUInt32LE(sampleRate, 24);
  bytes.writeUInt32LE(sampleRate * 2 * channels, 28);
  bytes.writeUInt16LE(2 * channels, 32);
  bytes.writeUInt16LE(16, 34);
  bytes.write('data', 36);
  bytes.writeUInt32LE(frames * 2 * channels, 40);
  bytes.writeInt16LE(mark, 44);
  return { bytes, frames };
}

/** A sample cache over stub network and decoder: decodes finish only when the test says. */
function harness(items: Record<string, { seconds: number; channels: number; rate: number }>) {
  const catalog: SharedGameplaySoundCatalog = { schemaVersion: 1, items: {} };
  const files = new Map<string, Buffer>();
  for (const [id, item] of Object.entries(items)) {
    const { bytes, frames } = wav(item.seconds, item.channels, item.rate, files.size + 1);
    files.set(`/api/sound-assets/${id}.wav`, bytes);
    catalog.items[id] = {
      url: `/api/sound-assets/${id}.wav`,
      sha256: createHash('sha256').update(bytes).digest('hex'),
      bytes: bytes.length,
      durationMs: (frames / item.rate) * 1000,
      sampleRate: item.rate,
      channels: item.channels,
      mime: 'audio/wav',
    };
  }
  const order: string[] = [];
  const decodes: { id: string; finish: () => void }[] = [];
  const restore = { fetch: globalThis.fetch, Offline: (globalThis as any).OfflineAudioContext };
  globalThis.fetch = (async (url: string) => {
    const body = files.get(url)!;
    return new Response(body, {
      headers: { 'Content-Type': 'audio/wav', 'Content-Length': String(body.length) },
    });
  }) as typeof fetch;
  (globalThis as any).OfflineAudioContext = class {
    constructor(
      public channels: number,
      public length: number,
      public sampleRate: number,
    ) {}
    decodeAudioData(data: ArrayBuffer) {
      const bytes = Buffer.from(data);
      const id = [...files]
        .find(([, file]) => file.equals(bytes))![0]
        .split('/')
        .pop()!;
      const item = catalog.items[id.replace('.wav', '')];
      order.push(id.replace('.wav', ''));
      return new Promise((resolve) =>
        decodes.push({
          id: id.replace('.wav', ''),
          finish: () =>
            resolve({
              duration: item.durationMs / 1000,
              numberOfChannels: item.channels,
              sampleRate: this.sampleRate,
              length: Math.round((item.durationMs / 1000) * this.sampleRate),
            }),
        }),
      );
    }
  };
  const buffers = new GameplaySoundBuffers(catalog, () => null);
  const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
  return {
    buffers,
    order,
    decodes,
    settle,
    restore() {
      globalThis.fetch = restore.fetch;
      (globalThis as any).OfflineAudioContext = restore.Offline;
      buffers.close();
    },
  };
}

const ids = [
  'ak47-fire',
  'awp-fire',
  'deagle-fire',
  'm4a1-fire',
  'm4a1silencer-fire',
  'ssg08-fire',
] as const;
const six = Object.fromEntries(ids.map((id) => [id, { seconds: 0.2, channels: 1, rate: 44100 }]));
const slots = decodedSoundLimits.decodes;

test('samples decode without a live context, a few at a time, the nearest due first', async () => {
  expect(slots).toBeLessThan(ids.length - 1);
  const h = harness(six);
  try {
    // Fill every slot, then queue two more: one far, one sooner.
    ids.slice(0, slots).forEach((id, index) => h.buffers.warm(id, 1000 + index));
    h.buffers.warm(ids[slots], 4000);
    const due = h.buffers.get(ids[slots + 1], 500);
    await h.settle();
    // The first requests take every slot (their downloads and hashes finish in any order).
    expect([...h.order].sort()).toEqual(ids.slice(0, slots).sort());
    // The cue due sooner than the waiting warm-up takes the first free slot.
    h.decodes.shift()!.finish();
    await h.settle();
    expect(h.order.at(-1)).toBe(ids[slots + 1]);
    h.decodes.shift()!.finish();
    await h.settle();
    expect(h.order.at(-1)).toBe(ids[slots]);
    while (h.decodes.length) {
      h.decodes.shift()!.finish();
      await h.settle();
    }
    expect((await due).sampleRate).toBe(48000);
    expect(ids.every((id) => h.buffers.ready(id))).toBe(true);
  } finally {
    h.restore();
  }
});

test('a seek drops the previous window’s queue but keeps decodes in progress', async () => {
  const h = harness(six);
  try {
    const running = ids.slice(0, slots).map((id, index) => h.buffers.get(id, index));
    const queued = h.buffers.get(ids[slots], slots);
    queued.catch(() => {});
    await h.settle();
    expect(h.order).toHaveLength(slots);
    h.buffers.retarget();
    await expect(queued).rejects.toMatchObject({ name: 'AbortError' });
    // The new window's request is not joined to the dropped one.
    const again = h.buffers.get(ids[slots], 10);
    const next = h.buffers.get(ids[slots + 1], 11);
    while (h.decodes.length || h.order.length < ids.length) {
      h.decodes.shift()?.finish();
      await h.settle();
    }
    await Promise.all([...running, again, next]);
    expect([...h.order.slice(0, slots)].sort()).toEqual(ids.slice(0, slots).sort());
    expect(h.order.slice(slots).sort()).toEqual(ids.slice(slots).sort());
    expect(ids.every((id) => h.buffers.ready(id))).toBe(true);
  } finally {
    h.restore();
  }
});

test('the longest bank sample, 14.18 s of stereo, fits the decoded bound', async () => {
  // BaseSmokeEffect.Sound (smoke_emit): 16-bit stereo 44.1 kHz, decoded to 48 kHz float.
  const h = harness({ 'utility-2aa4576c51ca': { seconds: 14.18, channels: 2, rate: 44100 } });
  try {
    const decoded = h.buffers.get('utility-2aa4576c51ca');
    await h.settle();
    h.decodes.shift()!.finish();
    const buffer = await decoded;
    expect(buffer.duration).toBeCloseTo(14.18, 2);
    expect(buffer.length * buffer.numberOfChannels * 4).toBeGreaterThan(4 * 1024 ** 2);
    expect(buffer.length * buffer.numberOfChannels * 4).toBeLessThanOrEqual(
      decodedSoundLimits.bytes,
    );
  } finally {
    h.restore();
  }
});
