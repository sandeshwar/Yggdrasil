import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { isReviewQuery } from '../shared/review.js';
import { WorkspaceIndex } from '../main/core/index.js';
import { timeline } from '../main/analysis/timeline.js';
import { isTimelineQuery } from '../shared/timeline.js';
import { review } from '../main/analysis/review.js';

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
      'commit.gpgsign=false',
      '-c',
      'core.autocrlf=false',
      '-c',
      'core.hooksPath=.no-hooks',
      ...args,
    ],
    { encoding: 'utf8' },
  ).trim();
}
function write(name: string, body: string | Buffer) {
  const file = path.join(root, name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, body);
}
function commit(message: string) {
  git('add', '--all');
  git('commit', '--quiet', '-m', message);
  return git('rev-parse', 'HEAD');
}
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'ygg-review-'));
  index = new WorkspaceIndex(root, ':memory:');
});
afterEach(() => {
  index.close();
  fs.rmSync(root, { recursive: true, force: true });
});
describe('review protocol', () => {
  it('accepts local branches and simple ancestor expressions only', () => {
    for (const base of ['origin/main', 'feature/modal', 'v1.2.3', 'HEAD~2', 'a3b2c91', '改进']) {
      expect(isReviewQuery({ type: 'review', base })).toBe(true);
    }
    for (const base of [
      '--output=out',
      'a:b',
      'main..topic',
      'HEAD@{2}',
      'a\nb',
      'HEAD|true',
      '../foo',
      '/tmp',
      '',
      1,
      null,
      {},
      'a'.repeat(257),
    ]) {
      expect(isReviewQuery({ type: 'review', base })).toBe(false);
      expect(isReviewQuery({ type: 'review', head: base })).toBe(false);
    }
    for (const file of ['../x', 'a/../x', './x', '/tmp/f', 'C:\\src', 'secret\0file', 123, null]) {
      expect(isReviewQuery({ type: 'review', path: file })).toBe(false);
    }
    expect(isReviewQuery(null)).toBe(false);
    expect(() => review(root, index, { type: 'review' })).toThrow(/Git worktree/);
  });
});

