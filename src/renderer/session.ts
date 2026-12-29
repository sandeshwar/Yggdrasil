import type { Workspace } from '../shared/platform';

// Use this object only as a key. Queries must still use the latest snapshot.
// Explicit refreshes and newly opened folders start independent sessions.
const roots = new WeakMap<Workspace, Workspace>();
export function workspaceSession(workspace: Workspace) {
  return roots.get(workspace) ?? workspace;
}

export function continueWorkspace(previous: Workspace, next: Workspace) {
  if (previous.id === next.id) roots.set(next, workspaceSession(previous));
}
