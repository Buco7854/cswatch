import { useState, useCallback, useEffect } from 'react';
import { useDemoMapAssets } from './useDemoMapAssets';
import { mapAcquisitionMessage, type DemoMapState } from './demo-map-assets';
import type { Demo, Playback } from './types';
import type { MapRenderState } from './components/Scene';
import type { AssetStatus } from './map-assets';

function currentMapStatus(
  assets: DemoMapState,
  using2D: boolean,
  render: MapRenderState | undefined,
  has3DMap: boolean,
): AssetStatus {
  if (assets.status === 'pending' || assets.status === 'error') return assets.status;
  if (using2D) return assets.overviewStatus;
  return render?.model ?? (has3DMap ? 'pending' : 'missing');
}
function mapStatusLabel(
  status: AssetStatus,
  using2D: boolean,
  mode: string,
  failure: MapRenderState['failure'],
) {
  if (status === 'pending') return using2D ? 'Loading map overview…' : 'Loading 3D map…';
  if (status === 'error') return using2D ? 'Map overview failed to load' : '3D map failed to load';
  if (status !== 'ready') return 'Map unavailable';
  if (!using2D) return '3D map';
  if (mode === '2d') return 'Map overview';
  if (failure === 'textures') return 'This device lacks the texture support needed for 3D';
  if (failure === 'webgl') return '3D unavailable';
  if (failure === 'model') return '3D failed';
  return '2D map fallback';
}

export function useViewerMap(
  id: string | undefined,
  userId: string | undefined,
  demo: Demo | null,
  data: Playback | null,
  error: string,
  mode: string,
) {
  // The authorized detail already identifies the map while the first replay slice loads.
  const replayMap = data && !data.sample ? data.map : undefined;
  const discoveryMap =
    id !== 'sample' && !error && demo?.status === 'ready' ? (replayMap ?? demo.map) : undefined;
  const mapAssets = useDemoMapAssets(id, discoveryMap ?? undefined, userId, Boolean(replayMap));
  const acquisitionNotice = mapAcquisitionMessage(mapAssets);
  const [sceneAttempt, setSceneAttempt] = useState(0);
  const sceneKey = JSON.stringify([id, userId, sceneAttempt]);
  const [earlyReviewScene, setEarlyReviewScene] = useState<string>();
  useEffect(() => setEarlyReviewScene(undefined), [id, userId]);
  const [mapReport, setMapReport] = useState<{ key: string; value: MapRenderState }>();
  const reportMap = useCallback(
    (value: MapRenderState) => setMapReport({ key: sceneKey, value }),
    [sceneKey],
  );
  const mapRender =
    mapReport?.key === sceneKey && mapReport.value.map === data?.map ? mapReport.value : undefined;
  const using2D = mode === '2d' || mapRender?.renderer === '2d';
  const fallbackCamera = using2D && mode !== '2d';
  const activeCamera = fallbackCamera ? 'fallback' : mode;
  const has3DMap = Boolean(data?.sample || mapAssets.assets.model);
  const mapStatus = currentMapStatus(mapAssets, using2D, mapRender, has3DMap);
  const preparation = acquisitionNotice?.preparing ? acquisitionNotice : undefined;
  const mapLoading = Boolean(
    data &&
    !data.sample &&
    earlyReviewScene !== sceneKey &&
    (preparation || (mapStatus === 'pending' && !acquisitionNotice)),
  );
  const mapStatusText =
    acquisitionNotice && mapAssets.status !== 'ready'
      ? acquisitionNotice.title
      : mapStatusLabel(mapStatus, using2D, mode, mapRender?.failure);
  return {
    mapAssets,
    acquisitionNotice,
    sceneKey,
    setEarlyReviewScene,
    setSceneAttempt,
    reportMap,
    mapRender,
    using2D,
    fallbackCamera,
    activeCamera,
    has3DMap,
    mapStatus,
    preparation,
    mapLoading,
    mapStatusText,
  };
}
