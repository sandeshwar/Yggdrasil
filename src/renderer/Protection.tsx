import { useEffect, useState } from 'react';
import { api } from './ui';

export function Protection({ label }: { label: string }) {
  const [state, update] = useState<'protected' | 'locked' | 'local'>();
  useEffect(() => {
    let live = true;
    const request = api()?.protection;
    if (request)
      void request().then(
        (s) => {
          if (live) update(s);
        },
        () => {
          if (live) update('locked');
        },
      );
    return () => {
      live = false;
    };
  }, []);
  if (!state) return null;
  return (
    <span className={state === 'protected' ? '' : 'warning'}>
      {state === 'protected'
        ? label + ' encrypted with an OS-protected key.'
        : state === 'locked'
          ? 'Unlock the original operating system credential store to continue.'
          : label + ' stored without encryption on this device. Protect your local account and disk.'}
    </span>
  );
}
