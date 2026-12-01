import { createContext, useContext, useReducer, useRef } from 'react';
import { useFrame } from '@react-three/fiber';

// The mounted canvas drives presentation time. A timer samples it for React and
// also drives playback in 2D while no compositor is attached.
export class ReplayFrames {
  tick = 0;
  /** The performance.now() time at which `tick` was sampled. */
  sampledAt = 0;
  private advance: ((now: number) => number) | undefined;
  private invalidate: (() => void) | undefined;
  private timer: ReturnType<typeof setInterval> | undefined;
  /** True while playback advances the clock; otherwise the published tick is current. */
  get active() {
    return this.advance !== undefined;
  }
  attach(invalidate: () => void) {
    this.invalidate = invalidate;
    invalidate();
    return () => {
      if (this.invalidate === invalidate) this.invalidate = undefined;
    };
  }
  sample(now: number) {
    if (this.advance && !document.hidden) {
      this.tick = this.advance(now);
      this.sampledAt = now;
      this.invalidate?.();
    }
  }
  play(advance: (now: number) => number, publish: (tick: number) => void) {
    this.advance = advance;
    this.invalidate?.();
    this.timer = setInterval(() => {
      if (document.hidden) return;
      // Publish the tick at this moment, even if the next canvas frame has not run yet.
      this.sample(performance.now());
      publish(this.tick);
    }, 100);
    return () => {
      clearInterval(this.timer);
      this.advance = undefined;
      publish(this.tick);
    };
  }
}
export const ReplayFrameContext = createContext<ReplayFrames | null>(null);

/** Demo time for everything drawn in the 3D scene. React publishes the replay tick about ten
 * times a second for the HUD; the scene reads the frame clock instead and re-renders whenever a
 * rendered frame moved it, so motion advances on every frame rather than in 100 ms steps. */
export function useSceneTick(published: number) {
  const frames = useContext(ReplayFrameContext);
  const [, rerender] = useReducer((count: number) => count + 1, 0);
  const rendered = useRef(Number.NaN);
  const value = frames?.active ? frames.tick : published;
  rendered.current = value;
  // After the clock is sampled for this frame (priority -100).
  useFrame(() => {
    if (frames?.active && frames.tick !== rendered.current) rerender();
  }, -99);
  return value;
}
