import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { GameplayAudioTimeline } from '../../frontend/src/gameplay-audio-timeline.js';
import {
  validateGameplaySoundCatalog,
  validateGameplaySoundCues,
  validateGameplaySoundInfo,
} from '../../frontend/src/gameplay-sound-assets.js';
import {
  decodedSoundLimits,
  GameplaySoundBuffers,
  validateSoundPCM,
} from '../../frontend/src/gameplay-sound-buffers.js';
import { ViewerAudio } from '../../frontend/src/viewer-audio.js';
import { GameplayPlayback } from '../../frontend/src/gameplay-playback.js';
import { cueEvent } from '../../frontend/src/sound-mix.js';
import {
  originalSoundWAV,
  originalSoundDescriptor,
} from '../../frontend/tests/fixtures/game-sound.js';
import type { GameplaySoundCue } from '../../shared/gameplay-sounds.js';
import { gameplayAudioLimits } from '../../shared/gameplay-sound-files.mjs';
const cue = (id: string, tick: number): GameplaySoundCue => ({
  id,
  tick,
  soundId: 'ak47-fire',
  category: 'weapon',
  evidence: 'network-sound',
  selection: 'representative',
});
test('only nearby rendered triangles produce a spatial contact from a recorded shot', async () => {
  const { worldQueries } = await import('../../frontend/src/world/queries.ts');
  const { nearWallContact } = await import('../../frontend/src/shot-wall-audio.js');
  // A 2 x 4 m wall whose near face is 5.9 m along Source +Y, in inches.
  const inch = 1 / 0.0254,
    floats = new Float32Array(4 * 15);
  [
    [-inch, 5.9 * inch, -2 * inch],
    [inch, 5.9 * inch, -2 * inch],
    [inch, 5.9 * inch, 2 * inch],
    [-inch, 5.9 * inch, 2 * inch],
  ].forEach((corner, index) => floats.set(corner, index * 15));
  const manifest = {
    entities: [],
    chunks: [
      {
        sky: false,
        family: 'opaque',
        ranges: [{ first: 0, count: 6, vertices: 4, entity: -1, material: 0 }],
      },
    ],
  } as unknown as Parameters<typeof worldQueries>[0];
  const query = worldQueries(
    manifest,
    new Uint8Array(floats.buffer),
    Uint32Array.of(0, 1, 2, 0, 2, 3),
  );
  const cue = {
    id: 'fire',
    tick: 12,
    actor: '1',
    category: 'weapon',
    soundId: 'ak47-fire',
    selection: 'representative',
    evidence: 'game-event',
    position: { x: 0, y: 0, z: 0 },
    shotAngles: { pitch: 0, yaw: 90 },
  } as const;
  const trace = query.trace.fork(0);
  const hit = nearWallContact(cue, trace);
  assert.ok(
    hit &&
      Math.abs(hit.y - 5.9 / 0.0254) < 0.001 &&
      Math.abs(hit.x) < 0.001 &&
      Math.abs(hit.z) < 0.001,
  );
  assert.equal(hit.material, undefined);
  // A trace that names the contact's material passes it on for the surface's impact sound.
  const named = Object.assign(query.trace.fork(0), { surface: () => 'metal/metal_grate_02' });
  assert.equal(nearWallContact(cue, named)?.material, 'metal/metal_grate_02');
  assert.equal(nearWallContact({ ...cue, shotAngles: { pitch: 0, yaw: 0 } }, trace), undefined);
  assert.equal(nearWallContact({ ...cue, position: { x: 0, y: -1000, z: 0 } }, trace), undefined);
  assert.throws(() =>
    validateGameplaySoundCues([{ ...cue, shotAngles: { pitch: 0, yaw: Infinity } }]),
  );
  assert.throws(() => validateGameplaySoundCues([{ ...cue, actor: undefined }]));
  assert.deepEqual(validateGameplaySoundCues([cue]), [cue]);
  const clock = new GameplayAudioTimeline();
  const plan = clock.plan([cue], 0, 64, 1, 0, () => true, 'impact-default-impact-bullet1');
  assert.ok(plan.prefetch.some((x) => x.soundId === 'impact-default-impact-bullet1'));
});

