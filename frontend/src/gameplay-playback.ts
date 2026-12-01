import { authoredDistanceGain } from './sound-distance';
import type {
  GameplaySoundCategory,
  GameplaySoundCue,
  SharedGameplaySoundCatalog,
} from '../../shared/gameplay-sounds';
import { GameplayAudioTimeline, sustainedCue, warmWindow } from './gameplay-audio-timeline';
import { cueTiming, LateStartGate } from './late-cues';
import { cueEvent, cueLevel, occlusionStage, unfilteredStereo, type EventMix } from './sound-mix';
import { EventBlocker } from './sound-blocking';
import { connectVoice } from './voice-graph';
import registry from '../../shared/gameplay-sounds.json';

type DistanceItem = { distance?: readonly (readonly number[])[]; distant?: string };
const authored = registry.items as Record<string, DistanceItem | undefined>;

/** The official event's distance-to-volume curve, in inches, linear between its
 * points and held beyond them. */
export function distanceGain(curve: readonly (readonly number[])[], inches: number) {
  if (!curve.length) return 1;
  if (inches <= curve[0][0]) return curve[0][1];
  for (let i = 1; i < curve.length; i++) {
    const [x1, y1] = curve[i];
    if (inches <= x1) {
      const [x0, y0] = curve[i - 1];
      return x1 > x0 ? y0 + ((y1 - y0) * (inches - x0)) / (x1 - x0) : y1;
    }
  }
  return curve[curve.length - 1][1];
}
import { GameplaySoundBuffers } from './gameplay-sound-buffers';
import { ViewerAudio } from './viewer-audio';
import {
  nearWallContact,
  wallImpactSample,
  wallImpactSampleFor,
  type WallTrace,
} from './shot-wall-audio';

type Vec3 = [number, number, number];
type SpatialVoice = {
  at: Vec3;
  /** Audio-clock start; until then a predicted listener sets its levels. */
  startAt: number;
  event: EventMix | undefined;
  level: number;
  gainAt: (inches: number) => number | undefined;
  cueGain: GainNode;
  direct: GainNode;
  spatialized: GainNode;
  occlusion?: {
    filter: BiquadFilterNode;
    after: GainNode;
    wet: GainNode;
    dry: GainNode;
    value: number;
    nextAt: number;
  };
};
/** Occlusion rays: at most this many per listener update, a voice retraced at most this often,
 * results reused for listener/source cells of this size; changes settle in about 100 ms. */
export const occlusionLimits = Object.freeze({
  raysPerFrame: 8,
  raysPerSync: 16,
  intervalMs: 100,
  cellMetres: 0.25,
  smoothing: 0.033,
});
const listenerInches = (context: AudioContext, at: Vec3, from?: Vec3) => {
  const listener = context.listener as Partial<AudioListener> | undefined;
  return (
    Math.hypot(
      at[0] - (from?.[0] ?? listener?.positionX?.value ?? 0),
      at[1] - (from?.[1] ?? listener?.positionY?.value ?? 0),
      at[2] - (from?.[2] ?? listener?.positionZ?.value ?? 0),
    ) / 0.0254
  );
};

/** What happened to planned cues; verification builds expose it as `gameplayAudio`. */
export type GameplayAudioStats = {
  planned: number;
  started: number;
  late: number;
  over: number;
  burst: number;
  limited: number;
  unavailable: number;
  /** Samples that arrived after a pause, seek or reset had replaced their window. */
  stale: number;
  /** Planned while their sample was still decoding (decode-ahead did not reach them in time). */
  waited: number;
  /** Beyond the event's authored distance curve: the game plays nothing either. */
  inaudible: number;
  /** Not started: the same event from the same entity started within its block window. */
  blocked: number;
  /** Occlusion rays traced, the time spent tracing and updating voices, and listener updates. */
  rays: number;
  voiceMs: number;
  voiceUpdates: number;
  resets: number;
  stops: number;
};

type LateStart = {
  key: string;
  elapsed: number;
  play: () => void;
  skip: () => void;
};

