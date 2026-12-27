import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { parseOTLP } from '../shared/otlp';
import { traceTiming } from '../shared/traceTiming';
import { Recorded } from '../renderer/flow/Recorded';
import { TraceIndicator } from '../renderer/flow/TraceIndicator';
import { captures } from '../renderer/flow/captures';
import type { TraceRequest, TraceSnapshot } from '../shared/telemetry';

const example = parseOTLP(readFileSync('scripts/fixtures/checkout.otlp.json', 'utf8'));
afterEach(() => vi.unstubAllGlobals());

it('calculates exclusive wall time using the union of clipped sibling intervals', () => {
  const trace = example[0];
  const span = (id: string, start: bigint, duration: bigint, parent?: string) => ({
    ...trace.spans[0],
    id,
    start,
    duration,
    parent,
  });
  const timings = traceTiming({
    ...trace,
    spans: [
      span('root', 10n, 100n),
      span('a', 60n, 30n, 'root'),
      span('b', 30n, 40n, 'root'),
      span('c', 95n, 40n, 'root'),
      span('d', 110n, 0n, 'root'),
      span('nested', 63n, 5n, 'a'),
    ],
  });
  expect(timings.get('root')).toEqual({ self: 25n, children: 4, clipped: true });
  expect(timings.get('a')).toEqual({ self: 25n, children: 1, clipped: false });
  expect(timings.get('d')?.self).toBe(0n);
});

it('receives only after consent, protects the token and keeps snapshots stable until explicitly replaced', async () => {
  const session = { id: 'local' };
  const stopped: TraceSnapshot = { errors: 0, rejected: 0, spans: 0, traces: 0, evicted: 0 };
  const sample = {
    name: 'Checkout',
    service: 'web',
    id: example[0].id,
    duration: 1000n,
    missing: 0,
    errors: 3,
    spans: 6,
  };
  const listeners = new Set<(workspace: string) => void>();
  const updated = () =>
    act(async () => {
      for (const listener of listeners) listener('local');
    });
  let state = stopped;
  const request = vi.fn(async (req: TraceRequest): Promise<TraceSnapshot> => {
    expect(req.workspace).toBe(session.id);
    if (req.kind === 'start') {
      state = { ...state, endpoint: 'http://127.0.0.1:31000/v1/traces' };
      return { ...state, token: 'testCredential' };
    }
    if (req.kind === 'stop') state = { ...state, endpoint: undefined };
    if (req.kind === 'capture') return { ...state, capture: example };
    if (req.kind === 'clear') state = stopped;
    return state;
  });
  vi.stubGlobal('yggdrasil', {
    telemetry: {
      request,
      onChange: (fn: (workspace: string) => void) => {
        listeners.add(fn);
        return () => listeners.delete(fn);
      },
    },
  });
  const click = async (text: string) =>
    act(async () => {
      fireEvent.click(screen.getByText(text));
    });
  const go = vi.fn();
  const view = render(
    <>
      <TraceIndicator id={session.id} />
      <Recorded session={session} go={go} />
    </>,
  );
  await click('Live traces');
  expect(request.mock.calls.map(([r]) => r.kind)).toEqual(['status', 'list']);
  await click('Start receiver');
  expect(screen.queryByDisplayValue(/testCredential/)).toBeNull();
  await click('Reveal token');
  expect(screen.getByLabelText('Authorization')).toHaveValue('Bearer testCredential');
  await click('Hide token');
  expect(screen.queryByDisplayValue(/testCredential/)).toBeNull();
  state = { ...state, spans: 6, traces: 1, errors: 3, recent: [sample] };
  await updated();
  expect(captures.has(session)).toBe(false);
  await click('web · Checkout');
  expect(captures.get(session)?.live).toBe(true);
  expect(screen.getByText(/6 of 6 spans/)).toBeInTheDocument();
  await click('Longest self time');
  await waitFor(() => expect(captures.get(session)?.selected).toBe(example[0].spans[4].id));
  await click('Next error');
  expect(captures.get(session)?.selected).toBe(example[0].spans[0].id);
  const saved = captures.get(session);
  await click('Live traces');
  state = {
    ...state,
    spans: 8,
    traces: 2,
    recent: [sample, { ...sample, id: 'new', name: 'Ok', errors: 0 }],
  };
  await updated();
  expect(captures.get(session)).toBe(saved);
  await click('Errors only');
  expect(screen.queryByText('web · Ok')).toBeNull();
  await act(async () => {
    fireEvent.click(screen.getByLabelText('Stop live traces'));
  });
  await updated();
  expect(captures.get(session)).toBe(saved);
  await click('Clear buffer');
  expect(captures.get(session)).toBe(saved);
  await click('Confirm clear');
  expect(captures.has(session)).toBe(false);
  view.unmount();
  expect(listeners.size).toBe(0);
  expect(go).not.toHaveBeenCalled();
}, 15000);

