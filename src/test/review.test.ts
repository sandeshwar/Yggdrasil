import {
  getFilesChangedInCommit,
  getRecentCommits,
  history,
  revisionText,
} from '../main/analysis/gitAnalysis';
import * as gitReader from '../main/analysis/gitReader';
import { working } from '../main/analysis/working';
import { reviewArchitecture } from '../main/analysis/reviewProof';
import { HistoryReader } from '../main/analysis/historyReader';
import { evolution } from '../main/analysis/evolution';
import { lineCoverage } from '../renderer/review/Coverage';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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
  // Hosts pass a canonical root. The macOS temporary folder is a symlink.
  root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'ygg-review-')));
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
  it('reads all 40 large subjects and compares literal file revisions beyond 1 MiB of metadata', () => {
    const sub = path.join(root, 'pkg');
    const file = 'service[1].ts';
    const base = git('rev-parse', 'HEAD');
    const subject = (i: number) => i + ' | ' + 's'.repeat(27000);
    const edits = Array.from({ length: 40 }, (_, i) =>
      [
        'commit refs/heads/main',
        'committer Test | Author <test@example.com> 1700000000 +0000',
        'data ' + subject(i).length,
        subject(i),
        ...(i === 0 ? ['from ' + base] : []),
        'M 100644 inline pkg/' + file,
        'data ' + String(i).length,
        String(i),
        '',
      ].join('\n'),
    ).join('\n');
    execFileSync('git', ['-C', root, 'fast-import', '--quiet'], { input: edits });
    const entries = history(sub, file);
    expect(entries).toHaveLength(40);
    expect(entries[0].subject).toBe(subject(39).slice(0, 400));
    expect(entries[39].reducedWindow).toBeUndefined();
    expect(revisionText(sub, file, entries[39].hash)).toBe('0');
    const recent = getRecentCommits(root, 40);
    expect(recent.map((c) => c.hash)).toEqual(entries.map((c) => c.hash));
    expect(recent[0]).toMatchObject({ author: 'Test | Author', message: subject(39) });
  });

  it('reports the listing limit if even one revision is too large', () => {
    const tree = git('rev-parse', 'HEAD^{tree}');
    const huge = execFileSync(
      'git',
      ['-C', root, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit-tree', tree],
      { input: Buffer.alloc(16 * 1024 * 1024, 'x'), encoding: 'utf8' },
    ).trim();
    git('update-ref', 'HEAD', huge);
    expect(() => history(root, 'pkg/service.ts')).toThrow(/listing exceeds 16 MiB/);
    expect(() => getRecentCommits(root, 1)).toThrow(/listing exceeds 16 MiB/);
  }, 15000);

  it('keeps the exact source byte limit, NUL and UTF-8 guards when comparing a listed file', () => {
    const sub = path.join(root, 'pkg');
    const atLimit = 'x'.repeat(1024 * 1024);
    write('pkg/-z', atLimit);
    write('pkg/large.ts', atLimit + 'x');
    write('pkg/binary.ts', Buffer.from([0]));
    write('pkg/invalid.ts', Buffer.from([0xff]));
    const head = commit('source limits');
    expect(revisionText(sub, '-z', head).length).toBe(atLimit.length);
    for (const file of ['large.ts', 'binary.ts', 'invalid.ts']) {
      expect(() => revisionText(sub, file, head)).toThrow(/UTF-8 blobs up to 1 MiB/);
    }
  });

  it('pairs commit statuses with literal paths and counts, including zero-line additions and pure insertions', () => {
    const renamed = process.platform === 'win32' ? 'pkg/new [1].ts' : 'pkg/new\t[1]\n.ts';
    git('mv', 'pkg/original name.ts', renamed);
    git('rm', 'pkg/removed.ts');
    write('pkg/empty.ts', '');
    write('pkg/service.ts', 'export function before() {}\nexport const extra=1;\n');
    const head = commit('four changes');
    const blob = git('rev-parse', 'HEAD:pkg/empty.ts');
    expect(() => getFilesChangedInCommit(root, blob)).toThrow(/changes in this commit/);
    const changes = getFilesChangedInCommit(root, head);
    expect(changes).toHaveLength(4);
    expect(changes).toEqual(
      expect.arrayContaining([
        { commitHash: head, filePath: renamed, changeType: 'R', additions: 0, deletions: 0 },
        { commitHash: head, filePath: 'pkg/empty.ts', changeType: 'A', additions: 0, deletions: 0 },
        { commitHash: head, filePath: 'pkg/removed.ts', changeType: 'D', additions: 0, deletions: 1 },
        { commitHash: head, filePath: 'pkg/service.ts', changeType: 'M', additions: 1, deletions: 0 },
      ]),
    );
  });

  it('retries whole revisions at the resolved head without claiming extra history at the root', () => {
    const file = 'service[1].ts';
    const sub = path.join(root, 'pkg');
    write('pkg/' + file, 'package');
    write(file, 'root');
    const head = commit('only transition');
    const original = gitReader.reader;
    const spy = vi.spyOn(gitReader, 'reader').mockImplementation((dir) => {
      const read = original(dir);
      let retry = false;
      const limited: gitReader.ReadGit = (args, failure) => {
        if (args.includes('log')) {
          expect(args[args.indexOf('--') - 1]).toBe(head);
          if (!retry) {
            retry = true;
            throw new gitReader.GitLimitError('output', Buffer.from('incomplete'));
          }
        }
        return read(args, failure);
      };
      return Object.assign(limited, read);
    });
    try {
      expect(history(sub, file)).toMatchObject([{ hash: head, reducedWindow: true }]);
      expect(revisionText(sub, file, head)).toBe('package');
      expect(getRecentCommits(root, 2).map((c) => c.hash)).toEqual([head]);
      for (const result of [timeline(root, { type: 'timeline' }), evolution(root, { type: 'evolution' })]) {
        expect(result).toMatchObject({ reducedWindow: true, truncated: false, commits: [{ hash: head }] });
      }
    } finally {
      spy.mockRestore();
    }
  });

  it('compares a file deleted only during a merge against an empty snapshot', () => {
    const file = 'pkg/service.ts';
    git('switch', '-q', '-c', 'side');
    write('side.ts', 'side');
    commit('side');
    git('switch', '-q', 'main');
    write('main.ts', 'main');
    commit('main');
    git('merge', '--no-ff', '--no-commit', 'side');
    git('rm', file);
    const merge = commit('remove in merge');
    write(file, 'restored');
    commit('restore');
    const log = history(root, file);
    expect(log.map((x) => x.subject)).toEqual(['restore', 'remove in merge', 'fork']);
    expect(log[1]).toMatchObject({ hash: merge, deleted: true });
    expect(revisionText(root, file, merge)).toBe('');
    expect(revisionText(root, file, log[2].hash)).toContain('before');
  });

  it('keeps both file transitions and excludes child-only edits at a reused path', () => {
    const file = 'pkg/service.ts';
    git('rm', file);
    write(file + '/first.js', 'one');
    const deletion = commit('now a directory');
    write(file + '/first.js', 'two');
    const child = commit('change child');
    git('rm', '-r', file);
    write(file, 'again');
    const restored = commit('file again');
    const sub = path.join(root, 'pkg');
    const log = history(sub, 'service.ts');
    expect(log.map((x) => x.subject)).toEqual(['file again', 'now a directory', 'fork']);
    expect(revisionText(sub, 'service.ts', deletion)).toBe('');
    expect(revisionText(sub, 'service.ts', restored)).toBe('again');
    expect(() => revisionText(sub, 'service.ts', child)).toThrow(/listed/);
    fs.writeFileSync(path.join(root, '.git', 'shallow'), child + '\n');
    expect(history(sub, 'service.ts').map((x) => x.hash)).toEqual([restored]);
  });

  it('excludes descendant commits before the file history limit and keeps a literal subfolder path', () => {
    const sub = path.join(root, 'pkg');
    const file = 'service[1].ts';
    write('pkg/' + file, 'original');
    const original = commit('literal file');
    fs.unlinkSync(path.join(sub, file));
    write('pkg/' + file + '/child', 'child');
    const deletion = commit('directory');
    // Populate the log in a single Git process, without 39 checkout cycles.
    const edits = Array.from({ length: 39 }, (_, i) =>
      [
        'commit refs/heads/main',
        'committer Test <test@example.com> 1700000000 +0000',
        'data 5',
        'child',
        ...(i === 0 ? ['from ' + deletion] : []),
        'M 100644 inline pkg/' + file + '/child',
        'data ' + String(i).length,
        String(i),
        '',
      ].join('\n'),
    ).join('\n');
    execFileSync('git', ['-C', root, 'fast-import', '--quiet'], { input: edits });
    fs.rmSync(path.join(sub, file), { recursive: true });
    write('pkg/' + file, 'restored');
    const restored = commit('restored');
    write('pkg/service1.ts', 'lookalike');
    commit('different file');
    expect(history(sub, file).map((c) => c.hash)).toEqual([restored, deletion, original]);
    expect(revisionText(sub, file, deletion)).toBe('');
    expect(revisionText(sub, file, original)).toBe('original');
  });

  it.each([
    ['CR', '\r', '\r'],
    ['mixed', '\r', '\n'],
    ['CRLF', '\r\n', '\r\n'],
    ['LF', '\n', '\n'],
  ])('aligns %s patch rows with Source and coverage', (_, first, second) => {
    const file = 'pkg/service.ts';
    const prefix = 'const a=1;' + first + 'const b=2;' + second;
    write(file, prefix + 'const c=3;\n');
    commit('initial lines');
    write(file, prefix + 'const c=4;\n');
    const head = commit('third line');
    index.refresh();
    const patch = review(root, index, { type: 'review', path: file }).patch!;
    expect(patch.matchesWorkspace).toBe(true);
    const add = patch.rows.find((row) => row.type === 'add')!;
    expect(add.after).toBe(3);
    expect(index.source(file, add.after!, 1)).toEqual([add.text]);
    expect(patch.rows.find((row) => row.type === 'remove')?.before).toBe(3);
    const files = new Map([
      [
        file,
        {
          complexity: null,
          lines: new Map([
            [2, true],
            [3, false],
          ]),
        },
      ],
    ]);
    expect(lineCoverage(patch, { commit: head, files, skipped: 0, origin: 'report' })).toEqual({
      hits: 0,
      unknown: 0,
      gaps: new Set([3]),
    });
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
  it('reviews changes after more than 1 MiB of excluded Git paths across all comparison views', () => {
    const path = 'zz-review.ts';
    write(path, 'export const value = 1;\n');
    git('add', path);
    const blob = git('rev-parse', ':' + path);
    // Populate only the Git index. The sole visible change comes after the
    // old output ceiling even in the most compact file inventory.
    const count = 6000;
    const prefix = 'vendor/' + 'x'.repeat(170);
    const input = Array.from(
      { length: count },
      (_, i) => '100644 ' + blob + '\t' + prefix + i + '.ts\n',
    ).join('');
    execFileSync('git', ['-C', root, 'update-index', '--index-info'], { input });
    const q = { type: 'working', scope: 'staged', dir: '' } as const;
    const staged = working(root, index, q);
    const expected = { files: [{ path, status: 'A', additions: 1 }], skipped: count, truncated: false };
    expect(staged).toMatchObject(expected);
    expect(working(root, index, { ...q, snapshot: staged.snapshot, path }).patch?.additions).toBe(1);
    git('commit', '-qm', 'large listing');
    const changed = getFilesChangedInCommit(root, git('rev-parse', 'HEAD'));
    expect(changed).toHaveLength(count + 1);
    expect(changed[count]).toMatchObject({ filePath: path, changeType: 'A', additions: 1 });
    const report = review(root, index, { type: 'review' });
    expect(report).toMatchObject(expected);
    expect(
      review(root, index, { type: 'review', base: report.base, head: report.head, path }).patch?.additions,
    ).toBe(1);
    expect(timeline(root, { type: 'timeline' })).toMatchObject({
      commits: [{ files: [{ path, additions: 1 }] }],
      skipped: count,
      truncated: false,
    });
    const changes = evolution(root, { type: 'evolution' });
    expect(changes.tip).toContain(path);
    expect(changes.commits).toMatchObject([{ files: [{ path, additions: 1 }] }]);
    expect(reviewArchitecture(root)).toMatchObject({
      before: { files: 5 },
      after: { files: 6 },
      partial: false,
    });
    write(path, 'export const value = 2;\n');
    index.refresh();
    expect(working(root, index, { ...q, scope: 'unstaged' })).toMatchObject({
      ...expected,
      files: [{ path, status: 'M', additions: 1, deletions: 1 }],
    });
  }, 20000);

  it('keeps committed binary flags and export evidence stable when local diff attributes change', () => {
    const file = 'pkg/added.ts';
    write(file, 'export const added = 1;\n');
    write('pkg/data.dat', 'a\0b');
    const head = commit('add export');
    const q = { type: 'review', head, base: git('rev-parse', 'HEAD~1') } as const;
    write('.git/info/attributes', '*.ts -diff\n*.dat diff\n');
    const summary = review(root, index, q);
    expect(summary.files).toMatchObject([
      { path: file, binary: false, additions: 1 },
      { path: 'pkg/data.dat', binary: true, additions: 0 },
    ]);
    const open = () => review(root, index, { ...q, path: file }).patch;
    const original = open();
    expect(original?.contracts).toMatchObject([{ kind: 'Export', change: 'added', name: 'added' }]);
    write('.git/info/attributes', '');
    expect(review(root, index, q)).toEqual(summary);
    expect(open()).toEqual(original);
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
    expect(result.files).toMatchObject([
      { path: 'binary.dat', binary: true },
      { path: 'large.ts', countPending: true },
      { path: 'new file.ts', additions: 1 },
    ]);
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
    const changes = evolution(root, { type: 'evolution' });
    expect(
      changes.commits.map(({ files, ...header }) => ({
        ...header,
        additions: files.reduce((n, f) => n + f.additions, 0),
        deletions: files.reduce((n, f) => n + f.deletions, 0),
      })),
    ).toEqual([...merged.commits].reverse().map(({ files, ...header }) => header));
  });
  it('never attributes a shallow snapshot to a contributor', () => {
    git('init', '-q', '-b', 'main');
    write('file.ts', 'const x=1;\n');
    commit('first');
    write('file.ts', 'const x=2;\n');
    const head = commit('second');
    fs.writeFileSync(path.join(root, '.git', 'shallow'), head + '\n');
    expect(timeline(root, { type: 'timeline' })).toMatchObject({ shallow: true, commits: [] });
    expect(evolution(root, { type: 'evolution' })).toMatchObject({ shallow: true, commits: [] });
    expect(history(root, 'file.ts')).toMatchObject([{ hash: head, shallowSnapshot: true }]);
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
    expect(evolution(root, { type: 'evolution' })).toMatchObject({
      skipped: 1,
      commits: [{ files: [{ path: visible, status, kind: 'boundary', additions: 0, deletions: 0 }] }],
    });
    expect(JSON.stringify(history)).not.toContain('vendor/');
  });
});

it('rejects truncated headers, malformed parents, bad dates and incomplete numstats', () => {
  const hash = 'a'.repeat(40);
  const header = ['', hash, hash + ' ' + hash, 'Author', '2025-05-01T12:34:56Z', 'Subject', ''].join('\0');
  for (const raw of [
    header.slice(0, -1),
    header.replace(hash, 'bad'),
    header.replace(' ' + hash, ' bad'),
    header.replace('2025', 'never'),
    header.slice(0, header.indexOf('Subject')),
  ]) {
    expect(() => new HistoryReader(raw, 5, 'invalid').header()).toThrow('invalid');
  }
  for (const stats of ['1\t-\tfile\0', '1\t2\t\0old\0', '99999999999999999\t2\tfile\0', '1\t2\t\0\0new\0']) {
    const reader = new HistoryReader(header + stats, 5, 'invalid');
    expect(reader.header()?.parent).toBe(hash);
    expect(() => reader.numstat()).toThrow('invalid');
  }
});

it.skipIf(process.platform !== 'linux')(
  'skips undecodable Git paths without losing valid files or accepting non-UTF-8 blobs',
  () => {
    git('init', '-q');
    write('api.ts', 'export const api=1;\n');
    commit('base');
    write('api.ts', 'export const api=2;\n');
    const bad = Buffer.concat([
      Buffer.from(path.join(root, 'caf')),
      Buffer.from([0xe9]),
      Buffer.from('.txt'),
    ]);
    fs.writeFileSync(bad, 'invalid path\n');
    index.refresh();
    for (const scope of ['unstaged', 'staged'] as const) {
      if (scope === 'staged') git('add', '--all');
      const q = { type: 'working', scope, dir: '' } as const;
      const report = working(root, index, q);
      expect(report).toMatchObject({ skipped: 1, files: [{ path: 'api.ts', status: 'M' }] });
      expect(working(root, index, { ...q, path: 'api.ts', snapshot: report.snapshot }).patch).toMatchObject({
        additions: 1,
        deletions: 1,
      });
    }
    commit('mixed');
    expect(review(root, index, { type: 'review', path: 'api.ts' })).toMatchObject({
      skipped: 1,
      files: [{ path: 'api.ts' }],
      patch: { additions: 1, deletions: 1 },
    });
    for (const data of [timeline(root, { type: 'timeline' }), evolution(root, { type: 'evolution' })]) {
      expect(data).toMatchObject({
        skipped: 1,
        commits: [{ files: [{ path: 'api.ts', additions: 1, deletions: 1 }] }],
      });
      expect(JSON.stringify(data)).not.toContain('\uFFFD');
    }
    expect(reviewArchitecture(root)).toMatchObject({ partial: true, after: { files: 1, analyzed: 1 } });
    fs.renameSync(bad, path.join(root, 'visible.txt'));
    write('bad.ts', Buffer.from([0xe9]));
    commit('move');
    const moved = review(root, index, { type: 'review', path: 'visible.txt' });
    expect(moved.patch).toMatchObject({ additions: 1, deletions: 0 });
    expect(JSON.stringify(moved)).not.toContain('\uFFFD');
    expect(() => review(root, index, { type: 'review', path: 'bad.ts' })).toThrow(/UTF-8/);
  },
);

it('counts only regular text when a file changes to a gitlink and back', () => {
  git('init', '-q');
  write('dep', 'file\n');
  const initial = commit('original');
  git('rm', 'dep');
  git('update-index', '--add', '--cacheinfo', '160000,' + initial + ',dep');
  git('commit', '-qm', 'to module');
  const module = git('rev-parse', 'HEAD');
  git('update-index', '--cacheinfo', '160000,' + module + ',dep');
  git('commit', '-qm', 'module only');
  git('update-index', '--force-remove', 'dep');
  write('dep', 'regular again\n');
  write('other.ts', 'change\n');
  commit('to file');
  expect(timeline(root, { type: 'timeline' }).commits).toMatchObject([
    {
      subject: 'to file',
      additions: 1,
      deletions: 0,
      files: [
        { path: 'dep', boundary: 'A', additions: 0, deletions: 0 },
        { path: 'other.ts', additions: 1 },
      ],
    },
    {
      subject: 'to module',
      additions: 0,
      deletions: 0,
      files: [{ path: 'dep', boundary: 'D', additions: 0, deletions: 0 }],
    },
  ]);
  expect(evolution(root, { type: 'evolution' }).commits.map((c) => c.files[0])).toMatchObject([
    { path: 'dep', status: 'D', kind: 'boundary' },
    { path: 'dep', status: 'A', kind: 'boundary' },
  ]);
});

it.skipIf(process.platform !== 'linux')('keeps review usable with an undecodable local branch name', () => {
  git('init', '-q', '-b', 'main');
  write('api.ts', 'one');
  commit('first');
  write('api.ts', 'two');
  const head = commit('second');
  const branch = Buffer.concat([Buffer.from(path.join(root, '.git/refs/heads/caf')), Buffer.from([0xe9])]);
  fs.writeFileSync(branch, head + '\n');
  const result = review(root, index, { type: 'review', path: 'api.ts' });
  expect(result.refs).toEqual(['main']);
  expect(result.patch).toMatchObject({ additions: 1, deletions: 1 });
});

it.skipIf(process.platform === 'win32')('keeps symlink payloads out of regular file history', () => {
  git('init', '-q');
  const file = 'api.ts';
  write(file, 'first');
  const original = commit('original');
  const link = (target: string) => {
    fs.unlinkSync(path.join(root, file));
    fs.symlinkSync(target, path.join(root, file));
    return commit('link to ' + target);
  };
  const removed = link('first-target');
  const retargeted = link('second-target');
  fs.unlinkSync(path.join(root, file));
  write(file, 'last');
  const restored = commit('restore');
  expect(history(root, file).map((change) => change.hash)).toEqual([restored, removed, original]);
  expect(revisionText(root, file, removed)).toBe('');
  expect(() => revisionText(root, file, retargeted)).toThrow(/listed/);
  expect(revisionText(root, file, restored)).toBe('last');
});
