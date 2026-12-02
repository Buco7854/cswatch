import { OrbitControls } from '@react-three/drei';
import { useFrame, useThree } from '@react-three/fiber';
import type { ReactNode, RefObject } from 'react';
import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { encodeGaitHistory } from '../../../shared/agent-gait-history.mjs';
import type { ActorOverlayLayout } from '../actor-overlay';
import type { MapSun } from '../actor-sun';
import { ActorSun, type ActorSunProbe } from '../actor-sunlight';
import { agentModelChoice, agentVariantUrl, recordedAgentHandle } from '../agent-assets';
import { recordedDeath, recordedRagdoll } from '../agent-evidence';
import { recordedFootPose } from '../agent-feet';
import type { RagdollSimulation } from '../agent-ragdoll';
import {
  agentActionAt,
  agentRoundAt,
  deadAgentsAt,
  indexAgentDraws,
  indexAgentEvents,
  povActionAt,
  worldBodyVisible,
  sampledCameraPawn,
} from '../agent-replay';
import { useLoadedAgentModels } from '../agent-variants';
import { recordedAirWeight } from '../agent-vertical';
import { setXrayViewportHeight } from '../agent-xray';
import { captureEnabled, captureRegister } from '../capture-hook';
import { createFollowBoom, thirdPersonFollow } from '../follow-camera';
import { freeCameraAction, typingOrDialog } from '../free-camera';
import { installFreeCameraLook } from '../free-camera-look';
import type { PresentItem } from '../item-state';
import { frameAt, playbackBounds, poseTimingAt, type ViewerSettings } from '../playback';
import { playerPose, type PoseTiming } from '../player-pose';
import { playerShadows } from '../player-shadows';
import { indexPovEvidence, povEvidenceAt } from '../pov-actions';
import { firstPersonView, overheadDistance, scopedVerticalFov } from '../pov-camera';
import { indexRecordedTravel, type PreviousPose } from '../recorded-motion';
import { useReducedMotion } from '../reduced-motion';
import { streamedReplayViews } from '../replay-cache';
import { ReplayFrameContext, useSceneTick } from '../replay-frames';
import type { WallTrace } from '../shot-wall-audio';
import type { SmokeSample } from '../smoke-field';
import { ActorSmoke } from '../smoke-render-state';
import { deathCameraEvidence, deathCameraView, watchedDeath } from '../spectator-state';
import type { Playback, Position } from '../types';
import type { ListenerPose } from '../viewer-audio';
import type { FramePasses } from '../world/compositor';
import { entityPlayback } from '../world/entity-playback';
import { NativePasses } from '../world/frame-context';
import { NativeWorld, type LoadedWorld } from '../world/NativeWorld';
import { metresPerInch } from '../world/space';
import { useActorOverlayFrame, type ActorOverlay } from './ActorOverlays';
import BloodDecals from './BloodDecals';
import BodyHits from './BodyHits';
import BulletDecals from './BulletDecals';
import { PlayerSunPass } from './PlayerShadow';
import PovEquipmentPass from './PovEquipmentPass';
import PovViewmodel from './PovViewmodel';
import { RecordedAgentBody } from './RenderAgent';
import { RecordedEquipment } from './RenderEquipment';
import ReplayAgent from './ReplayAgent';
import SampleCourtyard from './SampleCourtyard';
import SampleLighting from './SampleLighting';
import SceneUtility, { type UtilityPresentation } from './SceneUtility';
import ShotImpacts from './ShotImpacts';
import ShotTracers from './ShotTracers';
import Smoke from './Smoke';
import SpentBrass from './SpentBrass';
export type SceneFocus = {
  id: string;
  target: { x: number; y: number; z: number };
  origin?: { x: number; y: number; z: number };
  fromTick?: number;
  untilTick?: number;
};
/** Radius of the follow camera's collision sphere (metres). At the default lens a wall
 * closer than about half a metre fills half the view. */