test('game sound timeline de-duplicates chunk boundaries and discards historical cues after seeks and speed changes', () => {
  const timeline = new GameplayAudioTimeline(),
    sounds = [cue('a', 4), cue('b', 10), cue('c', 100), cue('d', 104)];
  assert.deepEqual(
    timeline.plan(sounds, 0, 64, 1, 0).sounds.map((x) => x.cue.id),
    ['a', 'b'],
  );
  assert.deepEqual(timeline.plan([...sounds], 4, 64, 1, 62.5).sounds, []);
  const sought = timeline.plan(sounds, 101, 64, 1, 100);
  assert.equal(sought.reset, true);
  assert.deepEqual(
    sought.sounds.map((x) => x.cue.id),
    ['d'],
  );
  const faster = timeline.plan(sounds, 102, 64, 2, 120);
  assert.equal(faster.reset, true);
  assert.equal(faster.sounds[0].delay, 2 / 64 / 2);
  timeline.reset();
  assert.deepEqual(timeline.plan(sounds, 105, 64, 1, 200).sounds, []);
});
test('a late catalog admits the winner once at its demo tick across overlapping chunks', () => {
  const timeline = new GameplayAudioTimeline();
  const winner = { ...cue('result', 8971), category: 'round' as const, soundId: 'round-t-win' };
  const cues = [winner, cue('unavailable', 8972)];
  const missing = timeline.plan(cues, 8960, 64, 1, 0, () => false);
  assert.equal(missing.sounds.length, 0);
  assert.equal(missing.prefetch.length, 0);
  const ready = timeline.plan(cues, 8964, 64, 1, 62.5, (c) => c === winner);
  assert.deepEqual(ready.sounds, [{ cue: winner, delay: 7 / 64 }]);
  assert.deepEqual(
    ready.prefetch.map((x) => x.soundId),
    ['round-t-win'],
  );
  assert.deepEqual(timeline.plan([...cues], 8970, 64, 1, 156.25, (c) => c === winner).sounds, []);
  timeline.reset();
  assert.deepEqual(timeline.plan([winner], 9400, 64, 1, 200).sounds, []);
  assert.deepEqual(timeline.plan([winner], 8891, 64, 2, 300).sounds, [
    { cue: winner, delay: 80 / 128 },
  ]);
});

