import { useEffect, useRef, useState } from 'react';

interface StatusBridge<T> {
  request(input: { workspace: string; kind: 'status' }): Promise<T>;
  onChange(listener: (workspace: string) => void): () => void;
}

// Notifications can arrive while a status read is in flight. Only the latest
// read in this subscription can publish, including failures.
export function useLiveStatus<T>(id: string, bridge?: StatusBridge<T>) {
  const [last, set] = useState<{ id: string; data?: T; failed: boolean; version: number }>();
  const sequence = useRef(0);
  // A stop acknowledges the receiver observed at click time. A later
  // notification can already refer to a newly started receiver.
  function beginStop() {
    const before = sequence.current;
    return () => {
      if (sequence.current === before) sequence.current++;
      set((prev) => (prev && prev.version <= before ? undefined : prev));
    };
  }
  useEffect(() => {
    set(undefined);
    if (!bridge) return;
    let active = true;
    const refresh = () => {
      const current = ++sequence.current;
      bridge.request({ workspace: id, kind: 'status' }).then(
        (data) => {
          if (current === sequence.current) set({ id, data, failed: false, version: current });
        },
        () => {
          if (current === sequence.current)
            set((prev) => ({
              id,
              data: prev?.id === id ? prev.data : undefined,
              failed: true,
              version: current,
            }));
        },
      );
    };
    const off = bridge.onChange((key) => {
      if (active && key === id) refresh();
    });
    refresh();
    return () => {
      active = false;
      sequence.current++;
      off();
    };
  }, [id, bridge]);
  return { status: last?.id === id ? last : undefined, beginStop };
}
