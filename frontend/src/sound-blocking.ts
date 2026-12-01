/** csgo_mega's event blocking: with block_matching_events, a new instance of the same event
 * is not started within block_duration seconds of the last one from the same entity
 * (block_match_entity), or within block_distance inches when the entity is not matched. The
 * recording carries server events, some of them twice; the game starts one. Ticks are
 * recorded demo ticks, so the rule is the same on every seek and at every speed. */
export type BlockRule = readonly [duration: number, matchEntity: boolean, distance: number];
type Started = { tick: number; actor?: string; x: number; y: number; z: number };

export class EventBlocker {
  private started = new Map<string, Started[]>();
  /** True when the cue may start; records it. */
  admit(
    event: string,
    rule: BlockRule | undefined,
    tick: number,
    rate: number,
    actor: string | undefined,
    position: { x: number; y: number; z: number } | undefined,
  ) {
    if (!rule || !(rule[0] > 0) || !Number.isFinite(tick) || !(rate > 0)) return true;
    const key = event.toLowerCase();
    const list = (this.started.get(key) ?? []).filter(
      (entry) => tick - entry.tick >= 0 && (tick - entry.tick) / rate < rule[0],
    );
    const at = position ?? { x: NaN, y: NaN, z: NaN };
    const blocked = list.some((entry) =>
      rule[1] && actor !== undefined && entry.actor !== undefined
        ? entry.actor === actor
        : Math.hypot(entry.x - at.x, entry.y - at.y, entry.z - at.z) <= rule[2],
    );
    if (!blocked) list.push({ tick, actor, ...at });
    // Bounded: only starts inside the longest block window are kept.
    this.started.set(key, list.slice(-64));
    if (this.started.size > 512) this.started.delete(this.started.keys().next().value!);
    return !blocked;
  }
  reset() {
    this.started.clear();
  }
}

/** The recorded player a positioned sound belongs to: the nearest living player within reach
 * of the sound's position at its tick (server sound events carry a position, not an entity). */
export function nearestActor(
  players: readonly { id: string; x: number; y: number; z: number; alive?: boolean }[],
  position: { x: number; y: number; z: number },
  reach = 64,
) {
  let best: string | undefined,
    distance = reach;
  for (const player of players) {
    if (player.alive === false) continue;
    const d = Math.hypot(player.x - position.x, player.y - position.y, player.z - position.z);
    if (d <= distance) {
      distance = d;
      best = player.id;
    }
  }
  return best;
}
