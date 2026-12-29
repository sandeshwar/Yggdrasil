import { execFileSync } from 'node:child_process';
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  existsSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  realpathSync,
} from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { expect, it, describe, beforeEach, afterEach, vi } from 'vitest';
import { WorkspaceIndex } from '../main/core/index';
import { working, workingAgentLimit } from '../main/analysis/working';
import * as gitReader from '../main/analysis/gitReader';
import { review } from '../main/analysis/review';
import { contractChanges } from '../main/analysis/contracts';
import { validate } from '../main/validation';
import type { WorkingResult, WorkingScope } from '../shared/working';

let root: string;
let index: WorkspaceIndex;
function git(...args: string[]) {
  return execFileSync(
    'git',
    [
      '-C',
      root,
      '-c',
      'user.name=Test',
      '-c',
      'user.email=test@example.com',
      '-c',
      'core.autocrlf=false',
      '-c',
      'commit.gpgsign=false',
      '-c',
      'core.hooksPath=.none',
      ...args,
    ],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
  ).trim();
}
function save(file: string, source: string | Buffer) {
  const target = join(root, file);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, source);
}
function commit() {
  git('add', '--all');
  git('commit', '--quiet', '-m', 'fixture');
}
const summary = (scope: WorkingScope, dir = '') => working(root, index, { type: 'working', scope, dir });
const patch = (report: WorkingResult, path: string) =>
  working(root, index, {
    type: 'working',
    scope: report.scope,
    dir: report.dir,
    path,
    snapshot: report.snapshot,
  }).patch!;

