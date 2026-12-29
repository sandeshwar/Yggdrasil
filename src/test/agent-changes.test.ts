// @vitest-environment node
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { changes } from '../main/agents/changes';
import { agentRead } from '../main/agents/read';
import { parseTool } from '../main/agents/tools';
import { committedDiff, countPage } from '../main/analysis/review';
import { WorkspaceIndex } from '../main/core/index';

vi.mock('../main/analysis/review', async (load) => {
  const review = await load<typeof import('../main/analysis/review')>();
  return { ...review, committedDiff: vi.fn(review.committedDiff), countPage: vi.fn(review.countPage) };
});
const command = { type: 'changes', scope: 'committed' } as const;
let root: string;
let index: WorkspaceIndex;
function git(args: string[], input?: string) {
  return execFileSync(
    'git',
    [
      '-C',
      root,
      '-c',
      'user.name=Test',
      '-c',
      'user.email=test@example.invalid',
      '-c',
      'core.hooksPath=.no-hooks',
      '-c',
      'commit.gpgsign=false',
      ...args,
    ],
    { encoding: 'utf8', input },
  ).trim();
}
beforeEach(() => {
  vi.clearAllMocks();
  root = mkdtempSync(join(tmpdir(), 'ygg-change-page-'));
  index = new WorkspaceIndex(root, ':memory:');
  git(['init', '-q', '-b', 'main']);
  git(['commit', '--allow-empty', '-qm', 'base']);
});
afterEach(() => {
  index.close();
  rmSync(root, { recursive: true, force: true });
});

it('defaults ygg_changes to the first parent of the selected head and respects an explicit base', () => {
  const parent = git(['rev-parse', 'HEAD']);
  const id = git(['hash-object', '-w', '--stdin'], 'line\n');
  git(['update-index', '--index-info'], '100644 ' + id + '\tsrc/file.ts\n');
  git(['commit', '-qm', 'selected head']);
  const head = git(['rev-parse', 'HEAD']);
  git(['commit', '--allow-empty', '-qm', 'tip']);
  const access = { git: true, source: false };
  const call = (base?: string) => {
    const args = { scope: 'committed', head: 'HEAD~1', dir: 'src', ...(base && { base }) };
    const { command } = parseTool('ygg_changes', args, access);
    if (command.type !== 'changes') throw new Error('Unexpected tool');
    return agentRead(root, index, access, command).data;
  };
  const implicit = call();
  expect(implicit).toMatchObject({ base: parent, head, mergeBase: parent, total: 1 });
  expect(call('HEAD~2').comparison).toBe(implicit.comparison);
  expect(call('HEAD~1')).toMatchObject({ base: head, head, mergeBase: head, total: 0 });
});

it('lists an immutable pair once and computes line statistics only for requested page paths', () => {
  const id = git(['hash-object', '-w', '--stdin'], 'line\n');
  const paths = Array.from({ length: 1001 }, (_, i) => 'src/' + String(i).padStart(4, '0') + '.ts');
  git(['update-index', '--index-info'], paths.map((path) => '100644 ' + id + '\t' + path + '\n').join(''));
  git(['commit', '-qm', 'large change']);
  const first = changes(root, index, command, () => {});
  const pins = { ...command, expectedComparison: String(first.data.comparison) };
  const last = changes(root, index, { ...pins, offset: 1000 }, () => {});
  expect(last.data.items).toMatchObject([{ path: paths[1000], additions: 1 }]);
  expect(vi.mocked(committedDiff).mock.calls.map(([, , names]) => names)).toEqual([['.']]);
  expect(vi.mocked(countPage).mock.calls.map(([, page]) => page.map(({ file }) => file.path))).toEqual([
    paths.slice(0, 50),
    paths.slice(1000),
  ]);
  // Move HEAD after capturing the page, before returning its evidence.
  let moved = false;
  expect(() =>
    changes(root, index, pins, () => {
      if (moved) return;
      moved = true;
      git(['commit', '--allow-empty', '-qm', 'move tip']);
    }),
  ).toThrow('STALE_SNAPSHOT');
  expect(changes(root, index, command, () => {}).data.total).toBe(0);
});

