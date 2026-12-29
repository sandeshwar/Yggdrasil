// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { request } from 'node:http';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { TraceBuffer } from '../main/traceBuffer';
import { TraceReceiver } from '../main/telemetry';
import { parseOTLP } from '../shared/otlp';
import type { TraceAction } from '../shared/telemetry';

const workspace = 'project';
const example = readFileSync('scripts/fixtures/checkout.otlp.json', 'utf8');
const hex = (i: number, digits = 16) => i.toString(16).padStart(digits, '0');
const span = (i: number, parent?: number, trace = 1) => ({
  traceId: hex(trace, 32),
  spanId: hex(i),
  parentSpanId: parent && hex(parent),
  name: 'span ' + i,
  startTimeUnixNano: 10 + i,
  endTimeUnixNano: 80 - i,
  attributes: [{ key: 'secret', value: { stringValue: 'do not retain' } }],
  status: { code: 2, message: 'do not retain' },
});
const batch = (...spans: unknown[]) => JSON.stringify({ resourceSpans: [{ scopeSpans: [{ spans }] }] });
const fragment = (...spans: unknown[]) => parseOTLP(batch(...spans));
let receiver: TraceReceiver;
let elapsed: number;
let endpoint: string;
let token: string;
const action = (op: TraceAction) => receiver.request({ workspace, ...op });
const send = (body: string, headers: Record<string, string> = {}, path = endpoint) =>
  fetch(path, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json', ...headers },
    body,
  }).then(async (response) => {
    expect(await response.text()).toBe('{}');
    return response.status;
  });

describe('live trace receiver', () => {
  beforeEach(async () => {
    elapsed = 0;
    receiver = new TraceReceiver(vi.fn(), () => elapsed);
    const state = await action({ kind: 'start' });
    token = state.token!;
    endpoint = state.endpoint!;
  });
  afterEach(() => {
    receiver.close();
    vi.restoreAllMocks();
  });
  it('projects data and restricts the token to explicit start and rotation', async () => {
    expect(endpoint).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/v1\/traces$/);
    expect(token).toMatch(/^[0-9a-f]{64}$/);
    expect(await send(example)).toBe(200);
    const state = await action({ kind: 'status' });
    expect(state).toMatchObject({ traces: 1, spans: 6, errors: 3, evicted: 0, rejected: 0 });
    expect(state.token).toBeUndefined();
    expect(state.recent).toBeUndefined();
    expect(state.capture).toBeUndefined();
    const list = await action({ kind: 'list' });
    expect(list.token).toBeUndefined();
    expect(list.recent?.[0]).toMatchObject({
      service: 'storefront',
      name: 'POST /checkout',
      duration: 120000000n,
    });
    const capture = await action({ kind: 'capture', trace: list.recent![0].id });
    expect(capture.token).toBeUndefined();
    expect(capture.capture).toEqual(parseOTLP(example));
    expect(await send(batch(span(1)))).toBe(200);
    const latest = await action({ kind: 'capture' });
    expect(latest.capture?.[0].spans[0]).not.toHaveProperty('attributes');
    expect(latest.capture?.[0].spans[0].status).toBe('Error');
    expect(capture.capture).toHaveLength(1);
  });
  it('recognizes identical retries across batches and rejects changes beyond the name limit', async () => {
    const prefix = 'a'.repeat(320);
    const original = batch({ ...span(1), name: prefix + 'X' });
    expect(await send(original)).toBe(200);
    expect(await send(original)).toBe(200);
    expect(await send(batch({ ...span(1), name: prefix + 'Y' }))).toBe(400);
    const capture = await action({ kind: 'capture' });
    expect(capture).toMatchObject({ spans: 1, rejected: 1 });
    expect(capture.capture?.[0].spans[0].name).toBe(prefix);
  });
  it('rejects browser requests, wrong endpoints, invalid encodings and malformed exports', async () => {
    expect(await send(example, { Authorization: 'Bearer other' })).toBe(401);
    expect(await send(example, { Origin: 'https://example.invalid' })).toBe(403);
    expect(await send(example, { 'sec-fetch-site': 'same-origin' })).toBe(403);
    expect(await send(example, {}, endpoint + '?v=1')).toBe(403);
    expect(await send(example, { 'Content-Type': 'application/x-protobuf' })).toBe(415);
    expect(await send(example, { 'Content-Encoding': 'gzip' })).toBe(415);
    expect(await send('x'.repeat(512 * 1024 + 1))).toBe(413);
    expect(await send('invalid JSON')).toBe(400);
    expect(await send(batch(span(1)) + '\n' + batch(span(2)))).toBe(400);
    expect(await send(batch(span(1)), { 'Content-Type': 'application/json; charset=utf-8' })).toBe(200);
    expect((await action({ kind: 'list' })).spans).toBe(1);
  });
  it('requires the original workspace and stops retained credentials on rotation, expiry and clear', async () => {
    await expect(receiver.request({ workspace: 'other', kind: 'list' })).rejects.toThrow(/workspace/);
    await expect(action({ kind: 'start' })).rejects.toThrow(/already/);
    await expect(action({ kind: 'capture', trace: 'bad' })).rejects.toThrow(/trace ID/);
    await expect(action({ kind: 'capture', trace: hex(3, 32) })).rejects.toThrow(/no longer/);
    const next = await action({ kind: 'rotate' });
    expect(next.token).not.toBe(token);
    expect(await send(example)).toBe(401);
    token = next.token!;
    expect(await send(example)).toBe(200);
    const date = vi.spyOn(Date, 'now').mockReturnValue(next.expires! + 1);
    expect(await send(example)).toBe(401);
    // Once an upload observes expiry, correcting the clock must not revive the token.
    date.mockRestore();
    expect(await send(example)).toBe(401);
    const expired = await action({ kind: 'status' });
    expect(expired.endpoint).toBeUndefined();
    expect(expired.traces).toBe(1);
    const started = await action({ kind: 'start' });
    endpoint = started.endpoint!;
    expect(await send(example)).toBe(401);
    expect((await action({ kind: 'stop' })).spans).toBe(6);
    await expect(action({ kind: 'rotate' })).rejects.toThrow(/first/);
    await expect(send(example)).rejects.toThrow();
    expect((await action({ kind: 'clear' })).spans).toBe(0);
    receiver.close();
    await expect(receiver.request({ workspace: 'demo', kind: 'start' })).rejects.toThrow();
    expect((await receiver.request({ workspace: 'other', kind: 'list' })).recent).toEqual([]);
  });
  it('discards startup requests interrupted by a workspace change', async () => {
    receiver.close();
    const opening = action({ kind: 'start' });
    receiver.close();
    await expect(opening).rejects.toThrow();
    const status = await receiver.request({ workspace: 'next', kind: 'status' });
    expect(status.endpoint).toBeUndefined();
    expect(status.spans).toBe(0);
  });
  it('accepts a bounded UTF-8 chunked export without padding bytes', async () => {
    const upload = request(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
    });
    const response = once(upload, 'response');
    const payload = Buffer.from(batch({ ...span(1), name: '配送' }));
    for (const byte of payload) upload.write(Buffer.from([byte]));
    upload.end();
    const [result] = await response;
    result.resume();
    expect(result.statusCode).toBe(200);
    expect((await action({ kind: 'list' })).recent?.[0].name).toBe('配送');
  });
  it('revalidates chunked exporter credentials at the end of an upload', async () => {
    const upload = request(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + token,
        Expect: '100-continue',
      },
    });
    const response = once(upload, 'response');
    await once(upload, 'continue');
    upload.write(example.slice(0, 12));
    await action({ kind: 'rotate' });
    upload.end(example.slice(12));
    const [result] = await response;
    result.resume();
    expect(result.statusCode).toBe(401);
    expect((await action({ kind: 'status' })).traces).toBe(0);
  });
  it('bounds the request rate, including bad payloads', async () => {
    const wall = vi.spyOn(Date, 'now').mockReturnValue(Date.now());
    for (let i = 0; i < 12; i++) expect(await send(batch(span(1)))).toBe(200);
    expect(await send(example)).toBe(429);
    expect((await action({ kind: 'status' })).rejected).toBe(1);
    wall.mockReturnValue(Date.now() - 60000);
    elapsed = 1000;
    expect(await send(example)).toBe(200);
  });
  it('shares byte quotas across trace uploads and resets them on restart', async () => {
    const padded = batch(span(1)).padEnd(512 * 1024);
    for (let i = 0; i < 4; i++) expect(await send(padded)).toBe(200);
    expect(await send(example)).toBe(429);
    await action({ kind: 'stop' });
    const next = await action({ kind: 'start' });
    endpoint = next.endpoint!;
    token = next.token!;
    expect(await send(example)).toBe(200);
  });
});

