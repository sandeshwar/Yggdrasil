import { useEffect, useState } from 'react';
import { Radio } from 'lucide-react';
import { api, number } from '../ui';

// The trace panel can be closed while a receiver remains active. Keep a
// stop control available from every desktop view, without requesting spans.
export function TraceIndicator({ id }: { id: string }) {
  const bridge = api().telemetry;
  const [count, set] = useState<number>();
  const [failed, fail] = useState(false);
  useEffect(() => {
    if (!bridge) return;
    let serial = 0;
    const update = () => {
      const n = ++serial;
      bridge.request({ workspace: id, kind: 'status' }).then(
        (state) => {
          if (n === serial) set(state.endpoint ? state.spans : undefined);
        },
        () => {},
      );
    };
    const off = bridge.onChange((key) => {
      if (key === id) update();
    });
    update();
    return () => {
      serial++;
      off();
    };
  }, [id, bridge]);
  if (!bridge || count === undefined) return null;
  return (
    <button
      title="Stop receiving local traces. Retained traces remain available in Flow."
      aria-label="Stop live traces"
      onClick={() => {
        fail(false);
        bridge.request({ workspace: id, kind: 'stop' }).then(
          () => set(undefined),
          () => fail(true),
        );
      }}
    >
      <Radio size={14} />
      {failed ? 'Retry stop' : 'Stop traces · ' + number(count)}
    </button>
  );
}
