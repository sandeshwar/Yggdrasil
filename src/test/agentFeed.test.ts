// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer, request } from 'node:http';
import { AgentFeed } from '../main/feed';
import type { FeedAction } from '../shared/live';
import { summarize, parseActivity, encodeActivity } from '../shared/activity';
let feed: AgentFeed;
let elapsed: number;
const action = (op: FeedAction) => feed.request({ workspace: 'repo', ...op });
const key = async (actor: string) => (await action({ kind: 'issue', actor })).credential!.token;
const snapshot = () => action({ kind: 'snapshot' });
const sample = { action: 'edit', path: 'cart.ts', line: 4, summary: 'Updated totals', outcome: 'ok' };
let url: string;
async function send(token: string, event: unknown = sample, headers: Record<string, string> = {}) {
  return (
    await fetch(url, {
      method: 'POST',
      body: JSON.stringify(event),
      headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token, ...headers },
    })
  ).status;
}
beforeEach(async () => {
  elapsed = 0;
  feed = new AgentFeed(vi.fn(), () => elapsed);
  url = (await action({ kind: 'start' })).endpoint!;
});
afterEach(() => feed.close());
describe('local agent stream', () => {
  it('registers a canonical name and rejects whitespace aliases before issuing another token', async () => {
    const first = await action({ kind: 'issue', actor: 'QA  Bot' });
    expect(first.credential?.actor).toBe('QA Bot');
    await expect(key('QA Bot')).rejects.toThrow(/new agent name/);
    await expect(key('qa   bot')).rejects.toThrow(/new agent name/);
    expect(await send(first.credential!.token)).toBe(204);
    expect((await snapshot()).events[0].actor).toBe('QA Bot');
  });
  it.each(['status', 'issue', 'start'] as const)(
    'observes wall-clock expiry on %s before the timer runs',
    async (first) => {
      const token = await key('Original');
      expect(await send(token)).toBe(204);
      const { expires } = await snapshot();
      const clock = vi.spyOn(Date, 'now').mockReturnValue(expires!);
      try {
        if (first === 'issue') await expect(key('Expired')).rejects.toThrow(/Start a live feed/);
        if (first !== 'start') {
          expect((await action({ kind: 'status' })).endpoint).toBeUndefined();
          await expect(key('Expired')).rejects.toThrow(/Start a live feed/);
          await expect(send(token)).rejects.toThrow();
        }
        const next = await action({ kind: 'start' });
        expect(next.agents).toMatchObject([{ actor: 'Original', enabled: false }]);
        expect(next.total).toBe(1);
        expect(next.expires).toBeGreaterThan(expires!);
        url = next.endpoint!;
        expect(await send(token)).toBe(401);
        expect(await send(await key('Fresh'))).toBe(204);
      } finally {
        clock.mockRestore();
      }
    },
  );
  it('keeps an expired credential revoked when the clock is corrected before the next status read', async () => {
    const token = await key('Before');
    const { expires } = await snapshot();
    const date = vi.spyOn(Date, 'now').mockReturnValue(expires!);
    try {
      expect(await send(token)).toBe(401);
    } finally {
      date.mockRestore();
    }
    expect(await send(token)).toBe(401);
    expect(await snapshot()).toMatchObject({ endpoint: undefined, total: 0, agents: [{ enabled: false }] });
    url = (await action({ kind: 'start' })).endpoint!;
    expect(await send(await key('After'))).toBe(204);
  });

  it('isolates agent identity, exposes overlapping edits and exports a replayable snapshot', async () => {
    expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/v1\/events$/);
    const a = await key('Checkout'),
      b = await key('Docs');
    expect(a).not.toBe(b);
    expect(await send(a)).toBe(204);
    expect(await send(b)).toBe(204);
    expect(await send(a, { action: 'test', summary: 'Failed tests', outcome: 'failed' })).toBe(204);
    const state = await snapshot();
    expect(JSON.stringify(state)).not.toContain(a);
    expect(state.total).toBe(3);
    const log = parseActivity(encodeActivity({ title: 'Snapshot', events: state.events }));
    expect(summarize(log.events)).toMatchObject({
      actors: 2,
      files: 1,
      failures: 1,
      overlaps: [['cart.ts', new Set(['Checkout', 'Docs'])]],
    });
    expect((await action({ kind: 'status' })).events).toHaveLength(0);
  });
  it('rejects invalid tokens, invalid paths, metadata injection, browser posts and large events', async () => {
    const token = await key('Worker');
    expect(await send('invalid')).toBe(401);
    for (const patch of [
      { actor: 'Auri' },
      { at: '1970-01-01' },
      { path: '../outside' },
      { line: 0 },
      { action: 'run' },
      { data: 'unapproved' },
    ])
      expect(await send(token, { ...sample, ...patch })).toBe(400);
    expect(await send(token, sample, { origin: 'https://example.invalid' })).toBe(403);
    expect(await send(token, sample, { 'content-type': 'text/plain' })).toBe(415);
    expect(await send(token, { text: 'x'.repeat(9000) })).toBe(413);
    expect((await snapshot()).total).toBe(0);
  });
  it('closes and invalidates credentials on revocation, stop, reset and workspace change', async () => {
    const token = await key('Bot');
    await expect(key('bot')).rejects.toThrow();
    await expect(key('Auri')).rejects.toThrow();
    await expect(feed.request({ workspace: 'other', kind: 'snapshot' })).rejects.toThrow();
    expect(await send(token)).toBe(204);
    await action({ kind: 'revoke', actor: 'Bot' });
    expect(await send(token)).toBe(401);
    const b = await key('Other');
    const stopped = await action({ kind: 'stop' });
    expect(stopped.endpoint).toBeUndefined();
    expect(stopped.total).toBe(1);
    url = (await action({ kind: 'start' })).endpoint!;
    expect(await send(b)).toBe(401);
    const cleared = await action({ kind: 'clear' });
    expect(cleared.total).toBe(0);
    expect(cleared.agents).toEqual([]);
  });
  it('keeps the sender on loopback even with a system HTTP proxy and limits incomplete lines', async () => {
    const proxy = createServer();
    let connections = 0;
    proxy.on('connection', (socket) => {
      connections++;
      socket.destroy();
    });
    proxy.listen(0, '127.0.0.1');
    await once(proxy, 'listening');
    try {
      const address = proxy.address();
      if (!address || typeof address === 'string') throw new Error('Expected a loopback port');
      const port = address.port;
      const token = await key('API');
      async function sendInput(value: string) {
        const child = spawn(process.execPath, ['scripts/agent-event.mjs'], {
          env: {
            ...process.env,
            NODE_USE_ENV_PROXY: '1',
            HTTP_PROXY: 'http://127.0.0.1:' + port,
            NO_PROXY: '',
            YGGDRASIL_FEED: url,
            YGGDRASIL_TOKEN: token,
          },
          stdio: ['pipe', 'ignore', 'pipe'],
        });
        const exit = once(child, 'close');
        let errors = '';
        child.stderr.on('data', (chunk) => (errors += chunk));
        child.stdin.end(value);
        const [code] = await exit;
        expect(errors).not.toContain(token);
        return code;
      }
      expect(await sendInput(JSON.stringify(sample) + '\n' + JSON.stringify(sample))).toBe(0);
      expect(await sendInput('x'.repeat(9000))).toBe(1);
      expect((await snapshot()).total).toBe(2);
      expect(connections).toBe(0);
    } finally {
      proxy.close();
    }
  });
  it('keeps fixed-length uploads mandatory and ignores an interrupted upload after restart', async () => {
    const token = await key('Writer');
    const headers = { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token };
    const chunked = request(url, { method: 'POST', headers });
    const response = once(chunked, 'response');
    chunked.write(JSON.stringify(sample));
    chunked.end();
    const [result] = await response;
    result.resume();
    expect(result.statusCode).toBe(413);
    const body = JSON.stringify(sample);
    const pending = request(url, {
      method: 'POST',
      headers: { ...headers, Expect: '100-continue', 'Content-Length': Buffer.byteLength(body) },
    });
    pending.on('error', () => {});
    const ready = once(pending, 'continue');
    pending.flushHeaders();
    await ready;
    pending.write(body.slice(0, 8));
    await action({ kind: 'stop' });
    url = (await action({ kind: 'start' })).endpoint!;
    pending.end(body.slice(8));
    expect(await send(token)).toBe(401);
    expect(await send(await key('New'))).toBe(204);
    expect((await snapshot()).events.map((e) => e.actor)).toEqual(['New']);
  });
  it('ignores a delayed expiry callback from a replaced listener', async () => {
    await action({ kind: 'stop' });
    const timers = vi.spyOn(globalThis, 'setTimeout');
    let expire: unknown;
    try {
      await action({ kind: 'start' });
      expire = timers.mock.calls.find(([, ms]) => ms === 4 * 60 * 60 * 1000)?.[0];
    } finally {
      timers.mockRestore();
    }
    await action({ kind: 'stop' });
    url = (await action({ kind: 'start' })).endpoint!;
    const token = await key('New');
    expect(expire).toBeTypeOf('function');
    (expire as () => void)();
    expect(await send(token)).toBe(204);
  });
  it('limits bursts independently and recovers after a wall-clock rollback', async () => {
    const a = await key('Build'),
      b = await key('Review');
    const fixed = Date.now();
    const now = vi.spyOn(Date, 'now').mockReturnValue(fixed);
    try {
      for (let i = 0; i < 30; i++) expect(await send(a)).toBe(204);
      expect(await send(a)).toBe(429);
      expect(await send(b)).toBe(204);
      now.mockReturnValue(fixed - 60000);
      elapsed = 999;
      expect(await send(a)).toBe(429);
      elapsed = 1000;
      expect(await send(a)).toBe(204);
    } finally {
      now.mockRestore();
    }
  });
});
