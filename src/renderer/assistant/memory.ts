import type { RecallQuery } from '../../shared/recall';
import { api } from '../ui';

// Repository memory writes do not advance the index revision. Notify open
// decision pickers even if the editor that initiated the write has closed.
const listeners = new Set<(workspace: string) => void>();

export function onMemoryChange(listener: (workspace: string) => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export async function updateMemory(request: RecallQuery) {
  const entries = await api().query(request);
  if (!request.scope && request.action !== 'list')
    for (const listener of listeners) listener(request.workspace);
  return entries;
}
