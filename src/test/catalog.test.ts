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

it('keeps explicit workspace ranges local and checks local versions after export', () => {
  const consumers = {
    'a/package.json': { name: 'a', dependencies: { lib: 'workspace:^1.0.0' } },
    'b/package.json': { name: 'b', dependencies: { lib: 'workspace:>=2' } },
  };
  const provider = { 'package.json': { name: 'lib', version: '1.0.1' } };
  const external = dependencyMap([
    snapshot('source', provider),
    validateShard(snapshot('elsewhere', consumers)),
  ]);
  const lib = external.modules.find((m) => m.name === 'lib')!;
  expect(external.dependents(lib).map((d) => d.status)).toEqual(['unknown', 'unknown']);
  expect(external.impact(lib).paths).toEqual([]);
  const internal = dependencyMap([validateShard(snapshot('together', { ...provider, ...consumers }))]);
  expect(internal.dependents(internal.modules.find((m) => m.name === 'lib')!).map((d) => d.status)).toEqual([
    'compatible',
    'mismatch',
  ]);
});

it('marks a catalog partial when discovery skips an unreadable ignore file', () => {
  const catalog = snapshot('skipped', {
    'package.json': { name: 'root' },
    'nested/.gitignore': '\0',
    'nested/package.json': { name: 'missing' },
  });
  expect(catalog.packages.map((p) => p.name)).toEqual(['root']);
  expect(validateShard(catalog).partial).toBe(true);
});

it.each([160, 161, 256])('round trips a valid %i character package version', (length) => {
  const version = '1.0.1-'.padEnd(length, 'a');
  const shard = snapshot('long', { 'package.json': { name: 'long', version } });
  writeFileSync(join(dir, 'long.ygg.json'), JSON.stringify(shard));
  expect(readCatalog(dir)[0].packages[0].version).toBe(version);
});

it('round trips prerelease ranges without exporting credentials or build metadata', () => {
  const shard = snapshot('app', {
    'api/package.json': { name: 'api', version: '2.0.0-beta.2' },
    'web/package.json': {
      name: 'web',
      optionalDependencies: {
        api: '^2.0.0-beta.1',
        remote: 'https://token@private.local',
        other: '1.0.0+private',
        custom: 'npm:private',
      },
    },
  });
  const json = JSON.stringify(shard);
  expect(json).not.toMatch(/private|token/);
  const map = dependencyMap([validateShard(JSON.parse(json))]);
  const api = map.modules.find((m) => m.name === 'api')!;
  expect(map.dependents(api)[0]).toMatchObject({ requested: '^2.0.0-beta.1', status: 'compatible' });
  expect(map.impact(api).paths).toHaveLength(1);
});