test('game sound lookahead adapts to slow delivered frames while remaining bounded and never catching up old audio', () => {
  const timeline = new GameplayAudioTimeline(),
    sounds = [cue('old', 16), cue('next', 100), cue('far', 120), cue('beyond', 180)];
  // Regular updates schedule half a second ahead.
  assert.deepEqual(
    timeline.plan(sounds, 0, 64, 1, 0).sounds.map((x) => x.cue.id),
    ['old'],
  );
  // Updates 0.7 s apart schedule further ahead, never more than two seconds.
  const plan = timeline.plan(sounds, 44.8, 64, 1, 700);
  assert.equal(plan.reset, false);
  assert.deepEqual(
    plan.sounds.map((x) => x.cue.id),
    ['next', 'far'],
  );
  assert.ok(plan.sounds.every((x) => x.delay <= 2));
  // A much later update still never schedules beyond two seconds.
  const late = timeline.plan(sounds, 44.8 + 64 * 5, 64, 1, 5700);
  assert.ok(late.sounds.every((x) => x.delay >= 0 && x.delay <= 2));
  assert.ok(
    new GameplayAudioTimeline().plan(
      Array.from({ length: 4096 }, (_, i) => cue(String(i), 0)),
      0,
      64,
      1,
      0,
    ).sounds.length <= 128,
  );
});
test('game sound contract accepts fixed bounded PCM assets and rejects external, compressed and oversized claims', () => {
  const item = originalSoundDescriptor();
  assert.equal(
    validateGameplaySoundCatalog({ schemaVersion: 1, items: { 'ak47-fire': item } }).items[
      'ak47-fire'
    ].sampleRate,
    44100,
  );
  for (const changed of [
    { url: 'https://untrusted.invalid/a.wav' },
    { mime: 'audio/mpeg' },
    { bytes: gameplayAudioLimits.bytes + 1 },
    { durationMs: gameplayAudioLimits.durationMs + 1 },
    { sampleRate: 96000 },
    { channels: 8 },
    { sha256: 'x' },
  ])
    assert.throws(() =>
      validateGameplaySoundCatalog({
        schemaVersion: 1,
        items: { 'ak47-fire': { ...item, ...changed } },
      }),
    );
  assert.throws(() =>
    validateGameplaySoundCatalog({ schemaVersion: 1, items: { unlisted: item } }),
  );
});
test('PCM preflight bounds actual frames before decoding and rejects lying durations or compressed codecs', () => {
  const wave = originalSoundWAV(),
    item = originalSoundDescriptor('ak47-fire', wave);
  validateSoundPCM(wave, item);
  assert.throws(() => validateSoundPCM(wave, { ...item, durationMs: 9000 }));
  const compressed = Buffer.from(wave);
  compressed.writeUInt16LE(85, 20);
  assert.throws(() => validateSoundPCM(compressed, item));
  const badRate = Buffer.from(wave);
  badRate.writeUInt32LE(1000000, 24);
  assert.throws(() => validateSoundPCM(badRate, item));
  assert.throws(() => validateSoundPCM(wave.subarray(0, wave.length - 2), item));
});
test('recorded sound validation preserves evidence, explicit stop ticks and unknown coverage without inferring actions', () => {
  const sounds = [
    {
      ...cue('a', 10.5),
      eventName: 'Weapon_AK47.Single',
      endTick: 20,
      position: { x: 1, y: 2, z: 3 },
      actor: '76561198000000001',
    },
  ];
  assert.deepEqual(validateGameplaySoundCues(sounds, 0, 15, 30), sounds);
  for (const changed of [
    { endTick: 9 },
    { endTick: 31 },
    { category: 'footstep' },
    { tick: Infinity },
    { actor: 'nickname' },
    { position: { x: NaN, y: 0, z: 0 } },
    { eventName: 'x'.repeat(129) },
  ])
    assert.throws(() => validateGameplaySoundCues([{ ...sounds[0], ...changed }], 0, 15, 30));
  assert.throws(() => validateGameplaySoundCues([...sounds, ...sounds]));
  const info = {
    coverage: {
      weapon: 'partial',
      footstep: 'unavailable',
      reload: 'unavailable',
      utility: 'unavailable',
      objective: 'unavailable',
      round: 'unavailable',
    },
    truncated: false,
  };
  assert.deepEqual(validateGameplaySoundInfo(info), info);
  assert.throws(() =>
    validateGameplaySoundInfo({ ...info, coverage: { ...info.coverage, footstep: 'inferred' } }),
  );
});

