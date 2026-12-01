import { expect, test } from '@playwright/test';
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
import {
  cueEvent,
  cueLevel,
  graphCurve,
  mixgroupVolume,
  occlusionStage,
  soundMix,
  unfilteredStereo,
} from '../src/sound-mix';
import { authoredDistanceGain } from '../src/sound-distance';
import { EventBlocker, nearestActor } from '../src/sound-blocking';
import type { GameplaySoundCue } from '../../shared/gameplay-sounds';

// CS2's gameplay mix, from the pinned game files (shared/gameplay-sound-mix.json).
const step = { eventName: 'CT_Concrete.StepLeft', soundId: 'footstep-concrete-ct-02', volume: 0.9 };
const shot = { soundId: 'ak47-fire' };

test('levels are the event volume times its mix group volume', () => {
  expect(soundMix.mixgroups.Footsteps).toBe(0.8);
  expect(soundMix.mixgroups.Weapons).toBe(0.6);
  expect(soundMix.mixgroups.BulletImpacts).toBe(0.3);
  expect(cueEvent(step)?.mix.mixgroup).toBe('Footsteps');
  expect(cueLevel(step)).toBeCloseTo(0.9 * 0.8, 9);
  // A firearm cue from a game event takes the volume of the event that plays its sample.
  expect(cueEvent(shot)?.name).toBe('Weapon_AK47.Single');
  expect(cueLevel(shot)).toBeCloseTo(1.1 * 0.6, 9);
  // Names are matched without case, like the game's.
  expect(cueEvent({ eventName: 'weapon_ak47.single', soundId: 'x' })?.name).toBe(
    'Weapon_AK47.Single',
  );
  // Steps play where the server says; a shot at its shooter's origin plus 60 in.
  expect(cueEvent(step)?.mix.world).toBe(true);
  expect(cueEvent(shot)?.mix.world).toBe(false);
  // A sample no event plays keeps unity.
  expect(mixgroupVolume(cueEvent({ soundId: 'round-ct-win' })?.mix)).toBe(1);
});

test('your own steps are quieter and centred; another player’s step is louder and spatialized', () => {
  const event = cueEvent(step)!.mix;
  expect(event.offset).toBe(20);
  expect(event.local).toBe(true);
  // POV eye 64 in above the feet; the step sounds 20 in above them.
  const own = 64 - event.offset;
  const ownLevel = cueLevel(step) * authoredDistanceGain(step.eventName, own)!;
  const near = cueLevel(step) * authoredDistanceGain(step.eventName, 116.56)!;
  expect(ownLevel).toBeCloseTo(0.9 * 0.8 * 0.45, 6);
  expect(near).toBeCloseTo(0.9 * 0.8 * 1, 4);
  expect(unfilteredStereo(event, own)).toBe(1);
  expect(unfilteredStereo(event, 116)).toBe(0);
  // Your own shot at the eye (+60 in) against a step 4 m away.
  const gun = cueEvent(shot)!.mix;
  expect(gun.offset).toBe(60);
  expect(unfilteredStereo(gun, 4)).toBe(1);
});

test('the voice graph curves follow their authored points and tangents', () => {
  const frequency = soundMix.occlusion.frequency,
    gain = soundMix.occlusion.gain;
  expect(graphCurve(frequency, 0)).toBe(22000);
  expect(graphCurve(frequency, 1.001789)).toBeCloseTo(11610.738281, 3);
  expect(graphCurve(frequency, 2)).toBeCloseTo(645.887207, 3);
  for (let x = 0; x < 1.09; x += 0.01)
    expect(graphCurve(frequency, x + 0.01)).toBeLessThanOrEqual(graphCurve(frequency, x) + 1e-6);
  expect(graphCurve(gain, 0)).toBe(1);
  expect(graphCurve(gain, 0.998211)).toBeCloseTo(0.796421, 6);
  // A step fully blocked: eq_occlusion 0.998, mixed at the event's 0.375 intensity.
  const blocked = occlusionStage(cueEvent(step)!.mix, 1);
  expect(blocked.mix).toBe(0.375);
  expect(blocked.gain).toBeCloseTo(graphCurve(gain, 0.998), 9);
  expect(blocked.frequency).toBeGreaterThan(11000);
  const open = occlusionStage(cueEvent(step)!.mix, 0);
  expect(open).toEqual({ frequency: 22000, gain: 1, mix: 0.375 });
});

test('a repeated server event starts once per entity within its block window', () => {
  const blocker = new EventBlocker();
  const at = { x: 10, y: 20, z: 0 };
  const rule = cueEvent(step)!.mix.block!;
  expect(rule).toEqual([0.15, true, 0]);
  expect(blocker.admit('CT_Concrete.StepLeft', rule, 100, 64, 'a', at)).toBe(true);
  // The same step recorded twice at the same tick.
  expect(blocker.admit('CT_Concrete.StepLeft', rule, 100, 64, 'a', at)).toBe(false);
  // Another player's step at the same moment, another event of the same player.
  expect(blocker.admit('CT_Concrete.StepLeft', rule, 100, 64, 'b', { x: 30, y: 20, z: 0 })).toBe(
    true,
  );
  expect(blocker.admit('CT_Tile.StepLeft', rule, 101, 64, 'a', at)).toBe(true);
  // Still inside 0.15 s (9.6 ticks), then after it.
  expect(blocker.admit('CT_Concrete.StepLeft', rule, 109, 64, 'a', at)).toBe(false);
  expect(blocker.admit('CT_Concrete.StepLeft', rule, 110, 64, 'a', at)).toBe(true);
  // Without an entity, only the same position (block_distance 0) matches.
  expect(blocker.admit('CT_Sand.StepLeft', rule, 200, 64, undefined, at)).toBe(true);
  expect(blocker.admit('CT_Sand.StepLeft', rule, 200, 64, undefined, at)).toBe(false);
  expect(blocker.admit('CT_Sand.StepLeft', rule, 200, 64, undefined, { x: 11, y: 20, z: 0 })).toBe(
    true,
  );
  // A seek starts clean; events without blocking always start.
  blocker.reset();
  expect(blocker.admit('CT_Concrete.StepLeft', rule, 100, 64, 'a', at)).toBe(true);
  expect(cueEvent(shot)!.mix.block).toBeUndefined();
  expect(blocker.admit('Weapon_AK47.Single', undefined, 100, 64, 'a', at)).toBe(true);
});

