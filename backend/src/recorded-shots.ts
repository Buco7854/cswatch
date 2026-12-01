import type { DemoReader } from 'cs2parser';
import type { GameEvent } from '../../shared/playback.js';

/** CS2's weapon_recoil_scale: the shooting angle is the eye angle plus twice the aim punch.
 * Fitted on the pinned fixture, the recorded firearm message's pitch minus the pawn's eye
 * pitch is 2.02 × m_aimPunchAngle (residual sd 0.36°). Used only when a shot has no message. */
export const recoilScale = 2;

type Ray = {
  x: number;
  y: number;
  z: number;
  pitch: number;
  yaw: number;
  spread?: number;
  index?: number;
};
const finite = (...values: unknown[]) =>
  values.every((value) => typeof value === 'number' && Number.isFinite(value));
const valid = (ray: Ray) =>
  finite(ray.x, ray.y, ray.z, ray.pitch, ray.yaw) &&
  Math.max(Math.abs(ray.x), Math.abs(ray.y), Math.abs(ray.z)) <= 65536 &&
  Math.abs(ray.pitch) <= 90 &&
  Math.abs(ray.yaw) <= 360;
const round = (value: number, places = 1000) => Math.round(value * places) / places;

/** Each recorded firearm shot's ray, written onto its weapon_fire event:
 *  - shot_source "message": the server's firearm message (GE_FireBulletsId): its eye origin
 *    and shooting angles (eye plus recoil at the shot's own sub-tick moment) and its
 *    inaccuracy + spread bound in radians. The per-bullet offset inside that bound comes from
 *    the message's seed through the game's code and is not reconstructed. Its recoil index
 *    (shots into the burst) is written as shot_index; it sets which shots draw a tracer.
 *  - shot_source "punch": no message; the pawn's eye at the weapon_fire event plus
 *    recoilScale × its recorded aim punch.
 * Shots without either keep the viewer's frame-interpolated eye. */
export function observeRecordedShots(
  reader: DemoReader,
  events: GameEvent[],
  actors: ReadonlySet<string>,
  lastTick: number,
  limit = 100_000,
) {
  const messages = new Map<string, Ray[]>();
  const fallbacks = new Map<string, Ray>();
  let count = 0;
  const tickOk = () =>
    Number.isSafeInteger(reader.currentTick) &&
    reader.currentTick >= 0 &&
    reader.currentTick <= lastTick;
  reader.on('GE_FireBulletsId', (message) => {
    if (!tickOk() || count >= limit) return;
    const { player, angles, origin, spread, inaccuracy, recoil_index } = message;
    if (player === undefined || !Number.isInteger(player) || player < 0 || player >= 0xffffff)
      return;
    // The message and controller property both carry the compact network handle.
    const controller = reader.getPawn(player & 0x3fff)?.controller;
    const properties = controller?.entity?.properties as Record<string, unknown> | undefined;
    if (
      !controller ||
      !actors.has(controller.steamId) ||
      properties?.['CCSPlayerController.m_hPlayerPawn'] !== player
    )
      return;
    const ray = {
      x: origin?.x as number,
      y: origin?.y as number,
      z: origin?.z as number,
      pitch: angles?.x as number,
      yaw: angles?.y as number,
      ...(finite(spread, inaccuracy) &&
      spread! >= 0 &&
      inaccuracy! >= 0 &&
      spread! + inaccuracy! <= 0.1
        ? { spread: spread! + inaccuracy! }
        : {}),
      ...(finite(recoil_index) && recoil_index! >= 0 && recoil_index! <= 1000
        ? { index: recoil_index! }
        : {}),
    };
    if (!valid(ray)) return;
    const key = controller.steamId + ':' + reader.currentTick;
    const list = messages.get(key) ?? [];
    list.push(ray);
    messages.set(key, list);
    count++;
  });
  reader.gameEvents.on('weapon_fire', (event) => {
    if (!tickOk() || count >= limit) return;
    const steamId = (event as { player?: { steamId?: string } }).player?.steamId;
    if (!steamId || !actors.has(steamId)) return;
    const controller = reader.playerControllers.find((candidate) => candidate.steamId === steamId);
    const pawn = controller?.pawn;
    const properties = pawn?.entity?.properties as Record<string, unknown> | undefined;
    if (!pawn?.isAlive || !properties) return;
    const eye = properties['CCSPlayerPawn.m_angEyeAngles'] as number[] | undefined;
    const punch = properties['CCSPlayerPawn.m_aimPunchAngle'] as number[] | undefined;
    const viewZ = properties['CCSPlayerPawn.m_vecViewOffset.m_vecZ'];
    if (!eye || !punch || !finite(eye[0], eye[1], punch[0], punch[1], viewZ)) return;
    const position = pawn.position;
    const ray = {
      x: position.x,
      y: position.y,
      z: position.z + (viewZ as number),
      pitch: eye[0] + recoilScale * punch[0],
      yaw: eye[1] + recoilScale * punch[1],
    };
    if (valid(ray)) fallbacks.set(steamId + ':' + reader.currentTick, ray);
  });
  /** Annotates the firearm weapon_fire events in place. */
  return function finish() {
    const used = new Set<string>();
    let recorded = 0,
      punched = 0;
    for (const event of events) {
      if (
        event.type !== 'weapon_fire' ||
        typeof event.user_steamid !== 'string' ||
        /knife|bayonet|grenade|flashbang|molotov|decoy|c4/i.test(String(event.weapon ?? ''))
      )
        continue;
      // The message and the event may land a tick apart.
      let source: 'message' | 'punch' | undefined, ray: Ray | undefined;
      for (const offset of [0, -1, 1]) {
        const key = event.user_steamid + ':' + (event.tick + offset);
        const list = messages.get(key);
        // More than one message for the shooter at that tick has no unique ray.
        if (list?.length === 1 && !used.has(key)) {
          used.add(key);
          ray = list[0];
          source = 'message';
          break;
        }
      }
      if (!ray) {
        ray = fallbacks.get(event.user_steamid + ':' + event.tick);
        if (ray) source = 'punch';
      }
      if (!ray || !source) continue;
      event.shot_x = round(ray.x);
      event.shot_y = round(ray.y);
      event.shot_z = round(ray.z);
      event.shot_pitch = round(ray.pitch, 10000);
      event.shot_yaw = round(ray.yaw, 10000);
      if (ray.spread !== undefined) event.shot_spread = round(ray.spread, 1e6);
      if (ray.index !== undefined) event.shot_index = round(ray.index);
      event.shot_source = source;
      if (source === 'message') recorded++;
      else punched++;
    }
    return { recorded, punched };
  };
}
