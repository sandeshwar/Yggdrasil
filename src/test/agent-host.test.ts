// @vitest-environment node
import { describe, it, expect, vi, afterEach } from 'vitest';
import type { IndexStatus, Workspace } from '../shared/platform';
import { validate } from '../main/validation';
import { ReadQueue } from '../main/agents/queue';
import { AgentService, type AgentSession } from '../main/agents/service';
import {
  discover,
  InvalidArgument,
  parseTool,
  parseWorkerRead,
  relativePaths,
  type Reply,
} from '../main/agents/tools';
import { fit, frames } from '../main/agents/stdio';

const metadata = { source: false, git: false };
const all = { source: true, git: true };
const signal = new AbortController().signal;
const request = { type: 'impact' as const, path: 'a.ts' };
const workspace: Workspace = {
  id: 'test',
  name: 'test',
  location: '/local',
  entry: null,
  summary: { files: 2, skipped: 0, symbols: 2, edges: 1, languages: [], updated: 42 },
};
function host() {
  let revision = 1;
  let health: IndexStatus = { id: 'test', enabled: true, watching: 1, limited: false };
  let update: (s: IndexStatus, unchanged?: Workspace['summary']) => void = () => {};
  const read = vi.fn(async () => ({
    data: { items: [] },
    partial: false,
    truncated: false,
    reasons: [] as string[],
  }));
  const check = vi.fn(async () => {});
  const session: AgentSession = {
    status: () => health,
    checkGeneration: check,
    agentRead: read,
    load: vi.fn(async () => workspace),
    get indexRevision() {
      return revision;
    },
    close: vi.fn(),
  };
  const service = new AgentService(
    all,
    (fn) => {
      update = fn;
      return session;
    },
    60,
  );
  const status = () => service.execute({ type: 'status' }, undefined, signal);
  return {
    service,
    check,
    read,
    session,
    status,
    notify(part: Partial<IndexStatus>, unchanged?: Workspace['summary']) {
      if (part.workspace || part.error) revision++;
      health = { ...health, workspace: undefined, ...part };
      update(health, unchanged);
    },
  };
}
afterEach(() => vi.useRealTimers());
describe('agent boundaries', () => {
  it('keeps the worker channel private and validates the complete permission set', () => {
    expect(() => validate({ type: 'agentRead', request })).toThrow();
    for (const name of ['ygg_constructor', 'ygg_toString', 'ygg_recall', 'ygg_agentRead', 'ygg_review']) {
      expect(() => parseTool(name, {}, all)).toThrow('INVALID_ARGUMENT');
    }
    expect(discover(all)).toHaveLength(11);
    expect(discover(metadata)).toHaveLength(7);
    expect(discover({ source: true, git: false }).map((t) => t.name)).toContain('ygg_sentinel');
    expect(() => parseWorkerRead({ type: 'sentinel', paths: ['src/a.ts'] }, metadata)).toThrow(
      'OUT_OF_SCOPE',
    );
    expect(() => parseWorkerRead({ type: 'sentinel', base: 'HEAD' }, { source: true, git: false })).toThrow(
      'OUT_OF_SCOPE',
    );
    expect(() => parseWorkerRead({ type: 'sentinel', paths: ['../bad'] }, all)).toThrow('INVALID_ARGUMENT');
    expect(relativePaths({ paths: ['/repo/src/a.ts', './src/b.ts'] }, '/repo')).toEqual({
      paths: ['src/a.ts', 'src/b.ts'],
    });
    expect(() => parseWorkerRead({ type: 'css_parity' }, metadata)).toThrow('OUT_OF_SCOPE');
    expect(() => parseWorkerRead({ type: 'css_parity', dir: '..' }, all)).toThrow('INVALID_ARGUMENT');
    expect(() => parseTool('ygg_search', { mode: 'text', query: 'xyz' }, metadata)).toThrow('OUT_OF_SCOPE');
    expect(() => parseTool('ygg_tests', { path: 'a.ts', focus: '🌲🌲' }, all)).toThrow('INVALID_ARGUMENT');
    expect(() => parseTool('ygg_tests', { path: 'a.ts', focus: '🌲🌲🌲' }, all)).not.toThrow();
    expect(() => parseTool('ygg_changes', { scope: 'staged', architecture: false }, all)).toThrow(
      'INVALID_ARGUMENT',
    );
    expect(() => parseTool('ygg_context', { task: 'value', line: 1 }, all)).toThrow('INVALID_ARGUMENT');
    expect(() => parseTool('ygg_context', { task: 'value', includeSource: true }, metadata)).toThrow(
      'OUT_OF_SCOPE',
    );
    expect(() => parseTool('ygg_changes', { scope: 'staged', base: 'HEAD' }, all)).toThrow(
      'INVALID_ARGUMENT',
    );
    expect(() => parseTool('ygg_trace', { from: 'test.ts', to: './bad' }, all)).toThrow('INVALID_ARGUMENT');
  });
  it('rejects generation drift after the read and requests queued against an old snapshot', async () => {
    const { service, status, check, notify, read } = host();
    await vi.waitFor(async () => expect((await status()).data.ready).toBe(true));
    const old = (await status()).snapshot;
    check.mockImplementationOnce(async () => notify({ workspace }));
    const a = service.execute(request, old, signal);
    const b = service.execute(request, old, signal);
    await Promise.all([
      expect(a).rejects.toThrow('STALE_SNAPSHOT'),
      expect(b).rejects.toThrow('STALE_SNAPSHOT'),
    ]);
    expect(read).toHaveBeenCalledTimes(1);
    expect((await status()).snapshot).not.toBe(old);
    service.close();
  });
  it('updates scan time for unchanged sweeps and restores a failed pin only after a successful scan', async () => {
    const { service, status, notify } = host();
    await vi.waitFor(async () => expect((await status()).data.ready).toBe(true));
    const initial = await status();
    vi.useFakeTimers();
    vi.setSystemTime(Number(initial.data.scannedAt) + 60000);
    notify({ updating: true });
    notify({ updating: false }, workspace.summary);
    expect(await status()).toMatchObject({
      snapshot: initial.snapshot,
      data: { ready: true, scannedAt: Date.now() },
    });
    notify({ error: 'refresh failed' });
    notify({ error: undefined, watching: 1 });
    expect((await status()).data.state).toBe('unavailable');
    await expect(service.execute(request, undefined, signal)).rejects.toThrow('UNAVAILABLE');
    vi.advanceTimersByTime(60000);
    notify({ updating: true });
    notify({ updating: false }, workspace.summary);
    const recovered = await status();
    expect(recovered.data).toMatchObject({ ready: true, scannedAt: Date.now() });
    expect(recovered.snapshot).toBeTruthy();
    expect(recovered.snapshot).not.toBe(initial.snapshot);
    await expect(service.execute(request, initial.snapshot, signal)).rejects.toThrow('STALE_SNAPSHOT');
    await expect(service.execute(request, recovered.snapshot, signal)).resolves.toMatchObject({
      snapshot: recovered.snapshot,
    });
    service.close();
  });
  it('rejects both active and queued reads before a superseding refresh releases the worker', async () => {
    const { service, session, status, check, read } = host();
    await vi.waitFor(async () => expect((await status()).data.ready).toBe(true));
    const { snapshot } = await status();
    let finish!: (value: Workspace) => void;
    const scan = new Promise<Workspace>((resolve) => {
      finish = resolve;
    });
    vi.mocked(session.load).mockReturnValueOnce(scan);
    const active = service.execute(request, snapshot, signal);
    const queued = service.execute(request, snapshot, signal);
    const refreshing = service.execute({ type: 'refresh' }, undefined, signal);
    await Promise.all([
      expect(active).rejects.toThrow('NOT_READY'),
      expect(queued).rejects.toThrow('NOT_READY'),
      expect(refreshing).resolves.toMatchObject({ data: { state: 'indexing' } }),
    ]);
    expect(check).not.toHaveBeenCalled();
    expect(read).toHaveBeenCalledTimes(1);
    finish(workspace);
    await vi.waitFor(async () => expect((await status()).data.ready).toBe(true));
    expect((await status()).snapshot).not.toBe(snapshot);
    service.close();
  });
  it('holds an early read until the first scan is done and suggests names for a wrong path', async () => {
    const { service, read } = host();
    await expect(service.execute(request, undefined, signal)).resolves.toMatchObject({ mode: 'static' });
    read.mockRejectedValueOnce(new Error('NOT_FOUND'));
    read.mockResolvedValueOnce({
      data: { items: [{ path: 'src/a.ts', line: 1 }] as never[] },
      partial: false,
      truncated: false,
      reasons: [],
    });
    await expect(service.execute(request, undefined, signal)).rejects.toMatchObject({
      message: 'NOT_FOUND',
      suggestions: [{ path: 'src/a.ts' }],
    });
    service.close();
  });
  it('accepts the path forms shells produce and names the argument that is wrong', () => {
    const at = (path: unknown, root = '/work/app') => relativePaths({ path }, root);
    expect(at('./src/a.ts')).toEqual({ path: 'src/a.ts' });
    expect(at('/work/app/src/a.ts')).toEqual({ path: 'src/a.ts' });
    expect(at('/work/application/a.ts')).toEqual({ path: '/work/application/a.ts' });
    expect(at('../a.ts')).toEqual({ path: '../a.ts' });
    expect(at('c:\\Work\\App\\src\\a.ts', 'C:\\Work\\App')).toEqual({ path: 'src/a.ts' });
    expect(relativePaths({ dir: './styles/' }, '/work/app')).toEqual({ dir: 'styles' });
    expect(relativePaths({ dir: '.' }, '/work/app')).toEqual({});
    for (const [args, detail] of [
      [{ path: '../a.ts' }, /^path: /],
      [{ file: 'a.ts' }, /Unknown argument: file/],
      [{}, /^path: /],
    ] as const) {
      let error: unknown;
      try {
        parseTool('ygg_impact', args, all);
      } catch (e) {
        error = e;
      }
      expect(error).toBeInstanceOf(InvalidArgument);
      expect((error as InvalidArgument).detail).toMatch(detail);
      expect((error as InvalidArgument).detail).not.toContain('a.ts');
    }
  });
  it('preserves idle pins, blocks reads while scanning, and coalesces explicit refreshes', async () => {
    const { service, status, notify, session } = host();
    await vi.waitFor(async () => expect((await status()).data.ready).toBe(true));
    const prior = (await status()).snapshot;
    notify({ updating: true });
    await expect(service.execute(request, prior, signal)).rejects.toThrow('NOT_READY');
    notify({ updating: false });
    expect((await status()).snapshot).toBe(prior);
    notify({ limited: true });
    expect((await service.execute(request, prior, signal)).partial).toBe(true);
    const source = { type: 'search' as const, mode: 'text' as const, query: 'xyz' };
    await expect(service.execute(source, prior, signal)).rejects.toThrow('STALE_SNAPSHOT');
    await expect(service.execute({ type: 'css_parity' }, prior, signal)).rejects.toThrow('STALE_SNAPSHOT');
    await Promise.all([1, 2, 3].map(() => service.execute({ type: 'refresh' }, undefined, signal)));
    await vi.waitFor(async () => expect((await status()).data.ready).toBe(true));
    expect(session.load).toHaveBeenCalledTimes(2);
    expect((await status()).snapshot).not.toBe(prior);
    expect((await service.execute(source, undefined, signal)).partial).toBe(true);
    service.close();
  });
  it('counts stale worker responses and expires limited monitoring even after a wall clock rollback', async () => {
    const { service, status, read, notify } = host();
    await vi.waitFor(async () => expect((await status()).data.ready).toBe(true));
    read.mockRejectedValueOnce(new Error('STALE_SNAPSHOT'));
    await expect(service.execute(request, undefined, signal)).rejects.toThrow('STALE_SNAPSHOT');
    vi.useFakeTimers();
    notify({ limited: true });
    await service.execute({ type: 'refresh' }, undefined, signal);
    await vi.advanceTimersByTimeAsync(0);
    vi.setSystemTime(Date.now() - 60000);
    await vi.advanceTimersByTimeAsync(5001);
    const source = { type: 'tests' as const, path: 'a.ts', focus: 'abc' };
    await expect(service.execute(source, undefined, signal)).rejects.toThrow('STALE_SNAPSHOT');
    expect((await status()).data.metrics).toMatchObject({ stale: 2 });
    expect(read).toHaveBeenCalledTimes(1);
    service.close();
  });
  it('holds the active slot until a cancelled read actually settles', async () => {
    const queue = new ReadQueue(5000, 1);
    const current = new AbortController(),
      pending = new AbortController();
    let release!: () => void;
    const first = queue.submit(
      () =>
        new Promise<void>((done) => {
          release = done;
        }),
      current.signal,
    );
    const later = vi.fn(async () => 1);
    const second = queue.submit(later, pending.signal);
    current.abort();
    await expect(first).rejects.toThrow('CANCELLED');
    await expect(queue.submit(later, signal)).rejects.toThrow('BUSY');
    pending.abort();
    await expect(second).rejects.toThrow('CANCELLED');
    const next = queue.submit(later, signal);
    expect(later).not.toHaveBeenCalled();
    release();
    await expect(next).resolves.toBe(1);
    expect(later).toHaveBeenCalledTimes(1);
    queue.close();
  });
  it('expires queued and running work and drains late results on close', async () => {
    vi.useFakeTimers();
    const queue = new ReadQueue(10);
    const first = queue.submit(() => new Promise<void>(() => {}), signal);
    const later = vi.fn(async () => 1);
    const a = expect(first).rejects.toThrow('BUSY');
    const b = expect(queue.submit(later, signal)).rejects.toThrow('BUSY');
    await vi.advanceTimersByTimeAsync(11);
    await Promise.all([a, b]);
    expect(later).not.toHaveBeenCalled();
    queue.close();
    await expect(queue.submit(later, signal)).rejects.toThrow('UNAVAILABLE');
  });
  it('expires overdue results before timer delivery and counts each settlement once', async () => {
    vi.useFakeTimers();
    const clock = vi.spyOn(performance, 'now').mockReturnValue(0);
    const queue = new ReadQueue(10);
    try {
      const late = queue.submit(async () => 1, signal);
      clock.mockReturnValue(10);
      await expect(late).rejects.toThrow('BUSY');
      let release!: () => void;
      const timedOut = queue.submit(
        () =>
          new Promise<void>((resolve) => {
            release = resolve;
          }),
        signal,
      );
      const expired = expect(timedOut).rejects.toThrow('BUSY');
      await vi.advanceTimersByTimeAsync(11);
      await expired;
      expect(queue.stats.active).toBe(true);
      clock.mockReturnValue(25);
      release();
      await expect(queue.submit(async () => 3, signal)).resolves.toBe(3);
      expect(queue.stats).toMatchObject({ expired: 2, cancelled: 0 });
    } finally {
      clock.mockRestore();
      queue.close();
    }
  });
  it('bounds coalesced and fragmented frames individually', async () => {
    const line = 'x'.repeat(16000) + '\n';
    async function* chunks(...s: string[]) {
      for (const value of s) yield Buffer.from(value);
    }
    const sizes = [];
    for await (const frame of frames(chunks(line + line))) sizes.push(frame.length);
    expect(sizes).toEqual([16001, 16001]);
    await expect(
      (async () => {
        for await (const _ of frames(chunks(line.trim(), 'x'.repeat(400)))) void _;
      })(),
    ).rejects.toThrow('TOO_LARGE');
  });
  it('includes long request IDs in the serialized response budget', () => {
    const id = '客'.repeat(4500);
    const item = { path: 'a.ts', line: 1, text: 'x'.repeat(3000) };
    const reply: Reply = {
      schemaVersion: 1,
      mode: 'static',
      snapshot: 's',
      partial: false,
      truncated: false,
      reasons: [],
      data: { returned: 10, items: Array(10).fill(item) },
    };
    const result = fit(reply, 32768, id);
    expect(Buffer.byteLength(JSON.stringify({ jsonrpc: '2.0', id, result })) + 1).toBeLessThanOrEqual(65536);
    expect(reply.data.returned).toBeLessThan(10);
    expect(reply.reasons).toContain('byte_limit');
  });
  it('preserves entire leading citations when escaping doubles wire size', () => {
    const item = { path: 'a.ts', line: 1, text: '"'.repeat(1000) };
    const reply: Reply = {
      schemaVersion: 1,
      mode: 'static',
      snapshot: 's',
      partial: false,
      truncated: false,
      reasons: [],
      data: { returned: 15, items: Array(15).fill(item) },
    };
    const result = fit(reply, 32768);
    expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThan(65536);
    expect(reply.truncated).toBe(true);
    expect((reply.data.items as unknown[])[0]).toEqual(item);
    expect(reply.data.returned).toBe((reply.data.items as unknown[]).length);
    expect(() => fit(reply, 100)).toThrow('TOO_LARGE');
  });
});
