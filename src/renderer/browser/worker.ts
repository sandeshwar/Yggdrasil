import type { Query, Progress, Workspace } from '../../shared/platform.js';
import type { Selection } from './files.js';
import { MemoryIndex } from './memory.js';

export type Action = { query: Query } | { selection: Selection | null };

// Injected by Vite from the same explicit file list as the desktop package.
declare const __YGGDRASIL_DEMO__: readonly (readonly [string, string])[];
function example(): Selection {
  const files = new Map<string, Blob>();
  for (const [name, source] of __YGGDRASIL_DEMO__) {
    files.set(name, new Blob([source]));
  }
  return { name: 'demo-project', files, skipped: 0 };
}

let index: MemoryIndex | undefined;
let last = 0;
function report(progress: Progress) {
  if (Date.now() - last >= 60 || progress.done === progress.total) {
    last = Date.now();
    self.postMessage({ progress });
  }
}

async function execute(action: Action) {
  if ('query' in action) {
    if (!index) throw new Error('Open a project first.');
    if (action.query.type === 'cssParity') await index.loadCssParity();
    if (action.query.type === 'semantic' || action.query.type === 'investigate') await index.loadMeanings();
    return index.execute(action.query);
  }
  const selection = action.selection ?? example();
  index = await MemoryIndex.build(selection, report);
  const workspace: Workspace = {
    name: selection.name,
    location: action.selection ? 'Local browser folder' : 'Bundled example',
    id: action.selection ? 'pick' : 'demo',
    summary: index.summary(),
    entry:
      !action.selection && selection.files.has('src/App.tsx')
        ? 'src/App.tsx'
        : (index.hubs(1)[0] ?? index.firstPaths(1)[0] ?? null),
  };
  return workspace;
}

self.onmessage = async ({ data }: MessageEvent<{ id: number; action: Action }>) => {
  const { id, action } = data;
  try {
    self.postMessage({ id, result: await execute(action) });
  } catch (error) {
    self.postMessage({ id, error: error instanceof Error ? error.message : 'Workspace operation failed.' });
  }
};
