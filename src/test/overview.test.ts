// @vitest-environment node
import { describe, expect, it, afterEach, beforeEach } from 'vitest';
import { mkdtempSync, rmSync, realpathSync, writeFileSync, mkdirSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { execFileSync } from 'node:child_process';
import { ownership } from '../main/analysis/owners';
import { overview } from '../main/analysis/overview';
import { WorkspaceIndex } from '../main/core/index';
import { validate } from '../main/validation';
import { DirectoryMonitor } from '../main/core/monitor';

describe('ownership evidence', () => {
  it('uses last matching rule, anchored globs, directory trees and opt outs', () => {
    const parsed = ownership(
      '* @default\n*.ts @typed\n/api/**/cart?.ts @shop @quality\n/client/ @ui\n/client/private/\n# no override',
    );
    expect(parsed.owners('api/shared/x/cart2.ts')).toEqual(['@shop', '@quality']);
    expect(parsed.owners('api/cart1.ts')).toEqual(['@shop', '@quality']);
    expect(parsed.owners('app/api/cart1.ts')).toEqual(['@typed']);
    expect(parsed.owners('client/lib/main.ts')).toEqual(['@ui']);
    expect(parsed.owners('client/private/internal.ts')).toEqual([]);
    expect(parsed.owners('app/lib/file.js')).toEqual(['@default']);
    expect(parsed.partial).toBe(false);
  });
  it('restricts single-star matches to direct children while allowing recursive folder rules', () => {
    const parsed = ownership('* @default\n/docs/* @docs\n/docs/one.ts @override');
    expect(parsed.owners('docs/two.ts')).toEqual(['@docs']);
    expect(parsed.owners('docs/one.ts')).toEqual(['@override']);
    expect(parsed.owners('docs/deep/two.ts')).toEqual(['@default']);
    for (const rule of ['/docs/**', '/docs/'])
      expect(ownership(rule + ' @docs').owners('docs/deep/two.ts')).toEqual(['@docs']);
  });
  it('limits large inputs and marks unsupported patterns', () => {
    expect(ownership('* @a\n'.repeat(1500)).partial).toBe(true);
    expect(ownership('!foo @test').partial).toBe(true);
    expect(ownership('a'.repeat(150000)).owners('a')).toEqual([]);
    expect(() => validate({ type: 'overview', limit: 1000 })).toThrow();
    expect(() => validate({ type: 'overview', limit: 30 })).not.toThrow();
  });
});
describe('overview and continuous changes', () => {
  let root: string, index: WorkspaceIndex;
  const write = (path: string, source: string) => writeFileSync(join(root, path), source);
  beforeEach(() => {
    root = realpathSync.native(mkdtempSync(join(tmpdir(), 'ygg-rolling-')));
    mkdirSync(join(root, '.github'));
    write('.github/CODEOWNERS', '*.ts @core\n*.test.ts @qa');
    write('CODEOWNERS', '* @fallback');
    write('cart.ts', 'export const price=1;');
    write('cart.test.ts', "import './cart';");
    index = new WorkspaceIndex(root, ':memory:');
  });
  afterEach(() => {
    index.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 4 });
  });
  it('links history to indexed owners and tests without guessing coverage', () => {
    const git = (...args: string[]) =>
      execFileSync(
        'git',
        [
          '-c',
          'user.name=Quality',
          '-c',
          'user.email=quality@example.org',
          '-c',
          'commit.gpgsign=false',
          '-C',
          root,
          ...args,
        ],
        { stdio: 'pipe' },
      );
    git('init');
    git('add', '.');
    git('commit', '-m', 'initial');
    write('cart.ts', 'export const price=2;');
    git('commit', '-am', 'update totals');
    index.refresh();
    const data = overview(index, root, 10);
    expect(data.commits[0].subject).toBe('update totals');
    expect(data.files[0]).toMatchObject({
      path: 'cart.ts',
      owners: ['@core'],
      dependents: 1,
      tests: ['cart.test.ts'],
      commits: 1,
    });
    expect(data.ownership).toBe('.github/CODEOWNERS');
  });
  it('reconciles lost edit hints when another writer prevented the transaction from starting', () => {
    mkdirSync(join(root, '.git'));
    const db = join(root, '.git', 'index.sqlite');
    index.close();
    index = new WorkspaceIndex(root, db);
    index.refresh();
    const blocker = new DatabaseSync(db);
    try {
      blocker.exec('BEGIN IMMEDIATE');
      write('cart.ts', 'export const revisedPrice = 12;');
      expect(() => index.refresh(undefined, undefined, ['cart.ts'])).toThrow(/locked|busy/i);
      expect(index.incremental.needsFullScan).toBe(true);
    } finally {
      blocker.close();
    }
    write('cart.test.ts', 'export const secondEdit = true;');
    index.refresh(undefined, undefined, ['cart.test.ts']);
    for (const name of ['revisedPrice', 'secondEdit'])
      expect(index.search('symbols', name, 5)).toHaveLength(1);
    expect(index.search('symbols', 'price', 5).map((hit) => hit.label)).not.toContain('price');
    expect(index.incremental.needsFullScan).toBe(false);
  }, 15000);
  it('patches edits atomically and rolls back a cancellation', () => {
    index.refresh();
    write('cart.test.ts', 'export const updated=123;');
    let cancelled = false;
    expect(() =>
      index.refresh(
        (p) => {
          if (p.phase === 'Updating index') cancelled = true;
        },
        () => cancelled,
        ['cart.test.ts'],
      ),
    ).toThrow(/cancelled/);
    expect(index.summary().edges).toBe(1);
    const result = index.refresh(undefined, undefined, ['cart.test.ts', 'cart.test.ts']);
    expect(result.edges).toBe(0);
    expect(result.reused).toBe(result.files - 1);
    expect(index.latestChanges?.total).toBe(1);
    expect(index.latestChanges?.modified).toEqual(['cart.test.ts']);
    expect(overview(index, root, 30).files[0].reason).toBe('edited');
    expect(index.refresh(undefined, undefined, ['cart.test.ts']).updated).toBe(result.updated);
    expect(index.incremental.changes).toBeUndefined();
  });
  it('applies safe fallback on membership and manifest changes', () => {
    index.refresh();
    write('cart.test.ts', "import './other';");
    write('other.ts', 'export const other=2;');
    const newFiles = index.refresh(undefined, undefined, ['other.ts', 'cart.test.ts']);
    expect(newFiles.edges).toBe(1);
    expect(index.detail('other.ts').dependents[0].path).toBe('cart.test.ts');
    unlinkSync(join(root, 'other.ts'));
    index.refresh(undefined, undefined, ['other.ts']);
    expect(index.latestChanges?.affected).toEqual(['cart.test.ts']);
    expect(index.detail('cart.test.ts').imports[0].target).toBeUndefined();
    write('.gitignore', 'cart.ts');
    index.refresh(undefined, undefined, ['.gitignore']);
    expect(index.contains('cart.ts')).toBe(false);
    expect(index.contains('../cart.ts')).toBe(false);
  });
  it('samples former importers even when additions have filled the path sample', () => {
    index.refresh();
    unlinkSync(join(root, 'cart.ts'));
    for (let i = 0; i < 256; i++) write('new' + i + '.ts', 'export const x=0;');
    index.refresh();
    expect(index.latestChanges?.total).toBe(257);
    expect(index.latestChanges?.added).toHaveLength(256);
    expect(index.latestChanges?.affected).toEqual(['cart.test.ts']);
  });
  it('samples surviving former importers after earlier callers disappear', () => {
    write('0target.ts', '');
    for (let i = 0; i < 64; i++) write('a' + i + '.ts', "import './0target'");
    write('z.ts', "import './0target'");
    index.refresh();
    unlinkSync(join(root, '0target.ts'));
    for (let i = 0; i < 64; i++) unlinkSync(join(root, 'a' + i + '.ts'));
    index.refresh();
    expect(index.latestChanges?.affected).toEqual(['z.ts']);
    expect(overview(index, root, 30).files).toContainEqual(
      expect.objectContaining({ path: 'z.ts', reason: 'importer' }),
    );
  });
  it('bounds change payloads and surfaces exhausted monitor capacity', () => {
    index.refresh();
    for (let i = 0; i < 310; i++) write('p' + i + '.ts', 'export const x=0;');
    index.refresh();
    expect(index.latestChanges?.total).toBe(310);
    expect(index.latestChanges?.added).toHaveLength(256);
    const monitor = new DirectoryMonitor(
      root,
      () => {},
      () => {},
      0,
    );
    monitor.watch(root);
    expect(monitor.state().limited).toBe(true);
    monitor.enable(false);
    expect(monitor.state().enabled).toBe(false);
  });
});
