import { useEffect, useState } from 'react';
import { observeAssets, readAssetJSON } from '../asset-discovery';
import { t } from '../i18n';
import { viewerAssetStates } from '../viewer-assets';
import type {
  ViewerAssetKind,
  ViewerAssetReadiness,
  ViewerAssetState,
} from '../../../shared/presentation-assets';
import { SetupHelp } from './Controls';

const messages = {
  both: {
    missing: 'Sound and weapon models are unavailable.',
    waiting: 'Waiting for sound and weapon models.',
  },
  sound: { missing: 'Game sounds are unavailable.', waiting: 'Waiting for game sounds.' },
  weapons: { missing: 'Weapon models are unavailable.', waiting: 'Waiting for weapon models.' },
  artwork: {
    missing: 'Some shared artwork is unavailable.',
    waiting: 'Waiting for shared artwork.',
  },
} as const;

type NoticeOptions = { sound: boolean; models: boolean; effects: boolean; agents: boolean };

function noticeMessage(
  readiness: ViewerAssetReadiness,
  { sound, models, effects, agents }: NoticeOptions,
) {
  const affected = (kinds: ViewerAssetKind[], states: ViewerAssetState[]) =>
    kinds.some((kind) => states.includes(readiness[kind]));
  const artwork: ViewerAssetKind[] = ['equipment'];
  if (models) artwork.push('agents');
  if (models && agents) artwork.push('agent-models');
  if (effects) artwork.push('effects');
  let fallback: string | undefined;
  for (const status of ['missing', 'waiting'] as const) {
    const states: ViewerAssetState[] =
      status === 'missing' ? ['missing', 'failed'] : ['waiting', 'preparing'];
    const audio = sound && affected(['sound'], states);
    const weapons = models && affected(['equipment-models', 'viewmodels'], states);
    if (audio || weapons)
      return messages[audio && weapons ? 'both' : audio ? 'sound' : 'weapons'][status];
    if (!fallback && affected(artwork, states)) fallback = messages.artwork[status];
  }
  return fallback;
}

export function ViewerAssetNotice({ sound, models, effects, agents }: NoticeOptions) {
  const [readiness, setReadiness] = useState<ViewerAssetReadiness>();
  useEffect(
    () =>
      observeAssets({
        read: async (signal) =>
          viewerAssetStates(await readAssetJSON('/api/assets/readiness', 1024, signal)),
        complete: (value) => !noticeMessage(value, { sound, models, effects, agents }),
        fingerprint: JSON.stringify,
        changed: setReadiness,
      }),
    [sound, models, effects, agents],
  );
  const message = readiness && noticeMessage(readiness, { sound, models, effects, agents });
  return message ? (
    <div className="viewer-asset-notice" role="status">
      {t(message)}
      <SetupHelp administration compact />
    </div>
  ) : null;
}
