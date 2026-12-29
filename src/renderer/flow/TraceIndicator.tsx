import { useState } from 'react';
import { useLiveStatus } from '../useLiveStatus';
import { Radio } from 'lucide-react';
import { api, number } from '../ui';

// The trace panel can be closed while a receiver remains active. Keep a
// stop control available from every desktop view, without requesting spans.
export function TraceIndicator({ id }: { id: string }) {
  // Scope pending stop attempts to this receiver, even across A → B → A.
  return <Receiver key={id} id={id} />;
}

function Receiver({ id }: { id: string }) {
  const bridge = api().telemetry;
  const { status, beginStop } = useLiveStatus(id, bridge);
  const [attempt, setStop] = useState<{ receiver: string; state: 'pending' | 'failed' }>();
  // Keep the stop control on a transient read failure.
  if (!bridge || !status?.data?.endpoint) return null;
  const receiver = status.data.endpoint + '/' + status.data.expires;
  const stop = attempt?.receiver === receiver ? attempt.state : undefined;
  return (
    <button
      title="Stop receiving local traces. Retained traces remain available in Flow."
      aria-label="Stop live traces"
      disabled={stop === 'pending'}
      onClick={() => {
        const clear = beginStop();
        setStop({ receiver, state: 'pending' });
        bridge.request({ workspace: id, kind: 'stop' }).then(
          () => {
            clear();
            setStop((old) => (old?.receiver === receiver ? undefined : old));
          },
          () => setStop((old) => (old?.receiver === receiver ? { receiver, state: 'failed' } : old)),
        );
      }}
    >
      <Radio size={14} />
      {stop === 'failed' ? 'Retry stop' : 'Stop traces · ' + number(status.data.spans)}
    </button>
  );
}
