// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { validate } from '../main/validation';
import { MemoryIndex } from '../renderer/browser/memory';
import { WorkspaceIndex } from '../main/core/index';
import { simulate, type PlanEdit, type PlanQuery } from '../shared/simulation';
const files = ['web/a.ts', 'core/b.ts', 'core/c.ts', 'web/a.test.ts', 'empty.ts'];
function edge(from: string, to: string, typeOnly = false) {
  return { from, to, typeOnly, line: 3, relative: true };
}
const query = (edits: PlanEdit[] = [], excludeTypes = false): PlanQuery => ({
  type: 'simulation',
  edits,
  excludeTypes,
});
const analyze = (q: PlanQuery) =>
  simulate(
    files.map((path) => ({ path })),
    [
      edge(files[0], files[1]),
      edge(files[1], files[2]),
      edge(files[2], files[1], true),
      edge(files[3], files[0]),
    ],
    q,
  );
describe('workspace simulation', () => {
  it('evaluates folder moves, import reviews, policy, exposures and original paths', () => {
    const result = analyze(
      query([
        { kind: 'moveFolder', from: 'core', to: 'internal' },
        { kind: 'forbid', from: 'web', to: 'internal' },
      ]),
    );
    expect(result.moved).toBe(2);
    expect(result.affected).toBe(4);
    expect(result.tests).toEqual(['web/a.test.ts']);
    expect(result.findings.map((f) => f.reason)).toEqual([
      'New boundary violation',
      'Check relative import after move',
    ]);
    expect(result.before.violations).toBe(0);
    expect(result.after.violations).toBe(1);
    expect(result.introduced).toBe(0);
    expect(result.after.cycles).toBe(1);
    expect(result.hubs[0]).toMatchObject({ path: files[1], destination: 'internal/b.ts', incoming: 2 });
  });
  it('uses unique dependencies while retaining every affected site', () => {
    const result = simulate(
      files.map((path) => ({ path })),
      [edge(files[0], files[1]), edge(files[0], files[1])],
      query([{ kind: 'delete', from: files[1], to: '' }]),
    );
    expect(result.before.links).toBe(1);
    expect(result.after.links).toBe(0);
    expect(result.totalFindings).toBe(2);
  });
  it('identifies new groups and changes to baseline cycles, excluding explicit type links on demand', () => {
    const add: PlanEdit = { kind: 'add', from: files[1], to: files[0] };
    const remove: PlanEdit = { kind: 'remove', from: files[1], to: files[2] };
    const result = analyze(query([add, remove]));
    expect(result.introduced).toBe(1);
    expect(result.removed).toBe(1);
    expect(result.cycles[0].paths).toEqual([files[1], files[0]]);
    expect(analyze(query([add], true)).before.cycles).toBe(0);
    expect(analyze(query()).after).toEqual(analyze(query()).before);
  });
  it('rejects ambiguous changes and invalid IPC, including path traversal', () => {
    const edit: PlanEdit = { kind: 'move', from: files[0], to: 'new.ts' };
    for (const to of ['../escape', 'C:/foo', 'path//a', '/root', 'a\\b', 'a\nname', ''])
      expect(() => validate(query([{ ...edit, to }]))).toThrow();
    expect(() => validate(query(Array(25).fill(edit)))).toThrow();
    expect(() => analyze(query([edit, edit]))).toThrow(/once/);
    for (const to of [files[4], files[4] + '/child.ts', 'core'])
      expect(() => analyze(query([{ ...edit, to }]))).toThrow();
    expect(() => analyze(query([{ kind: 'remove', from: files[0], to: files[2] }]))).toThrow(/dependency/);
    expect(() => analyze(query([{ ...edit, from: 'missing' }]))).toThrow(/outside/);
  });
  it('handles long dependency chains without recursion and marks truncated inventories', () => {
    const paths = Array.from({ length: 100001 }, (_, i) => ({ path: i + '.ts' }));
    const deps = paths.slice(0, 15000).map((item, i) => edge(item.path, paths[i + 1].path));
    const r = simulate(paths, deps, query([{ kind: 'add', from: '15000.ts', to: '0.ts' }]));
    expect(r.partial).toBe(true);
    expect(r.cycles[0].count).toBe(15001);
    expect(r.cycles[0].paths.length).toBe(24);
  }, 15000);
  it('produces the same analysis from the SQLite and browser indexes', async () => {
    const root = mkdtempSync(join(tmpdir(), 'sim-'));
    const files = new Map([
      ['a.ts', new Blob(["import {b} from './b'; export const a=b"])],
      ['b.ts', new Blob(['export const b=1'])],
    ]);
    const db = new WorkspaceIndex(root, ':memory:');
    try {
      for (const [path, blob] of files) writeFileSync(join(root, path), await blob.text());
      db.refresh();
      const web = await MemoryIndex.build({ files, name: 'sim', skipped: 0 });
      const q = query([{ kind: 'add', from: 'b.ts', to: 'a.ts' }]);
      const actual = simulate(db.sources(''), db.resolvedImports(), q);
      expect(actual.introduced).toBe(1);
      expect(web.execute(q)).toEqual(actual);
      expect(db.readSource('b.ts')).toBe('export const b=1');
    } finally {
      db.close();
      rmSync(root, { recursive: true, force: true });
    }
  });
});