test('shared viewer audio stays lazy, survives development effect replay and stops every source on final release', async () => {
  const original = (globalThis as any).AudioContext;
  let created = 0,
    closed = 0,
    stopped = 0;
  class Context {
    state = 'suspended';
    destination = {};
    onstatechange: (() => void) | null = null;
    constructor() {
      created++;
    }
    createGain() {
      return { gain: { value: 1 }, connect() {}, disconnect() {} };
    }
    async resume() {
      this.state = 'running';
      this.onstatechange?.();
    }
    async suspend() {
      this.state = 'suspended';
      this.onstatechange?.();
    }
    async close() {
      this.state = 'closed';
      closed++;
    }
  }
  (globalThis as any).AudioContext = Context;
  try {
    const audio = new ViewerAudio(),
      release = audio.retain();
    assert.equal(created, 0);
    assert.equal(audio.context, null);
    assert.equal(await audio.unlock(), true);
    assert.equal(await audio.unlock(), true);
    assert.equal(created, 1);
    class Source extends EventTarget {
      stop() {
        stopped++;
        this.dispatchEvent(new Event('ended'));
      }
      disconnect() {}
    }
    const source = new Source();
    assert.ok(audio.track(source as any, () => {}));
    release();
    const replayedRelease = audio.retain();
    await Promise.resolve();
    assert.equal(stopped, 1);
    assert.equal(closed, 0);
    await audio.unlock();
    assert.equal(created, 1);
    replayedRelease();
    await Promise.resolve();
    assert.equal(closed, 1);
    assert.equal(audio.context, null);
  } finally {
    (globalThis as any).AudioContext = original;
  }
});

test(
  'positioned sounds are spatial at their event offset, own ones too, while winner announcements stay centered and stop by the next round',
  { timeout: 5000 },
  async () => {
    const originalFetch = globalThis.fetch,
      originalContext = (globalThis as any).AudioContext,
      wave = originalSoundWAV(),
      panners: {
        positionX: { value: number };
        positionY: { value: number };
        positionZ: { value: number };
      }[] = [];
    let started: (() => void) | undefined;
    let scheduledStop: number | undefined;
    class Source extends EventTarget {
      buffer: unknown;
      playbackRate = { value: 1 };
      connect() {}
      disconnect() {}
      start() {
        started?.();
      }
      stop(when?: number) {
        if (when !== undefined) {
          scheduledStop = when;
          return;
        }
        this.dispatchEvent(new Event('ended'));
      }
    }
    class Context {
      state = 'suspended';
      destination = {};
      sampleRate = 48000;
      currentTime = 0;
      onstatechange: (() => void) | null = null;
      createGain() {
        return { gain: { value: 1 }, connect() {}, disconnect() {} };
      }
      createBufferSource() {
        return new Source();
      }
      createPanner() {
        const panner = {
          positionX: { value: 0 },
          positionY: { value: 0 },
          positionZ: { value: 0 },
          connect() {},
          disconnect() {},
        };
        panners.push(panner);
        return panner;
      }
      async decodeAudioData() {
        return { duration: 0.25, numberOfChannels: 1, sampleRate: 48000, length: 12000 };
      }
      async resume() {
        this.state = 'running';
        this.onstatechange?.();
      }
      async close() {
        this.state = 'closed';
      }
    }
    globalThis.fetch = async () => new Response(wave, { headers: { 'Content-Type': 'audio/wav' } });
    (globalThis as any).AudioContext = Context;
    const audio = new ViewerAudio(),
      sounds = [
        { category: 'round' as const, soundId: 'round-t-win' },
        { category: 'weapon' as const, soundId: 'ak47-fire' },
        { category: 'footstep' as const, soundId: 'footstep' },
        { category: 'reload' as const, soundId: 'reload-a99402fc6679' },
      ],
      playback = new GameplayPlayback(
        audio,
        {
          schemaVersion: 1,
          items: Object.fromEntries(
            sounds.map(({ soundId }) => [soundId, originalSoundDescriptor(soundId, wave)]),
          ),
        },
        (message) => assert.fail(message),
      );
    try {
      await audio.unlock();
      for (const { category, soundId } of sounds) {
        for (const ownActor of [undefined, '76561198000000001']) {
          const ready = new Promise<void>((resolve) => {
              started = resolve;
            }),
            before = panners.length;
          scheduledStop = undefined;
          playback.sync(
            [
              {
                ...cue(`${category}-${ownActor ?? 'free'}`, 4),
                category,
                soundId,
                ...(ownActor ? { actor: ownActor } : {}),
                position: { x: 100, y: 200, z: 64 },
              },
            ],
            0,
            64,
            1,
            1,
            [category],
            true,
            `${category}-${ownActor ?? 'free'}`,
            // A shot plays at its shooter's origin (CS2's entity position); everything else
            // at its explicit recorded position.
            (located) =>
              located.soundId === 'ak47-fire' && located.actor
                ? { x: 100, y: 200, z: 64 }
                : assert.fail('Explicit recorded position must be used'),
            ownActor,
            [{ tick: 0 }, { tick: 12 }],
          );
          await ready;
          assert.equal(scheduledStop, category === 'round' ? 12 / 64 : undefined);
          // CS2 spatializes the local player's sounds too (its unfiltered-stereo curves keep
          // the near ones centred); only the round announcement is unpositioned.
          assert.equal(panners.length - before, category === 'round' ? 0 : 1, category);
          if (category !== 'round') {
            const panner = panners.at(-1)!;
            const offset = cueEvent({ soundId })?.mix.offset ?? 0;
            assert.deepEqual(
              [panner.positionX.value, panner.positionY.value, panner.positionZ.value],
              [100 * 0.0254, (64 + offset) * 0.0254, -200 * 0.0254],
            );
          }
        }
      }
    } finally {
      playback.close();
      audio.close();
      globalThis.fetch = originalFetch;
      (globalThis as any).AudioContext = originalContext;
    }
  },
);

