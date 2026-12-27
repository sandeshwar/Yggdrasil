// @vitest-environment node
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, realpathSync, writeFileSync, rmSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { WorkspaceIndex } from '../main/core/index';
import { reviewProof } from '../main/analysis/reviewProof';
import { reader } from '../main/analysis/gitReader';
import { isReviewProofQuery } from '../shared/reviewProof';
import { validate } from '../main/validation';

let root: string, folder: string, index: WorkspaceIndex;
const git = (...args: string[]) =>
  execFileSync(
    'git',
    [
      '-C',
      root,
      '-c',
      'core.hooksPath=.disabled',
      '-c',
      'core.autocrlf=false',
      '-c',
      'user.name=Reviewer',
      '-c',
      'user.email=test@example.com',
      '-c',
      'commit.gpgsign=false',
      ...args,
    ],
    { encoding: 'utf8' },
  ).trim();
const save = (path: string, text: string | Buffer) => {
  const target = join(root, path);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, text);
};
function commit() {
  git('add', '--all');
  git('commit', '-qm', 'fixture');
  return git('rev-parse', 'HEAD');
}
const graph = (mergeBase: string, head: string) => {
  const data = reviewProof(folder, index, { type: 'reviewProof', kind: 'architecture', mergeBase, head });
  if (data.kind !== 'architecture') throw new Error('missing comparison');
  return data;
};
const local = (head: string, path: string, line = 1) =>
  reviewProof(folder, index, { type: 'reviewProof', kind: 'checkout', head, path, line });
