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