test('a positioned sound belongs to the nearest living player within reach', () => {
  const players = [
    { id: 'a', x: 0, y: 0, z: 0, alive: true },
    { id: 'b', x: 30, y: 0, z: 0, alive: true },
    { id: 'c', x: 5, y: 0, z: 0, alive: false },
  ];
  expect(nearestActor(players, { x: 4, y: 0, z: 0 })).toBe('a');
  expect(nearestActor(players, { x: 25, y: 0, z: 0 })).toBe('b');
  expect(nearestActor(players, { x: 500, y: 0, z: 0 })).toBeUndefined();
});

test('occlusion lowers the level and the high band of the rendered voice, as the voice graph does', async ({
  page,
}) => {
  test.skip(Boolean(process.env.E2E_PRIVATE) || Boolean(process.env.E2E_SETUP));
  const bundle = await build({
    stdin: {
      contents: `export { connectVoice } from './src/voice-graph'; export { cueEvent } from './src/sound-mix';`,
      resolveDir: fileURLToPath(new URL('../', import.meta.url)),
    },
    bundle: true,
    write: false,
    format: 'esm',
  });
  await page.route('**/__voice_graph__/**', (route) =>
    route.fulfill(
      route.request().url().endsWith('.js')
        ? { contentType: 'text/javascript', body: bundle.outputFiles[0].text }
        : { contentType: 'text/html', body: '<p>voice graph</p>' },
    ),
  );
  await page.goto('/__voice_graph__/');
  const result = await page.evaluate(async () => {
    const { connectVoice, cueEvent } = await import('/__voice_graph__/lib.js' as string);
    const rate = 48000;
    // White noise from a fixed seed, 2 m in front, fully through the HRTF: one render per
    // state; the bands are measured from it with filter-only renders.
    const voice = async (event: unknown, occlusion: number) => {
      const context = new OfflineAudioContext(2, rate, rate);
      const buffer = context.createBuffer(1, rate, rate);
      let seed = 1;
      for (let i = 0; i < rate; i++) {
        seed = (seed * 16807) % 2147483647;
        buffer.getChannelData(0)[i] = (seed / 2147483647) * 2 - 1;
      }
      const source = context.createBufferSource();
      source.buffer = buffer;
      connectVoice(context, source, context.destination, {
        position: [0, 0, -2],
        event,
        occlusion,
        unfiltered: 0,
        rolloff: false,
      });
      source.start();
      return context.startRendering();
    };
    const level = async (input: AudioBuffer, band?: [BiquadFilterType, number]) => {
      const context = new OfflineAudioContext(2, input.length, rate);
      const source = context.createBufferSource();
      source.buffer = input;
      if (band) {
        const filter = context.createBiquadFilter();
        filter.type = band[0];
        filter.frequency.value = band[1];
        source.connect(filter).connect(context.destination);
      } else source.connect(context.destination);
      source.start();
      const rendered = await context.startRendering();
      let sum = 0;
      for (let c = 0; c < 2; c++)
        for (const value of rendered.getChannelData(c).subarray(rate / 4)) sum += value * value;
      return Math.sqrt(sum / (rendered.length * 1.5));
    };
    const db = (a: number, b: number) => 20 * Math.log10(a / b);
    const out: Record<string, { level: number; high: number; low: number }> = {};
    for (const name of ['CT_Concrete.StepLeft', 'Weapon_AK47.Single']) {
      const event = cueEvent({ eventName: name, soundId: '' }).mix;
      const blocked = await voice(event, 1),
        open = await voice(event, 0);
      out[name] = {
        level: db(await level(blocked), await level(open)),
        high: db(await level(blocked, ['highpass', 14000]), await level(open, ['highpass', 14000])),
        low: db(await level(blocked, ['lowpass', 2000]), await level(open, ['lowpass', 2000])),
      };
    }
    return out;
  });
  for (const [name, stage] of Object.entries(result)) {
    // The graph's gain (0.796 at eq_occlusion ≈ 1, −2 dB) applies to the whole voice; the
    // low-pass (Q 0.2, a damped roll-off well below its cutoff) takes a little more ...
    expect(stage.low, name).toBeLessThan(20 * Math.log10(0.796) + 0.05);
    expect(stage.low, name).toBeGreaterThan(-4);
    // ... and the high band loses more of its blended filtered share.
    expect(stage.high, name).toBeLessThan(stage.low - 0.5);
    expect(stage.level, name).toBeLessThan(0);
  }
  console.log('occlusion render', JSON.stringify(result));
});

test('a cue’s official event comes from its recorded name or its sample', () => {
  const cue = { soundId: 'weapon-80d074f32a02' } as Pick<GameplaySoundCue, 'soundId'>;
  expect(cueEvent(cue)?.name).toBe('Weapon_AK47.SingleDistant');
  expect(cueEvent(cue)?.mix.mixgroup).toBe('WeaponsDistant');
});
