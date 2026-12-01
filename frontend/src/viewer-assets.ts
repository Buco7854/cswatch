import type {
  ViewerAssetKind,
  ViewerAssetReadiness,
  ViewerAssetState,
} from '../../shared/presentation-assets';

export const assetLabels: Record<ViewerAssetKind, string> = {
  agents: 'Player models',
  equipment: 'Weapon icons',
  'equipment-models': 'Weapon models',
  viewmodels: 'First-person rigs',
  'agent-models': 'Recorded agent models',
  sound: 'Game sounds',
  effects: 'Effect textures',
};

const states = new Set<ViewerAssetState>(['ready', 'waiting', 'preparing', 'failed', 'missing']);

export function viewerAssetStates(value: unknown): ViewerAssetReadiness {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    !Object.keys(assetLabels).every(
      (kind) =>
        Object.hasOwn(value, kind) &&
        states.has((value as ViewerAssetReadiness)[kind as ViewerAssetKind]),
    )
  ) {
    throw Error('Invalid asset readiness');
  }
  return value as ViewerAssetReadiness;
}
