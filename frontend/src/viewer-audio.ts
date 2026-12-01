import { useEffect, useLayoutEffect, useMemo, useSyncExternalStore } from 'react';

export type ListenerPose = {
  position: [number, number, number];
  forward: [number, number, number];
  up: [number, number, number];
};
type ViewerAudioState = 'locked' | 'running' | 'unavailable' | 'closed';
const volume = (value: number) => (Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0);

/** Gain staging of the shared output. Below the threshold the stage is unity, so the authored
 * distance curves and the relative loudness of single sounds pass unchanged. Busy moments
 * (sprays, explosions, many steps) are compressed at a limiter ratio, and a soft ceiling keeps
 * every sample within full scale. */
export const outputStage = Object.freeze({
  thresholdDb: -3,
  ratio: 20,
  attack: 0.002,
  release: 0.25,
  /** The ceiling curve is the identity up to `linear` and approaches `ceiling` above it. */
  linear: 0.85,
  ceiling: 0.98,
});

/** DynamicsCompressorNode applies the Web Audio specification's automatic makeup gain,
 * (1 / curve(1.0))^0.6. With a hard knee the curve at 0 dBFS is threshold + (0 − threshold) / ratio,
 * so the trim after it is exact and the compressor only ever reduces. */
export function compressorMakeup(thresholdDb = outputStage.thresholdDb, ratio = outputStage.ratio) {
  const full = thresholdDb - thresholdDb / ratio;
  return Math.pow(10, (-full / 20) * 0.6);
}

function softCeiling() {
  const { linear, ceiling } = outputStage;
  const curve = new Float32Array(4097);
  for (let i = 0; i < curve.length; i++) {
    const x = (i / (curve.length - 1)) * 2 - 1,
      size = Math.abs(x);
    const y =
      size <= linear
        ? size
        : linear + (ceiling - linear) * Math.tanh((size - linear) / (ceiling - linear));
    curve[i] = Math.sign(x) * y;
  }
  return curve;
}

/** Connect `input` to `destination` through the compressor, its makeup trim and the ceiling.
 * A context that cannot build them still plays, connected directly. */
export function connectOutputStage(
  context: BaseAudioContext,
  input: AudioNode,
  destination: AudioNode,
): AudioNode[] {
  let stage: AudioNode[];
  try {
    const compressor = context.createDynamicsCompressor();
    compressor.threshold.value = outputStage.thresholdDb;
    compressor.knee.value = 0;
    compressor.ratio.value = outputStage.ratio;
    compressor.attack.value = outputStage.attack;
    compressor.release.value = outputStage.release;
    const trim = context.createGain();
    trim.gain.value = 1 / compressorMakeup();
    const ceiling = context.createWaveShaper();
    ceiling.curve = softCeiling();
    ceiling.oversample = '4x';
    stage = [compressor, trim, ceiling];
  } catch {
    input.connect(destination);
    return [];
  }
  input.connect(stage[0]);
  stage[0].connect(stage[1]);
  stage[1].connect(stage[2]);
  stage[2].connect(destination);
  return stage;
}

/** One lazy context per viewer identity. Voice and gameplay own separate gains,
 * but share autoplay, master volume, listener and a bounded source budget. */