describe('committed PR review', () => {
  beforeEach(() => {
    git('init', '-q', '-b', 'main');
    write('pkg/service.ts', 'export function before() {}\n');
    write('pkg/original name.ts', 'export const original = true;\n');
    write('pkg/removed.ts', 'export const legacy = true;\n');
    write('pkg/service.test.ts', 'import "./service";\n');
    write('other.ts', 'export const outer = true;\n');
    commit('fork');
  });
  function feature() {
    const fork = git('rev-parse', 'HEAD');
    git('branch', 'feature');
    write('unrelated.ts', 'export const unrelated=true;');
    const base = commit('independent change on base');
    git('switch', '--quiet', 'feature');
    git('mv', 'pkg/original name.ts', 'pkg/new name.ts');
    fs.unlinkSync(path.join(root, 'pkg/removed.ts'));
    write('pkg/service.ts', 'import { added } from "./new";\nexport function after() { return added; }\n');
    write('pkg/new.ts', 'export const added = 42;\n');
    write('other.ts', 'export const outer = false;\n');
    const head = commit('feature work');
    return { fork, base, head };
  }
  it('compares the branch fork to the head, including renames, additions and deletions', () => {
    const { base, head, fork } = feature();
    index.refresh();
    const result = review(root, index, { type: 'review', base: 'main', head: 'feature' });
    expect(result).toMatchObject({ base, head, mergeBase: fork, truncated: false, skipped: 0 });
    expect(result.refs).toContain('main');
    expect(result.files).toHaveLength(5);
    expect(result.files).toContainEqual(
      expect.objectContaining({ path: 'pkg/new name.ts', oldPath: 'pkg/original name.ts', status: 'R' }),
    );
    expect(result.files).toContainEqual(
      expect.objectContaining({ path: 'pkg/removed.ts', status: 'D', deletions: 1, indexed: false }),
    );
    expect(result.files).toContainEqual(
      expect.objectContaining({ path: 'pkg/new.ts', status: 'A', additions: 1 }),
    );
    const select = (path: string) => review(root, index, { type: 'review', base, head, path }).patch!;
    expect(select('pkg/removed.ts')).toMatchObject({ additions: 0, deletions: 1, matchesWorkspace: false });
    expect(select('pkg/new name.ts').rows).toHaveLength(0);
    const patch = select('pkg/service.ts');
    expect(patch).toMatchObject({
      matchesWorkspace: true,
      tests: ['pkg/service.test.ts'],
      dependents: 1,
      additions: 2,
      deletions: 1,
    });
    expect(patch.rows).toContainEqual(expect.objectContaining({ type: 'add', after: 2 }));
    expect(patch.evidence).toContainEqual({
      kind: 'definition',
      name: 'function after',
      line: 2,
      change: 'added',
    });
    expect(patch.evidence).toContainEqual({
      kind: 'definition',
      name: 'function before',
      line: 1,
      change: 'removed',
    });
    expect(patch.evidence).toContainEqual({ kind: 'import', name: './new', line: 1, change: 'added' });
    expect(() => select('pkg/service.test.ts')).toThrow(/listed/);
    write('pkg/service.ts', 'uncommitted changes\n');
    expect(select('pkg/service.ts').matchesWorkspace).toBe(false);
    expect(JSON.stringify(select('pkg/service.ts'))).not.toContain('uncommitted');
    expect(git('rev-parse', 'HEAD')).toBe(head);
  });
  it('restricts git pathspecs and jumps to the opened subfolder', () => {
    feature();
    const sub = path.join(root, 'pkg');
    const scoped = new WorkspaceIndex(sub, ':memory:');
    try {
      scoped.refresh();
      const result = review(sub, scoped, { type: 'review', path: 'service.ts' });
      expect(result.files).toHaveLength(4);
      expect(result.patch?.tests).toEqual(['service.test.ts']);
      expect(result.files.some((item) => item.path === 'other.ts')).toBe(false);
      expect(() => review(sub, scoped, { type: 'review', path: 'other.ts' })).toThrow(/listed/);
    } finally {
      scoped.close();
    }
  });
  it('limits paths, treats binary data and large blobs as unavailable and rejects malformed refs', () => {
    write('.env.local', 'private\n');
    write('vendor/module.ts', 'vendor copy\n');
    write('binary.dat', Buffer.from([1, 2, 0, 255, 4]));
    write('large.ts', 'x'.repeat(1024 * 1024 + 200));
    write('new file.ts', 'export const Δ = 0;\n');
    commit('special files');
    index.refresh();
    const result = review(root, index, { type: 'review' });
    expect(result.skipped).toBe(2);
    expect(result.files).toHaveLength(3);
    const select = (path: string) =>
      review(root, index, { type: 'review', base: result.base, head: result.head, path });
    expect(() => select('.env.local')).toThrow(/listed/);
    expect(() => select('binary.dat')).toThrow(/Binary/);
    expect(() => select('large.ts')).toThrow(/1 MiB/);
    expect(select('new file.ts').patch?.matchesWorkspace).toBe(true);
    expect(() => review(root, index, { type: 'review', head: '--output=file' })).toThrow(/Invalid/);
    expect(() => review(root, index, { type: 'review', base: 'unknown-branch' })).toThrow(/base revision/);
    expect(() => review(root, index, { type: 'review', path: '../pkg/service.ts' })).toThrow(/Invalid/);
    expect(review(root, index, { type: 'review', base: 'HEAD' }).files).toHaveLength(0);
  });
  it('never invokes repository-configured text conversion, external diff or clean helpers', () => {
    feature();
    write('.gitattributes', '*.ts diff=unsafe filter=unsafe\n');
    git('config', 'diff.unsafe.textconv', 'echo ran > marker');
    git('config', 'diff.unsafe.command', 'echo ran > marker');
    git('config', 'filter.unsafe.clean', 'echo ran > marker');
    index.refresh();
    expect(review(root, index, { type: 'review', path: 'pkg/service.ts' }).patch?.matchesWorkspace).toBe(
      true,
    );
    expect(fs.existsSync(path.join(root, 'marker'))).toBe(false);
  });
});

