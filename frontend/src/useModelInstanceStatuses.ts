import { useCallback, useRef, useState } from 'react';

export type ModelInstanceStatus = 'pending' | 'ready' | 'error';

export function useModelInstanceStatuses(identity: object) {
  const [statuses, setStatuses] = useState<{
    identity: object;
    items: Record<string, ModelInstanceStatus>;
  }>({ identity, items: {} });
  const currentIdentity = useRef(identity);
  currentIdentity.current = identity;
  const report = useCallback(
    (id: string, status: ModelInstanceStatus | null) => {
      if (currentIdentity.current !== identity) return;
      setStatuses((previous) => {
        const items = previous.identity === identity ? previous.items : {};
        if (items[id] === status || (status === null && !Object.hasOwn(items, id))) return previous;
        const next = { ...items };
        if (status === null) delete next[id];
        else next[id] = status;
        return { identity, items: next };
      });
    },
    [identity],
  );
  return { statuses, report };
}