describe('local revision evidence', { timeout: 20000 }, () => {
  beforeEach(() => {
    root = folder = realpathSync(mkdtempSync(join(tmpdir(), 'ygg-proof-')));
    index = new WorkspaceIndex(folder, ':memory:');
    git('init', '-q', '-b', 'main');
  });
  afterEach(() => {
    index.close();
    rmSync(root, { force: true, recursive: true });
  });
  it('rejects short revisions, mixed object formats and paths outside the checkout', () => {
    const q = { type: 'reviewProof', kind: 'checkout', path: 'app.ts', line: 1, head: 'a'.repeat(40) };
    expect(isReviewProofQuery(q)).toBe(true);
    for (const change of [
      { head: 'HEAD' },
      { head: '--all' },
      { path: './app.ts' },
      { path: '../cart.ts' },
      { path: 'secrets\u202e.ts' },
      { line: -1 },
      { line: 4.2 },
      { kind: 'architecture', mergeBase: 'c'.repeat(64) },
    ]) {
      expect(() => validate({ ...q, ...change })).toThrow();
    }
    expect(() => reader(root).blobs(['HEAD:app.ts'])).toThrow();
  });
  it('resolves imports against each tree, follows cycles and includes indirect tests regardless of checkout edits', () => {
    save('src/main.ts', "import './api';");
    save('src/main.test.ts', "import './main';");
    save('src/api.ts', "import './main';\nimport './old';");
    save('src/old.ts', 'export const version = 1;');
    save('src/new.ts', 'export const version = 2;');
    save('vendor/hidden.ts', "import '../src/api';");
    const base = commit();
    save(
      'src/api.ts',
      "// é\nimport './main';\nimport './new';\nimport './new';\nimport type {T} from './model';",
    );
    save('src/model.ts', 'export type T = string;');
    const head = commit();
    save('src/api.ts', "import './unrelated';");
    index.refresh();
    const proof = graph(base, head);
    expect(proof).toMatchObject({
      mergeBase: base,
      head,
      partial: false,
      added: 2,
      removed: 1,
      before: { links: 4, affected: 2, tests: 1 },
      after: { links: 5, affected: 2, tests: 1 },
    });
    expect(proof.changes).toEqual(
      expect.arrayContaining([
        { source: 'src/api.ts', target: 'src/old.ts', line: 2, typeOnly: false, change: 'removed' },
        { source: 'src/api.ts', target: 'src/new.ts', line: 3, typeOnly: false, change: 'added' },
        { source: 'src/api.ts', target: 'src/model.ts', line: 5, typeOnly: true, change: 'added' },
      ]),
    );
    expect(proof.impact[0]).toMatchObject({
      path: 'src/main.test.ts',
      test: true,
      before: { via: 'src/main.ts', depth: 2 },
      after: { via: 'src/main.ts', origin: 'src/api.ts', depth: 2 },
    });
    expect(JSON.stringify(proof)).not.toContain('unrelated');
    expect(() => graph(head, base)).toThrow();
  });
  it('detects changed resolution of unchanged source when only the committed tsconfig changes', () => {
    const config = (target: string) =>
      JSON.stringify({ compilerOptions: { paths: { '@checkout': [target] } } });
    save('tsconfig.json', config('./a'));
    save('a.ts', 'export const api = 1;');
    save('b.ts', 'export const api = 2;');
    save('client.ts', "import '@checkout'");
    const base = commit();
    save('tsconfig.json', config('./b'));
    const head = commit();
    save('tsconfig.json', config('./a'));
    expect(graph(base, head).changes).toMatchObject([
      { change: 'removed', target: 'a.ts' },
      { change: 'added', target: 'b.ts' },
    ]);
  });
  it('skips both sides of an unreadable source without shifting binary or Unicode blob boundaries', () => {
    save('a.ts', "import './b';");
    save('b.ts', 'export const symbol="🧶";');
    save('c.ts', "import './b';");
    save('d.ts', Buffer.from([0xff, 0xfe]));
    const base = commit();
    save('a.ts', Buffer.from([0, 65]));
    save('b.ts', 'export const symbol="🌳";');
    save('c.ts', '');
    const head = commit();
    expect(graph(base, head)).toMatchObject({
      partial: true,
      removed: 1,
      changes: [{ source: 'c.ts', target: 'b.ts' }],
    });
  });
  it('retains callers of a removed module and reports missing targets', () => {
    save('pkg/__init__.py', '');
    save('pkg/cart.py', 'from . import payment\n');
    save('pkg/payment.py', 'cost = 2');
    const base = commit();
    unlinkSync(join(root, 'pkg/payment.py'));
    const head = commit();
    const proof = graph(base, head);
    expect(proof.impact).toMatchObject([{ path: 'pkg/cart.py', before: { origin: 'pkg/payment.py' } }]);
    expect(proof.impact[0].after).toBeUndefined();
  });
  it('limits both snapshots to the selected folder and refuses invalid scope', () => {
    save('app/cart.ts', 'export const sum=1;');
    save('app/use.ts', "import './cart';");
    save('other/cart.ts', 'export const sum=2;');
    const mergeBase = commit();
    save('app/cart.ts', 'export const sum=3;');
    save('other/use.ts', "import './cart';");
    const head = commit();
    const request = { type: 'reviewProof', kind: 'architecture', head, mergeBase } as const;
    const data = reviewProof(folder, index, { ...request, dir: 'app' });
    expect(data).toMatchObject({
      dir: 'app',
      before: { files: 2 },
      after: { files: 2 },
      added: 0,
      impact: [{ path: 'app/use.ts' }],
    });
    expect(() => reviewProof(folder, index, { ...request, dir: 'nonexistent' })).toThrow(/No eligible/);
    expect(() => validate({ ...request, dir: '../' })).toThrow();
  });
  it('requires the loaded PR head, an indexed line and matching text, even if modified files have the same number of lines', () => {
    save('cart.ts', 'export const total=2;\n');
    const base = commit();
    save('cart.ts', 'export const total=5;\n');
    const head = commit();
    index.refresh();
    expect(local(head, 'cart.ts')).toMatchObject({ match: true, path: 'cart.ts' });
    expect(local(base, 'cart.ts')).toMatchObject({ match: false, reason: expect.stringMatching(/PR head/) });
    expect(local(head, 'cart.ts', 5)).toMatchObject({ match: false, reason: expect.stringMatching(/line/) });
    save('cart.ts', 'export const total=50;\n');
    expect(local(head, 'cart.ts')).toMatchObject({
      match: false,
      reason: expect.stringMatching(/since indexing/),
    });
    index.refresh();
    expect(local(head, 'cart.ts')).toMatchObject({ match: false, reason: expect.stringMatching(/differs/) });
    save('cart.ts', 'export const total=5;\r\n');
    index.refresh();
    expect(local(head, 'cart.ts')).toMatchObject({ match: true });
  });
  it('maps repository-relative GitHub paths into nested checkouts and refuses lookalike files', () => {
    save('cart.ts', 'export const sum=1;');
    save('app/cart.ts', 'export const sum=1;');
    const base = commit();
    save('app/use.ts', "import './cart';");
    save('use.ts', "import './cart';");
    const head = commit();
    folder = join(root, 'app');
    index.close();
    index = new WorkspaceIndex(folder, ':memory:');
    index.refresh();
    expect(local(head, 'app/cart.ts')).toMatchObject({ match: true, path: 'cart.ts' });
    expect(local(head, 'cart.ts')).toMatchObject({ match: false });
    expect(graph(base, head)).toMatchObject({ added: 1, changes: [{ source: 'use.ts', target: 'cart.ts' }] });
  });
});
