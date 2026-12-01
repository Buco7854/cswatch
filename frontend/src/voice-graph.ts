import { occlusionFilterQ, occlusionStage, type EventMix } from './sound-mix';

export type VoiceStage = {
  panner: PannerNode;
  /** The unspatialized share (distance_unfiltered_stereo_mapping_curve). */
  direct: GainNode;
  /** The HRTF share. */
  spatialized: GainNode;
  occlusion?: { filter: BiquadFilterNode; wet: GainNode; dry: GainNode; after: GainNode };
  nodes: AudioNode[];
};

/** One spatial voice of csgo_voice_main, from its level stage to the output: the occlusion
 * low-pass blended by the event's intensity and its gain, then the unspatialized share beside
 * the HRTF. Positions are metres, Web Audio axes. */
export function connectVoice(
  context: BaseAudioContext,
  input: AudioNode,
  output: AudioNode,
  {
    position,
    event,
    occlusion,
    unfiltered,
    rolloff,
  }: {
    position: readonly [number, number, number];
    event: EventMix | undefined;
    /** 0–1, or undefined for a voice without an occlusion stage. */
    occlusion: number | undefined;
    unfiltered: number;
    /** False when an authored curve sets the level: the panner then only places the sound. */
    rolloff: boolean;
  },
): VoiceStage {
  const nodes: AudioNode[] = [];
  let feed = input;
  let stage: VoiceStage['occlusion'];
  if (occlusion !== undefined) {
    const filter = context.createBiquadFilter(),
      wet = context.createGain(),
      dry = context.createGain(),
      after = context.createGain();
    filter.type = 'lowpass';
    filter.Q.value = occlusionFilterQ;
    const values = occlusionStage(event, occlusion);
    filter.frequency.value = values.frequency;
    wet.gain.value = values.mix;
    dry.gain.value = 1 - values.mix;
    after.gain.value = values.gain;
    input.connect(dry);
    dry.connect(after);
    input.connect(filter);
    filter.connect(wet);
    wet.connect(after);
    feed = after;
    stage = { filter, wet, dry, after };
    nodes.push(filter, wet, dry, after);
  }
  const panner = context.createPanner();
  // Steam Audio's HRTF in the game; the browser's HRTF here.
  panner.panningModel = 'HRTF';
  panner.distanceModel = 'inverse';
  panner.refDistance = 3;
  panner.maxDistance = 250;
  panner.rolloffFactor = rolloff ? 1 : 0;
  panner.positionX.value = position[0];
  panner.positionY.value = position[1];
  panner.positionZ.value = position[2];
  const direct = context.createGain(),
    spatialized = context.createGain();
  direct.gain.value = unfiltered;
  spatialized.gain.value = 1 - unfiltered;
  feed.connect(direct);
  direct.connect(output);
  feed.connect(panner);
  panner.connect(spatialized);
  spatialized.connect(output);
  nodes.push(panner, direct, spatialized);
  return { panner, direct, spatialized, occlusion: stage, nodes };
}
