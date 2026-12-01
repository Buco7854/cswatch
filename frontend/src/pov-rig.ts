import equipment from '../../shared/equipment-models.json' with { type: 'json' };
import { canonicalEquipmentKey } from './equipment-key';

/** Any recorded melee item: the official knives (`melee`, `melee_unusual` prefabs) by registry
 * kind, and knife names outside the registry, such as the arms race golden knife. */
export function isKnife(weapon: string) {
  const key = canonicalEquipmentKey(weapon);
  if (!key) return false;
  const item = Object.hasOwn(equipment.items, key)
    ? equipment.items[key as keyof typeof equipment.items]
    : undefined;
  return item ? item.kind === 'knife' : /knife|bayonet|karambit|dagger/.test(key);
}

/** The team's default knife rig: T for team 2, CT otherwise. */
export const teamKnife = (team: number) => (team === 2 ? 'knifet' : 'knife');

/** The first-person rigs to try for a held item, best first: the exact item's rig, then for a
 * knife the team's default knife and the other default, so a knife without its own prepared rig
 * is never drawn as nothing. The recording may use the generic knife name for the T knife. */
export function povRigCandidates(weapon: string, team: number) {
  const key = canonicalEquipmentKey(weapon);
  if (!key) return [];
  const exact = key === 'knife' ? teamKnife(team) : key;
  if (!isKnife(weapon)) return [exact];
  return [...new Set([exact, teamKnife(team), teamKnife(team === 2 ? 3 : 2)])];
}

/** The rigs from `povRigCandidates` that this instance has prepared. */
export function availablePovRigs(
  weapon: string,
  team: number,
  prepared: Readonly<Record<string, unknown>> | undefined,
) {
  return povRigCandidates(weapon, team).filter((id) => prepared && Object.hasOwn(prepared, id));
}

/** The world model to hold: the exact item's, or for a knife without one the team's default
 * knife (then the other default) among the prepared models. */
export function heldModelKey(
  weapon: string,
  team: number,
  prepared: Readonly<Record<string, unknown>> | undefined,
) {
  const key = canonicalEquipmentKey(weapon);
  if (!key || !prepared) return;
  if (Object.hasOwn(prepared, key)) return key;
  if (isKnife(weapon))
    return [teamKnife(team), teamKnife(team === 2 ? 3 : 2)].find((id) =>
      Object.hasOwn(prepared, id),
    );
}