test('native decoder never receives an invalid PCM payload and failed assets do not retry per event', async () => {
  const original = globalThis.fetch,
    bad = originalSoundWAV();
  bad.writeUInt16LE(85, 20);
  const item = originalSoundDescriptor('ak47-fire', bad);
  let fetched = 0,
    decoded = 0;
  globalThis.fetch = async () => {
    fetched++;
    return new Response(bad, { headers: { 'Content-Type': 'audio/wav' } });
  };
  const buffers = new GameplaySoundBuffers(
    { schemaVersion: 1, items: { 'ak47-fire': item } },
    () =>
      ({
        sampleRate: 48000,
        decodeAudioData: async () => {
          decoded++;
          throw new Error('Must not decode');
        },
      }) as any,
  );
  try {
    await assert.rejects(buffers.get('ak47-fire'));
    await assert.rejects(buffers.get('ak47-fire'));
    assert.equal(fetched, 1);
    assert.equal(decoded, 0);
  } finally {
    buffers.close();
    globalThis.fetch = original;
  }
});

test('sound loading admits a bounded number of fetches and cancellation drains queued identities without decoding', async () => {
  const original = globalThis.fetch;
  let fetched = 0;
  globalThis.fetch = async (_url, init) =>
    new Promise((_resolve, reject) => {
      fetched++;
      init?.signal?.addEventListener(
        'abort',
        () => reject(new DOMException('Canceled', 'AbortError')),
        { once: true },
      );
    });
  const slots = decodedSoundLimits.decodes;
  const items = Object.fromEntries(
    ['ak47-fire', 'aug-fire', 'awp-fire', 'bizon-fire', 'cz75a-fire', 'deagle-fire']
      .slice(0, slots + 1)
      .map((id) => [id, originalSoundDescriptor(id)]),
  );
  const buffers = new GameplaySoundBuffers({ schemaVersion: 1, items }, () => null);
  try {
    const pending = Object.keys(items).map((id) => buffers.get(id));
    await Promise.resolve();
    assert.equal(fetched, slots);
    buffers.cancel();
    const results = await Promise.allSettled(pending);
    assert.ok(results.every((result) => result.status === 'rejected'));
    assert.equal(fetched, slots);
  } finally {
    buffers.close();
    globalThis.fetch = original;
  }
});

