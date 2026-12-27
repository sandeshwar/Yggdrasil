import { useEffect, useState } from 'react';
import { Pause, Radio } from 'lucide-react';
import type { IndexStatus } from '../shared/platform';
import { api, number } from './ui';
export function WatchControl({ id }: { id: string }) {
  const [state, set] = useState<IndexStatus>();
  const bridge = api().monitor!;
  useEffect(() => {
    let alive = true;
    const off = bridge.subscribe((status) => {
      if (status.id === id) set(status);
    });
    bridge.status(id).then(
      (s) => {
        if (alive) set(s);
      },
      () => {},
    );
    return () => {
      alive = false;
      off();
    };
  }, [id, bridge]);
  if (!state) return null;
  const label = state.enabled ? 'Pause automatic indexing' : 'Resume automatic indexing';
  const detail =
    state.error ||
    (state.limited ? 'Some folders use periodic scans. ' : '') +
      number(state.watching) +
      (state.watching === 1 ? ' folder' : ' folders') +
      (state.repositories && state.repositories > 1
        ? ' across ' + state.repositories + ' repositories'
        : '') +
      ' watched. ' +
      label +
      '.';
  return (
    <button
      aria-label={label}
      title={detail}
      className={state.error || state.limited ? 'warning' : ''}
      onClick={() =>
        bridge
          .status(id, !state.enabled)
          .then(set, () => set({ ...state, error: 'Unable to change indexing. Refresh the workspace.' }))
      }
    >
      {state.enabled ? <Radio size={14} /> : <Pause size={12} />}
      {state.error
        ? 'Index error'
        : state.updating
          ? 'Updating…'
          : !state.enabled
            ? 'Paused'
            : state.limited
              ? 'Partial watch'
              : 'Watching'}
    </button>
  );
}