it('continues a committed page in the same order after an order file change and a scoped read', () => {
  const id = git(['hash-object', '-w', '--stdin'], 'line\n');
  const paths = Array.from({ length: 51 }, (_, i) => 'src/f' + String(i + 1).padStart(2, '0') + '.ts');
  git(['update-index', '--index-info'], paths.map((path) => '100644 ' + id + '\t' + path + '\n').join(''));
  git(['commit', '-qm', 'two pages']);
  const access = { git: true, source: false };
  const page = (args = {}) => {
    const { command } = parseTool('ygg_changes', { scope: 'committed', ...args }, access);
    if (command.type !== 'changes') throw new Error('Unexpected tool');
    return agentRead(root, index, access, command).data;
  };
  const first = page();
  expect(first.nextOffset).toBe(50);
  const pins = {
    expectedSnapshot: 'snapshot',
    expectedComparison: first.comparison,
    offset: first.nextOffset,
  };
  writeFileSync(join(root, '.git/order'), 'src/f51.ts\n');
  git(['config', 'diff.orderFile', '.git/order']);
  expect(page(pins).items).toMatchObject([{ path: paths[50] }]);
  page({ dir: 'src' });
  const last = page(pins);
  expect(last.comparison).toBe(first.comparison);
  expect([first.items, last.items].flat()).toMatchObject(paths.map((path) => ({ path })));
  expect(last.nextOffset).toBeUndefined();
}, 15000);

it.each(['staged', 'committed'] as const)(
  'keeps %s counts and contracts pinned across diff attribute changes',
  (scope) => {
    const text = git(['hash-object', '-w', '--stdin'], 'export const value = 1;\n');
    const binary = git(['hash-object', '-w', '--stdin'], 'a\0b');
    git(['update-index', '--index-info'], '100644 ' + text + '\tapp.ts\n100644 ' + binary + '\tdata.dat\n');
    if (scope === 'committed') git(['commit', '-qm', 'exports']);
    const read = (expectedComparison?: string, path?: string) =>
      agentRead(root, index, { git: true, source: false }, { ...command, scope, expectedComparison, path })
        .data;
    const first = read();
    const pin = String(first.comparison);
    const detail = read(pin, 'app.ts');
    expect(first.items).toMatchObject([
      { path: 'app.ts', binary: false, additions: 1 },
      { path: 'data.dat', binary: true, additions: 0 },
    ]);
    expect(detail.items).toMatchObject([{ contracts: [{ kind: 'Export', change: 'added', name: 'value' }] }]);
    for (const attributes of ['app.ts -diff\ndata.dat diff\n', '']) {
      writeFileSync(join(root, '.git/info/attributes'), attributes);
      expect(read(pin)).toEqual(first);
      expect(read(pin, 'app.ts')).toEqual(detail);
      expect(read(pin, 'data.dat').items).toMatchObject([{ binary: true, additions: 0 }]);
    }
  },
  15000,
);

it('keeps literal paths and rename identity when assembling page statistics', () => {
  const id = git(['hash-object', '-w', '--stdin'], 'one\ntwo\n');
  const binary = git(['hash-object', '-w', '--stdin'], 'one\0two');
  git(['update-index', '--index-info'], '100644 ' + id + '\tbefore.ts\n');
  git(['commit', '-qm', 'original']);
  git(
    ['update-index', '--index-info'],
    '0 ' +
      '0'.repeat(id.length) +
      '\tbefore.ts\n100644 ' +
      id +
      '\tafter[1].ts\n100644 ' +
      binary +
      '\tdata.dat\n100644 ' +
      binary +
      '\t.env\n',
  );
  git(['commit', '-qm', 'rename']);
  const page = changes(root, index, command, () => {});
  expect(page.data.items).toMatchObject([
    { path: 'after[1].ts', oldPath: 'before.ts', status: 'R', additions: 0, deletions: 0 },
    { path: 'data.dat', binary: true },
  ]);
  expect(page.data.skipped).toBe(1);
  expect(() => changes(root, index, { ...command, path: '.env' }, () => {})).toThrow('OUT_OF_SCOPE');
});

it('allows time to verify a large Git inventory and still enforces a deadline before client expiry', () => {
  const access = { git: true, source: false };
  const staged = { type: 'changes', scope: 'staged' } as const;
  const now = vi.spyOn(performance, 'now');
  try {
    now.mockReturnValueOnce(0).mockReturnValue(3000);
    expect(agentRead(root, index, access, staged).data.total).toBe(0);
    now.mockReturnValueOnce(0).mockReturnValue(4900);
    expect(() => agentRead(root, index, access, staged)).toThrow('BUSY');
  } finally {
    now.mockRestore();
  }
});

it('rechecks the staged inventory even when a concurrent update only changes an excluded path', () => {
  const id = git(['hash-object', '-w', '--stdin'], 'line\n');
  const staged = { type: 'changes', scope: 'staged' } as const;
  let moved = false;
  expect(() =>
    changes(root, index, staged, () => {
      if (moved) return;
      moved = true;
      git(['update-index', '--index-info'], '100644 ' + id + '\t.env\n');
    }),
  ).toThrow('STALE_SNAPSHOT');
});