const followRadius = 0.55;
/** Actors read the sun probe and the drawn smoke (x-ray outlines show through it). */
function ActorContext({
  sun,
  smoke,
  children,
}: {
  sun: ActorSunProbe | null;
  smoke: RefObject<SmokeSample[]>;
  children: ReactNode;
}) {
  return (
    <ActorSun.Provider value={sun}>
      <ActorSmoke.Provider value={smoke}>{children}</ActorSmoke.Provider>
    </ActorSun.Provider>
  );
}
// The synthetic courtyard has no native world, so it renders the scene directly.
function SampleFrame({ active }: { active: boolean }) {
  useFrame(({ gl, scene, camera }) => {
    if (active) gl.render(scene, camera);
  }, 1);
  return null;
}
export default function ReplayWorld({
  data,
  low,
  tick: publishedTick,
  shadows,
  mode,
  selected,
  model,
  modelReady,
  reportModel,
  sun,
  preview,
  settings,
  tracers,
  agents,
  focus,
  utilityAt,
  itemsAt,
  onAudioListener,
  onSmokeUnavailable,
  overlays,
  overlayLayout,
}: {
  data: Playback;
  low: boolean;
  tick: number;
  shadows: boolean;
  mode: string;
  selected: string;
  model: string | null;
  modelReady: boolean;
  reportModel: (url: string, status: 'pending' | 'ready' | 'error', sun?: MapSun | null) => void;
  sun: MapSun | null;
  preview: boolean;
  settings: ViewerSettings;
  tracers: boolean;
  agents: { ct: string | null; t: string | null; models: Readonly<Record<string, string>> };
  focus?: SceneFocus;
  /** Grenades, zones and the bomb wave at a demo tick. */
  utilityAt: (tick: number) => UtilityPresentation;
  /** Recorded world items (drops, planted C4, projectiles) at a demo tick. */
  itemsAt: (tick: number) => PresentItem[];
  onSmokeUnavailable: (unavailable: boolean) => void;
  onAudioListener?: (pose: ListenerPose | null, wallTrace?: WallTrace) => void;
  overlays?: ActorOverlay;
  overlayLayout?: ActorOverlayLayout;
}) {
  // Verification builds time each scene render from here to its layout commit.
  const renderStart = captureEnabled ? performance.now() : 0;
  // Everything drawn here follows the frame clock, not the ten-per-second published tick.
  const tick = useSceneTick(publishedTick);
  const utilityState = useMemo(() => utilityAt(tick), [utilityAt, tick]);
  const items = useMemo(() => itemsAt(tick), [itemsAt, tick]);
  useLayoutEffect(() => {
    if (!captureEnabled) return;
    const state = globalThis as { __cswatchSceneRenderMs?: number[] };
    (state.__cswatchSceneRenderMs ??= []).push(performance.now() - renderStart);
    captureRegister({ sceneTick: tick });
  });
  const { camera, gl, invalidate } = useThree();
  const replayFrames = useContext(ReplayFrameContext);
  useLayoutEffect(() => replayFrames?.attach(invalidate), [replayFrames, invalidate]);
  const captureScene = useThree((state) => state.scene);
  useLayoutEffect(
    () => captureRegister({ camera, invalidate, replayFrames, gl, scene: captureScene }),
    [camera, invalidate, replayFrames, gl, captureScene],
  );
  useFrame(() => replayFrames?.sample(performance.now()), -100);
  const isNative = !!model?.endsWith('/map.json') && !data.sample;
  const nativePasses = useMemo<FramePasses>(() => ({}), [model]);
  const [nativeWorld, registerNative] = useState<LoadedWorld | null>(null);
  const labelSmoke = useRef<SmokeSample[]>([]);
  const seekNative = useMemo(
    () =>
      nativeWorld &&
      entityPlayback(
        nativeWorld.manifest.entities,
        data.mapBreakables,
        data.mapDoors,
        data.mapVisibility,
        nativeWorld.native.updateEntity,
        nativeWorld.queries.updateEntity,
      ),
    [nativeWorld, data.mapBreakables, data.mapDoors, data.mapVisibility],
  );
  useFrame(() => seekNative?.(replayFrames?.tick ?? tick), -90);
  useFrame(({ size }) => setXrayViewportHeight(size.height), -90);
  useActorOverlayFrame(
    overlays,
    overlayLayout,
    selected,
    settings.xray,
    mode === 'pov',
    labelSmoke,
    nativeWorld?.queries,
  );
  const [contextRevision, setContextRevision] = useState(0);
  useLayoutEffect(() => {
    const restored = () => {
      // The filtered sky and static shadows were rendered into the lost context.
      gl.shadowMap.needsUpdate = true;
      setContextRevision((revision) => revision + 1);
      invalidate();
    };
    gl.domElement.addEventListener('webglcontextrestored', restored);
    return () => gl.domElement.removeEventListener('webglcontextrestored', restored);
  }, [gl, invalidate]);
  const actors = useRef<THREE.Group>(null);
  const playerLighting = useMemo(playerShadows, [contextRevision]);
  // Characters trace the direct sun against the same world that bakes its shadows.
  const actorSun = useMemo<ActorSunProbe | null>(
    () =>
      nativeWorld && sun && !preview
        ? {
            hit: nativeWorld.queries.hit,
            toSun: new THREE.Vector3(...sun.position)
              .sub(new THREE.Vector3(...sun.target))
              .normalize(),
          }
        : null,
    [nativeWorld, sun, preview],
  );
  useLayoutEffect(() => () => playerLighting.dispose(), [playerLighting]);
  const traceWallAudio =
    Boolean(data.gameplaySounds && data.gameplaySounds.coverage.weapon !== 'unavailable') &&
    !preview &&
    Boolean(onAudioListener) &&
    settings.gameSounds &&
    settings.soundWeapons &&
    !settings.audioMuted;
  const traceMap =
    traceWallAudio ||
    !shadows ||
    Boolean(agents.ct || agents.t) ||
    mode === 'follow' ||
    mode === 'pov' ||
    Boolean(focus) ||
    tracers ||
    items.some(({ kind }) => kind !== 'projectile');
  const followTrace = useMemo(
    () => (traceMap && nativeWorld?.queries.trace) || null,
    [traceMap, nativeWorld],
  );
  const wallAudioTrace = useMemo(() => {
    const trace = traceWallAudio ? followTrace?.fork(0) : undefined;
    const queries = nativeWorld?.queries,
      materials = nativeWorld?.manifest.materials;
    if (!trace || !queries || !materials) return trace;
    // The contact's material picks the surface's official bullet impact sound.
    return Object.assign(trace, {
      surface: (segment: Parameters<typeof trace>[0]) => {
        const hit = queries.hit(segment);
        return hit ? materials[hit.material]?.name : undefined;
      },
    });
  }, [followTrace, traceWallAudio, nativeWorld]);
  const tracerTrace = useMemo(
    () => (tracers ? followTrace?.fork() : undefined),
    [followTrace, tracers],
  );
  // Separate per-actor floor queries keep their paused-ray caches independent.
  const floorTraces = useMemo(
    () => new Map(followTrace ? data.players.map(({ id }) => [id, followTrace.fork(0)]) : []),
    [data.players, followTrace],
  );
  const footPoseAt = useMemo(
    () => recordedFootPose(data),
    [data.frames, data.rounds, data.tickRate],
  );
  const movement = useRef(new Set<string>());
  const fastMovement = useRef(false);
  useLayoutEffect(
    () => invalidate(),
    [
      invalidate,
      data,
      tick,
      mode,
      selected,
      model,
      modelReady,
      followTrace,
      settings,
      focus,
      utilityState,
      items,
    ],
  );
  const orbit = useRef<React.ComponentRef<typeof OrbitControls>>(null);
  useEffect(() => {
    if (mode !== 'orbit' || preview || data.sample || !(camera instanceof THREE.PerspectiveCamera))
      return;
    return installFreeCameraLook(
      gl.domElement,
      camera,
      invalidate,
      settings.lookSensitivity,
      settings.invertLook,
    );
  }, [
    mode,
    preview,
    data.sample,
    camera,
    gl,
    invalidate,
    settings.lookSensitivity,
    settings.invertLook,
  ]);
  useEffect(() => {
    if (mode !== 'orbit' || preview) return;
    const root = gl.domElement.closest('.viewer-frame');
    if (!root) return;
    const heldKeys = new Map<string, string>();
    const down = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        event.ctrlKey ||
        event.altKey ||
        event.metaKey ||
        typingOrDialog(event.target) ||
        document.querySelector('dialog[open],[aria-modal="true"],[role="menu"],[role="listbox"]')
      )
        return;
      if (
        event.target instanceof Node &&
        event.target !== document.body &&
        !root.contains(event.target)
      )
        return;
      const action = freeCameraAction(event);
      if (!action) {
        if (movement.current.size && fastMovement.current !== event.shiftKey) {
          fastMovement.current = event.shiftKey;
          invalidate();
        }
        return;
      }
      fastMovement.current = event.shiftKey;
      event.preventDefault();
      heldKeys.set(event.code || event.key.toLowerCase(), action);
      movement.current.add(action);
      invalidate();
    };
    const up = (event: KeyboardEvent) => {
      const wasFast = fastMovement.current;
      fastMovement.current = event.shiftKey;
      const key = event.code || event.key.toLowerCase();
      const action = heldKeys.get(key);
      heldKeys.delete(key);
      if (action && ![...heldKeys.values()].includes(action)) movement.current.delete(action);
      if (action || (movement.current.size && wasFast !== fastMovement.current)) invalidate();
    };
    const clear = () => {
      const moving = heldKeys.size || movement.current.size || fastMovement.current;
      heldKeys.clear();
      movement.current.clear();
      fastMovement.current = false;
      if (moving) invalidate();
    };
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    window.addEventListener('blur', clear);
    document.addEventListener('focusin', clear);
    return () => {
      clear();
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
      window.removeEventListener('blur', clear);
      document.removeEventListener('focusin', clear);
    };
  }, [mode, preview, gl, invalidate]);
  const { index, previous, frame, next, alpha } = frameAt(data, tick);
  // Recorded official agents in view, held until resident; the team model shows meanwhile.
  const handleOf = (p: Position) =>
    p.agentModel ?? (preview ? undefined : recordedAgentHandle(data, p.id, p.team));
  const variantUrls = preview
    ? []
    : frame.players.flatMap((p) => agentVariantUrl(p.team, handleOf(p), agents.models) ?? []);
  const loadedVariants = useLoadedAgentModels(variantUrls);
  const agentModelFor = (p: Position) =>
    preview ? null : agentModelChoice(p.team, handleOf(p), agents, agents.models, loadedVariants);
  const airWeights = useMemo(() => {
    const weights = new Map<string, [number, number]>();
    if (!preview && !data.sample)
      for (const p of frame.players) {
        if (!p.alive) continue;
        const from = recordedAirWeight(data, p.id, index);
        const to = next === frame ? from : recordedAirWeight(data, p.id, index + 1);
        if (from || to) weights.set(p.id, [from, to]);
      }
    return weights;
  }, [preview, data.frames, data.rounds, data.tickRate, data.sample, frame, index, next]);
  const airAt = (id: string) => {
    const weights = airWeights.get(id);
    return weights
      ? THREE.MathUtils.lerp(weights[0], weights[1], THREE.MathUtils.smoothstep(alpha, 0, 1))
      : 0;
  };
  const recordedTravel = useMemo(
    () => indexRecordedTravel(data.frames, data.strideAnchor, data.rounds, data.tickRate),
    [data.frames, data.strideAnchor, data.rounds, data.tickRate],
  );
  const nextPlayers = useMemo(() => new Map(next.players.map((p) => [p.id, p])), [next]);
  const previousPlayers = useMemo(() => {
    if (!previous) return;
    const crossedRound = data.rounds.some(
      (round) => round.tick > previous.tick && round.tick <= frame.tick,
    );
    return new Map(
      previous.players.map((position): [string, PreviousPose] => [
        position.id,
        { position: crossedRound ? undefined : position, tick: previous.tick },
      ]),
    );
  }, [previous, frame.tick, data.rounds]);
  const gaitHistory = useMemo(
    () => data.gaitHistory ?? (streamedReplayViews.has(data) ? undefined : encodeGaitHistory(data)),
    [data],
  );
  const povEvidence = useMemo(
    () => indexPovEvidence({ events: data.events, objectives: data.objectives }),
    [data.events, data.objectives],
  );
  const agentEvents = useMemo(
    () => indexAgentEvents(data),
    [data.events, data.players, data.sample, data.agentDeaths, data.throwInputs, data.tickRate],
  );
  const draws = useMemo(() => indexAgentDraws(data), [data.frames, data.rounds, data.tickRate]);
  const reduceAgentMotion = useReducedMotion();
  const round = agentRoundAt(data.rounds, tick);
  const bodies = preview ? [] : deadAgentsAt(data, agentEvents, tick, round, frame);
  const viewedPlayer = sampledCameraPawn(frame.players, selected);
  const watched = viewedPlayer ?? { id: selected };
  const death =
    mode === 'pov' && !preview
      ? watchedDeath(data, agentEvents.deaths.get(selected), selected, tick, 3, frame)
      : undefined;
  const deathView = useMemo(
    () => death && deathCameraEvidence(data, death, selected),
    [data, death, selected],
  );
  const scopeFov = mode === 'pov' && !death ? scopedVerticalFov(viewedPlayer) : undefined;
  const fov = scopeFov ?? settings.cameraFov;
  useLayoutEffect(() => {
    if (!(camera instanceof THREE.PerspectiveCamera) || camera.fov === fov) return;
    camera.fov = fov;
    camera.updateProjectionMatrix();
    invalidate();
  }, [camera, fov, invalidate]);
  const poseTiming: PoseTiming = {
    fromTick: frame.tick,
    nextTick: next.tick,
    tickRate: data.tickRate,
    roundBoundary: data.rounds.some((round) => round.tick > frame.tick && round.tick <= next.tick),
  };
  const bounds = useMemo(() => {
    if (data.sample) return { center: new THREE.Vector3(0, 0, 0), extent: 52, height: 0 };
    const b = playbackBounds(data);
    const box = new THREE.Box3(
      new THREE.Vector3(b.minX * metresPerInch, b.minZ * metresPerInch, -b.maxY * metresPerInch),
      new THREE.Vector3(b.maxX * metresPerInch, b.maxZ * metresPerInch, -b.minY * metresPerInch),
    );
    if (box.isEmpty()) return { center: new THREE.Vector3(), extent: 80, height: 0 };
    const size = box.getSize(new THREE.Vector3());
    return {
      center: box.getCenter(new THREE.Vector3()),
      extent: Math.max(size.x, size.z, 20),
      height: size.y,
    };
  }, [data.sample, data.worldBounds, data.worldBounds ? null : data.frames]);
  const focusTrace = focus ? followTrace : null;
  const followSweep = useMemo(
    () => (followTrace && nativeWorld?.queries.sweep) || null,
    [followTrace, nativeWorld],
  );
  const followBoom = useMemo(createFollowBoom, []);
  const followSide = useRef(1);
  useLayoutEffect(() => captureRegister({ queries: nativeWorld?.queries }), [nativeWorld]);
  // Ragdolls are simulated once per recorded death and replayed from this cache on any seek.
  const ragdollCache = useMemo(() => new Map<string, RagdollSimulation>(), [data, nativeWorld]);
  const ragdollFor = (id: string) => {
    const queries = nativeWorld?.queries;
    const request = queries && !reduceAgentMotion ? recordedRagdoll(data, id, tick) : undefined;
    return request && queries ? { request, world: queries, cache: ragdollCache } : undefined;
  };
  const freeView = useRef<{ position: THREE.Vector3; target: THREE.Vector3 }>(undefined);
  useLayoutEffect(() => {
    if (mode !== 'orbit') return;
    const observed =
      (viewedPlayer?.alive ? viewedPlayer : undefined) ??
      frame.players.find((player) => player.alive);
    const eye = observed && !data.sample ? firstPersonView(observed) : undefined;
    const overview = bounds.center
      .clone()
      .add(
        data.sample
          ? new THREE.Vector3(bounds.extent * 0.57, bounds.extent * 0.65, bounds.extent * 0.62)
          : new THREE.Vector3(0, bounds.extent * 1.3, 0.01),
      );
    const saved = focus ? undefined : freeView.current;
    const target =
      saved?.target ?? (eye ? new THREE.Vector3(...eye.target) : bounds.center.clone());
    camera.position.copy(saved?.position ?? (eye ? new THREE.Vector3(...eye.position) : overview));
    if (focus) {
      target.set(
        focus.target.x * metresPerInch,
        focus.target.z * metresPerInch,
        -focus.target.y * metresPerInch,
      );
      if (eye && focusTrace) {
        const origin =
          focus.origin &&
          new THREE.Vector3(
            focus.origin.x * metresPerInch,
            focus.origin.z * metresPerInch,
            -focus.origin.y * metresPerInch,
          );
        const extent = origin ? THREE.MathUtils.clamp(origin.distanceTo(target) * 0.7, 10, 32) : 16;
        const overview = target
          .clone()
          .add(new THREE.Vector3(extent * 0.65, extent * 0.9, extent * 0.65));
        camera.position.fromArray(
          focusTrace({ target: eye.position, position: overview.toArray() }),
        );
      }
    }
    camera.lookAt(target);
    orbit.current?.target.copy(target);
    orbit.current?.update();
    invalidate();
    return () => {
      if (focus) return;
      freeView.current = {
        position: camera.position.clone(),
        target:
          (data.sample && orbit.current?.target.clone()) ||
          camera.position
            .clone()
            .add(camera.getWorldDirection(new THREE.Vector3()).multiplyScalar(8)),
      };
    };
  }, [mode, bounds, camera, focus?.id, focusTrace, invalidate]);
  const lastPovPawn = useRef<Position | null>(null);
  const overhead = useRef(false);
  const overheadTarget = useMemo(() => new THREE.Vector3(), []);
  useFrame(({ size }, delta) => {
    overhead.current = mode === 'tactical';
    if (mode !== 'pov' || deathView) lastPovPawn.current = null;
    if (mode === 'orbit') {
      if (
        !movement.current.size ||
        document.querySelector('dialog[open],[aria-modal="true"],[role="menu"],[role="listbox"]')
      )
        return;
      const forward = camera.getWorldDirection(new THREE.Vector3());
      const right = forward.clone().cross(camera.up).normalize();
      const shift = new THREE.Vector3();
      for (const action of movement.current) {
        if (action === 'forward') shift.add(forward);
        if (action === 'back') shift.sub(forward);
        if (action === 'left') shift.sub(right);
        if (action === 'right') shift.add(right);
        if (action === 'up') shift.y += 1;
        if (action === 'down') shift.y -= 1;
      }
      if (shift.lengthSq())
        shift
          .normalize()
          .multiplyScalar(
            Math.min(delta, 0.05) * settings.freeCameraSpeed * (fastMovement.current ? 3 : 1),
          );
      camera.position.add(shift);
      orbit.current?.target.add(shift);
      orbit.current?.update();
      if (movement.current.size) invalidate();
      return;
    }
    const current = frameAt(data, replayFrames?.tick ?? tick);
    const p = sampledCameraPawn(current.frame.players, selected);
    if (mode === 'pov' && !p && !deathView) {
      // Hold this player's last eye across a sample gap only while its pawn is gone.
      // A different selection or a surviving bot alias would expose the old rig.
      const last = lastPovPawn.current;
      if (
        last?.id === selected &&
        !current.frame.players.some((actor) => actor.alive && !worldBodyVisible(mode, last, actor))
      )
        return;
      lastPovPawn.current = null;
      overhead.current = true;
    }
    if (overhead.current) {
      overheadTarget.copy(bounds.center);
      let distance = bounds.extent * 1.15;
      if (camera instanceof THREE.PerspectiveCamera) {
        const top = overlayLayout?.titleBottom ?? 0;
        const bottom =
          overlayLayout?.dockTop === undefined ? size.height : overlayLayout.dockTop - 14;
        const usable = size.height > 0 ? (bottom - top) / size.height : 1;
        const framed = usable >= 0.35 && usable <= 1;
        const aspect = framed ? Math.min(camera.aspect, usable) : camera.aspect;
        const groundDistance = overheadDistance(bounds.extent, camera.fov, aspect);
        distance = groundDistance + bounds.height / 2;
        if (framed) {
          const visibleCenter = (top + bottom) / (2 * size.height);
          overheadTarget.z +=
            (0.5 - visibleCenter) *
            2 *
            groundDistance *
            Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
        }
      }
      camera.position.set(overheadTarget.x, overheadTarget.y + distance, overheadTarget.z + 0.01);
      camera.lookAt(overheadTarget);
      return;
    }
    if (deathView && death) {
      const view = deathCameraView(
        deathView,
        (tick - death.tick) / data.tickRate,
        reduceAgentMotion,
      );
      camera.position.fromArray(view.position);
      camera.lookAt(...view.target);
      return;
    }
    const alpha = current.alpha;
    if (!p) return;
    const poseTiming = poseTimingAt(data, current, selected);
    const n = current.next.players.find((next) => next.id === p.id);
    if (mode === 'follow') {
      const follow = thirdPersonFollow(p, n, alpha, poseTiming);
      if (!follow) return;
      // A sphere swept from the head keeps the lens out of walls; a ray alone grazes them.
      const reach = (segment: Pick<typeof follow, 'position' | 'target'>) =>
        followSweep?.(segment, followRadius) ?? followTrace?.(segment) ?? segment.position;
      const [x, y, z] = follow.target;
      // The right shoulder, the left shoulder, straight behind, then above. The current side is kept
      // unless another reaches clearly further, so the view does not flip between them.
      const yaw = THREE.MathUtils.degToRad(playerPose(p, n, alpha, poseTiming).yaw);
      const shoulder = 1.6;
      // A doorway can block every shoulder; above and behind the head usually stays open.
      const sides = [1, -1, 0, 2].map((sign) => {
        const shift = (sign - 1) * shoulder;
        const desired: [number, number, number] =
          sign === 2
            ? [x - Math.cos(yaw) * 1.3, y + 1.0, z + Math.sin(yaw) * 1.3]
            : [
                follow.position[0] + Math.sin(yaw) * shift,
                follow.position[1],
                follow.position[2] + Math.cos(yaw) * shift,
              ];
        const reached = followTrace ? reach({ position: desired, target: follow.target }) : desired;
        return {
          sign,
          reached,
          length: Math.hypot(reached[0] - x, reached[1] - y, reached[2] - z),
        };
      });
      const current = sides.find((side) => side.sign === followSide.current) ?? sides[0];
      const best = sides.reduce((a, b) => (b.length > a.length ? b : a));
      const chosen = best.length > current.length + 0.5 ? best : current;
      followSide.current = chosen.sign;
      let position = chosen.reached;
      const allowed = Math.hypot(position[0] - x, position[1] - y, position[2] - z);
      const length = followBoom.update(selected, performance.now() / 1000, allowed);
      if (allowed > 1e-6 && length < allowed) {
        const scale = length / allowed;
        position = [
          x + (position[0] - x) * scale,
          y + (position[1] - y) * scale,
          z + (position[2] - z) * scale,
        ];
      }
      if (followBoom.settling(allowed)) invalidate();
      // At a fully retracted boom the camera would look through the selected model.
      if (Math.hypot(position[0] - x, position[1] - y, position[2] - z) >= 0.65) {
        camera.position.fromArray(position);
        camera.lookAt(...follow.target);
        return;
      }
    }
    if (mode === 'pov') lastPovPawn.current = p;
    const view = firstPersonView(playerPose(p, n, alpha, poseTiming));
    camera.position.fromArray(view.position);
    camera.lookAt(...view.target);
  }, -4);
  const audioForward = useRef(new THREE.Vector3());
  const audioUp = useRef(new THREE.Vector3());
  useFrame(() => {
    if (!onAudioListener) return;
    camera.getWorldDirection(audioForward.current);
    audioUp.current.set(0, 1, 0).applyQuaternion(camera.quaternion);
    onAudioListener(
      {
        position: camera.position.toArray(),
        forward: audioForward.current.toArray(),
        up: audioUp.current.toArray(),
      },
      wallAudioTrace,
    );
  });
  useEffect(() => () => onAudioListener?.(null), [onAudioListener]);
  const showPovEquipment =
    !preview &&
    mode === 'pov' &&
    scopeFov === undefined &&
    viewedPlayer?.alive &&
    !death &&
    (data.sample || modelReady);

  return (
    <NativePasses.Provider value={isNative ? nativePasses : null}>
      <>
        {data.sample && (
          <>
            <SampleLighting />
            <SampleFrame active={!showPovEquipment} />
          </>
        )}
        {isNative && (
          <NativeWorld
            url={model!}
            passes={nativePasses}
            register={registerNative}
            shadows={playerLighting}
            tactical={overhead}
            // The follow camera avoids walls but not foliage cards; leaves near it dissolve.
            nearFade={mode === 'follow' ? 96 : 0}
            loaded={reportModel}
          />
        )}
        {data.sample && <SampleCourtyard />}
        <PlayerSunPass
          root={actors}
          pipeline={playerLighting}
          sun={shadows && !preview ? sun : null}
        />
        <ActorContext sun={actorSun} smoke={labelSmoke}>
          <group visible={Boolean(data.sample) || modelReady}>
            <group ref={actors} visible={Boolean(data.sample) || modelReady}>
              {frame.players
                .filter(
                  (p) =>
                    p.alive &&
                    worldBodyVisible(mode, watched, p) &&
                    !bodies.some((body) => body.position.id === p.id),
                )
                .map((p) => (
                  <ReplayAgent
                    data={data}
                    key={p.id}
                    position={p}
                    next={nextPlayers.get(p.id)}
                    alpha={alpha}
                    xray={settings.xray && !preview}
                    labels={
                      settings.playerLabels && !preview && (Boolean(data.sample) || modelReady)
                    }
                    overlays={overlays}
                    povController={mode === 'pov' ? selected : undefined}
                    hideNearCamera={
                      !preview &&
                      !data.sample &&
                      (mode === 'orbit' || (mode === 'follow' && p.id === selected))
                    }
                    contactTrace={floorTraces.get(p.id) ?? null}
                    contactShadow={!shadows}
                    footPoseAt={preview || data.sample ? undefined : footPoseAt}
                    airborne={airAt(p.id)}
                    shadowPose={shadows && Boolean(sun)}
                    sample={Boolean(data.sample)}
                    model={agentModelFor(p)?.url ?? null}
                    clips={agentModelFor(p)?.clips}
                    tick={tick}
                    timing={poseTiming}
                    previous={previousPlayers?.get(p.id)}
                    gaitHistory={gaitHistory}
                    travelMeters={recordedTravel?.(frame, next, p.id, alpha)}
                    action={agentActionAt(
                      agentEvents,
                      draws,
                      p,
                      tick,
                      data.tickRate,
                      round?.tick ?? 0,
                      !preview && !reduceAgentMotion,
                      settings.shotEffects,
                    )}
                  />
                ))}
              {bodies.map((body) => (
                <RecordedAgentBody
                  key={body.position.id + ':' + body.variant}
                  visible={worldBodyVisible(mode, watched, body.position)}
                  body={body}
                  death={recordedDeath(data, body.position.id, tick, body.position.yaw)}
                  ragdoll={ragdollFor(body.position.id)}
                  url={agentModelFor(body.position)?.url ?? null}
                  clips={agentModelFor(body.position)?.clips}
                  tick={tick}
                  rate={data.tickRate}
                  reducedMotion={reduceAgentMotion}
                  shadowPose={shadows && Boolean(sun)}
                  floor={floorTraces.get(body.position.id)}
                />
              ))}
            </group>
            {showPovEquipment && (
              <PovEquipmentPass sample={Boolean(data.sample)} sun={sun} trace={followTrace}>
                <PovViewmodel
                  agentModel={viewedPlayer.team === 3 ? agents.ct : agents.t}
                  gaitHistory={gaitHistory}
                  action={povActionAt(
                    agentEvents,
                    viewedPlayer,
                    tick,
                    data.tickRate,
                    round?.tick ?? 0,
                  )}
                  evidence={povEvidenceAt(povEvidence, data, viewedPlayer, tick)}
                  native={!data.sample}
                  airborne={airAt(viewedPlayer.id)}
                  history={data}
                  tick={tick}
                  position={viewedPlayer}
                  next={nextPlayers.get(viewedPlayer.id)}
                  previous={previousPlayers?.get(viewedPlayer.id)}
                  travelMeters={recordedTravel?.(frame, next, viewedPlayer.id, alpha)}
                  alpha={alpha}
                  timing={poseTiming}
                />
              </PovEquipmentPass>
            )}
            {!preview && settings.shotEffects && <SpentBrass data={data} tick={tick} />}
            {!preview && tracers && tracerTrace && (
              <ShotTracers
                data={data}
                tick={tick}
                pov={mode === 'pov' ? selected : undefined}
                trace={tracerTrace}
                smoke={labelSmoke}
              />
            )}
            {!preview && nativeWorld && settings.shotEffects && (
              <BulletDecals
                data={data}
                tick={tick}
                queries={nativeWorld.queries}
                materials={nativeWorld.manifest.materials}
                displayScale={nativeWorld.native.displayScale}
              />
            )}
            {!preview && nativeWorld && (
              <ShotImpacts
                data={data}
                tick={tick}
                queries={nativeWorld.queries}
                materials={nativeWorld.manifest.materials}
                displayScale={nativeWorld.native.displayScale}
              />
            )}
            {!preview && <RecordedEquipment items={items} floor={followTrace} />}
            {!preview && !data.sample && settings.shotEffects && !reduceAgentMotion && (
              <BodyHits data={data} tick={tick} />
            )}
            {!preview && !data.sample && settings.shotEffects && nativeWorld && (
              <BloodDecals data={data} tick={tick} query={nativeWorld.queries.hit} />
            )}
            {!preview && settings.utilities && (
              <Smoke
                data={data}
                zones={utilityState.zones}
                tick={tick}
                modelReady={modelReady}
                onUnavailable={onSmokeUnavailable}
                low={low}
                sun={sun}
                labelSmoke={labelSmoke}
                queries={nativeWorld?.queries ?? null}
              />
            )}
            {!preview && (
              <SceneUtility
                data={data}
                tick={tick}
                nativeVolume={modelReady}
                staticMap={nativeWorld?.queries ?? null}
                displayScale={nativeWorld?.native.displayScale}
                lightBursts={!low}
                selected={selected}
                settings={settings}
                utilityState={utilityState}
              />
            )}
            {mode === 'orbit' &&
              focus &&
              tick >= (focus.fromTick ?? -Infinity) &&
              tick <= (focus.untilTick ?? Infinity) && (
                <mesh
                  name="review-impact-target"
                  position={[
                    focus.target.x * metresPerInch,
                    focus.target.z * metresPerInch + 0.05,
                    -focus.target.y * metresPerInch,
                  ]}
                  rotation={[-Math.PI / 2, 0, 0]}
                  renderOrder={11}
                >
                  <ringGeometry args={[0.4, 0.47, 32]} />
                  <meshBasicMaterial color="#e4b575" depthTest={false} transparent opacity={0.8} />
                </mesh>
              )}
          </group>
        </ActorContext>
        {data.sample && (
          <OrbitControls
            ref={orbit}
            enabled={mode === 'orbit' && !preview}
            enableDamping
            minPolarAngle={0.02}
            maxPolarAngle={Math.PI - 0.02}
            minDistance={3}
            maxDistance={bounds.extent * 3}
          />
        )}
      </>
    </NativePasses.Provider>
  );
}
