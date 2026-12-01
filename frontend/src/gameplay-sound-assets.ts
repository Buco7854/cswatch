import type {
  GameplaySoundCue,
  GameplaySoundInfo,
  SharedGameplaySoundCatalog,
} from '../../shared/gameplay-sounds';
import registry from '../../shared/gameplay-sounds.json';
import { gameplayAudioLimits } from '../../shared/gameplay-sound-files.mjs';
import { readMapJSON } from './demo-map-assets';

export const gameplaySoundCategories = [
  'weapon',
  'footstep',
  'reload',
  'utility',
  'objective',
  'round',
] as const;
const record = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Invalid game sound data');
  return value as Record<string, unknown>;
};
const integer = (value: unknown, minimum: number, maximum: number) =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= minimum && value <= maximum;
export function validateGameplaySoundCatalog(value: unknown): SharedGameplaySoundCatalog {
  const input = record(value),
    items = record(input.items);
  if (input.schemaVersion !== 1 || Object.keys(items).length > gameplayAudioLimits.bankItems)
    throw new Error('Invalid game sound catalog');
  const result: SharedGameplaySoundCatalog = { schemaVersion: 1, items: {} };
  let total = 0;
  for (const [id, raw] of Object.entries(items)) {
    const item = record(raw);
    if (
      !Object.hasOwn(registry.items, id) ||
      item.mime !== 'audio/wav' ||
      item.url !== `/api/sound-assets/${id}.wav` ||
      typeof item.sha256 !== 'string' ||
      !/^[a-f0-9]{64}$/.test(item.sha256) ||
      !integer(item.bytes, 44, gameplayAudioLimits.bytes) ||
      typeof item.durationMs !== 'number' ||
      !Number.isFinite(item.durationMs) ||
      item.durationMs <= 0 ||
      item.durationMs > gameplayAudioLimits.durationMs ||
      !integer(item.sampleRate, 8000, 48000) ||
      !integer(item.channels, 1, 2)
    )
      throw new Error('Invalid game sound asset');
    total += item.bytes as number;
    if (total > gameplayAudioLimits.bankBytes)
      throw new Error('Game sound catalog exceeds its bound');
    result.items[id] = {
      url: item.url as string,
      sha256: item.sha256,
      bytes: item.bytes as number,
      durationMs: item.durationMs as number,
      sampleRate: item.sampleRate as number,
      channels: item.channels as number,
      mime: 'audio/wav',
    };
  }
  return result;
}
export function validateGameplaySoundCues(
  value: unknown,
  first = 0,
  last = 691200,
  matchLast = 691200,
): GameplaySoundCue[] {
  if (!Array.isArray(value) || value.length > 4096) throw new Error('Invalid recorded game sounds');
  const seen = new Set<string>();
  return value.map((raw) => {
    const item = record(raw);
    if (
      typeof item.id !== 'string' ||
      !item.id ||
      item.id.length > 100 ||
      seen.has(item.id) ||
      typeof item.tick !== 'number' ||
      !Number.isFinite(item.tick) ||
      item.tick < first ||
      item.tick > last ||
      typeof item.soundId !== 'string' ||
      !Object.hasOwn(registry.items, item.soundId) ||
      registry.items[item.soundId as keyof typeof registry.items].category !== item.category ||
      !['game-event', 'network-sound'].includes(String(item.evidence)) ||
      !['representative', 'recorded'].includes(String(item.selection)) ||
      (item.eventName !== undefined &&
        (typeof item.eventName !== 'string' || !item.eventName || item.eventName.length > 128)) ||
      (item.endTick !== undefined &&
        (typeof item.endTick !== 'number' ||
          !Number.isFinite(item.endTick) ||
          item.endTick < item.tick ||
          item.endTick > matchLast)) ||
      (item.actor !== undefined &&
        (typeof item.actor !== 'string' || !/^\d{1,20}$/.test(item.actor))) ||
      (item.volume !== undefined &&
        (typeof item.volume !== 'number' ||
          !Number.isFinite(item.volume) ||
          item.volume < 0 ||
          item.volume > 1)) ||
      (item.pitch !== undefined &&
        (typeof item.pitch !== 'number' ||
          !Number.isFinite(item.pitch) ||
          item.pitch < 0.25 ||
          item.pitch > 4))
    )
      throw new Error('Invalid recorded game sound');
    if (item.position !== undefined) {
      const position = record(item.position);
      if (
        !['x', 'y', 'z'].every(
          (key) =>
            typeof position[key] === 'number' &&
            Number.isFinite(position[key]) &&
            Math.abs(position[key] as number) <= 1e7,
        )
      )
        throw new Error('Invalid sound position');
    }
    if (item.shotAngles !== undefined) {
      const { pitch, yaw } = record(item.shotAngles);
      if (
        item.evidence !== 'game-event' ||
        item.category !== 'weapon' ||
        !item.actor ||
        !item.position ||
        !item.soundId.endsWith('-fire') ||
        typeof pitch !== 'number' ||
        !Number.isFinite(pitch) ||
        Math.abs(pitch) > 90 ||
        typeof yaw !== 'number' ||
        !Number.isFinite(yaw) ||
        Math.abs(yaw) > 360
      )
        throw new Error('Invalid recorded shot direction');
    }
    seen.add(item.id);
    return item as unknown as GameplaySoundCue;
  });
}
export function validateGameplaySoundInfo(value: unknown): GameplaySoundInfo {
  const input = record(value),
    coverage = record(input.coverage);
  if (
    typeof input.truncated !== 'boolean' ||
    Object.keys(coverage).length !== 6 ||
    !gameplaySoundCategories.every((category) =>
      ['available', 'partial', 'unavailable'].includes(String(coverage[category])),
    )
  )
    throw new Error('Invalid game sound coverage');
  return {
    coverage: Object.fromEntries(
      gameplaySoundCategories.map((category) => [category, coverage[category]]),
    ) as GameplaySoundInfo['coverage'],
    truncated: input.truncated,
  };
}
export async function fetchGameplaySoundCatalog(signal: AbortSignal) {
  const response = await fetch('/api/sound-assets', {
    signal,
    credentials: 'same-origin',
    redirect: 'error',
    headers: { Accept: 'application/json' },
  });
  if (!response.ok) throw new Error('Game sound catalog unavailable');
  return validateGameplaySoundCatalog(
    await readMapJSON(response, gameplayAudioLimits.catalogBytes),
  );
}
