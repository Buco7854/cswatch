import test from 'node:test';
import assert from 'node:assert/strict';
import { observeRecordedShots, recoilScale } from '../src/recorded-shots.js';
import type { GameEvent } from '../../shared/playback.js';

function fakeReader() {
  const handlers = new Map<string, (value: any) => void>();
  const gameHandlers = new Map<string, (value: any) => void>();
  const handle = 0x26c17e;
  const pawnProperties: Record<string, unknown> = {
    'CCSPlayerPawn.m_angEyeAngles': [10, 50, 0],
    'CCSPlayerPawn.m_aimPunchAngle': [-1, 0.5, 0],
    'CCSPlayerPawn.m_vecViewOffset.m_vecZ': 64,
  };
  const controller: any = {
    steamId: '1',
    entity: { properties: { 'CCSPlayerController.m_hPlayerPawn': handle } },
  };
  controller.pawn = {
    isAlive: true,
    position: { x: 100, y: 200, z: 0 },
    entity: { properties: pawnProperties },
  };
  const reader: any = {
    currentTick: 0,
    on: (name: string, handler: (value: any) => void) => handlers.set(name, handler),
    gameEvents: {
      on: (name: string, handler: (value: any) => void) => gameHandlers.set(name, handler),
    },
    playerControllers: [controller],
    getPawn: (index: number) => (index === (handle & 0x3fff) ? { controller } : null),
  };
  const message = (tick: number, overrides = {}) => {
    reader.currentTick = tick;
    handlers.get('GE_FireBulletsId')!({
      player: handle,
      angles: { x: 12, y: -65 },
      origin: { x: -45, y: 200, z: 72 },
      spread: 0.002,
      inaccuracy: 0.006,
      recoil_index: 3,
      ...overrides,
    });
  };
  const fire = (tick: number) => {
    reader.currentTick = tick;
    gameHandlers.get('weapon_fire')!({ player: { steamId: '1' } });
  };
  return { reader, handle, message, fire };
}
const event = (tick: number, weapon = 'weapon_ak47'): GameEvent => ({
  type: 'weapon_fire',
  tick,
  user_steamid: '1',
  weapon,
});

test('each firearm shot carries its recorded message ray and recoil index, or the eye plus twice the aim punch', () => {
  const { reader, handle, message, fire } = fakeReader();
  const events = [
    event(100),
    event(200),
    event(300),
    event(400, 'weapon_knife'),
    event(500),
    event(600),
  ];
  const finish = observeRecordedShots(reader, events, new Set(['1']), 1000);
  message(100);
  fire(100);
  // The message can land a tick after its event.
  message(201, { angles: { x: -3, y: 170 }, recoil_index: 1.37249 });
  // Two messages at one tick have no unique ray: the pawn's eye and punch at the event apply.
  message(300);
  message(300);
  fire(300);
  fire(400);
  // A stale handle (another serial) and impossible angles are not shots of this player.
  message(500, { player: handle + 0x4000 });
  message(600, { angles: { x: 120, y: 0 } });
  assert.deepEqual(finish(), { recorded: 2, punched: 1 });
  assert.deepEqual(
    [
      events[0].shot_x,
      events[0].shot_y,
      events[0].shot_z,
      events[0].shot_pitch,
      events[0].shot_yaw,
    ],
    [-45, 200, 72, 12, -65],
  );
  assert.equal(events[0].shot_spread, 0.008);
  assert.equal(events[0].shot_source, 'message');
  assert.equal(events[1].shot_pitch, -3);
  assert.equal(events[1].shot_yaw, 170);
  // The recoil index (shots into the burst; fractional between taps) sets the tracer phase.
  assert.equal(events[0].shot_index, 3);
  assert.equal(events[1].shot_index, 1.372);
  assert.equal(events[2].shot_source, 'punch');
  assert.equal(events[2].shot_pitch, 10 + recoilScale * -1);
  assert.equal(events[2].shot_yaw, 50 + recoilScale * 0.5);
  assert.deepEqual([events[2].shot_x, events[2].shot_y, events[2].shot_z], [100, 200, 64]);
  assert.equal(events[2].shot_spread, undefined);
  assert.equal(events[2].shot_index, undefined);
  assert.equal(events[3].shot_source, undefined);
  assert.equal(events[4].shot_source, undefined);
  assert.equal(events[5].shot_source, undefined);
});
