import { useEffect, useRef, useState } from 'react';
import type { MapPreview } from '../../../shared/map-assets';
import previewRegistry from '../../../shared/map-previews.json';
import { api } from '../api';

const maps = new Set<string>(previewRegistry.maps);
type AvailablePreview = Extract<MapPreview, { image: string }>;
function localPreview(value: unknown): AvailablePreview | null {
  if (!value || typeof value !== 'object') return null;
  const candidate = value as Partial<AvailablePreview>;
  return candidate.map &&
    maps.has(candidate.map) &&
    candidate.image === `/api/map-preview/${candidate.map}.png`
    ? { image: candidate.image, map: candidate.map }
    : null;
}

/** Discovery is read-only. A separate isolated worker may prepare artwork after entry opens. */
export default function LandingBackdrop() {
  const image = useRef<HTMLImageElement>(null);
  const [pending, setPending] = useState(true);
  const [ready, setReady] = useState<AvailablePreview | null>(null);
  useEffect(() => {
    const element = image.current!;
    const controller = new AbortController();
    const started = Date.now(),
      delays = [2000, 5000, 15000, 30000, 60000];
    let deadline: ReturnType<typeof setTimeout> | undefined;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let attempts = 0;
    async function discover() {
      attempts++;
      // One budget covers the catalog read, image transfer and decode together.
      deadline = setTimeout(() => {
        controller.abort();
        element.removeAttribute('src');
        setPending(false);
      }, 2500);
      try {
        const value = await api<MapPreview>('/api/map-preview', {
          signal: controller.signal,
          cache: 'no-store',
        });
        if (controller.signal.aborted) return;
        const preview = localPreview(value);
        if (preview) {
          element.src = preview.image;
          await element.decode();
          if (!controller.signal.aborted) setReady(preview);
        } else if (
          value?.map === null &&
          value.image === null &&
          attempts < 64 &&
          Date.now() - started < 45 * 60 * 1000
        ) {
          // A fresh install can prepare artwork while this page is open.
          retry = setTimeout(discover, delays[Math.min(attempts - 1, delays.length - 1)]);
        }
      } catch {
        // Artwork is optional.
      } finally {
        clearTimeout(deadline);
        if (!controller.signal.aborted) setPending(false);
      }
    }
    void discover();
    return () => {
      controller.abort();
      clearTimeout(retry);
      clearTimeout(deadline);
      element.removeAttribute('src');
    };
  }, []);
  return (
    <div
      hidden={!ready}
      className={ready ? 'landing-backdrop' : undefined}
      aria-hidden="true"
      data-map-preview={ready?.map}
      data-preview-pending={pending || undefined}
    >
      <img
        ref={image}
        className="landing-backdrop-image"
        alt=""
        decoding="async"
        draggable={false}
      />
    </div>
  );
}
