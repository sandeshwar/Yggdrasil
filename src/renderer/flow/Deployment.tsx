import { useContext, useEffect, useRef, useState } from 'react';
import type { FleetLocation } from '../../shared/fleet';
import type { SourceCheck } from '../../shared/telemetry';
import { api, IndexRevision } from '../ui';

const reasons: Record<SourceCheck['outcome'], string> = {
  match: 'File and line match the reported revision.',
  missing: 'No corresponding indexed regular file in the reported revision.',
  changed: 'This file differs from the reported revision. Open a matching checkout.',
  line: 'The selected line is outside the file in the reported revision.',
  stale: 'Source changed. Refresh the index and check again.',
  unavailable: 'Cannot check this revision. Confirm the commit is available in this local checkout.',
};

export function useDeployment(workspace: string, revision?: string | null) {
  const generation = useContext(IndexRevision);
  const [result, set] = useState<SourceCheck>();
  const pending = useRef(0);
  const available = workspace && workspace !== 'demo' && !!api()?.fleet;
  useEffect(() => {
    set(undefined);
    return () => {
      pending.current++;
    };
  }, [workspace, revision, generation]);
  async function verify({ repo, path, line }: FleetLocation) {
    if (revision === undefined) return true;
    if (!available || !revision) return false;
    const id = ++pending.current;
    set(undefined);
    let result: SourceCheck = { kind: 'deployment', outcome: 'unavailable' };
    try {
      const check = await api().fleet!.request({
        workspace,
        alias: repo,
        kind: 'deployment',
        path,
        line,
        revision,
      });
      if (check.kind === 'deployment') result = check;
    } catch {
      // Navigation remains disabled after an interrupted or stale check.
    }
    if (id !== pending.current) return false;
    set(result);
    return result.outcome === 'match';
  }
  const blocked = revision !== undefined && (!revision || !available);
  const note =
    revision === undefined ? null : (
      <span className="trace-source-check" role="status">
        {revision ? (
          <>
            <code title={revision}>Reported commit {revision.slice(0, 10)}</code>
            {result?.head && result.head !== revision && (
              <code title={result.head}>Local HEAD {result.head.slice(0, 10)}</code>
            )}
            {!available ? (
              'Open the repository on desktop to check this revision.'
            ) : result ? (
              <span className={result.outcome === 'match' ? '' : 'warning'}>{reasons[result.outcome]}</span>
            ) : (
              'Opening a location checks its contents against local Git history.'
            )}
          </>
        ) : (
          <span className="warning">Invalid or conflicting revision. Use a single full Git commit ID.</span>
        )}
      </span>
    );
  return { verify, blocked, note };
}
