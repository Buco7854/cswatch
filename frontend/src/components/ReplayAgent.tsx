import { useFrame, useThree } from '@react-three/fiber';
import { useCallback, useContext, useLayoutEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import type { GaitHistory } from '../../../shared/agent-gait-history.mjs';
import type { WeaponAnchor } from '../agent-attachment';
import { recordedAir, recordedFlinch, recordedLadder, recordedStance } from '../agent-evidence';
import { sampledCameraPawn, worldBodyVisible } from '../agent-replay';
import type { FootPoseAt } from '../agent-feet';
import type { DirectionalSample } from '../directional-agent';
import { frameAt, poseTimingAt } from '../playback';
import { playerPose, type PoseTiming } from '../player-pose';
import { recordedEyePosition } from '../pov-camera';
import { recordedMotion, type PreviousPose } from '../recorded-motion';
import { ReplayFrameContext } from '../replay-frames';
import type { Playback, Position } from '../types';
import type { SceneTrace } from '../world/queries';
import { metresPerInch } from '../world/space';
import type { ActorOverlay } from './ActorOverlays';
import { PlayerContactShadow } from './PlayerShadow';
import RenderAgent, { GenericAgentBody } from './RenderAgent';
import { HeldEquipment } from './RenderEquipment';
export default function ReplayAgent({
  data,
  position,
  next,
  alpha,
  xray,
  labels,
  overlays,
  hideNearCamera,
  povController,
  contactTrace,
  contactShadow,
  footPoseAt,
  airborne,
  shadowPose,
  sample,
  model,
  clips,
  tick,
  timing,
  previous,
  gaitHistory,
  travelMeters,
  action,
}: {
  data: Playback;
  position: Position;
  next?: Position;
  alpha: number;
  xray: boolean;
  labels: boolean;
  overlays?: ActorOverlay;
  hideNearCamera: boolean;
  povController?: string;
  contactTrace: ReturnType<SceneTrace['fork']> | null;
  contactShadow: boolean;
  footPoseAt?: FootPoseAt;
  airborne?: number;
  shadowPose: boolean;
  sample: boolean;
  model: string | null;
  /** Team model clips for a recorded agent's skin. */
  clips?: string;
  tick: number;
  timing: PoseTiming;
  previous?: PreviousPose;
  gaitHistory?: GaitHistory;
  travelMeters?: number;
  action?: DirectionalSample['action'];
}) {
  const replayFrames = useContext(ReplayFrameContext);
  const pose = playerPose(position, next, alpha, timing);
  const motion = recordedMotion(position, next, alpha, timing, previous);
  const weaponAnchor = useRef<WeaponAnchor | null>(null);
  const registerWeaponAnchor = useCallback((bone: WeaponAnchor) => {
    weaponAnchor.current = bone;
    return () => {
      if (weaponAnchor.current === bone) {
        weaponAnchor.current = null;
      }
    };
  }, []);
  const ref = useRef<THREE.Group>(null);
  const headAnchor = useRef<THREE.Bone | null>(null);
  const overlayAnchor = useMemo(() => ({ body: ref, head: headAnchor, height: 0, yaw: 0 }), []);
  useLayoutEffect(() => {
    if (!overlays) return;
    overlays.anchors.set(position.id, overlayAnchor);
    return () => {
      overlays.anchors.delete(position.id);
    };
  }, [overlays, position.id, overlayAnchor]);
  const registerHeadAnchor = useCallback((bone: THREE.Bone) => {
    headAnchor.current = bone;
    return () => {
      if (headAnchor.current === bone) headAnchor.current = null;
    };
  }, []);
  const { camera } = useThree();
  const eye = useRef(new THREE.Vector3());
  useFrame(() => {
    if (!ref.current) return;
    const current = frameAt(data, replayFrames?.tick ?? tick);
    const from = current.frame.players.find((p) => p.id === position.id) ?? position;
    const to = current.next.players.find((p) => p.id === position.id);
    const pose = playerPose(from, to, current.alpha, poseTimingAt(data, current, position.id));
    if (overlays) {
      overlayAnchor.height = 1.94 - (pose.duck ?? 0) * 0.6;
      overlayAnchor.yaw = pose.yaw;
    }
    ref.current.position.set(
      pose.x * metresPerInch,
      pose.z * metresPerInch,
      -pose.y * metresPerInch,
    );
    ref.current.rotation.y = THREE.MathUtils.degToRad(pose.yaw);
    const near =
      hideNearCamera &&
      camera.position.distanceToSquared(eye.current.fromArray(recordedEyePosition(pose))) < 0.25;
    // The camera samples the frame clock before React commits the next roster.
    const watched = povController && sampledCameraPawn(current.frame.players, povController);
    ref.current.visible = !near && (!watched || worldBodyVisible('pov', watched, from));
  }, -3);
  const evidence = useCallback(
    (at: number) => {
      const current = frameAt(data, at);
      const from = current.frame.players.find((p) => p.id === position.id);
      const to = current.next.players.find((p) => p.id === position.id);
      const seconds = (current.next.tick - current.frame.tick) / data.tickRate;
      const pose = from
        ? playerPose(from, to, current.alpha, poseTimingAt(data, current, position.id))
        : undefined;
      const stance = pose ? recordedStance(data, position.id, at, pose.yaw) : { twist: 0 };
      return {
        twist: stance.twist,
        turn: stance.turn,
        air: from?.ladder ? undefined : recordedAir(data, position.id, at),
        ladder: from && pose ? recordedLadder({ ...from, z: pose.z }, to, seconds) : undefined,
        flinch: recordedFlinch(data, position.id, at),
      };
    },
    [data, position.id],
  );
  const color = position.team === 3 ? '#9ec7da' : '#e7ba73';
  if (!position.alive) return null;
  return (
    <group ref={ref}>
      {model ? (
        <RenderAgent
          url={model}
          clips={clips}
          id={position.id}
          tick={tick}
          rate={timing.tickRate}
          speed={motion.speed}
          gaitHistory={gaitHistory}
          travelMeters={travelMeters}
          footPoseAt={footPoseAt}
          floor={contactTrace ?? undefined}
          airborne={airborne}
          evidence={evidence}
          shadowPose={shadowPose}
          directional={{
            yaw: pose.yaw,
            pitch: pose.pitch,
            weapon: pose.weapon,
            velocityX: motion.velocityX,
            velocityY: motion.velocityY,
            action,
            defusing: pose.defusing,
          }}
          duck={pose.duck ?? 0}
          xrayColor={xray ? color : undefined}
          registerWeaponAnchor={registerWeaponAnchor}
          registerHeadAnchor={labels ? registerHeadAnchor : undefined}
          fallback={
            <GenericAgentBody
              team={position.team}
              id={position.id}
              xray={xray}
              castStatic={sample}
            />
          }
        />
      ) : (
        <GenericAgentBody team={position.team} id={position.id} xray={xray} castStatic={sample} />
      )}
      <HeldEquipment position={pose} anchor={weaponAnchor} released={action?.released} />
      {contactShadow && contactTrace && <PlayerContactShadow body={ref} trace={contactTrace} />}
    </group>
  );
}