describe('bounded trace assembly', () => {
  it('joins out-of-order fragments, ignores identical retries and preserves old snapshots', () => {
    const store = new TraceBuffer();
    store.append(fragment(span(3, 2)));
    const first = store.capture();
    store.append(fragment(span(2, 1)));
    store.append(fragment(span(1), span(2, 1)));
    expect(store.counts()).toEqual({ spans: 3, traces: 1, errors: 3, evicted: 0 });
    expect(store.capture()[0].spans.map((s) => s.depth)).toEqual([0, 1, 2]);
    expect(first[0].spans[0].depth).toBe(0);
    expect(first[0].missing).toBe(1);
    expect(store.capture()[0].missing).toBe(0);
  });
  it('rejects a conflicting duplicate or a cross-batch cycle atomically', () => {
    const store = new TraceBuffer();
    store.append(fragment(span(1, 2)));
    const before = store.capture();
    expect(() => store.append(fragment(span(8, undefined, 2), span(2, 1)))).toThrow(/cycle/);
    expect(() => store.append(fragment({ ...span(1, 2), name: 'replacement' }))).toThrow(/Conflicting/);
    expect(store.capture()).toEqual(before);
  });
  it('evicts oldest traces and rejects batches that cannot fit', () => {
    const store = new TraceBuffer();
    const data = Array.from({ length: 129 }, (_, i) => span(1, undefined, i + 1));
    expect(() => store.append(fragment(...data))).toThrow(/Too many/);
    store.append(fragment(...data.slice(0, 128)));
    store.append(fragment(data[128]));
    expect(store.counts()).toEqual({ traces: 128, spans: 128, errors: 128, evicted: 1 });
    expect(store.capture()[0].id).toBe(hex(129, 32));
    expect(() => store.capture(hex(1, 32))).toThrow(/no longer/);
    const many = Array.from({ length: 2049 }, (_, i) => ({ ...span(1), spanId: hex(i + 1) }));
    expect(() => store.append(fragment(...many))).toThrow(/exceeds/);
    expect(store.capture()).toHaveLength(128);
  });
});
