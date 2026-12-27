import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { isEvolutionQuery } from '../shared/evolution.js';
import { evolution } from '../main/analysis/evolution.js';

it('accepts local branches and bounded literal directories only', () => {
  expect(isEvolutionQuery({ type: 'evolution', head: 'topic/x~2', limit: 100, dir: 'modules/[wild]' })).toBe(
    true,
  );
  for (const dir of [
    null,
    '../parent',
    '/tmp',
    'src/../other',
    'pkg/.git',
    'src/node_modules/internal',
    'src\\outside',
    'pkg\n',
    'src:foo',
  ]) {
    expect(isEvolutionQuery({ type: 'evolution', dir })).toBe(false);
  }
  for (const limit of [-1, 0, 101, 0.5, NaN, null])
    expect(isEvolutionQuery({ type: 'evolution', limit })).toBe(false);
  for (const head of ['--output=log', 'branch...fork', 'HEAD@{1}', 1])
    expect(isEvolutionQuery({ type: 'evolution', head })).toBe(false);
});

describe('Git time machine', () => {
  let root: string;
  function git(...args: string[]) {
    return execFileSync(
      'git',
      [
        '-C',
        root,
        '-c',
        'user.name=Example',
        '-c',
        'user.email=test@example.com',
        '-c',
        'core.hooksPath=.no-hooks',
        '-c',
        'commit.gpgsign=false',
        '-c',
        'core.autocrlf=false',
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
  function commit(subject: string, author = 'Example') {
    git('add', '--all');
    git('commit', '-q', '--author=' + author + ' <test@example.com>', '-m', subject);
    return git('rev-parse', 'HEAD');
  }
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'ygg-time-'));
    git('init', '-q', '-b', 'main');
    write('pkg/api/start here.ts', 'export const start=1;\n');
    write('pkg/api/old.ts', 'export const old=1;\n');
    write('shared.ts', 'export const value=1;\n');
    commit('baseline');
  });
  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

  it('records only committed first-parent transitions with exact renames, exclusions and binary files', () => {
    const base = git('rev-parse', 'HEAD');
    write('pkg/api/new.ts', 'one\ntwo\n');
    write('.env.example', 'secret');
    write('vendor/ignored.ts', 'excluded');
    write('pkg/bin.dat', Buffer.from([1, 2, 0, 3]));
    const first = commit('add files');
    fs.mkdirSync(path.join(root, 'pkg/client'));
    git('mv', 'pkg/api/start here.ts', 'pkg/client/begin here.ts');
    git('rm', 'pkg/api/old.ts');
    write('pkg/api/new.ts', 'one\nthree\nfour\n');
    const head = commit('improve', 'Other');
    write('shared.ts', 'uncommitted');
    write('extra.ts', 'not indexed');
    const result = evolution(root, { type: 'evolution' });
    expect(result.head).toBe(head);
    expect(result.tip).toEqual(['pkg/api/new.ts', 'pkg/bin.dat', 'pkg/client/begin here.ts', 'shared.ts']);
    expect(result.skipped).toBe(2);
    expect(result.commits.map((c) => [c.hash, c.parent])).toEqual([
      [first, base],
      [head, first],
    ]);
    expect(result.commits[0].files).toContainEqual(
      expect.objectContaining({ kind: 'binary', status: 'A', path: 'pkg/bin.dat', additions: 0 }),
    );
    expect(result.commits[1].files).toContainEqual(
      expect.objectContaining({
        kind: 'text',
        status: 'R',
        path: 'pkg/client/begin here.ts',
        oldPath: 'pkg/api/start here.ts',
        additions: 0,
        deletions: 0,
      }),
    );
    expect(result.commits[1].files).toContainEqual(
      expect.objectContaining({ status: 'M', path: 'pkg/api/new.ts', additions: 2, deletions: 1 }),
    );
    expect(result.commits[1].files).toContainEqual(
      expect.objectContaining({ status: 'D', path: 'pkg/api/old.ts', deletions: 1 }),
    );
    expect(result.commits[1].author).toBe('Other');
    const limited = evolution(root, { type: 'evolution', limit: 1 });
    expect(limited.truncated).toBe(true);
    expect(limited.commits.map((c) => c.hash)).toEqual([head]);
    const initial = evolution(root, { type: 'evolution', head: base });
    expect(initial.commits).toHaveLength(0);
    expect(initial.tip).toHaveLength(3);
  });

  it('bounds folder and subfolder scopes and handles movement across their boundaries', () => {
    write('pkg/api/start here.ts', 'changed now\n');
    write('outside.ts', 'outside\n');
    commit('many edits');
    git('mv', 'pkg/api/old.ts', 'promoted.ts');
    commit('move out');
    write('shared.ts', 'unrelated');
    commit('unrelated');
    const fromRoot = evolution(root, { type: 'evolution', dir: 'pkg/api' });
    const scoped = evolution(path.join(root, 'pkg'), { type: 'evolution', dir: 'api' });
    expect(fromRoot.tip).toEqual(['pkg/api/start here.ts']);
    expect(scoped.tip).toEqual(['api/start here.ts']);
    expect(scoped.commits.map((c) => c.subject)).toEqual(['many edits', 'move out']);
    expect(scoped.commits[1].files).toMatchObject([{ status: 'D', path: 'api/old.ts' }]);
    expect(JSON.stringify(scoped)).not.toMatch(/outside\.ts|promoted\.ts|shared\.ts/);
  });

  it('counts a merged branch once and does not expose previous excluded paths', () => {
    git('switch', '-qc', 'side');
    write('feature.ts', 'ok');
    commit('side commit');
    git('switch', '-q', 'main');
    const base = git('rev-parse', 'HEAD');
    git('merge', '--no-ff', '--quiet', '-m', 'merged', 'side');
    write('vendor/secret.ts', 'excluded');
    commit('excluded');
    git('mv', 'vendor/secret.ts', 'pkg/readable.ts');
    commit('move in');
    const result = evolution(root, { type: 'evolution' });
    expect(result.commits.map((c) => c.subject)).toEqual(['merged', 'move in']);
    expect(result.commits[0].parent).toBe(base);
    expect(result.commits[1].files).toMatchObject([
      { status: 'A', path: 'pkg/readable.ts', kind: 'boundary' },
    ]);
    expect(JSON.stringify(result)).not.toContain('secret.ts');
  });
});
