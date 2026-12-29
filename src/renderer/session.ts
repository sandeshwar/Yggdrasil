import type { Workspace } from '../shared/platform';

// Use this object only as a key. Queries must still use the latest snapshot.
// Explicit refreshes and newly opened folders start independent sessions.
const roots = new WeakMap<Workspace, { root: Workspace; previous?: number }>();
export function workspaceSession(workspace: Workspace) {
  return roots.get(workspace)?.root ?? workspace;
}

// A bridge reply can settle after the monitor publishes but before React
// commits the next render. Never use a proof from a superseded snapshot.
const superseded = new WeakSet<Workspace>();
export function wasReindexed(workspace: Workspace) {
  return superseded.has(workspace);
}

export function continueWorkspace(previous: Workspace, next: Workspace) {
  if (previous.id !== next.id || previous === next) return;
  superseded.add(previous);
  roots.set(next, { root: workspaceSession(previous), previous: previous.summary?.updated });
}

// React may coalesce two monitor notifications. The last delta then describes
// only the second transition. Keep the generation, never a chain of snapshots.
export function followsWorkspace(previous: Workspace, next: Workspace) {
  return roots.get(next)?.previous === previous.summary.updated;
}

// Each feature owns its state and decides when a comparison or range expires.
export function sessionStore<T>() {
  const values = new WeakMap<Workspace, T>();
  return {
    get: (workspace: Workspace) => values.get(workspaceSession(workspace)),
    set(workspace: Workspace, value: T) {
      values.set(workspaceSession(workspace), value);
    },
    delete: (workspace: Workspace) => values.delete(workspaceSession(workspace)),
  };
}
