// @vitest-environment node
import { it, expect, beforeEach, afterEach } from 'vitest';
import { join, dirname } from 'node:path';
import { mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { WorkspaceIndex } from '../main/core/index.js';
import { readCatalog } from '../main/catalogFiles.js';
import { dependencyMap, findCatalogSymbols, validateShard } from '../shared/catalog.js';
let dir: string;
beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'catalog-')));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));
function snapshot(id: string, files: Record<string, object | string>) {
  const root = join(dir, id);
  for (const [path, text] of Object.entries(files)) {
    const destination = join(root, path);
    mkdirSync(dirname(destination), { recursive: true });
    writeFileSync(destination, typeof text === 'string' ? text : JSON.stringify(text));
  }
  const index = new WorkspaceIndex(root, ':memory:');
  try {
    index.refresh();
    return index.catalog(id);
  } finally {
    index.close();
  }
}
it('ranks exact source definitions across repositories before paging tests and path matches', () => {
  const local = snapshot('local', {
    'flask/helpers.py': 'def helper(): pass\nclass FlaskClient: pass\nclass MyFlask: pass',
    'tests/test_config.py': 'class Flask: pass',
  });
  const framework = snapshot('framework', { 'src/flask/app.py': 'class Flask: pass' });
  const projects = [local, framework];
  const first = findCatalogSymbols(projects, ' FLASK ', 1);
  expect(first).toEqual([{ repo: 'framework', name: 'Flask', path: 'src/flask/app.py', line: 1 }]);
  const matches = findCatalogSymbols(projects, 'flask', 40);
  expect(matches[1].path).toBe('tests/test_config.py');
  expect(matches.map((d) => d.name)).toEqual(['Flask', 'Flask', 'FlaskClient', 'MyFlask', 'helper']);
  expect(findCatalogSymbols(projects, '', 2)).toHaveLength(2);
});
it('follows compatible monorepo consumers, labels ambiguity, filters registry credentials', () => {
  const service = snapshot('service', {
    'api/hello.ts': 'export function hello(){return "private source";}',
    'api/package.json': { name: '@team/api', version: '1.2.0' },
    'lib/package.json': {
      name: '@team/lib',
      version: '2.1.1',
      dependencies: { '@team/api': 'workspace:^', secret: 'https://someone@private.local' },
    },
  });
  const web = snapshot('web', {
    'package.json': {
      name: 'store',
      version: '1.0.0',
      dependencies: { '@team/lib': '^2.0.0', '@team/api': '^2.0.0' },
    },
  });
  expect(JSON.stringify(service)).not.toMatch(/private|someone/);
  expect(service.definitions).toContainEqual({ name: 'hello', path: 'api/hello.ts', line: 1 });
  for (const s of [service, web]) writeFileSync(join(dir, s.id + '.ygg.json'), JSON.stringify(s));
  const loaded = readCatalog(dir);
  expect(loaded).toHaveLength(2);
  const graph = dependencyMap(loaded);
  expect(graph.dependents(graph.modules[0]).map((d) => d.status)).toEqual(['compatible', 'mismatch']);
  expect(graph.impact(graph.modules[0]).paths.map((p) => p.consumer.name)).toEqual(['@team/lib', 'store']);
  const duplicate = dependencyMap([...loaded, { ...service, id: 'other' }]);
  expect(duplicate.impact(duplicate.modules[0]).paths).toEqual([]);
  expect(duplicate.dependents(duplicate.modules[0])[0].status).toBe('ambiguous');
});
it('rejects invalid references, duplicate repository IDs and malicious rows', () => {
  const shard = snapshot('app', { 'index.ts': 'export const value=2;' });
  expect(() => validateShard({ ...shard, definitions: [{ name: 'foo', path: '../file', line: 1 }] })).toThrow(
    /Invalid catalog/,
  );
  expect(() => validateShard({ ...shard, id: '../id' })).toThrow();
  for (const name of ['one', 'two']) writeFileSync(join(dir, name + '.ygg.json'), JSON.stringify(shard));
  expect(() => readCatalog(dir)).toThrow(/Duplicate/);
});
it('resolves hundreds of independent repository shards and bounds cyclic work', () => {
  const shards = Array.from({ length: 500 }, (_, n) =>
    validateShard({
      format: 1,
      id: 'repo' + n,
      created: Date.now(),
      files: 2000,
      symbols: 6000,
      partial: false,
      definitions: [],
      packages: [
        {
          path: 'package.json',
          name: 'pkg' + n,
          version: '1.0.0',
          requires: [{ name: 'pkg' + ((n + 499) % 500), range: '^1' }],
        },
      ],
    }),
  );
  const graph = dependencyMap(shards);
  const result = graph.impact(graph.modules[0]);
  expect(result.paths).toHaveLength(499);
  expect(result.paths[result.paths.length - 1]?.depth).toEqual(499);
});
