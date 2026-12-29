import { useSyncExternalStore } from 'react';
import { workspaceSession } from '../session';
import type { Workspace } from '../../shared/platform';
import type { ActivityLog, LogEvent } from '../../shared/activity';

// This is a local review aid, not an audit trail. Keep model inputs, responses,
// endpoint names and credentials out of the event schema by construction.
const entries = new WeakMap<Workspace, ActivityLog>();
const listeners = new Set<() => void>();
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
export function useRecording(workspace: Workspace) {
  const session = workspaceSession(workspace);
  return useSyncExternalStore(subscribe, () => entries.get(session));
}
export function clearRecording(workspace: Workspace) {
  entries.delete(workspaceSession(workspace));
  for (const listener of listeners) listener();
}
export function transferRecording(previous: Workspace, next: Workspace) {
  const data = entries.get(workspaceSession(previous));
  if (data && previous.id === next.id) entries.set(workspaceSession(next), data);
}
const summaries = {
  answered: 'Model response received',
  staged: 'Prepared local changes for review',
  rejected: 'Could not stage local changes',
  suggested: 'Proposed a change for review',
  interrupted: 'Request failed or was cancelled',
  applied: 'Applied a reviewed edit',
  restored: 'Restored the previous file contents',
  declined: 'Declined a file change',
  blocked: 'Could not complete a file change',
};
export function record(workspace: Workspace, kind: keyof typeof summaries, path: string, line?: number) {
  const session = workspaceSession(workspace);
  const events = entries.get(session)?.events ?? [];
  const write = ['applied', 'restored', 'declined', 'blocked'].includes(kind);
  const safe =
    !/^r[0-9]+ \(/.test(path) &&
    path.trim() === path &&
    path.length <= 512 &&
    !/[\x00-\x1f\x7f-\x9f\u2028-\u202e\u2066-\u2069:\\]/.test(path) &&
    path.split('/').every((part) => part && part !== '.' && part !== '..');
  const event: LogEvent = {
    time: Math.max(Date.now(), events[events.length - 1]?.time ?? 0),
    actor: write ? 'Reviewer' : 'Auri',
    action: write && safe ? 'edit' : 'review',
    outcome:
      kind === 'declined'
        ? 'skipped'
        : kind === 'interrupted' || kind === 'blocked' || kind === 'rejected'
          ? 'failed'
          : 'ok',
    summary: summaries[kind],
    ...(safe
      ? { path, ...(line && Number.isSafeInteger(line) && line > 0 && line <= 2000000 ? { line } : {}) }
      : {}),
  };
  entries.set(session, { title: 'Auri session', events: [...events.slice(-199), event] });
  for (const listener of listeners) listener();
}
