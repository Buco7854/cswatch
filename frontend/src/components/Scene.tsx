import { Canvas, useFrame, type RootState } from '@react-three/fiber';
import type { ReactNode } from 'react';
import {
  Component,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import type { ActorOverlayLayout } from '../actor-overlay';
import type { MapSun } from '../actor-sun';
import {
  AdaptiveResolution,
  adaptiveDetailDpr,
  mapDetailDpr,
  type RenderQuality,
} from '../adaptive-resolution';
import { recordedAgentVariants, useAgentAssets } from '../agent-assets';
import { indexBombShockwaves } from '../bomb-shockwave';
import { mapAcquisitionMessage, type DemoMapState } from '../demo-map-assets';
import { useEquipmentAssets, type EquipmentRenderState } from '../equipment-assets';
import { equipmentIconKey } from '../equipment-icons';
import { useModelLeases } from '../equipment-loader';
import { t } from '../i18n';
import { hasRecordedProjectiles, indexItems, itemsAt } from '../item-state';
import type { AssetStatus } from '../map-assets';
import { mapSurface, type MapUnavailableReason } from '../map-availability';
import { defaultSettings, frameAt, shotTracersEnabled, type ViewerSettings } from '../playback';
import { projectileEquipment } from '../projectile-equipment';
import { useReducedMotion } from '../reduced-motion';
import { renderDevice, type RenderDevice } from '../render-device';
import type { WallTrace } from '../shot-wall-audio';
import type { Playback } from '../types';
import { useModelInstanceStatuses } from '../useModelInstanceStatuses';
import { buildUtilityZoneIndex, projectilesAt } from '../utility-state';
import type { ListenerPose } from '../viewer-audio';
import { deviceTextureTier } from '../world/textures';
import ActorOverlays, { createActorOverlay } from './ActorOverlays';
import EquipmentFire from './EquipmentFire';
import MapUnavailable from './MapUnavailable';
import { PerformanceOverlay, PerformanceProbe } from './PerformanceOverlay';
import { AgentModels } from './RenderAgent';
import { EquipmentModels } from './RenderEquipment';
import ReplayWorld, { type SceneFocus } from './ReplayWorld';
import type { UtilityPresentation } from './SceneUtility';
import './spectator-hud.css';
import TacticalPlot from './TacticalPlot';
export type MapRenderState = {
  map: string;
  model: AssetStatus;
  renderer: '3d' | '2d';
  failure?: 'webgl' | 'textures' | 'model' | 'assets';
  resolution?: number;
  shadowsPaused?: boolean;
  smokeUnavailable?: boolean;
  equipment?: EquipmentRenderState;
};
type MapResources = DemoMapState & {
  reportOverview: (image: string, version: string, status: 'ready' | 'error') => void;
  retryAcquisition?: () => void;
};

const devicePixelRatio = () => window.devicePixelRatio || 1;
const cssPixelRatio = () => 1;
const mobileDetailDpr = () =>
  mapDetailDpr(devicePixelRatio(), window.innerWidth * window.innerHeight, 'mobile');
const highDetailDpr = () =>
  mapDetailDpr(devicePixelRatio(), window.innerWidth * window.innerHeight, 'desktop');
const autoDesktopDpr = () => Math.max(Math.min(1.75, devicePixelRatio()), mobileDetailDpr());

function subscribeToDevicePixelRatio(update: () => void) {
  let media: MediaQueryList;
  const track = () => {
    media?.removeEventListener('change', track);
    media = window.matchMedia(`(resolution: ${devicePixelRatio()}dppx)`);
    media.addEventListener('change', track);
    update();
  };
  track();
  window.addEventListener('resize', update);
  return () => {
    media.removeEventListener('change', track);
    window.removeEventListener('resize', update);
  };
}
class SceneBoundary extends Component<
  { children: ReactNode; fallback: ReactNode },
  { error: boolean }
> {
  state = { error: false };
  static getDerivedStateFromError() {
    return { error: true };
  }
  render() {
    return this.state.error ? this.props.fallback : this.props.children;
  }
}
function RendererFallback({ children, report }: { children: ReactNode; report: () => void }) {
  useLayoutEffect(report, [report]);
  return children;
}
function MeasureRenderCadence({
  active,
  resolution,
  ceiling,
  shadows,
  allowShadows,
  onChange,
}: {
  active: boolean;
  resolution: number;
  ceiling: number;
  shadows: boolean;
  allowShadows: boolean;
  onChange: (quality: RenderQuality) => void;
}) {
  const monitor = useMemo(() => new AdaptiveResolution(), [active, ceiling]);
  useEffect(() => {
    const reset = () => monitor.reset();
    document.addEventListener('visibilitychange', reset);
    return () => document.removeEventListener('visibilitychange', reset);
  }, [monitor]);
  useFrame(() => {
    if (!active || document.hidden) return;
    const current = { resolution, shadows };
    const next = monitor.sample(performance.now(), current, ceiling, allowShadows);
    if (next !== current) onChange(next);
  });
  return null;
}

export default function Scene({
  data,
  tick = 400,
  mode = 'orbit',
  selected = '0',
  preview = false,
  playing = false,
  buffering = false,
  settings = defaultSettings,
  mapAssets,
  assetScope = 'public',
  onMapStatus,
  focus,
  onAudioListener,
  overlayLayout,
}: {
  data: Playback;
  tick?: number;
  mode?: string;
  selected?: string;
  preview?: boolean;
  playing?: boolean;
  buffering?: boolean;
  settings?: ViewerSettings;
  mapAssets: MapResources;
  assetScope?: string;
  onMapStatus?: (state: MapRenderState) => void;
  focus?: SceneFocus;
  onAudioListener?: (pose: ListenerPose | null, wallTrace?: WallTrace) => void;
  overlayLayout?: ActorOverlayLayout;
}) {
  const actorOverlay = useMemo(createActorOverlay, []);
  const projectActors = !preview && (settings.playerLabels || mode === 'tactical');
  const listenerScope = useMemo(() => ({}), [assetScope, data.map, onAudioListener]);
  const currentListenerScope = useRef(listenerScope);
  currentListenerScope.current = listenerScope;
  const reportAudioListener = useCallback(
    (pose: ListenerPose | null, wallTrace?: WallTrace) => {
      if (currentListenerScope.current === listenerScope) onAudioListener?.(pose, wallTrace);
    },
    [listenerScope, onAudioListener],
  );
  const equipmentIdentity = useMemo(() => ({}), [data.map, assetScope]);
  const equipmentAssets = useEquipmentAssets(`${assetScope}:${data.map}`, !preview && !data.sample);
  const recordedVariants = useMemo(
    () => recordedAgentVariants(data.agentModels),
    [data.agentModels],
  );
  const agentAssets = useAgentAssets(
    `${assetScope}:${data.map}`,
    !preview && !data.sample,
    recordedVariants,
  );
  const agents = agentAssets.assets;
  useModelLeases(
    [agents.ct, agents.t, agents.actions].filter((url): url is string => !!url),
    equipmentIdentity,
  );
  const { statuses: agentStatuses, report: reportAgent } =
    useModelInstanceStatuses(equipmentIdentity);
  const agentContext = useMemo(
    () => ({ identity: equipmentIdentity, report: reportAgent, actions: agents.actions }),
    [equipmentIdentity, reportAgent, agents.actions],
  );
  const agentCounts = useMemo(() => {
    const counts = { ready: 0, pending: 0, error: 0 };
    if (agentStatuses.identity === equipmentIdentity)
      for (const [id, status] of Object.entries(agentStatuses.items)) {
        // Only living actors contribute to the live roster. Every mounted rig must finish loading.
        if (status !== 'ready' || !id.startsWith('death:')) counts[status]++;
      }
    return counts;
  }, [agentStatuses, equipmentIdentity]);
  const currentPlayers = frameAt(data, tick).frame.players;
  const viewedAgentId =
    currentPlayers.find((player) => player.id === selected)?.id || currentPlayers[0]?.id;
  const visibleAgentCount = currentPlayers.filter(
    (player) => player.alive && !(mode === 'pov' && player.id === viewedAgentId),
  ).length;
  const { statuses: equipmentStatuses, report: reportEquipment } =
    useModelInstanceStatuses(equipmentIdentity);
  const equipmentContext = useMemo(
    () => ({
      identity: equipmentIdentity,
      catalog: equipmentAssets.catalog,
      report: reportEquipment,
    }),
    [equipmentIdentity, equipmentAssets.catalog, reportEquipment],
  );
  const itemIndex = useMemo(() => indexItems(data.itemSamples), [data.itemSamples]);
  const liveItemsAt = useCallback(
    (at: number) =>
      itemsAt(itemIndex, at).filter(
        (item) => item.kind !== 'projectile' || hasRecordedProjectiles(data),
      ),
    [itemIndex, data.itemState],
  );
  const liveItems = useMemo(() => liveItemsAt(tick), [liveItemsAt, tick]);
  const equipmentCounts = useMemo(() => {
    const counts = { ready: 0, pending: 0, error: 0 };
    const readyInstances: string[] = [];
    if (equipmentStatuses.identity === equipmentIdentity)
      for (const [id, status] of Object.entries(equipmentStatuses.items)) {
        counts[status]++;
        if (status === 'ready') readyInstances.push(id);
      }
    return { ...counts, readyInstances: readyInstances.sort().join(',') };
  }, [equipmentStatuses, equipmentIdentity]);
  const [fallbackLow, setFallbackLow] = useState(
    () =>
      window.matchMedia('(max-width:780px),(pointer:coarse)').matches ||
      navigator.hardwareConcurrency <= 4,
  );
  useEffect(() => {
    const media = window.matchMedia('(max-width:780px),(pointer:coarse)');
    const update = () => setFallbackLow(media.matches || navigator.hardwareConcurrency <= 4);
    media.addEventListener('change', update);
    update();
    return () => media.removeEventListener('change', update);
  }, []);
  const [gpu, setGpu] = useState<RenderDevice>();
  const auto = settings.quality === 'auto';
  const probingGpu = auto && gpu === undefined;
  const autoMobile = auto && (gpu === 'integrated' || (gpu === 'unknown' && fallbackLow));
  const prefersCompact = (auto && (gpu === 'software' || gpu === 'limited')) || autoMobile;
  const wantsLow = settings.quality === 'low' || prefersCompact || autoMobile;
  const model = mapAssets.assets.model;
  const low = wantsLow;
  const [adaptiveQuality, setAdaptiveQuality] = useState({
    resolution: settings.renderResolution,
    shadows: true,
  });
  useEffect(
    () => setAdaptiveQuality({ resolution: settings.renderResolution, shadows: true }),
    [assetScope, data.map, settings.quality, settings.renderResolution],
  );
  const adaptive = auto && !preview;
  // The learned level holds through buffering and seeks (a canvas resize makes the GPU finish
  // all queued work); an explicit pause shows full detail for review, resuming returns to it.
  const resolution =
    adaptive && playing
      ? Math.min(adaptiveQuality.resolution, settings.renderResolution)
      : settings.renderResolution;
  const shadows = !low && (!adaptive || adaptiveQuality.shadows);
  const detailedLow =
    low && !preview && (settings.quality === 'low' || (gpu !== 'software' && gpu !== 'limited'));
  const targetDpr = useSyncExternalStore(
    subscribeToDevicePixelRatio,
    low
      ? detailedLow
        ? mobileDetailDpr
        : cssPixelRatio
      : settings.quality === 'high' && !preview
        ? highDetailDpr
        : autoDesktopDpr,
  );
  const renderDpr =
    detailedLow && adaptive && playing
      ? adaptiveDetailDpr(targetDpr, resolution, settings.renderResolution)
      : targetDpr * (resolution / 100);
  const zonesAt = useMemo(
    () => buildUtilityZoneIndex(data.events, data.tickRate, true),
    [data.events, data.tickRate],
  );
  const bombWaveAt = useMemo(
    () => indexBombShockwaves(data.events, data.tickRate),
    [data.events, data.tickRate],
  );
  const reducedMotion = useReducedMotion();
  // Reduced motion keeps tracers, static and short (ShotTracers).
  const tracers = !preview && shotTracersEnabled(settings);
  const utilityAt = useCallback(
    (at: number): UtilityPresentation => ({
      projectiles: preview ? [] : projectilesAt(data.grenades || [], at, data.tickRate, false),
      zones: preview || !settings.utilities ? [] : zonesAt(at),
      bombWave:
        preview || !settings.utilities || reducedMotion ? undefined : bombWaveAt(at, itemIndex),
    }),
    [
      data.grenades,
      data.tickRate,
      zonesAt,
      bombWaveAt,
      itemIndex,
      reducedMotion,
      preview,
      settings.utilities,
    ],
  );
  const utilityState = useMemo(() => utilityAt(tick), [utilityAt, tick]);
  const expectedEquipment =
    !preview && !data.sample
      ? [
          ...currentPlayers
            .filter((player) => player.alive && player.weapon)
            .map((player) => player.weapon),
          ...liveItems.map((item) => item.equipment),
          ...(!hasRecordedProjectiles(data)
            ? utilityState.projectiles.map(
                (projectile) => projectileEquipment(projectile.kind) || 'unknown-projectile',
              )
            : []),
        ]
      : [];
  const unavailableEquipment = expectedEquipment.filter((equipment) => {
    const id = equipmentIconKey(equipment);
    return !id || !equipmentAssets.catalog.items[id];
  }).length;
  const [modelLoad, setModelLoad] = useState<{
    url: string;
    status: 'pending' | 'ready' | 'error';
    sun: MapSun | null;
  }>();
  const currentModel = useRef(model);
  currentModel.current = model;
  const reportModel = useCallback(
    (url: string, status: 'pending' | 'ready' | 'error', sun: MapSun | null = null) => {
      if (currentModel.current === url)
        setModelLoad((previous) =>
          previous?.url === url && previous.status === status && previous.sun === sun
            ? previous
            : { url, status, sun },
        );
    },
    [],
  );
  const modelStatus: AssetStatus =
    mapAssets.status === 'pending'
      ? 'pending'
      : mapAssets.status === 'error'
        ? 'error'
        : model
          ? modelLoad?.url === model
            ? probingGpu
              ? 'pending'
              : modelLoad.status
            : 'pending'
          : 'missing';
  const [rendererFailure, setRendererFailure] = useState<string>();
  const rendererAttempt = useMemo(
    () => ({ map: data.map, failed: false }),
    [data.map, mode === '2d'],
  );
  const currentRendererAttempt = useRef(rendererAttempt);
  currentRendererAttempt.current = rendererAttempt;
  const reportRendererFallback = useCallback(() => {
    if (currentRendererAttempt.current !== rendererAttempt) return;
    rendererAttempt.failed = true;
    setRendererFailure(rendererAttempt.map);
  }, [rendererAttempt]);
  const reportRendererCreated = useCallback(
    ({ gl }: RootState) => {
      if (currentRendererAttempt.current !== rendererAttempt || rendererAttempt.failed) return;
      setGpu(renderDevice(gl.getContext()));
      setRendererFailure((previous) => (previous === rendererAttempt.map ? undefined : previous));
    },
    [rendererAttempt],
  );
  const equipmentReady = equipmentCounts.ready;
  const equipmentFailed =
    equipmentAssets.status === 'error' ? expectedEquipment.length : equipmentCounts.error;
  const equipmentUnavailable =
    equipmentAssets.status === 'pending' || equipmentAssets.status === 'error'
      ? 0
      : unavailableEquipment;
  const [smokeUnavailable, setSmokeUnavailable] = useState(false);
  const textureTier = useMemo(deviceTextureTier, []);
  const surface = mapSurface({
    sample: Boolean(data.sample),
    requested2D: mode === '2d',
    discovery: mapAssets.status,
    model,
    modelStatus,
    rendererFailed: rendererFailure === data.map && rendererAttempt.failed,
    textureSupport: data.sample || textureTier !== null,
  });
  // The plot unmounts the canvas and native world; the next 3D mount loads the
  // world again. A ready load must not report the new world as drawn before it
  // reports itself. Errors persist so the plot fallback cannot retry in a loop.
  useEffect(() => {
    if (surface === 'plot')
      setModelLoad((previous) => (previous?.status === 'ready' ? undefined : previous));
  }, [surface]);
  const equipmentActive = surface === '3d';
  const equipmentPending =
    equipmentAssets.status === 'pending'
      ? expectedEquipment.length
      : equipmentActive
        ? equipmentCounts.pending
        : 0;
  const smokeEnabled = surface === '3d' && !preview && settings.utilities;
  const smokeFailed = smokeEnabled && smokeUnavailable;
  const equipmentReport = useMemo<EquipmentRenderState>(
    () => ({
      status: equipmentAssets.status,
      active: equipmentActive,
      expected: expectedEquipment.length,
      ready: equipmentReady,
      pending: equipmentPending,
      unavailable: equipmentUnavailable,
      failed: equipmentFailed,
    }),
    [
      equipmentAssets.status,
      equipmentActive,
      expectedEquipment.length,
      equipmentReady,
      equipmentPending,
      equipmentUnavailable,
      equipmentFailed,
    ],
  );
  useLayoutEffect(
    () =>
      onMapStatus?.({
        map: data.map,
        model: data.sample ? 'ready' : modelStatus,
        renderer: surface === 'plot' ? '2d' : '3d',
        failure:
          !data.sample && textureTier === null
            ? 'textures'
            : rendererFailure === data.map
              ? 'webgl'
              : mapAssets.status === 'error'
                ? 'assets'
                : modelStatus === 'error'
                  ? 'model'
                  : undefined,
        resolution: surface === '3d' ? resolution : undefined,
        shadowsPaused: surface === '3d' && adaptive && !low && !shadows,
        smokeUnavailable: smokeFailed,
        equipment: equipmentReport,
      }),
    [
      data.map,
      data.sample,
      modelStatus,
      mode,
      rendererFailure,
      resolution,
      adaptive,
      low,
      shadows,
      onMapStatus,
      surface,
      mapAssets.status,
      equipmentReport,
      smokeFailed,
    ],
  );
  const unavailableReason: MapUnavailableReason =
    mapAssets.status === 'pending'
      ? 'loading'
      : rendererFailure === data.map
        ? 'renderer-error'
        : mapAssets.status === 'error'
          ? 'discovery-error'
          : modelStatus === 'error'
            ? 'model-error'
            : mode === '2d' && model
              ? 'overview'
              : 'missing';
  const unavailableAction =
    mapAssets.acquisition?.acquisition === 'failed' &&
    mapAssets.acquisition.canAcquire &&
    mapAssets.retryAcquisition
      ? {
          label: mapAssets.requesting ? 'Requesting map preparation' : 'Retry map preparation',
          onClick: mapAssets.retryAcquisition,
          disabled: mapAssets.requesting,
        }
      : undefined;
  const plot = (
    <TacticalPlot
      data={data}
      tick={tick}
      selected={selected}
      settings={settings}
      overview={mapAssets.assets.overview}
      overviewStatus={mapAssets.overviewStatus}
      onOverviewState={mapAssets.reportOverview}
      unavailableReason={unavailableReason}
      unavailableNotice={mapAcquisitionMessage(mapAssets)}
      unavailableAction={unavailableAction}
      focus={
        focus && tick >= (focus.fromTick ?? -Infinity) && tick <= (focus.untilTick ?? Infinity)
          ? focus.target
          : undefined
      }
    />
  );
  return (
    <div
      className="scene"
      data-quality={probingGpu ? 'probing' : low ? 'low' : 'high'}
      data-render-device={gpu}
      data-map-tier={probingGpu || !model ? undefined : (textureTier ?? undefined)}
      data-render-resolution={resolution}
      data-live-shadows={shadows}
      data-agent-model-state={agentAssets.status}
      data-agent-ready-count={agentCounts.ready}
      data-agent-pending-count={agentCounts.pending}
      data-agent-fallback-count={Math.max(0, visibleAgentCount - agentCounts.ready)}
      data-agent-error-count={agentCounts.error}
      data-equipment-model-state={equipmentAssets.status}
      data-equipment-expected-count={expectedEquipment.length}
      data-equipment-pending-count={equipmentPending}
      data-equipment-unavailable-count={unavailableEquipment}
      data-equipment-ready-count={equipmentReady}
      data-equipment-error-count={equipmentCounts.error}
      data-equipment-ready-instances={equipmentCounts.readyInstances}
      data-recorded-world-item-count={liveItems.length}
      data-recorded-item-rotation-count={
        liveItems.filter((item) => item.pitch !== undefined).length
      }
      data-smoke-state={smokeEnabled ? (smokeFailed ? 'unavailable' : 'ready') : undefined}
      data-camera-mode={mode}
      data-camera-fov={settings.cameraFov}
      data-map-model-state={data.sample ? 'ready' : modelStatus}
      data-focus-x={focus?.target.x}
      data-focus-y={focus?.target.y}
      data-focus-z={focus?.target.z}
      data-projectile-count={utilityState.projectiles.length}
      data-utility-zone-count={utilityState.zones.length}
      role={surface === '3d' ? 'img' : undefined}
      aria-label={
        surface !== '3d'
          ? undefined
          : data.sample
            ? t('An original 3D training courtyard with ten players')
            : t(
                modelStatus === 'ready'
                  ? '3D map {{map}} with recorded player positions'
                  : 'Loading 3D map…',
                { map: data.map },
              )
      }
    >
      {surface === 'plot' ? (
        plot
      ) : surface === 'loading' ? (
        <MapUnavailable reason="loading" notice={mapAcquisitionMessage(mapAssets)} />
      ) : (
        <>
          <SceneBoundary
            key={data.map}
            fallback={<RendererFallback report={reportRendererFallback}>{plot}</RendererFallback>}
          >
            <Canvas
              frameloop={preview ? 'always' : 'demand'}
              onCreated={reportRendererCreated}
              shadows={shadows}
              dpr={renderDpr}
              camera={{ position: [32, 36, 34], fov: settings.cameraFov, near: 0.05, far: 3000 }}
              gl={{ antialias: true, stencil: true, powerPreference: 'high-performance' }}
              fallback={<span>{t('3D rendering is unavailable.')}</span>}
            >
              {!probingGpu && adaptive && (
                <MeasureRenderCadence
                  key={`${data.map}:${model}:${mode}`}
                  active={
                    playing && !buffering && (Boolean(data.sample) || modelStatus === 'ready')
                  }
                  resolution={resolution}
                  ceiling={settings.renderResolution}
                  shadows={shadows}
                  allowShadows={!low}
                  onChange={setAdaptiveQuality}
                />
              )}
              {settings.performanceOverlay && !preview && <PerformanceProbe />}
              {!probingGpu && (
                <EquipmentFire
                  data={data}
                  tick={tick}
                  low={low}
                  enabled={settings.shotEffects}
                  tracers={tracers}
                >
                  <EquipmentModels.Provider value={equipmentContext}>
                    <AgentModels.Provider value={agentContext}>
                      <ReplayWorld
                        data={data}
                        low={low}
                        tick={tick}
                        shadows={shadows}
                        mode={mode}
                        selected={selected}
                        model={model}
                        modelReady={modelStatus === 'ready'}
                        reportModel={reportModel}
                        sun={
                          modelLoad?.url === model && modelLoad.status === 'ready'
                            ? modelLoad.sun
                            : null
                        }
                        preview={preview}
                        settings={settings}
                        tracers={tracers}
                        agents={agents}
                        focus={focus}
                        overlays={projectActors ? actorOverlay : undefined}
                        overlayLayout={overlayLayout}
                        utilityAt={utilityAt}
                        itemsAt={liveItemsAt}
                        onAudioListener={reportAudioListener}
                        onSmokeUnavailable={setSmokeUnavailable}
                      />
                    </AgentModels.Provider>
                  </EquipmentModels.Provider>
                </EquipmentFire>
              )}
            </Canvas>
            {settings.performanceOverlay && !preview && (
              <PerformanceOverlay
                resolution={resolution}
                pixelRatio={renderDpr}
                tier={probingGpu || !model ? undefined : (textureTier ?? undefined)}
              />
            )}
            {projectActors && (data.sample || modelStatus === 'ready') && (
              <ActorOverlays
                overlay={actorOverlay}
                players={data.players}
                positions={currentPlayers}
                selected={mode === 'pov' ? (viewedAgentId ?? '') : selected}
                labels={settings.playerLabels}
                mode={mode}
              />
            )}
          </SceneBoundary>
        </>
      )}
    </div>
  );
}