/** Recorded gameplay and optional nearby wall contacts share the playback clock and source limits.
 * Samples of the upcoming window decode ahead of their cues; a sample that is still late starts
 * at its elapsed offset, and a cue is dropped only once it is over. */
export class GameplayPlayback {
  private timeline = new GameplayAudioTimeline();
  private buffers: GameplaySoundBuffers;
  private gain: GainNode | null = null;
  private sources = new Map<AudioBufferSourceNode, () => void>();
  // Decoded bytes of the distinct buffers that are playing; overlapping cues share a buffer.
  private activeBytes = 0;
  private uses = new Map<AudioBuffer, number>();
  private generation = 0;
  private scope = '';
  private closed = false;
  private release: () => void;
  private gate = new LateStartGate();
  private blocker = new EventBlocker();
  private voices = new Set<SpatialVoice>();
  private trace: WallTrace | undefined;
  private occlusionCache = new Map<string, { blocked: boolean; at: number }>();
  private raysLeft = 0;
  private releaseListener: () => void;
  /** Verification builds: each started voice and the levels applied to it. */
  onStart:
    | ((voice: {
        soundId: string;
        event?: string;
        mixgroup?: string;
        level: number;
        distance?: number;
        inches?: number;
        unfiltered?: number;
        occlusion?: number;
        rate: number;
        offset: number;
      }) => void)
    | undefined;
  /** Where the listener will be at a recorded tick (metres, Web Audio axes) when the view
   * follows a recorded player (POV, 2D); voices scheduled ahead start from it. */
  listenerAt: ((tick: number) => Vec3 | undefined) | undefined;
  /** The recorded player a cue without an actor belongs to (for event blocking). */
  attribute: ((cue: GameplaySoundCue) => string | undefined) | undefined;
  private late: LateStart[] = [];
  readonly stats: GameplayAudioStats = {
    planned: 0,
    started: 0,
    late: 0,
    over: 0,
    burst: 0,
    limited: 0,
    unavailable: 0,
    stale: 0,
    waited: 0,
    inaudible: 0,
    blocked: 0,
    rays: 0,
    voiceMs: 0,
    voiceUpdates: 0,
    resets: 0,
    stops: 0,
  };
  constructor(
    private audio: ViewerAudio,
    private catalog: SharedGameplaySoundCatalog,
    private report: (message: string) => void,
  ) {
    this.buffers = new GameplaySoundBuffers(catalog, () => audio.context);
    this.release = audio.onFlush(() => this.stop());
    this.releaseListener = audio.onListener(() => this.updateVoices());
  }
  updateCatalog(catalog: SharedGameplaySoundCatalog) {
    const changed = Object.entries(this.catalog.items).some(
      ([id, item]) => catalog.items[id] && catalog.items[id].sha256 !== item.sha256,
    );
    if (changed) {
      this.stop();
      this.buffers.close();
      this.buffers = new GameplaySoundBuffers(catalog, () => this.audio.context);
    } else this.buffers.updateCatalog(catalog);
    this.catalog = catalog;
  }
  private flush() {
    this.generation++;
    for (const stop of [...this.sources.values()]) stop();
    this.sources.clear();
    this.activeBytes = 0;
    this.uses.clear();
    this.late = [];
    this.gate.reset();
    this.blocker.reset();
    this.voices.clear();
    // Decodes in progress finish into the cache; only the previous window's queue is dropped.
    this.buffers.retarget();
  }
  stop() {
    this.stats.stops++;
    this.flush();
    this.timeline.reset();
  }
  private playable(categories: readonly GameplaySoundCategory[]) {
    const allowed = new Set(categories);
    return (cue: GameplaySoundCue) =>
      allowed.has(cue.category) && cue.volume !== 0 && Boolean(this.catalog.items[cue.soundId]);
  }
  private layers(spatial: boolean, wallSample?: string) {
    return (cue: GameplaySoundCue) => {
      const extra: string[] = [];
      const far = spatial ? authored[cue.soundId]?.distant : undefined;
      if (far && this.catalog.items[far] && cue.category !== 'round') extra.push(far);
      if (wallSample && cue.shotAngles) extra.push(wallSample);
      return extra;
    };
  }
  /** Paused or after a seek: decode the samples of the window that playback would start. */
  warm(
    cues: GameplaySoundCue[],
    tick: number,
    rate: number,
    speed: number,
    categories: GameplaySoundCategory[],
    spatial: boolean,
  ) {
    if (this.closed) return;
    const wallSample = this.catalog.items[wallImpactSample] ? wallImpactSample : undefined;
    const now = performance.now();
    for (const { soundId, delay } of warmWindow(
      cues,
      tick,
      rate,
      speed,
      this.playable(categories),
      this.layers(spatial, wallSample),
    ))
      this.buffers.warm(soundId, now + delay * 1000);
  }
  /** `sampledAt` is the performance.now() time at which playback was at `tick` (default: now). */
  sync(
    cues: GameplaySoundCue[],
    tick: number,
    rate: number,
    speed: number,
    volume: number,
    categories: GameplaySoundCategory[],
    spatial: boolean,
    scope: string,
    locate: (cue: GameplaySoundCue) => { x: number; y: number; z: number } | undefined,
    ownActor?: string,
    rounds: readonly { tick: number }[] = [],
    wallTrace?: WallTrace,
    sampledAt?: number,
  ) {
    const context = this.audio.context;
    if (
      this.closed ||
      !context ||
      context.state !== 'running' ||
      this.audio.snapshot() !== 'running'
    )
      return;
    const scopeKey = `${scope}:${spatial}:${categories.join(',')}`;
    if (this.scope !== scopeKey) {
      this.stop();
      this.scope = scopeKey;
    }
    if (!this.gain) this.gain = this.audio.channel();
    if (!this.gain) return;
    this.gain.gain.value = Math.max(0, Math.min(1, volume));
    const wallSample =
      wallTrace && this.catalog.items[wallImpactSample] ? wallImpactSample : undefined;
    const sampledTime = sampledAt ?? performance.now();
    const plan = this.timeline.plan(
      cues,
      tick,
      rate,
      speed,
      sampledTime,
      this.playable(categories),
      wallSample,
    );
    if (plan.reset) {
      this.stats.resets++;
      this.flush();
    }
    const generation = this.generation;
    // Delays are measured from the moment the tick was sampled, not from this later call.
    const lag = sampledAt === undefined ? 0 : Math.max(0, (performance.now() - sampledAt) / 1000);
    // Decode ahead, nearest first, so samples are ready before their cues are due.
    for (const { soundId, delay } of plan.prefetch) {
      this.buffers.warm(soundId, sampledTime + delay * 1000);
      const far = spatial ? authored[soundId]?.distant : undefined;
      if (far && this.catalog.items[far]) this.buffers.warm(far, sampledTime + delay * 1000);
    }
    this.trace = wallTrace;
    this.raysLeft = occlusionLimits.raysPerSync;
    // csgo_mega event blocking: the recording repeats some server events; the game starts one.
    plan.sounds = plan.sounds.filter(({ cue }) => {
      const event = cueEvent(cue);
      if (!event?.mix.block) return true;
      const actor = cue.actor ?? (cue.position ? this.attribute?.(cue) : undefined);
      if (this.blocker.admit(event.name, event.mix.block, cue.tick, rate, actor, cue.position))
        return true;
      this.stats.blocked++;
      return false;
    });
    if (wallTrace && wallSample) {
      // A stalled render frame can schedule a burst. Keep optional geometry
      // queries bounded and leave the original sounds on their normal clock.
      const contacts = [];
      let queries = 0;
      const deadline = performance.now() + 2;
      for (const { cue, delay } of plan.sounds) {
        if (!cue.shotAngles) continue;
        if (++queries > 8 || performance.now() > deadline) break;
        const contact = nearWallContact(cue, wallTrace);
        if (contact) {
          const { material, ...position } = contact;
          const surface = wallImpactSampleFor(material);
          contacts.push({
            cue: {
              id: cue.id + '-wall',
              tick: cue.tick,
              category: cue.category,
              soundId: this.catalog.items[surface] ? surface : wallImpactSample,
              selection: cue.selection,
              evidence: cue.evidence,
              position,
            },
            delay,
          });
        }
      }
      plan.sounds.push(...contacts);
    }
    // The official distant layer of a firearm or explosion plays beside its near sample.
    if (spatial)
      for (const { cue, delay } of [...plan.sounds]) {
        const far = authored[cue.soundId]?.distant;
        if (!far || !this.catalog.items[far] || cue.category === 'round') continue;
        if (ownActor !== undefined && cue.actor === ownActor) continue;
        plan.sounds.push({ cue: { ...cue, id: cue.id + '-distant', soundId: far }, delay });
      }
    this.stats.planned += plan.sounds.length;
    for (const { cue, delay } of plan.sounds) {
      const start = context.currentTime + delay - lag;
      const nextRound =
        cue.category === 'round' ? rounds.find((round) => round.tick > cue.tick) : undefined;
      const endTick = Math.min(cue.endTick ?? Infinity, nextRound?.tick ?? Infinity);
      const end = endTick === Infinity ? undefined : start + (endTick - cue.tick) / rate / speed;
      if (!this.buffers.ready(cue.soundId)) this.stats.waited++;
      void this.buffers
        .get(cue.soundId, sampledTime + delay * 1000)
        .then((buffer) => {
          if (
            generation !== this.generation ||
            this.closed ||
            this.audio.context !== context ||
            this.audio.snapshot() !== 'running'
          ) {
            this.stats.stale++;
            return;
          }
          const loop = sustainedCue(cue) && end !== undefined;
          const playbackRate = speed * (cue.pitch ?? 1);
          const timing = cueTiming({
            start,
            now: context.currentTime,
            duration: buffer.duration,
            rate: playbackRate,
            loop,
            end,
          });
          if ('drop' in timing) {
            this.stats.over++;
            return;
          }
          const play = () =>
            this.play(context, cue, buffer, playbackRate, timing, loop, end, spatial, locate);
          if (!timing.late || loop) return play();
          this.stats.late++;
          this.queueLate({
            key: `${cue.soundId}:${cue.actor ?? (cue.position ? `${Math.round(cue.position.x)},${Math.round(cue.position.y)}` : '')}`,
            elapsed: context.currentTime - start,
            play,
            skip: () => this.stats.burst++,
          });
        })
        .catch((error) => {
          if (generation !== this.generation || this.closed || error?.name === 'AbortError') return;
          this.stats.unavailable++;
          this.report('Some game sounds could not be decoded or verified.');
        });
    }
  }
  /** Late samples that finish together start as one batch through the burst gate. */
  private queueLate(start: LateStart) {
    this.late.push(start);
    if (this.late.length > 1) return;
    const generation = this.generation;
    queueMicrotask(() => {
      if (generation !== this.generation) return;
      const batch = this.late.splice(0);
      const context = this.audio.context;
      if (!context || this.closed) return;
      const admitted = this.gate.admit(batch, context.currentTime);
      batch.forEach((late, index) => (admitted.has(index) ? late.play() : late.skip()));
    });
  }
  private play(
    context: AudioContext,
    cue: GameplaySoundCue,
    buffer: AudioBuffer,
    playbackRate: number,
    { at, offset }: { at: number; offset: number },
    loop: boolean,
    end: number | undefined,
    spatial: boolean,
    locate: (cue: GameplaySoundCue) => { x: number; y: number; z: number } | undefined,
  ) {
    const bytes = buffer.length * buffer.numberOfChannels * 4;
    const shared = (this.uses.get(buffer) ?? 0) > 0;
    if (this.sources.size >= 128 || (!shared && this.activeBytes + bytes > 16 * 1024 ** 2)) {
      this.stats.limited++;
      this.report('Some game sounds could not be played.');
      return;
    }
    const source = context.createBufferSource(),
      cueGain = context.createGain();
    source.buffer = buffer;
    source.playbackRate.value = playbackRate;
    // CS2's csgo_mega level: event volume × mix group volume (Default_Mix).
    const event = cueEvent(cue)?.mix;
    const level = cueLevel(cue);
    cueGain.gain.value = level;
    source.connect(cueGain);
    const nodes: AudioNode[] = [cueGain];
    // A firearm plays at its shooter's origin (csgo_mega without use_world_position); the
    // recorded event position is sometimes the muzzle, sometimes the feet.
    const shooter =
      event && !event.world && event.mixgroup === 'Weapons' && cue.actor ? locate(cue) : undefined;
    const position = cue.category === 'round' ? undefined : shooter || cue.position || locate(cue);
    let voice: SpatialVoice | undefined;
    let voiceInches: number | undefined;
    if (spatial && position) {
      // The event's position offset, in Source inches up; Web Audio is metres, Y up.
      const at3: Vec3 = [
        position.x * 0.0254,
        (position.z + (event?.offset ?? 0)) * 0.0254,
        -position.y * 0.0254,
      ];
      const curve = authored[cue.soundId]?.distance;
      const scale = event?.distanceScale ?? 1;
      const gainAt = (inches: number) =>
        authoredDistanceGain(cue.eventName, inches * scale) ??
        (curve ? distanceGain(curve, inches * scale) : undefined);
      // A voice that starts later is heard from where the recorded view will be then.
      const predicted = at > context.currentTime + 0.05 ? this.listenerAt?.(cue.tick) : undefined;
      const inches = listenerInches(context, at3, predicted);
      voiceInches = inches;
      const distance = gainAt(inches);
      // Beyond the curve the game plays nothing; keep the voice budget for audible cues.
      if (distance !== undefined && !(distance > 0)) {
        this.stats.inaudible++;
        source.disconnect();
        cueGain.disconnect();
        return;
      }
      if (distance !== undefined) cueGain.gain.value = level * distance;
      // Occlusion stage of the voice graph, before the HRTF (csgo_voice_main).
      const occludes = Boolean(this.trace && event && event.occlusion[0] > 0);
      const traced = occludes ? this.occluded(context, at3, predicted) : undefined;
      const stage = connectVoice(context, cueGain, this.gain!, {
        position: at3,
        event,
        occlusion: occludes ? (traced ?? 0) : undefined,
        unfiltered: unfilteredStereo(event, inches),
        rolloff: distance === undefined,
      });
      nodes.push(...stage.nodes);
      const { direct, spatialized } = stage;
      // Without a ray left now, the next listener update traces it.
      const occlusion = stage.occlusion && {
        ...stage.occlusion,
        value: traced ?? 0,
        nextAt: traced === undefined ? 0 : performance.now() + occlusionLimits.intervalMs,
      };
      voice = {
        at: at3,
        startAt: predicted ? at : 0,
        event,
        level,
        gainAt,
        cueGain,
        direct,
        spatialized,
        occlusion,
      };
    } else cueGain.connect(this.gain!);
    const disconnect = () => {
      for (const node of nodes) node.disconnect();
    };
    const cleanup = () => {
      this.sources.delete(source);
      if (voice) this.voices.delete(voice);
      const left = (this.uses.get(buffer) ?? 0) - 1;
      if (left > 0) this.uses.set(buffer, left);
      else if (this.uses.delete(buffer)) this.activeBytes = Math.max(0, this.activeBytes - bytes);
      disconnect();
    };
    const stop = this.audio.track(source, cleanup);
    if (!stop) {
      source.disconnect();
      disconnect();
      return;
    }
    this.sources.set(source, stop);
    if (voice) this.voices.add(voice);
    if (!shared) this.activeBytes += bytes;
    this.uses.set(buffer, (this.uses.get(buffer) ?? 0) + 1);
    source.loop = loop;
    try {
      source.start(Math.max(context.currentTime, at), offset);
      if (end !== undefined) source.stop(end);
      this.stats.started++;
      this.onStart?.({
        soundId: cue.soundId,
        event: cueEvent(cue)?.name,
        mixgroup: cueEvent(cue)?.mix.mixgroup,
        level: cueGain.gain.value,
        ...(voice
          ? {
              distance: voice.gainAt(voiceInches!),
              inches: voiceInches,
              unfiltered: voice.direct.gain.value,
              occlusion: voice.occlusion?.value,
            }
          : {}),
        rate: playbackRate,
        offset,
      });
    } catch {
      stop();
      this.report('Some game sounds could not be played.');
    }
  }
  /** Whether the listener-to-source segment is blocked by world geometry (0 or 1, Steam
   * Audio's raycast occlusion), reusing a recent result for the same listener and source cells.
   * Undefined when no trace is available or the ray budget is spent. */
  private occluded(context: AudioContext, at: Vec3, predicted?: Vec3) {
    const trace = this.trace,
      listener = context.listener as Partial<AudioListener> | undefined;
    if (!trace || (!predicted && !listener?.positionX)) return;
    const from: Vec3 = predicted
      ? [...predicted]
      : [listener!.positionX!.value, listener!.positionY!.value, listener!.positionZ!.value];
    const cell = (v: Vec3) => v.map((x) => Math.round(x / occlusionLimits.cellMetres)).join(',');
    const key = `${cell(from)}|${cell(at)}`,
      now = performance.now(),
      cached = this.occlusionCache.get(key);
    if (cached && now - cached.at < occlusionLimits.intervalMs) return cached.blocked ? 1 : 0;
    if (this.raysLeft <= 0) return;
    this.raysLeft--;
    this.stats.rays++;
    const end: Vec3 = [...at];
    const blocked = trace({ target: from, position: end }) !== end;
    if (this.occlusionCache.size > 512) this.occlusionCache.clear();
    this.occlusionCache.set(key, { blocked, at: now });
    return blocked ? 1 : 0;
  }
  /** Every listener update: active spatial voices follow the camera (distance level,
   * unfiltered share) and their occlusion, a bounded number of rays per update. */
  private updateVoices() {
    const context = this.audio.context;
    if (!context || !this.voices.size || this.closed) return;
    const started = performance.now();
    this.raysLeft = occlusionLimits.raysPerFrame;
    const time = context.currentTime,
      tau = occlusionLimits.smoothing;
    for (const voice of this.voices) {
      // Not started yet and placed from the recorded view: the live camera is elsewhere.
      if (time < voice.startAt) continue;
      const inches = listenerInches(context, voice.at);
      const distance = voice.gainAt(inches);
      if (distance !== undefined)
        voice.cueGain.gain.setTargetAtTime(voice.level * Math.max(0, distance), time, tau);
      const unfiltered = unfilteredStereo(voice.event, inches);
      voice.direct.gain.setTargetAtTime(unfiltered, time, tau);
      voice.spatialized.gain.setTargetAtTime(1 - unfiltered, time, tau);
      const occlusion = voice.occlusion;
      if (!occlusion || started < occlusion.nextAt) continue;
      const value = this.occluded(context, voice.at);
      if (value === undefined) continue;
      occlusion.nextAt = started + occlusionLimits.intervalMs;
      if (value === occlusion.value) continue;
      occlusion.value = value;
      const stage = occlusionStage(voice.event, value);
      occlusion.filter.frequency.setTargetAtTime(stage.frequency, time, tau);
      occlusion.after.gain.setTargetAtTime(stage.gain, time, tau);
      occlusion.wet.gain.setTargetAtTime(stage.mix, time, tau);
      occlusion.dry.gain.setTargetAtTime(1 - stage.mix, time, tau);
    }
    this.stats.voiceMs += performance.now() - started;
    this.stats.voiceUpdates++;
  }
  close() {
    this.closed = true;
    this.release();
    this.releaseListener();
    this.stop();
    this.buffers.close();
    this.audio.releaseChannel(this.gain);
    this.gain = null;
  }
}
