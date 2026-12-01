import type { GameplaySoundCue } from '../../shared/gameplay-sounds';

type PlannedSound = { cue: GameplaySoundCue; delay: number };
/** A sample to have decoded before its first cue: `delay` is seconds of wall time from now. */
export type WarmSample = { soundId: string; delay: number };

/** Seconds of wall time whose samples are decoded ahead of playback, and how many at most. */
export const warmLimits = Object.freeze({ seconds: 4, samples: 48 });

/** The distinct samples of the upcoming window, nearest first: from `tick` to `seconds` of
 * wall time ahead at `speed`. Each sample appears once, at its first cue. */
export function warmWindow(
  cues: readonly GameplaySoundCue[],
  tick: number,
  rate: number,
  speed: number,
  playable: (cue: GameplaySoundCue) => boolean = () => true,
  extra: (cue: GameplaySoundCue) => readonly string[] = () => [],
  seconds = warmLimits.seconds,
  limit = warmLimits.samples,
) {
  const result: WarmSample[] = [];
  if (![tick, rate, speed].every(Number.isFinite) || rate <= 0 || speed <= 0) return result;
  const seen = new Set<string>();
  const end = tick + rate * speed * seconds;
  let low = 0,
    high = cues.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (cues[middle].tick < tick) low = middle + 1;
    else high = middle;
  }
  // Loops already sounding at this tick resume at their offset and need their sample now.
  for (let i = Math.max(0, low - 256); i < low && result.length < limit; i++) {
    const cue = cues[i];
    if (!sustainedCue(cue) || cue.endTick! <= tick || seen.has(cue.soundId) || !playable(cue))
      continue;
    seen.add(cue.soundId);
    result.push({ soundId: cue.soundId, delay: 0 });
  }
  for (let i = low; i < cues.length && cues[i].tick <= end && result.length < limit; i++) {
    const cue = cues[i];
    if (!playable(cue)) continue;
    const delay = (cue.tick - tick) / rate / speed;
    for (const id of [cue.soundId, ...extra(cue)])
      if (!seen.has(id) && result.length < limit) {
        seen.add(id);
        result.push({ soundId: id, delay });
      }
  }
  return result;
}

/** A native loop (fire, a lit molotov) repeats until its recorded stop. Without
 * a recorded stop it plays once, like any other cue. */
export function sustainedCue(cue: GameplaySoundCue) {
  return cue.endTick !== undefined && /\.(?:idle)?loop$/i.test(cue.eventName ?? '');
}
/** Bounded look-ahead on recorded time, independent of render-frame cadence.
 * Resets establish a new floor so seeking never replays earlier sound cues. */
export class GameplayAudioTimeline {
  private previous?: { tick: number; wall: number; speed: number };
  private floor = 0;
  private seen = new Map<string, number>();
  private input?: GameplaySoundCue[];
  private ordered: GameplaySoundCue[] = [];
  private cadence = 0.12;
  reset() {
    this.previous = undefined;
    this.seen.clear();
    this.input = undefined;
    this.ordered = [];
    this.cadence = 0.12;
  }
  plan(
    cues: GameplaySoundCue[],
    tick: number,
    rate: number,
    speed: number,
    wall: number,
    playable: (cue: GameplaySoundCue) => boolean = () => true,
    wallSample?: string,
  ) {
    if (![tick, rate, speed, wall].every(Number.isFinite) || rate <= 0 || speed <= 0) {
      this.reset();
      return { reset: true, sounds: [] as PlannedSound[], prefetch: [] as WarmSample[] };
    }
    const previous = this.previous;
    if (previous && wall >= previous.wall)
      this.cadence = Math.max(
        0.12,
        Math.min(1, Math.max((wall - previous.wall) / 1000, this.cadence * 0.85)),
      );
    const reset =
      !previous ||
      previous.speed !== speed ||
      tick < previous.tick - 0.01 ||
      Math.abs((tick - previous.tick) / rate - ((wall - previous.wall) / 1000) * speed) >
        Math.max(0.25 * speed, 2 / rate);
    if (reset) {
      this.floor = tick;
      this.seen.clear();
    }
    this.previous = { tick, wall, speed };
    if (this.input !== cues) {
      this.input = cues;
      this.ordered = [...cues].sort((a, b) => a.tick - b.tick || a.id.localeCompare(b.id));
    }
    // Loops stay marked until their recorded stop, other cues for one second.
    for (const [id, at] of this.seen) if (at < tick - rate) this.seen.delete(id);
    const start = Math.max(this.floor, tick - rate * 0.025),
      // Scheduled sources play on the audio thread through a main-thread stall, so a device whose
      // updates arrive late schedules further ahead (up to two seconds); seeks flush them.
      end = tick + rate * speed * Math.min(2, Math.max(0.5, this.cadence * 2 + 0.2)),
      horizon = tick + rate * speed * 2;
    let low = 0,
      high = this.ordered.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (this.ordered[middle].tick < start) low = middle + 1;
      else high = middle;
    }
    const sounds: PlannedSound[] = [];
    // A seek lands inside recorded loops: resume them at their current offset.
    if (reset)
      for (let i = 0; i < low && sounds.length < 32; i++) {
        const cue = this.ordered[i];
        if (!sustainedCue(cue) || cue.endTick! <= tick || !playable(cue) || this.seen.has(cue.id))
          continue;
        this.seen.set(cue.id, cue.endTick! + rate);
        sounds.push({ cue, delay: (cue.tick - tick) / rate / speed });
      }
    for (let i = low; i < this.ordered.length && this.ordered[i].tick <= horizon; i++) {
      const cue = this.ordered[i];
      if (!playable(cue)) continue;
      // Give the global winner announcement the full audio clock
      // horizon, even when the next visual frame arrives late.
      if (cue.category !== 'round' && cue.tick > end) continue;
      if (this.seen.has(cue.id) || sounds.length >= 128 || this.seen.size >= 4096) continue;
      this.seen.set(cue.id, sustainedCue(cue) ? cue.endTick! + rate : cue.tick);
      sounds.push({ cue, delay: (cue.tick - tick) / rate / speed });
    }
    const prefetch = warmWindow(this.ordered, tick, rate, speed, playable, (cue) =>
      wallSample && cue.shotAngles ? [wallSample] : [],
    );
    return { reset, sounds, prefetch };
  }
}
