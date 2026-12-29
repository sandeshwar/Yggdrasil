// @vitest-environment node
import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { changes } from '../main/agents/changes';
import { agentRead } from '../main/agents/read';
import { working, workingAgentLimit } from '../main/analysis/working';
import { WorkspaceIndex } from '../main/core/index';
import type { WorkingScope } from '../shared/working';

let root: string;
let index: WorkspaceIndex;
function git(args: string[], input?: string) {
  return execFileSync('git', ['-C', root, '-c', 'core.hooksPath=.none', ...args], {
    encoding: 'utf8',
    input,
  }).trim();
}
const blob = (body: string) => git(['hash-object', '-w', '--stdin'], body);
const row = (id: string, name: string, stage = 0) => '100644 ' + id + ' ' + stage + '\t' + name + '\n';
const insert = (input: string) => git(['update-index', '--index-info'], input);
const query = (scope: WorkingScope) => ({ type: 'working', scope, dir: '' }) as const;
const page = { limit: workingAgentLimit, offset: 0 };
const access = { git: true, source: false };
const unstaged = { type: 'changes', scope: 'unstaged' } as const;

// Cross the scan deadline once, after a real stamp-checked read. Subsequent
// scans start at the advanced time and can run without interruption.
function interruptAfter(path: string) {
  const now = vi.spyOn(performance, 'now').mockReturnValue(0);
  const read = index.readSource.bind(index);
  return vi.spyOn(index, 'readSource').mockImplementation((name) => {
    const text = read(name);
    if (name === path) now.mockReturnValue(3550);
    return text;
  });
}

// Use only a few real files. Repeated directory components keep each Git
// path valid while even a name-only inventory crosses the 16 MiB boundary.
const prefix = 'vendor/' + ('x'.repeat(194) + '/').repeat(20);
const pad = (n: number) => String(n).padStart(5, '0') + '.ts';

