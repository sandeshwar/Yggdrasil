import { File as NodeFile } from 'node:buffer';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { WorkspaceIndex } from '../main/core/index.js';
import { validate } from '../main/validation.js';
import { MemoryIndex } from '../renderer/browser/memory.js';
import { impact, tracedPath } from '../shared/traversal.js';
import { review } from '../shared/reports/brief.js';

const files = {
  'main.ts': "import type {T} from './model'; import './api';",
  'model.ts': "import type {App} from './main'; export type T = string; export const value=1;",
  'api.ts': "export {type T, value} from './model';",
  'only.ts': "export {type T} from './model';",
  'only.test.ts': "import {type T} from './model';",
  'mixed.test.ts': "import type {T} from './model';\nimport './model';",
  'lazy.ts': "type T = import('./model').T;",
};
it('keeps browser and SQLite in sync for mixed bindings, repeated targets, route lengths and cycles', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ygg-types-'));
  const index = new WorkspaceIndex(root, ':memory:');
  try {
    const selection = new Map<string, File>();
    for (const [name, text] of Object.entries(files)) {
      selection.set(name, new NodeFile([text], name) as unknown as File);
      fs.writeFileSync(path.join(root, name), text);
    }
    const summary = index.refresh();
    const memory = await MemoryIndex.build({ name: 'project', files: selection, skipped: 0 });
    const target = 'model.ts';
    expect(index.detail('mixed.test.ts').imports.map((i) => !!i.typeOnly)).toEqual([true, false]);
    expect(index.detail(target).dependents).toContainEqual({ path: 'mixed.test.ts', line: 2 });
    expect(memory.execute({ type: 'detail', path: target })).toEqual(index.detail(target));
    for (const excludeTypes of [false, true]) {
      const data = impact(index, target, 1500, excludeTypes);
      expect(data.affected.length).toBe(excludeTypes ? 3 : 6);
      expect(data.cycle.length).toBe(excludeTypes ? 0 : 3);
      expect(memory.execute({ type: 'impact', path: target, excludeTypes })).toEqual(data);
      const route = tracedPath(index, 'main.ts', target, excludeTypes);
      expect(route.path).toEqual(excludeTypes ? ['main.ts', 'api.ts', target] : ['main.ts', target]);
      expect(memory.execute({ type: 'trace', path: 'main.ts', target, excludeTypes })).toEqual(route);
      const workspace = { summary, name: 'project', location: root, entry: null, id: 'test' };
      const result = review(workspace, index.detail(target), { ...data, truncated: true }, excludeTypes);
      expect(result.tests.size).toBe(excludeTypes ? 1 : 2);
      expect(result.brief).toContain('Partial results');
      expect(result.brief).not.toContain(root);
      expect(result.brief.includes('type-only')).toBe(excludeTypes);
      if (excludeTypes) expect(result.findings[0].locations).toEqual([{ path: 'mixed.test.ts', line: 2 }]);
    }
    expect(() => validate({ type: 'impact', path: target, excludeTypes: 'true' })).toThrow();
    expect(() => validate({ type: 'trace', path: target, target, excludeTypes: 1 })).toThrow();
  } finally {
    index.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