describe('workspace timeline', () => {
  it('validates timeline bounds', () => {
    for (const limit of [0, -1, 101, 1.1, {}, '10'])
      expect(isTimelineQuery({ type: 'timeline', limit })).toBe(false);
    expect(isTimelineQuery({ type: 'timeline', head: '--all' })).toBe(false);
    expect(() => timeline(root, { type: 'timeline' })).toThrow(/worktree/);
  });
  it('measures first-parent changes, protects scope and omits root snapshots', () => {
    git('init', '-q', '-b', 'main');
    write('pkg/first.ts', 'export const first = 42;\n');
    write('outer.ts', 'export const home = 1;\n');
    const base = commit('initial');
    expect(timeline(root, { type: 'timeline' }).commits).toHaveLength(0);
    write('pkg/new.ts', 'export const item=true;\n');
    write('outer.ts', 'export const home = 0;\n');
    write('pkg/.env', 'fake secret\n');
    const parent = commit('add');
    git('mv', 'pkg/first.ts', 'pkg/last.ts');
    write('pkg/new.ts', 'export const item=false;\n');
    const head = commit('rename');
    const sub = path.join(root, 'pkg');
    const result = timeline(sub, { type: 'timeline' });
    expect(result).toMatchObject({ head, skipped: 1, shallow: false, truncated: false });
    expect(result.commits).toHaveLength(2);
    expect(result.commits[0]).toMatchObject({
      hash: head,
      parent,
      author: 'Test',
      subject: 'rename',
      additions: 1,
      deletions: 1,
    });
    expect(result.commits[0].files.map((f) => f.path)).toEqual(['last.ts', 'new.ts']);
    expect(result.commits[1]).toMatchObject({ hash: parent, parent: base, additions: 1, deletions: 0 });
    expect(result.commits[1].files.map((f) => f.path)).toEqual(['new.ts']);
    const limited = timeline(root, { type: 'timeline', limit: 1 });
    expect(limited.truncated).toBe(true);
    expect(limited.commits).toHaveLength(1);
    expect(timeline(root, { type: 'timeline', head: parent }).commits[0].hash).toBe(parent);
    git('switch', '-q', '-c', 'feature');
    write('pkg/feature.ts', 'export const x=0;\n');
    commit('nested');
    git('switch', '-q', 'main');
    git('merge', '--no-ff', 'feature', '-m', 'merge');
    const merged = timeline(root, { type: 'timeline' });
    expect(merged.commits.map((c) => c.subject)).toEqual(['merge', 'rename', 'add']);
    expect(merged.commits[0]).toMatchObject({ parent: head, additions: 1 });
  });
  it('never attributes a shallow snapshot to a contributor', () => {
    git('init', '-q', '-b', 'main');
    write('file.ts', 'const x=1;\n');
    commit('first');
    write('file.ts', 'const x=2;\n');
    const head = commit('second');
    fs.writeFileSync(path.join(root, '.git', 'shallow'), head + '\n');
    expect(timeline(root, { type: 'timeline' })).toMatchObject({ shallow: true, commits: [] });
  });
});

describe('Git paths crossing an exclusion', () => {
  it.each(['A', 'D'] as const)('shows only the visible side of a move as %s', (status) => {
    git('init', '-q');
    const visible = 'src/lib.ts',
      hidden = 'vendor/private.ts';
    const [from, to] = status === 'A' ? [hidden, visible] : [visible, hidden];
    write(from, 'export const visibleVersion=1;\n');
    write('vendor/other.ts', 'other');
    commit('initial');
    fs.mkdirSync(path.dirname(path.join(root, to)), { recursive: true });
    git('mv', from, to);
    git('mv', 'vendor/other.ts', 'vendor/skipped.ts');
    commit('move');
    index.refresh();
    const summary = review(root, index, { type: 'review' });
    expect(summary.files).toMatchObject([{ path: visible, status, countPending: true }]);
    expect(summary.skipped).toBe(1);
    expect(JSON.stringify(summary)).not.toContain('vendor/');
    const patch = review(root, index, { type: 'review', path: visible }).patch!;
    expect([patch.additions, patch.deletions]).toEqual(status === 'A' ? [1, 0] : [0, 1]);
    expect(() => review(root, index, { type: 'review', path: hidden })).toThrow(/listed/);
    const history = timeline(root, { type: 'timeline' });
    expect(history.commits).toMatchObject([{ files: [{ path: visible, boundary: status }] }]);
    expect(history.skipped).toBe(1);
    expect(JSON.stringify(history)).not.toContain('vendor/');
  });
});