describe('working inventories', { timeout: 60000 }, () => {
  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'ygg-working-list-')));
    git(['init', '-q', '-b', 'main']);
    index = new WorkspaceIndex(root, ':memory:');
  });
  afterEach(() => {
    vi.restoreAllMocks();
    index.close();
    rmSync(root, { force: true, recursive: true });
  });

  it('rechecks the exact interrupted prefix, including clean paths, and still pins the entire index', () => {
    const id = blob('original\n');
    insert(row(id, 'a.ts') + row(id, 'clean.ts') + row(id, 'z.ts') + row(id, 'zz.pem'));
    writeFileSync(join(root, 'a.ts'), 'edited\n');
    writeFileSync(join(root, 'clean.ts'), 'original\n');
    writeFileSync(join(root, 'z.ts'), 'later edit\n');
    index.refresh();
    const q = query('unstaged');
    const reads = interruptAfter('clean.ts');
    const first = working(root, index, q);
    expect(first).toMatchObject({ truncated: true, skipped: 1, files: [{ path: 'a.ts' }] });
    const open = () => working(root, index, { ...q, snapshot: first.snapshot, path: 'a.ts' });
    reads.mockClear();
    expect(working(root, index, q, { recheck: true }).snapshot).toBe(first.snapshot);
    expect(reads.mock.calls).toEqual([['a.ts'], ['clean.ts']]);
    expect(open().patch).toMatchObject({ additions: 1, deletions: 1 });
    insert(row(blob('restaged\n'), 'zz.pem'));
    expect(open).toThrow(/Reload/);
    insert(row(id, 'zz.pem'));
    expect(open().patch?.path).toBe('a.ts');
    writeFileSync(join(root, 'clean.ts'), 'external edit before refresh\n');
    expect(open).toThrow(/Reload/);
  });

  it('returns an interrupted agent list and replays its pin across faster scans, pages and file reads', () => {
    for (const name of ['a.ts', 'b.ts', 'c.ts']) writeFileSync(join(root, name), 'export const x = 1;\n');
    index.refresh();
    interruptAfter('b.ts');
    const first = agentRead(root, index, access, unstaged);
    expect(first).toMatchObject({ partial: true, truncated: true, data: { total: 2 } });
    expect(first.reasons).toContain('git_limit');
    const pin = { ...unstaged, expectedComparison: String(first.data.comparison) };
    const full = agentRead(root, index, access, unstaged);
    expect(full.data.total).toBe(3);
    expect(full.data.comparison).not.toBe(pin.expectedComparison);
    expect(agentRead(root, index, access, { ...pin, offset: 1 }).data).toMatchObject({
      comparison: pin.expectedComparison,
      total: 2,
      items: [{ path: 'b.ts' }],
    });
    // A separately requested file outside the prefix must still be verified
    // before returning evidence. Its failed stamp leaves the page pin intact.
    expect(() =>
      changes(root, index, { ...pin, path: 'c.ts' }, () => {
        writeFileSync(join(root, 'c.ts'), 'changed during the focused read\n');
      }),
    ).toThrow('STALE_SNAPSHOT');
    const open = () => agentRead(root, index, access, { ...pin, path: 'a.ts' });
    expect(open().data.items).toMatchObject([{ path: 'a.ts', additions: 1, matchesWorkspace: true }]);
    writeFileSync(join(root, 'a.ts'), 'edited after listing\n');
    expect(open).toThrow('STALE_SNAPSHOT');
  });

  it.each(['desktop', 'agent'])('recognizes a deferred binary blob on first %s patch open', (client) => {
    const path = 'late.dat';
    insert(row(blob('a\0b'), path));
    writeFileSync(join(root, path), 'replacement\n');
    index.refresh();
    interruptAfter(path);
    if (client === 'desktop') {
      const q = query('unstaged');
      const first = working(root, index, q);
      expect(first.files).toMatchObject([{ path, binary: false, countPending: true }]);
      const result = working(root, index, { ...q, snapshot: first.snapshot, path });
      expect(result.snapshot).toBe(first.snapshot);
      expect(result.files).toMatchObject([{ path, binary: true, countPending: false }]);
      expect(result.patch).toBeUndefined();
    } else {
      const result = agentRead(root, index, access, { ...unstaged, path });
      expect(result.data.items).toMatchObject([{ path, binary: true, countPending: false }]);
      expect(result.reasons).not.toContain('patch_unavailable');
    }
  });

  it('reports a verification deadline separately from a changed checkout', () => {
    for (const name of ['a.ts', 'b.ts']) writeFileSync(join(root, name), 'saved\n');
    index.refresh();
    const first = agentRead(root, index, access, unstaged);
    interruptAfter('a.ts');
    expect(() =>
      agentRead(root, index, access, { ...unstaged, expectedComparison: String(first.data.comparison) }),
    ).toThrow('BUSY');
  });

  it('identifies deleted and replaced binary blobs without classifying missing objects as binary', () => {
    const binary = blob('a\0b');
    insert(row(binary, 'gone.dat') + row('a'.repeat(binary.length), 'missing.dat') + row(binary, 'text.dat'));
    writeFileSync(join(root, 'text.dat'), 'now text\n');
    index.refresh();
    const q = query('unstaged');
    const report = working(root, index, q);
    expect(report.files).toMatchObject([
      { path: 'gone.dat', status: 'D', binary: true, countPending: false },
      { path: 'missing.dat', status: 'D', binary: false, countPending: true },
      { path: 'text.dat', status: 'M', binary: true, countPending: false },
    ]);
    const paths = ['gone.dat', 'text.dat'];
    for (const path of paths)
      expect(() => working(root, index, { ...q, snapshot: report.snapshot, path })).toThrow(/Binary/);
    const list = agentRead(root, index, access, unstaged);
    expect(list.data.items).toMatchObject([
      { path: 'gone.dat', binary: true },
      { path: 'missing.dat', binary: false, countPending: true },
      { path: 'text.dat', binary: true },
    ]);
    const pin = { ...unstaged, expectedComparison: String(list.data.comparison) };
    for (const path of paths) {
      const detail = agentRead(root, index, access, { ...pin, path });
      expect(detail.reasons).not.toContain('patch_unavailable');
      expect(detail.data.items).toMatchObject([{ path, binary: true, additions: 0, deletions: 0 }]);
      expect(detail.data.items).not.toContainEqual(expect.objectContaining({ countPending: true }));
    }
    expect(agentRead(root, index, access, { ...pin, path: 'missing.dat' }).reasons).toContain(
      'patch_unavailable',
    );
  });

  it('invalidates both full-scope pins on an omitted tail-only restage and classifies empty files exactly', () => {
    const before = blob('before\n');
    const after = blob('restaged\n');
    const count = 4350;
    expect(count * prefix.length).toBeGreaterThan(16 * 1024 * 1024);
    const tail = 'zz-private.pem';
    insert(
      row(before, 'a.ts') +
        row(blob(''), 'empty.ts') +
        Array.from({ length: count }, (_, i) => row(before, prefix + pad(i))).join('') +
        row(before, tail) +
        row(before, 'zz-visible.ts'),
    );
    for (const name of ['a.ts', 'empty.ts', 'intent[1].ts', 'zz-visible.ts'])
      writeFileSync(join(root, name), name === 'empty.ts' ? '' : 'saved\n');
    git(['add', '-N', '--', 'intent[1].ts']);
    index.refresh();
    for (const scope of ['staged', 'unstaged'] as const) {
      const q = query(scope);
      const first = working(root, index, q, page);
      expect(first).toMatchObject({ skipped: count + 1, conflicts: 0, truncated: false });
      expect(first.files.map((f) => [f.path, f.status])).toEqual(
        scope === 'staged'
          ? [
              ['a.ts', 'A'],
              ['empty.ts', 'A'],
              ['zz-visible.ts', 'A'],
            ]
          : [
              ['a.ts', 'M'],
              ['intent[1].ts', 'A'],
              ['zz-visible.ts', 'M'],
            ],
      );
      const recheck = () => working(root, index, q, { ...page, recheck: true }).snapshot;
      expect(recheck()).toBe(first.snapshot);
      insert(row(after, tail));
      expect(recheck()).not.toBe(first.snapshot);
      expect(() => working(root, index, { ...q, path: 'a.ts', snapshot: first.snapshot })).toThrow(/Reload/);
      insert(row(before, tail));
    }
  });

  it('counts every conflict once across streaming boundaries and pins changes in its final stage', () => {
    const id = blob('conflict\n');
    const count = 1450;
    expect(3 * count * prefix.length).toBeGreaterThan(16 * 1024 * 1024);
    insert(
      row(id, 'visible.ts') +
        Array.from({ length: count }, (_, i) =>
          [1, 2, 3].map((stage) => row(id, prefix + pad(i), stage)).join(''),
        ).join(''),
    );
    const q = query('staged');
    const report = working(root, index, q);
    expect(report).toMatchObject({
      files: [{ path: 'visible.ts', additions: 1 }],
      conflicts: count,
      truncated: false,
    });
    expect(working(root, index, query('unstaged')).conflicts).toBe(count);
    insert(row(blob('new stage\n'), prefix + pad(count - 1), 3));
    expect(working(root, index, q, { recheck: true }).snapshot).not.toBe(report.snapshot);
  });

  it('pages past 1,000 paths, enriches only requested rows and preserves the patch list on recheck', () => {
    const id = blob('line\n');
    const names = Array.from({ length: 1001 }, (_, i) => pad(i));
    insert(names.map((name) => row(id, name)).join(''));
    const q = query('staged');
    const limited = working(root, index, q);
    expect(limited.files).toHaveLength(1000);
    expect(limited.truncated).toBe(true);
    const contains = vi.spyOn(index, 'contains');
    const result = working(root, index, q, { ...page, offset: 1000 });
    expect(contains.mock.calls).toEqual([[names[1000]]]);
    expect(result.snapshot).toBe(limited.snapshot);
    expect(result.truncated).toBe(false);
    expect(result.files[1000]).toMatchObject({ path: names[1000], additions: 1 });
    contains.mockClear();
    const recheck = working(root, index, q, { ...page, offset: 1000, recheck: true });
    expect(recheck.snapshot).toBe(result.snapshot);
    expect(contains).not.toHaveBeenCalled();
    expect(
      working(root, index, { ...q, path: names[1000], snapshot: result.snapshot }).patch?.additions,
    ).toBe(1);
    contains.mockClear();
    const focused = working(root, index, q, { limit: 1, focus: names[1000] });
    expect(focused.files).toMatchObject([{ path: names[1000] }]);
    expect(focused.snapshot).toBe(result.snapshot);
    expect(contains.mock.calls).toEqual([[names[1000]]]);
    expect(working(root, index, q, { ...page, offset: workingAgentLimit }).snapshot).toBe(result.snapshot);
    for (const offset of [-1, 2.5, Number.MAX_SAFE_INTEGER + 1])
      expect(() => working(root, index, q, { offset })).toThrow(/Invalid/);
  });
});
