import { useEffect, useRef } from 'react';
import { deviceTextureTier } from './world/textures';
import { loadManifest } from './world/format';
import { worldPayloads } from './world/selection';

/**
 * While the parser still reads a demo whose map is already prepared, download that map's
 * world for this device's tier into the browser cache, in the order the renderer needs it.
 * The viewer then draws as soon as the replay is ready instead of starting the download.
 * Payload URLs are content-addressed and cached immutably, so nothing is fetched twice.
 */
export function useWorldPrefetch(id: string | undefined, parsing: boolean) {
  const started = useRef<string | undefined>(undefined);
  const controller = useRef<AbortController | undefined>(undefined);
  useEffect(
    () => () => {
      controller.current?.abort();
      started.current = undefined;
    },
    [id],
  );
  useEffect(() => {
    if (!id || !parsing || started.current === id) return;
    const tier = deviceTextureTier();
    if (!tier) return;
    started.current = id;
    const abort = new AbortController();
    controller.current = abort;
    const { signal } = abort;
    let polls = 0;
    const prefix = `/api/demos/${encodeURIComponent(id)}/world/`;
    async function download(model: string) {
      const dir = new URL('.', new URL(model, location.href));
      const files = worldPayloads(await loadManifest(dir), tier!);
      let next = 0;
      // Two requests at a time keep the link busy without starving the replay's own reads.
      const lane = async () => {
        while (next < files.length && !signal.aborted) {
          const response = await fetch(new URL(files[next++], dir), {
            signal,
            credentials: 'same-origin',
            priority: 'low',
          } as RequestInit);
          await response.arrayBuffer();
        }
      };
      await Promise.all([lane(), lane()]);
    }
    async function poll(): Promise<void> {
      try {
        const response = await fetch(`/api/demos/${encodeURIComponent(id!)}/world-prefetch`, {
          signal,
          credentials: 'same-origin',
          redirect: 'error',
          headers: { Accept: 'application/json' },
        });
        // Ready (409 from the next state) or gone: the viewer's own loader takes over.
        if (!response.ok) return;
        const { model } = (await response.json()) as { model?: unknown };
        if (typeof model === 'string' && model.startsWith(prefix) && model.length < 512)
          return await download(model);
      } catch {
        return;
      }
      // The map may still be preparing; parsing a demo rarely takes longer than a minute.
      if (++polls < 30 && !signal.aborted) {
        await new Promise((resume) => setTimeout(resume, 2000));
        if (!signal.aborted) return poll();
      }
    }
    void poll();
  }, [id, parsing]);
}
