import { Line } from '@react-three/drei';
import { useMemo } from 'react';
import * as THREE from 'three';
import type { BombShockwaveSample } from '../bomb-shockwave';
import { useEffectTextures } from '../effect-textures';
import { hasRecordedProjectiles } from '../item-state';
import type { ViewerSettings } from '../playback';
import { projectileEquipment } from '../projectile-equipment';
import { useReducedMotion } from '../reduced-motion';
import type { Playback, Position } from '../types';
import { type ProjectileState, type UtilityZone } from '../utility-state';
import { metresPerInch } from '../world/space';
import BombShockwave from './BombShockwave';
import DetonationEffects, { detonationTextures } from './DetonationEffects';
import GrenadeBurst from './GrenadeBurst';
import GrenadePaths from './GrenadePaths';
import InfernoEffects, { fireTextures } from './InfernoEffects';
import { EquipmentModelInstance, ProjectileFallback } from './RenderEquipment';
export type UtilityPresentation = {
  projectiles: ProjectileState[];
  zones: UtilityZone[];
  bombWave?: BombShockwaveSample;
};
const vector = (p: Position) =>
  new THREE.Vector3(p.x * metresPerInch, p.z * metresPerInch, -p.y * metresPerInch);
const effectTextureIds = [...fireTextures, ...detonationTextures];
export default function SceneUtility({
  data,
  tick,
  nativeVolume,
  staticMap,
  displayScale,
  lightBursts,
  selected,
  settings,
  utilityState,
}: {
  data: Playback;
  tick: number;
  nativeVolume: boolean;
  staticMap: THREE.Group | import('../world/queries').WorldQueries | null;
  displayScale?: number;
  lightBursts: boolean;
  selected: string;
  settings: ViewerSettings;
  utilityState: UtilityPresentation;
}) {
  const { zones: utility, projectiles, bombWave } = utilityState;
  const reducedMotion = useReducedMotion();
  // Official particle atlases need the native world's grade; they load once per viewer.
  const textures = useEffectTextures(
    displayScale !== undefined && settings.utilities,
    effectTextureIds,
  );
  const officialDetonations = detonationTextures.every((id) => textures[id]);
  const burstZones = useMemo(
    () => (officialDetonations ? utility.filter((zone) => zone.kind === 'decoy') : utility),
    [officialDetonations, utility],
  );
  const trail = useMemo(() => {
    if (!settings.trails) return [];
    const frames = data.frames.filter((f) => f.tick <= tick && f.tick > tick - data.tickRate * 5);
    return frames
      .map((f) => f.players.find((p) => p.id === selected))
      .filter((p): p is Position => !!p && p.alive)
      .map((p) => vector(p).add(new THREE.Vector3(0, 0.1, 0)));
  }, [data, tick, selected, settings.trails]);
  return (
    <>
      {bombWave && <BombShockwave wave={bombWave} />}
      {settings.utilities && (
        <>
          {officialDetonations && (
            <DetonationEffects
              queries={staticMap && 'nearby' in staticMap ? staticMap : null}
              events={data.events}
              tick={tick}
              rate={data.tickRate}
              textures={textures}
              displayScale={displayScale ?? 1}
              reducedMotion={reducedMotion}
            />
          )}
          <GrenadeBurst
            zones={burstZones}
            staticMap={staticMap}
            lighting={lightBursts}
            warm={nativeVolume || data.sample}
            tick={tick}
            rate={data.tickRate}
            reducedMotion={reducedMotion}
          />
          <InfernoEffects
            infernos={data.infernos}
            displayScale={displayScale}
            textures={textures}
            warm={nativeVolume || data.sample}
            lighting={lightBursts}
            events={data.events}
            tick={tick}
            rate={data.tickRate}
            reducedMotion={reducedMotion}
          />
        </>
      )}
      {settings.trajectories !== 'off' && (
        <GrenadePaths data={data} tick={tick} selected={selected} mode={settings.trajectories} />
      )}
      {projectiles.map((grenade) => (
        <group key={grenade.id} name={'recorded-projectile:' + grenade.id}>
          {!hasRecordedProjectiles(data) && (
            <group
              position={[
                grenade.point.x * metresPerInch,
                grenade.point.z * metresPerInch,
                -grenade.point.y * metresPerInch,
              ]}
            >
              <EquipmentModelInstance
                equipment={projectileEquipment(grenade.kind) || ''}
                instance={'trajectory-projectile:' + grenade.id}
                projectile
                fallback={<ProjectileFallback />}
              />
            </group>
          )}
        </group>
      ))}
      {trail.length > 1 && (
        <Line points={trail} color="#ffffff" lineWidth={1.5} transparent opacity={0.6} />
      )}
    </>
  );
}