it('hands only matched coordinates and numeric timing context to Auri, rejecting invalid lines and path ambiguity', async () => {
  const session = { id: 'checkout' };
  const span = {
    ...example[0].spans[0],
    name: 'private-work-item',
    service: 'private-service',
    source: { file: '/deploy/cart.ts', line: 4 },
    status: 'Error' as const,
    duration: 78000000n,
  };
  captures.set(session, {
    traces: [{ ...example[0], spans: [span], missing: 0 }],
    live: true,
    filename: 'private-file',
    index: 0,
    service: '',
    offset: 0,
    selected: span.id,
    active: true,
  });
  const ask = vi.fn(),
    go = vi.fn();
  let match = true;
  let lines = 1;
  const query = vi.fn(async (q: { type: string }) => {
    if (q.type === 'search')
      return match ? [{ path: 'cart.ts' }] : [{ path: 'cart.ts' }, { path: 'deploy/cart.ts' }];
    if (q.type === 'detail') return { lines };
    if (q.type === 'source') return ['private source text'];
    throw new Error('unexpected query');
  });
  vi.stubGlobal('yggdrasil', { query });
  render(<Recorded session={session} go={go} ask={ask} />);
  const button = screen.getByText('Investigate span');
  Object.defineProperty(button, 'getClientRects', { value: () => [{ width: 100 }] });
  fireEvent.click(button);
  await screen.findByText('The recorded line is outside the current file.');
  expect(ask).not.toHaveBeenCalled();
  match = false;
  lines = 8;
  fireEvent.click(button);
  await screen.findByText('No unique source match in this workspace.');
  expect(ask).not.toHaveBeenCalled();
  match = true;
  fireEvent.click(button);
  await waitFor(() => expect(ask).toHaveBeenCalledTimes(1));
  expect(ask).toHaveBeenCalledWith('cart.ts', 4, {
    stackText: '',
    runtime: { elapsed: '78 ms', self: '78 ms', status: 'Error', uncertain: false, longest: true },
  });
  expect(JSON.stringify(ask.mock.calls)).not.toMatch(/private|deploy/);
  expect(go).not.toHaveBeenCalled();
}, 15000);

it(
  'compares error and success calls, checks the Git revision on each handoff and discloses only timings',
  { timeout: 15000 },
  async () => {
    const session = { id: 'checkout' };
    const failed = {
      ...example[0].spans[0],
      revision: 'b'.repeat(40),
      name: 'private route',
      service: 'private service',
      source: { file: '/srv/cart.ts', line: 1 },
      duration: 8000000n,
      status: 'Error' as const,
    };
    const baseline = { ...failed, status: 'OK' as const, duration: 2000000n };
    const traces = [
      { ...example[0], spans: [failed], duration: failed.duration, errors: 1 },
      { ...example[0], id: '0'.repeat(31) + '1', spans: [baseline], duration: baseline.duration, errors: 0 },
    ];
    captures.set(session, {
      traces,
      index: 0,
      active: true,
      service: '',
      selected: failed.id,
      offset: 0,
      filename: 'checkout',
    });
    let changed = false;
    const request = vi.fn(async () => ({ kind: 'deployment', outcome: changed ? 'changed' : 'match' }));
    const query = vi.fn(async (q: { type: string }) => {
      if (q.type === 'search') return [{ path: 'cart.ts' }];
      if (q.type === 'detail') return { lines: 4 };
      if (q.type === 'source') return ['private source'];
      throw new Error('Unexpected query');
    });
    vi.stubGlobal('yggdrasil', { query, fleet: { request } });
    const go = vi.fn(),
      ask = vi.fn();
    render(<Recorded session={session} go={go} ask={ask} />);
    fireEvent.click(screen.getByText('Compare traces'));
    expect(screen.getByLabelText('Baseline trace')).toHaveValue('1');
    expect(screen.getByText(/0 → 1 errors/)).toHaveTextContent('+6 ms elapsed');
    fireEvent.click(screen.getByText('Call or error count changed'));
    expect(request).not.toHaveBeenCalled();
    const click = (text: string) => {
      const button = screen.getByText(text);
      Object.defineProperty(button, 'getClientRects', { value: () => [{ width: 100 }], configurable: true });
      fireEvent.click(button);
    };
    click('Check revision');
    await screen.findByText('File and line match the reported revision.', undefined, { timeout: 4000 });
    expect(request).toHaveBeenCalledWith({
      workspace: 'checkout',
      kind: 'deployment',
      alias: 'r0',
      path: 'cart.ts',
      line: 1,
      revision: failed.revision,
    });
    changed = true;
    click('Investigate span');
    await screen.findByText(/This file differs from the reported revision/, undefined, { timeout: 4000 });
    expect(go).not.toHaveBeenCalled();
    expect(ask).not.toHaveBeenCalled();
    changed = false;
    click('Investigate span');
    await waitFor(() => expect(ask).toHaveBeenCalledTimes(1), { timeout: 4000 });
    expect(ask).toHaveBeenCalledWith('cart.ts', 1, {
      stackText: '',
      runtime: {
        elapsed: '8 ms',
        self: '8 ms',
        longest: true,
        uncertain: false,
        status: 'Error',
        sourceChecked: true,
        compared: { status: 'OK', baseline: '2 ms', delta: '+6 ms', selfDelta: '+6 ms' },
      },
    });
    expect(request).toHaveBeenCalledTimes(3);
    expect(JSON.stringify(ask.mock.calls)).not.toContain('private');
    fireEvent.click(screen.getByText('Compare traces'));
    expect(screen.queryByLabelText('Baseline trace')).toBeNull();
  },
);