test(
  'a newly requested sound cannot overtake a waking waiter and exceed the operation budget',
  { timeout: 5000 },
  async (t) => {
    const original = globalThis.fetch,
      wave = originalSoundWAV(),
      slots = decodedSoundLimits.decodes,
      ids = ['ak47-fire', 'aug-fire', 'awp-fire', 'bizon-fire', 'cz75a-fire', 'deagle-fire'].slice(
        0,
        slots + 2,
      ),
      decodes: (() => void)[] = [],
      watchers: (() => void)[] = [];
    let fetched = 0,
      active = 0,
      peak = 0,
      digestCalls = 0;
    // Native hash completion may put B's decoder before A's. This scheduler
    // regression releases the first decoder then awaits A, so keep its identity
    // controlled while still hashing every actual payload with SHA-256.
    t.mock.method(crypto.subtle, 'digest', async (algorithm: string, bytes: ArrayBuffer) => {
      assert.equal(algorithm, 'SHA-256');
      assert.ok(bytes instanceof ArrayBuffer);
      digestCalls++;
      const digest = createHash('sha256').update(new Uint8Array(bytes)).digest();
      return digest.buffer.slice(digest.byteOffset, digest.byteOffset + digest.byteLength);
    });
    globalThis.fetch = async () => {
      fetched++;
      return new Response(wave, { headers: { 'Content-Type': 'audio/wav' } });
    };
    const context = {
        sampleRate: 48000,
        decodeAudioData: () =>
          new Promise((resolve) => {
            active++;
            peak = Math.max(peak, active);
            let finished = false;
            decodes.push(() => {
              if (finished) return;
              finished = true;
              active--;
              resolve({ duration: 0.25, numberOfChannels: 1, sampleRate: 48000, length: 12000 });
            });
            for (const notify of watchers.splice(0)) notify();
          }),
      },
      waitForDecodes = async (count: number) => {
        while (decodes.length < count) await new Promise<void>((resolve) => watchers.push(resolve));
      },
      buffers = new GameplaySoundBuffers(
        {
          schemaVersion: 1,
          items: Object.fromEntries(ids.map((id) => [id, originalSoundDescriptor(id, wave)])),
        },
        () => context as any,
      ),
      tasks = ids.slice(0, slots + 1).map((id) => buffers.get(id));
    try {
      await waitForDecodes(slots);
      assert.equal(fetched, slots);
      // Resolve the first, then request the last in the microtask before the released waiter
      // resumes. A wake-up does not reserve a permit; the waiter must recheck capacity.
      decodes[0]();
      queueMicrotask(() => tasks.push(buffers.get(ids[slots + 1])));
      await tasks[0];
      assert.equal(
        fetched,
        slots + 1,
        'Only one of the waiter and the new request may acquire the released slot',
      );
      await waitForDecodes(slots + 1);
      assert.equal(peak, slots);
      for (let i = 1; i <= slots; i++) decodes[i]();
      await waitForDecodes(slots + 2);
      decodes[slots + 1]();
      await Promise.all(tasks);
      assert.equal(peak, slots);
      assert.equal(fetched, slots + 2, 'Both queued sounds must eventually finish');
      assert.equal(
        digestCalls,
        slots + 2,
        'Every admitted sound still verifies its actual SHA-256',
      );
    } finally {
      buffers.close();
      for (const finish of decodes) finish();
      await Promise.allSettled(tasks);
      globalThis.fetch = original;
    }
  },
);

test('busy sound delivery has a finite retry budget and failed cues cannot create a request loop', async () => {
  const original = globalThis.fetch;
  let fetched = 0;
  globalThis.fetch = async () => {
    fetched++;
    return new Response('', { status: 429, headers: { 'Retry-After': '0.001' } });
  };
  const buffers = new GameplaySoundBuffers(
    { schemaVersion: 1, items: { 'ak47-fire': originalSoundDescriptor() } },
    () => null,
  );
  try {
    await assert.rejects(buffers.get('ak47-fire'));
    assert.equal(fetched, 3);
    await assert.rejects(buffers.get('ak47-fire'));
    assert.equal(fetched, 3);
  } finally {
    buffers.close();
    globalThis.fetch = original;
  }
});