describe('working changes', { timeout: 20000 }, () => {
  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'review-working-')));
    index = new WorkspaceIndex(root, ':memory:');
    git('init', '-q', '-b', 'main');
  });
  afterEach(() => {
    index.close();
    rmSync(root, { recursive: true, force: true });
  });

  it('shows both sides when a file replaces a directory or a directory replaces a file', () => {
    save('lib', 'original library');
    save('api/main.ts', 'original api');
    commit();
    unlinkSync(join(root, 'lib'));
    rmSync(join(root, 'api'), { recursive: true });
    save('lib/index.ts', 'new library');
    save('api', 'new api');
    index.refresh();
    const report = summary('unstaged');
    expect(report.skipped).toBe(0);
    expect(report.files.map((f) => [f.path, f.status])).toEqual(
      expect.arrayContaining([
        ['lib', 'D'],
        ['lib/index.ts', 'A'],
        ['api/main.ts', 'D'],
        ['api', 'A'],
      ]),
    );
    for (const [path, text] of [
      ['lib', 'original library'],
      ['api/main.ts', 'original api'],
    ])
      expect(patch(report, path).rows).toContainEqual(expect.objectContaining({ type: 'remove', text }));
    expect(patch(report, 'api').rows).toContainEqual(
      expect.objectContaining({ type: 'add', text: 'new api' }),
    );
  });
  it('keeps a partially staged file distinct from its working copy and detects compatibility evidence', () => {
    save('src/price.ts', "export function price(id:string) { return id; }\napp.get('/old',price);\n");
    save('src/price.test.ts', "import './price';\n");
    commit();
    save(
      'src/price.ts',
      "export function price(id:string,tax:number) { return tax; }\napp.post('/orders',price);\n",
    );
    git('add', 'src/price.ts');
    save('src/price.ts', "export function total() { return 41; }\napp.post('/orders',total);\n");
    index.refresh();
    const staged = summary('staged');
    expect(staged.files).toMatchObject([
      { path: 'src/price.ts', directImporters: 1, additions: 2, deletions: 2 },
    ]);
    const selected = patch(staged, 'src/price.ts');
    expect(selected.matchesWorkspace).toBe(false);
    expect(selected.tests).toEqual(['src/price.test.ts']);
    expect(selected.contracts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: 'Export',
          name: 'price',
          change: 'changed',
          detail: 'Required parameters 1 → 2',
        }),
        expect.objectContaining({ kind: 'Route', name: 'GET /old', change: 'removed', line: 2 }),
        expect.objectContaining({ kind: 'Route', name: 'POST /orders', change: 'added' }),
      ]),
    );
    expect(JSON.stringify(selected.rows)).not.toContain('41');
    const unstaged = summary('unstaged');
    expect(unstaged.files).toHaveLength(1);
    const copy = patch(unstaged, 'src/price.ts');
    expect(copy.matchesWorkspace).toBe(true);
    expect(copy.contracts).toContainEqual({ kind: 'Export', name: 'price', change: 'removed', line: 1 });
    expect(copy.contracts).toContainEqual({ kind: 'Export', name: 'total', change: 'added', line: 1 });
    expect(JSON.stringify(copy.rows)).not.toContain('/old');
    expect(JSON.stringify(unstaged)).not.toContain('41;');
  });

  it('scopes nested workspaces and folders, untracked paths, deletions, binary and excluded files', () => {
    save('top.ts', 'export const global = 0;');
    save('app/pkg/keep.ts', 'line one\n');
    save('app/pkg/gone.ts', 'gone\n');
    save('app/pkg/sensitive.pem', 'private');
    save('app/pkg/bytes.dat', Buffer.from([1, 0, 3]));
    save('app/.gitignore', 'ignored.ts\n');
    commit();
    save('app/pkg/keep.ts', 'line one\r\n');
    save('app/ignored.ts', 'skip');
    save('app/pkg/local file.ts', 'export const extra = 1;');
    save('app/pkg/sensitive.pem', 'new private');
    save('app/pkg/bytes.dat', Buffer.from([1, 0, 4]));
    save('app/other.ts', 'different folder');
    save('top.ts', 'export const global = 1;');
    unlinkSync(join(root, 'app/pkg/gone.ts'));
    index.close();
    root = join(root, 'app');
    index = new WorkspaceIndex(root, ':memory:');
    index.refresh();
    try {
      const result = summary('unstaged', 'pkg');
      expect(result.files.map((file) => file.path).sort()).toEqual(['pkg/gone.ts', 'pkg/local file.ts']);
      expect(result.skipped).toBeGreaterThanOrEqual(2);
      expect(result.files.find((file) => file.status === 'A')).toMatchObject({
        untracked: true,
        indexed: true,
      });
      expect(patch(result, 'pkg/gone.ts')).toMatchObject({ deletions: 1, matchesWorkspace: false });
      expect(patch(result, 'pkg/local file.ts')).toMatchObject({ additions: 1, matchesWorkspace: true });
      git('add', 'pkg');
      const staged = summary('staged', 'pkg');
      expect(staged.files.find((file) => file.path.endsWith('.dat'))?.binary).toBe(true);
      expect(staged.files.some((file) => file.path.endsWith('.pem'))).toBe(false);
      expect(patch(staged, 'pkg/local file.ts').additions).toBe(1);
      expect(() => patch(staged, 'pkg/bytes.dat')).toThrow(/Binary/);
    } finally {
      root = dirname(root);
    }
  });

  it('rechecks intent transitions on an unborn branch even if the saved text is unchanged', () => {
    save('empty.ts', '');
    index.refresh();
    const initial = summary('unstaged');
    expect(initial.files).toMatchObject([{ status: 'A', untracked: true }]);
    git('add', '-N', 'empty.ts');
    expect(() => patch(initial, 'empty.ts')).toThrow(/Reload/);
    expect(summary('staged').files).toEqual([]);
    const intent = summary('unstaged');
    expect(intent.files).toMatchObject([{ status: 'A', path: 'empty.ts' }]);
    expect(intent.snapshot).not.toBe(initial.snapshot);
    expect(intent.files[0].untracked).toBeUndefined();
    git('add', 'empty.ts');
    expect(() => patch(intent, 'empty.ts')).toThrow(/Reload/);
    expect(summary('unstaged').files).toEqual([]);
    expect(summary('staged').files).toMatchObject([{ path: 'empty.ts', status: 'A' }]);
  });

  it('reports an intent-to-add file removed from disk as an unstaged deletion', () => {
    save('src/new.ts', 'temporary');
    git('add', '-N', 'src/new.ts');
    unlinkSync(join(root, 'src/new.ts'));
    index.refresh();
    expect(git('diff', '--name-status')).toBe('D\tsrc/new.ts');
    expect(summary('staged').files).toEqual([]);
    const result = summary('unstaged');
    expect(result).toMatchObject({ skipped: 0, files: [{ path: 'src/new.ts', status: 'D' }] });
    expect(patch(result, 'src/new.ts')).toMatchObject({ rows: [], matchesWorkspace: false });
  });

  it('distinguishes intent-to-add entries from tracked empty files without running clean filters', () => {
    save('src/empty.ts', '');
    save('src/tracked.ts', '');
    commit();
    save('src/tracked.ts', 'changed\n');
    save('src/new.ts', 'new\n');
    save('src/blank.ts', '');
    git('add', '-N', 'src/new.ts', 'src/blank.ts');
    save('.gitattributes', '*.ts filter=mark\n');
    git('config', 'filter.mark.clean', 'echo invoked > ran.txt && cat');
    index.refresh();
    expect(summary('staged', 'src').files).toEqual([]);
    const result = summary('unstaged', 'src');
    expect(result.files.map((f) => [f.path, f.status, !!f.untracked])).toEqual([
      ['src/blank.ts', 'A', false],
      ['src/new.ts', 'A', false],
      ['src/tracked.ts', 'M', false],
    ]);
    expect(patch(result, 'src/blank.ts')).toMatchObject({ matchesWorkspace: true, rows: [] });
    expect(patch(result, 'src/new.ts')).toMatchObject({ additions: 1, deletions: 0 });
    expect(patch(result, 'src/tracked.ts')).toMatchObject({ additions: 1, deletions: 0 });
    expect(existsSync(join(root, 'ran.txt'))).toBe(false);
  });

  it('detects type-only changes on clauses and individual named exports in both review modes', () => {
    const file = 'public.ts';
    save('lib.ts', 'export class Price {}');
    const before = [
      "export { Price as a } from './lib';",
      "export type { Price as b } from './lib';",
      "export { Price as c, type Price as d, Price as same } from './lib';",
    ];
    const after = [
      "export type { Price as a } from './lib';",
      "export { Price as b } from './lib';",
      "export { type Price as c, Price as d, Price as same } from './lib';",
    ];
    save(file, before.join('\n'));
    commit();
    save(file, after.join('\n'));
    index.refresh();
    const expected = ['a', 'b', 'c', 'd'].map((name, i) => ({
      kind: 'Export',
      name,
      line: Math.min(i + 1, 3),
      change: 'changed',
      detail: i % 2 ? 'Export is no longer type-only' : 'Export is now type-only',
    }));
    expect(patch(summary('unstaged'), file).contracts).toEqual(expected);
    commit();
    expect(review(root, index, { type: 'review', path: file }).patch?.contracts).toEqual(expected);
  });

  it('recognizes exported bindings through nested destructuring and reports genuine removals', () => {
    const path = 'orders.ts';
    save(path, 'export const total=10, value=1, first=0, rest=[], gone=1;');
    commit();
    save(
      path,
      [
        'const stats = {total:10, nested:{count:1}, list:[0,1]};',
        'export const {total, nested: {count: value}, list: [first, , ...rest]} = stats;',
        'export const [added] = stats.list;',
      ].join('\n'),
    );
    commit();
    index.refresh();
    const patch = review(root, index, { type: 'review', path }).patch!;
    expect(patch.contractsLimited).toBe(false);
    expect(patch.contracts).toEqual([
      { kind: 'Export', name: 'gone', change: 'removed', line: 1 },
      { kind: 'Export', name: 'added', change: 'added', line: 3 },
    ]);
  });

  it('uses the staged blobs for both the summary and the pinned patch when diff attributes change', () => {
    const path = 'app.ts';
    save(path, 'export const value = 1;\n');
    commit();
    save(path, 'export const value = 2;\n');
    save('data.dat', 'a\0b');
    git('add', '--all');
    index.refresh();
    const first = summary('staged');
    const original = patch(first, path);
    expect(original.rows).toContainEqual(
      expect.objectContaining({ type: 'add', text: 'export const value = 2;' }),
    );
    for (const attributes of ['app.ts -diff\ndata.dat diff\n', '']) {
      save('.git/info/attributes', attributes);
      expect(patch(first, path)).toEqual(original);
      const reloaded = summary('staged');
      expect(reloaded).toEqual(first);
      expect(reloaded.files).toMatchObject([
        { path, binary: false, additions: 1, deletions: 1 },
        { path: 'data.dat', binary: true, additions: 0 },
      ]);
    }
  });

  it('supports an unborn branch and rejects stale, absent and mismatched selections', () => {
    save('file.ts', 'original');
    git('add', 'file.ts');
    index.refresh();
    const first = summary('staged');
    expect(patch(first, 'file.ts').additions).toBe(1);
    expect(() => patch(first, 'unlisted.ts')).toThrow(/Reload/);
    expect(() => patch({ ...first, snapshot: 'f'.repeat(64) }, 'file.ts')).toThrow(/Reload/);
    save('file.ts', 'changed in Git');
    git('add', 'file.ts');
    expect(() => patch(first, 'file.ts')).toThrow(/Reload/);
    save('file.ts', 'edited');
    index.refresh();
    const current = summary('unstaged');
    save('file.ts', 'unlisted later edit');
    expect(() => patch(current, 'file.ts')).toThrow(/Reload/);
    index.refresh();
    expect(() => patch(current, 'file.ts')).toThrow(/Reload/);
  });

  it('invalidates an unstaged comparison on a failed source stamp before the index refreshes', () => {
    save('file.ts', 'original');
    save('second.ts', 'original');
    commit();
    save('file.ts', 'first edit');
    save('second.ts', 'second edit');
    const { updated } = index.refresh();
    const report = summary('unstaged');
    expect(report.files).toMatchObject([{ status: 'M' }, { status: 'M' }]);
    expect(index.refresh().updated).toBe(updated);
    expect(summary('unstaged').snapshot).toBe(report.snapshot);
    save('file.ts', 'changed while the watcher is pending');
    expect(index.summary().updated).toBe(updated);
    expect(() => patch(report, 'second.ts')).toThrow(/Reload/);
    const changed = summary('unstaged');
    expect(changed).toMatchObject({ skipped: 1, files: [{ path: 'second.ts' }] });
    expect(changed.snapshot).not.toBe(report.snapshot);
  });

  it('skips unresolved empty candidates instead of treating an incomplete name list as intent-to-add', () => {
    save('blank.ts', '');
    save('real.ts', 'before');
    commit();
    save('blank.ts', 'now nonempty');
    save('real.ts', 'after');
    save('new.ts', 'intent');
    git('add', '-N', 'new.ts');
    index.refresh();
    const before = summary('unstaged');
    expect(before.files.map((file) => file.status)).toEqual(['M', 'A', 'M']);
    const original = gitReader.reader;
    const spy = vi.spyOn(gitReader, 'reader').mockImplementation((root) => {
      const read = original(root);
      return Object.assign((args: string[], failure: string) => {
        if (args.includes('--name-only'))
          throw new gitReader.GitLimitError('output', Buffer.from('blank.ts\0'));
        return read(args, failure);
      }, read);
    });
    try {
      const result = summary('unstaged');
      expect(result).toMatchObject({
        skipped: 2,
        truncated: true,
        files: [{ path: 'real.ts', status: 'M' }],
      });
      expect(result.snapshot).not.toBe(before.snapshot);
      expect(() => patch(result, 'blank.ts')).toThrow(/Reload/);
    } finally {
      spy.mockRestore();
    }
  });

  it('reviews a literal change beyond the source budget under the same pin and rejects stale focus reads', () => {
    const path = 'pkg/zz[1].ts';
    save(path, 'old\n');
    const names = Array.from({ length: 65 }, (_, i) => 'pkg/prefix' + i + '.txt');
    for (const file of names) save(file, 'small');
    commit();
    save(path, 'new\n');
    index.refresh();
    // Simulate a full-size indexed source for each prefix path, leaving
    // the literal target on the real stamp-checked WorkspaceIndex reader.
    const body = 'x'.repeat(1024 * 1024);
    const id = execFileSync('git', ['-C', root, 'hash-object', '-w', '--stdin'], {
      input: body,
      encoding: 'utf8',
    }).trim();
    execFileSync('git', ['-C', root, 'update-index', '--index-info'], {
      input: names.map((file) => '100644 ' + id + '\t' + file + '\n').join(''),
    });
    const read = index.readSource.bind(index);
    const reads = vi
      .spyOn(index, 'readSource')
      .mockImplementation((name) => (name === path ? read(name) : body));
    const q = { type: 'working', scope: 'unstaged', dir: 'pkg' } as const;
    const options = { limit: workingAgentLimit, offset: 0 };
    const report = working(root, index, q, options);
    expect(report).toMatchObject({ files: [], skipped: 0, truncated: true });
    expect(reads).toHaveBeenCalledTimes(64);
    const focused = () => working(root, index, q, { ...options, focus: path });
    const target = focused();
    expect(target).toMatchObject({
      snapshot: report.snapshot,
      truncated: true,
      skipped: 0,
      files: [{ path, status: 'M', additions: 1, deletions: 1, indexed: true }],
    });
    expect(patch(target, path)).toMatchObject({ additions: 1, deletions: 1, matchesWorkspace: true });
    for (const focus of ['other/file.ts', 'pkg/../file.ts', 'pkg/.env', 'pkg/vendor/hidden.ts'])
      expect(() => working(root, index, q, { focus })).toThrow(/Invalid/);
    save(path, 'newer external edit\n');
    expect(() => patch(target, path)).toThrow(/Reload/);
    expect(() => working(root, index, q, { ...options, focus: path, recheck: true })).toThrow(/Reload/);
    const stale = focused();
    expect(stale).toMatchObject({ truncated: true, skipped: 1, files: [] });
    expect(stale.snapshot).toBe(target.snapshot);
  });

  it('never asks for git worktree diffs, external clean filters, filesystem monitors or text conversion', () => {
    save('app.ts', 'const before = 1;\n');
    commit();
    save('app.ts', 'const now = 2;\n');
    git('add', 'app.ts');
    save('app.ts', 'const last = 3;\n');
    save('.gitattributes', '*.ts filter=mark diff=mark\n');
    const marker = join(root, 'ran.txt');
    for (const key of [
      'filter.mark.clean',
      'diff.mark.textconv',
      'diff.mark.command',
      'core.fsmonitor',
      'diff.external',
    ]) {
      git('config', key, 'echo invoked > ran.txt && cat');
    }
    index.refresh();
    for (const mode of ['staged', 'unstaged'] as const) {
      const report = summary(mode);
      expect(patch(report, 'app.ts').additions).toBe(1);
    }
    expect(existsSync(marker)).toBe(false);
  });

  it('handles a conflict without pairing its multiple Git index entries', () => {
    save('conflict.ts', 'first');
    commit();
    git('switch', '-c', 'other');
    save('conflict.ts', 'branch');
    commit();
    git('switch', 'main');
    save('conflict.ts', 'main');
    commit();
    expect(() => git('merge', 'other')).toThrow();
    index.refresh();
    for (const mode of ['staged', 'unstaged'] as const) {
      expect(summary(mode)).toMatchObject({ conflicts: 1, files: [] });
    }
  });

  it.skipIf(process.platform === 'win32')('skips symbolic links and paths marked skip-worktree', () => {
    save('first.ts', 'first');
    save('hidden.ts', 'old');
    commit();
    git('update-index', '--skip-worktree', 'hidden.ts');
    unlinkSync(join(root, 'first.ts'));
    symlinkSync('hidden.ts', join(root, 'first.ts'));
    save('hidden.ts', 'changed');
    index.refresh();
    expect(summary('unstaged')).toMatchObject({ files: [], skipped: 2 });
  });

  it('uses the same contract evidence on committed changes without attributing body-only edits to the API', () => {
    save('src/db.sql', 'CREATE TABLE records(id INTEGER, old TEXT);');
    save('src/fn.ts', 'export const undisturbed = (x:number) => 1;');
    commit();
    save('src/db.sql', 'CREATE TABLE records(id INTEGER, next TEXT);');
    save('src/fn.ts', 'export const undisturbed = (x:number) => 42;');
    commit();
    index.refresh();
    const sql = review(root, index, { type: 'review', path: 'src/db.sql' }).patch!;
    expect(sql.contracts).toContainEqual(
      expect.objectContaining({ kind: 'Column', name: 'records.old', change: 'removed' }),
    );
    expect(sql.contracts).toContainEqual(
      expect.objectContaining({ kind: 'Column', name: 'records.next', change: 'added' }),
    );
    expect(review(root, index, { type: 'review', path: 'src/fn.ts' }).patch!.contracts).toEqual([]);
  });
});

