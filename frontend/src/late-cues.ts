/** When a recorded cue's sample becomes ready after the cue was due, the cue starts where it
 * would be by now: only the part that has already passed is skipped. A cue that is already
 * over is dropped, and late starts never pile up at one moment. Times are audio-clock seconds. */
export const lateCueLimits = Object.freeze({
  // A cue at most this late plays as scheduled (from its elapsed offset), like an on-time one.
  tolerance: 0.1,
  // A one-shot with less than this left is over: a tail this short is only a click.
  tail: 0.02,
  // Late starts admitted from one batch of samples finishing together, nearest the cue first.
  batch: 3,
  // And within any window of this many seconds.
  window: 0.25,
  perWindow: 6,
});

export type CueTiming =
  | { drop: 'over' }
  | {
      /** Audio-clock start, never in the past. */
      at: number;
      /** Seconds into the sample. */
      offset: number;
      /** Ready later than the tolerance; subject to the burst gate. */
      late: boolean;
    };

/** Where a cue scheduled for `start` begins when its sample is ready at `now`. `end` is a
 * recorded stop on the audio clock; `rate` is the source's playback rate. */
export function cueTiming({
  start,
  now,
  duration,
  rate,
  loop,
  end,
}: {
  start: number;
  now: number;
  duration: number;
  rate: number;
  loop: boolean;
  end?: number;
}): CueTiming {
  if (end !== undefined && end <= now) return { drop: 'over' };
  const elapsed = Math.max(0, now - start);
  const position = elapsed * rate;
  if (!loop && duration - position < lateCueLimits.tail) return { drop: 'over' };
  return {
    at: Math.max(now, start),
    offset: loop && duration > 0 ? position % duration : position,
    late: elapsed > lateCueLimits.tolerance,
  };
}

/** Admits late starts so a stalled moment resumes with the newest cue of each sound and actor,
 * not with every missed cue at once. */
export class LateStartGate {
  private recent: number[] = [];
  /** `candidates` finished together at `now`; returns the indices allowed to start. */
  admit(candidates: readonly { key: string; elapsed: number }[], now: number) {
    this.recent = this.recent.filter((at) => now - at < lateCueLimits.window && at <= now);
    const newest = new Map<string, number>();
    candidates.forEach((candidate, index) => {
      const kept = newest.get(candidate.key);
      if (kept === undefined || candidate.elapsed < candidates[kept].elapsed)
        newest.set(candidate.key, index);
    });
    const order = [...newest.values()].sort(
      (a, b) => candidates[a].elapsed - candidates[b].elapsed || a - b,
    );
    const admitted = new Set<number>();
    for (const index of order) {
      if (admitted.size >= lateCueLimits.batch || this.recent.length >= lateCueLimits.perWindow)
        break;
      admitted.add(index);
      this.recent.push(now);
    }
    return admitted;
  }
  reset() {
    this.recent = [];
  }
}
