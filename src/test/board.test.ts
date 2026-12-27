import { it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  mkdtempSync,
  mkdirSync,
  symlinkSync,
  realpathSync,
  readdirSync,
  writeFileSync,
  rmSync,
  readFileSync,
  renameSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ReviewBoard } from '../main/board.js';
import { linkedCache } from '../main/assistant/linkedCache.js';
import { latestReviews, type ReviewNote } from '../shared/board.js';
import { validate } from '../main/validation.js';

let temp: string, share: string, root: string;
const name = 'Yggdrasil reviews';
const workspace = 'test';
const version = 'a'.repeat(64);
const change: ReviewNote = {
  path: 'lib.ts',
  author: 'Lee',
  assignee: '@team',
  note: 'Check the API',
  version,
  state: 'Requested',
};
beforeEach(() => {
  temp = realpathSync(mkdtempSync(join(tmpdir(), 'shared-reviews-')));
  root = join(temp, 'checkout');
  share = join(temp, 'board');
  mkdirSync(root);
  mkdirSync(share);
});
afterEach(() => rmSync(temp, { force: true, recursive: true }));
function owner() {
  const board = new ReviewBoard();
  const ops = {
    current: vi.fn(),
    protectedRoots: () => [root],
    choose: vi.fn(async (): Promise<string | undefined> => share),
    version: vi.fn(async () => version),
  };
  return {
    board,
    ops,
    read: () => board.request({ workspace, kind: 'read' }, ops),
    connect: () => board.request({ workspace, kind: 'connect' }, ops),
    post: (room: string, previous = 0, note = change) =>
      board.request({ workspace, kind: 'publish', previous, room, change: note }, ops),
  };
}
it('shares reviews between independent clients and retains immutable history after disconnect', async () => {
  const left = owner(),
    right = owner();
  const a = (await left.connect()).room!;
  const b = (await right.connect()).room!;
  expect(a).not.toBe(b);
  await left.post(a);
  const first = await right.read();
  expect(first.events).toHaveLength(1);
  expect(first.events[0]).toMatchObject(change);
  await right.post(b, 1, { ...change, author: 'Bo', state: 'Reviewed', note: 'Done' });
  const latest = await left.read();
  expect(latest.events.length).toBe(2);
  expect(latestReviews(latest.events)).toMatchObject([{ author: 'Bo', state: 'Reviewed' }]);
  expect(readFileSync(join(share, name, 'review-00001.json'), 'utf8')).not.toContain(temp);
  left.board.close();
  expect((await left.read()).events).toHaveLength(0);
  await expect(left.post(a, 2)).rejects.toThrow(/Invalid/);
  expect((await left.connect()).events).toHaveLength(2);
});
it('preserves a concurrent winner and rejects the obsolete selection after reload', async () => {
  const a = owner(),
    b = owner();
  const [l, r] = await Promise.all([a.connect(), b.connect()]);
  const results = await Promise.allSettled([
    a.post(l.room!),
    b.post(r.room!, 0, { ...change, author: 'Kai' }),
  ]);
  expect(results.filter((p) => p.status === 'fulfilled')).toHaveLength(1);
  expect(readdirSync(join(share, name))).toEqual(['review-00001.json']);
  await expect(a.post(l.room!)).rejects.toThrow(/board changed/);
  expect((await a.read()).events).toEqual((await b.read()).events);
});
it('requires new assignments when the file changes, rechecks current source and rejects unsafe input', async () => {
  const a = owner();
  const room = (await a.connect()).room!;
  for (const invalid of [
    { path: '../foo' },
    { path: 'C:/repo' },
    { author: '\n' },
    { note: 'x'.repeat(1501) },
    { assignee: ' ' },
    { version: 'old' },
  ])
    await expect(a.post(room, 0, { ...change, ...invalid })).rejects.toThrow();
  expect(a.ops.version).not.toHaveBeenCalled();
  await a.post(room);
  const changed = '2'.repeat(64);
  a.ops.version.mockResolvedValue(changed);
  await expect(a.post(room, 1, { ...change, state: 'Reviewed' })).rejects.toThrow(/Source changed/);
  await expect(a.post(room, 1, { ...change, state: 'Reviewed', version: changed })).rejects.toThrow(
    /new review/,
  );
  await a.post(room, 1, { ...change, version: changed });
  expect((await a.read()).events.length).toBe(2);
  expect(() => validate({ type: 'fileVersion', path: '../../x' })).toThrow();
});
it('fails closed for checkout overlap, redirected folders, tampered records and late writes', async () => {
  const a = owner();
  a.ops.choose.mockResolvedValueOnce(root);
  await expect(a.connect()).rejects.toThrow(/outside/);
  const room = (await a.connect()).room!;
  a.ops.version.mockImplementationOnce(async () => {
    a.board.close();
    return version;
  });
  await expect(a.post(room)).rejects.toThrow(/closed/);
  expect(readdirSync(join(share, name))).toEqual([]);
  await a.connect();
  const moved = join(temp, 'original');
  renameSync(join(share, name), moved);
  symlinkSync(moved, join(share, name), 'junction');
  await expect(a.read()).rejects.toThrow(/Cannot read/);
  await expect(owner().connect()).rejects.toThrow(/Cannot read/);
  a.ops.choose.mockResolvedValueOnce(join(temp));
  writeFileSync(
    join(moved, 'review-00001.json'),
    JSON.stringify({ ...change, at: 123, sequence: 1, path: '../escaped' }),
  );
  rmSync(join(share, name), { force: true, recursive: true });
  renameSync(moved, join(share, name));
  await expect(owner().connect()).rejects.toThrow(/Cannot read/);
});
it('isolates caches by workspace and refuses unrelated entries or unsafe directories', async () => {
  const cache = linkedCache(share, root);
  const other = linkedCache(share, share);
  const first = await cache.file('a');
  const second = await other.file('a');
  expect(first).not.toBe(second);
  writeFileSync(first, 'abc');
  writeFileSync(second, 'xyz');
  expect(await cache.bytes()).toBe(3);
  await cache.clear(() => {});
  expect(await other.bytes()).toBe(3);
  const unrelated = join(first, '..', 'important.txt');
  writeFileSync(unrelated, 'leave me');
  await expect(cache.clear(() => {})).rejects.toThrow(/unexpected/);
  expect(readFileSync(unrelated, 'utf8')).toBe('leave me');
  const dir = join(second, '..');
  renameSync(dir, join(temp, 'moved'));
  symlinkSync(root, dir, 'junction');
  await expect(other.file('x')).rejects.toThrow(/private/);
});