it('rejects unsafe review paths, scopes and invalid selectors before IPC', () => {
  const input = { type: 'working', scope: 'unstaged', dir: 'pkg' };
  expect(() => validate(input)).not.toThrow();
  for (const bad of [
    { dir: '..' },
    { dir: 'C:\\tmp' },
    { scope: 'HEAD' },
    { scope: [] },
    { dir: undefined },
    { path: 'pkg/a.ts' },
    { snapshot: '0'.repeat(64) },
    { path: 'pkg/a.ts', snapshot: 'nope' },
    { path: 'other/a.ts', snapshot: '0'.repeat(64) },
    { path: 'pkg/../a.ts', snapshot: '0'.repeat(64) },
  ])
    expect(() => validate({ ...input, ...bad })).toThrow();
});

it('limits contract analysis and reports partial data rather than fabricated removals', () => {
  const file = {
    path: 'index.ts',
    status: 'M' as const,
    binary: false,
    indexed: true,
    additions: 0,
    deletions: 0,
    modeChanged: false,
  };
  expect(contractChanges(file, 'export const foo=1;', ' '.repeat(524289))).toEqual({
    contracts: [],
    contractsLimited: true,
  });
  const declarations = Array.from({ length: 100 }, (_, i) => 'export const fn' + i + ' = 1;').join('\n');
  const changes = contractChanges(file, declarations, '');
  expect(changes.contractsLimited).toBe(true);
  expect(changes.contracts).toHaveLength(60);
});

it('tracks explicitly type-only local bindings through export lists and aliases', () => {
  const file = {
    path: 'api.ts',
    status: 'M' as const,
    additions: 1,
    deletions: 1,
    binary: false,
    indexed: true,
    modeChanged: false,
  };
  const before = "import { Price as P } from './lib'; export { P as publicPrice };";
  const after = "import { type Price as P } from './lib'; export { P as publicPrice };";
  expect(contractChanges(file, before, after).contracts).toMatchObject([
    { name: 'publicPrice', change: 'changed', detail: 'Export is now type-only' },
  ]);
  expect(
    contractChanges(file, 'export interface Price {}', 'interface Price {} export { Price };').contracts,
  ).toEqual([]);
  expect(
    contractChanges(file, 'interface Price {} const Price = 1; export { Price };', 'export const Price = 1;')
      .contracts,
  ).toEqual([]);
  expect(
    contractChanges(
      file,
      "type Price = number; export { Price } from './lib';",
      "export { Price } from './lib';",
    ).contracts,
  ).toEqual([]);
});
