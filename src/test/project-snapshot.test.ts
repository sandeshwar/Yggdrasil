// @vitest-environment node
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { projectSnapshot } from '../main/assistant/projectChecks.js';
import { WorkspaceIndex } from '../main/core/index.js';
import { Session } from '../main/session.js';
import { PAGE_SIZE, type Query } from '../shared/platform.js';

// Keep the real session queue and SQLite index. Deliver a watcher event while
// the first page is in flight so the next read queues behind reconciliation.
const port = Object.assign(new EventEmitter(), { postMessage: vi.fn(), terminate: vi.fn() });
vi.mock('node:worker_threads', async (load) => ({
  ...(await load<typeof import('node:worker_threads')>()),
  Worker: class {
    constructor() {
      return port;
    }
  },
}));

it.each(['source', 'list', 'no change'])(
  'collects one index revision across pages (%s)',
  async (scenario) => {
    const root = mkdtempSync(join(tmpdir(), 'project-snapshot-'));
    const index = new WorkspaceIndex(root, ':memory:');
    const file = join(root, 'price.test.js');
    const blank = Array(499).fill('');
    const original = ['// old', ...blank, 'throw Error("old test")'].join('\n');
    writeFileSync(file, original);
    if (scenario === 'list') {
      for (let i = 0; i < PAGE_SIZE; i++) writeFileSync(join(root, 'note' + i + '.txt'), 'note');
    }
    const session = new Session({ id: 'shop', name: 'shop', location: root }, root, ':memory:', () => {});
    let interleaved = false;
    port.postMessage.mockImplementation(
      ({ id, query, hints }: { id: number; query: Query | null; hints?: string[] }) => {
        if (!query) {
          const summary = index.refresh(undefined, undefined, hints);
          const result = hints && !index.incremental.changes ? undefined : { summary, entry: null };
          port.emit('message', { id, result, monitor: { enabled: true, watching: 1, limited: false } });
          return;
        }
        const result =
          query.type === 'list'
            ? index.list(query.dir, query.offset, PAGE_SIZE)
            : query.type === 'source'
              ? index.source(query.path, query.start, query.count)
              : undefined;
        if (!interleaved && query.type === (scenario === 'list' ? 'list' : 'source')) {
          interleaved = true;
          if (scenario === 'list') writeFileSync(join(root, 'added.js'), 'export const n=1;');
          if (scenario === 'source')
            writeFileSync(file, ['throw Error("new test")', ...blank, '// new'].join('\n'));
          port.emit('message', { dirty: [scenario === 'list' ? 'added.js' : 'price.test.js'] });
        }
        port.emit('message', { id, result });
      },
    );
    try {
      await session.load();
      const collect = () => projectSnapshot(session, [], new AbortController().signal);
      if (scenario !== 'no change') await expect(collect()).rejects.toThrow(/project index changed/);
      const snapshot = await collect();
      expect(interleaved).toBe(true);
      expect(snapshot.before).toEqual(snapshot.after);
      expect(snapshot.before).toContainEqual(['price.test.js', index.readSource('price.test.js')]);
      if (scenario === 'list') expect(snapshot.before).toContainEqual(['added.js', 'export const n=1;']);
    } finally {
      session.close();
      port.removeAllListeners();
      index.close();
      rmSync(root, { recursive: true, force: true });
    }
  },
);