export class ViewerAudio {
  context: AudioContext | null = null;
  private master: GainNode | null = null;
  private stage: AudioNode[] = [];
  private channels = new Set<GainNode>();
  private sources = new Map<AudioBufferSourceNode, () => void>();
  private listeners = new Set<() => void>();
  private resets = new Set<() => void>();
  private state: ViewerAudioState = 'locked';
  private closed = false;
  private concealed = false;
  private resumeAfterValidation = false;
  private pending: Promise<boolean> | null = null;
  private masterVolume = 1;
  private muted = false;
  private leases = 0;
  retain() {
    this.leases++;
    let active = true;
    return () => {
      if (!active) return;
      active = false;
      this.leases--;
      this.suspend();
      // React's development effect replay can reacquire this same memoized
      // scope before the microtask. Real unmounts still stop audio immediately.
      queueMicrotask(() => {
        if (!this.leases) this.close();
      });
    };
  }
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  snapshot = () => this.state;
  onFlush(reset: () => void) {
    this.resets.add(reset);
    return () => this.resets.delete(reset);
  }
  private listenerMoves = new Set<() => void>();
  /** Called after each listener update (every rendered frame in 3D). */
  onListener(moved: () => void) {
    this.listenerMoves.add(moved);
    return () => this.listenerMoves.delete(moved);
  }
  flush() {
    for (const reset of this.resets) reset();
    for (const stop of [...this.sources.values()]) stop();
  }
  private publish(state: ViewerAudioState) {
    if (this.state === state) return;
    this.state = state;
    for (const listener of this.listeners) listener();
  }
  unlock(): Promise<boolean> {
    if (this.closed || this.concealed) return Promise.resolve(false);
    if (this.pending) return this.pending;
    if (typeof AudioContext === 'undefined') {
      this.publish('unavailable');
      return Promise.resolve(false);
    }
    // Construction and resume happen synchronously inside the initiating user
    // gesture. Fetching/decoding is deliberately never part of this gate.
    if (!this.context) {
      try {
        this.context = new AudioContext({ sampleRate: 48000, latencyHint: 'interactive' });
        this.master = this.context.createGain();
        this.master.gain.value = this.muted ? 0 : this.masterVolume;
        this.stage = connectOutputStage(this.context, this.master, this.context.destination);
        this.context.onstatechange = () => {
          if (!this.closed)
            this.publish(
              !this.concealed && this.context?.state === 'running' ? 'running' : 'locked',
            );
        };
      } catch {
        void this.context?.close().catch(() => {});
        this.context = null;
        this.master = null;
        this.stage = [];
        this.publish('unavailable');
        return Promise.resolve(false);
      }
    }
    const context = this.context;
    this.pending = context
      .resume()
      .then(() => {
        if (this.closed || this.concealed) return false;
        const running = context.state === 'running';
        this.publish(running ? 'running' : 'locked');
        return running;
      })
      .catch(() => {
        if (!this.closed) this.publish('locked');
        return false;
      })
      .finally(() => {
        this.pending = null;
      });
    return this.pending;
  }
  setMaster(value: number, muted: boolean) {
    this.masterVolume = volume(value);
    this.muted = muted;
    if (this.master) this.master.gain.value = muted || this.concealed ? 0 : this.masterVolume;
  }
  setConcealed(concealed: boolean) {
    if (this.concealed === concealed) return;
    this.concealed = concealed;
    this.setMaster(this.masterVolume, this.muted);
    if (concealed) this.resumeAfterValidation = this.suspend();
    else if (this.resumeAfterValidation) {
      this.resumeAfterValidation = false;
      void this.unlock();
    }
  }
  channel(): GainNode | null {
    if (this.closed || !this.context || !this.master || this.channels.size >= 4) return null;
    const gain = this.context.createGain();
    gain.connect(this.master);
    this.channels.add(gain);
    return gain;
  }
  releaseChannel(gain: GainNode | null) {
    gain?.disconnect();
    if (gain) this.channels.delete(gain);
  }
  /** Returns a private stop lease, or rejects admission without retaining nodes. */
  track(source: AudioBufferSourceNode, ended: () => void): (() => void) | null {
    if (this.closed || this.concealed || this.state !== 'running' || this.sources.size >= 256)
      return null;
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      source.removeEventListener('ended', finish);
      this.sources.delete(source);
      source.disconnect();
      ended();
    };
    const stop = () => {
      try {
        source.stop();
      } catch {}
      finish();
    };
    source.addEventListener('ended', finish, { once: true });
    this.sources.set(source, stop);
    return stop;
  }
  setListener(pose: ListenerPose) {
    const context = this.context;
    if (!context || this.closed || context.state !== 'running') return;
    if (
      ![...pose.position, ...pose.forward, ...pose.up].every(
        (value) => Number.isFinite(value) && Math.abs(value) <= 1e7,
      )
    )
      return;
    const listener = context.listener;
    [listener.positionX, listener.positionY, listener.positionZ].forEach((value, index) => {
      value.value = pose.position[index];
    });
    [listener.forwardX, listener.forwardY, listener.forwardZ].forEach((value, index) => {
      value.value = pose.forward[index];
    });
    [listener.upX, listener.upY, listener.upZ].forEach((value, index) => {
      value.value = pose.up[index];
    });
    for (const moved of this.listenerMoves) moved();
  }
  suspend() {
    const resume = this.state === 'running';
    this.flush();
    this.publish('locked');
    void this.context?.suspend().catch(() => {});
    return resume;
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    this.flush();
    this.resets.clear();
    this.listenerMoves.clear();
    for (const channel of this.channels) channel.disconnect();
    this.channels.clear();
    this.master?.disconnect();
    for (const node of this.stage) node.disconnect();
    this.stage = [];
    if (this.context) {
      this.context.onstatechange = null;
      void this.context.close().catch(() => {});
    }
    this.context = null;
    this.master = null;
    this.publish('closed');
    this.listeners.clear();
  }
}
export function useViewerAudio(identity: string, concealed = false) {
  const audio = useMemo(() => new ViewerAudio(), [identity]);
  useLayoutEffect(() => audio.setConcealed(concealed), [audio, concealed]);
  useEffect(() => audio.retain(), [audio]);
  return audio;
}
export function useViewerAudioState(audio: ViewerAudio) {
  return useSyncExternalStore(audio.subscribe, audio.snapshot, audio.snapshot);
}
