import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { parseOTLP, MAX_TRACE_BYTES } from '../shared/otlp';
import { Recorded, recordedActive } from '../renderer/flow/Recorded';

const example = readFileSync('scripts/fixtures/checkout.otlp.json', 'utf8');
const base = {
  traceId: 'f'.repeat(32),
  spanId: 'a'.repeat(16),
  name: 'run',
  startTimeUnixNano: '1773333333333333333',
  endTimeUnixNano: '1773333333333333334',
};
function request(...spans: unknown[]) {
  return JSON.stringify({ resourceSpans: [{ scopeSpans: [{ spans }] }] });
}

describe('OTLP trace import', () => {
  it('restores nested spans and sibling order across service blocks with exact nanosecond arithmetic', () => {
    const [trace] = parseOTLP(example);
    expect(trace.duration).toBe(120_000_000n);
    expect(trace.errors).toBe(3);
    expect(trace.spans.map((s) => [s.name, s.depth, s.service])).toEqual([
      ['POST /checkout', 0, 'storefront'],
      ['render summary', 1, 'storefront'],
      ['authorize', 1, 'payments'],
      ['check policy', 2, 'payments'],
      ['submit payment', 2, 'payments'],
      ['render error', 1, 'storefront'],
    ]);
    expect(trace.spans[0].source).toEqual({ file: 'src/App.tsx', line: 10 });
    expect(trace.spans[5].duration).toBe(9_899_999n);
  });
  it('groups newline-delimited batches, isolates repeated span IDs by trace and flags missing parents', () => {
    const child = { ...base, spanId: 'b'.repeat(16), parentSpanId: base.spanId };
    const missing = { ...child, traceId: 'c'.repeat(32) };
    const data = parseOTLP(request(child, missing) + '\n' + request(base) + '\n');
    expect(data).toHaveLength(2);
    expect(data[0].missing).toBe(0);
    expect(data[0].spans[1].depth).toBe(1);
    expect(data[0].duration).toBe(1n);
    expect(data[1].missing).toBe(1);
    expect(data[1].spans[0].depth).toBe(0);
  });
  it('accepts older source attributes but drops secrets and arbitrary status messages', () => {
    const [trace] = parseOTLP(
      request({
        ...base,
        status: { code: 2, message: 'private' },
        attributes: [
          { key: 'code.filepath', value: { stringValue: 'demo.ts' } },
          { key: 'code.lineno', value: { intValue: 45 } },
          { key: 'db.statement', value: { stringValue: 'private' } },
        ],
      }),
    );
    expect(trace.spans[0]).toEqual({
      id: base.spanId,
      parent: undefined,
      depth: 0,
      service: 'Unknown service',
      status: 'Error',
      name: 'run',
      start: 1773333333333333333n,
      duration: 1n,
      source: { file: 'demo.ts', line: 45 },
    });
  });
  it('rejects corrupt traces without leaking JSON fragments', () => {
    expect(() => parseOTLP('secret })).')).toThrow(/^Invalid JSON/);
    expect(() => parseOTLP(request(base, base))).toThrow(/Duplicate/);
    expect(() => parseOTLP(request({ ...base, parentSpanId: base.spanId }))).toThrow(/cycle/);
    expect(() => parseOTLP(request({ ...base, startTimeUnixNano: '1773333333333333335' }))).toThrow(/before/);
    expect(() => parseOTLP(request({ ...base, startTimeUnixNano: 1773333333333333333 }))).toThrow(
      /precision/,
    );
    expect(() => parseOTLP(request({ ...base, endTimeUnixNano: '18446744073709551616' }))).toThrow(
      /nanoseconds/,
    );
    expect(() => parseOTLP(request({ ...base, traceId: '0'.repeat(32) }))).toThrow(/nonzero/);
    expect(() => parseOTLP(request({ ...base, parentSpanId: 'bad' }))).toThrow(/span IDs/);
    expect(() => parseOTLP(request({ ...base, status: { code: 3 } }))).toThrow(/status/);
    expect(() => parseOTLP(request())).toThrow(/No OTLP spans/);
    expect(() => parseOTLP(' '.repeat(MAX_TRACE_BYTES + 1))).toThrow(/8 MiB/);
  });
  it('handles a deep chain iteratively and rejects the first over-budget span', () => {
    const chain = Array.from({ length: 10_001 }, (_, i) => ({
      ...base,
      spanId: (i + 1).toString(16).padStart(16, '0'),
      parentSpanId: i ? i.toString(16).padStart(16, '0') : undefined,
    }));
    expect(parseOTLP(request(...chain.slice(0, 1000)))[0].spans[999].depth).toBe(999);
    expect(() => parseOTLP(request(...chain))).toThrow(/10,000 spans/);
  });
});

afterEach(() => vi.unstubAllGlobals());

it('filters services, reveals a parent, restores the active file after navigation and clears it', () => {
  const session = {};
  const jobs: MockWorker[] = [];
  class MockWorker {
    onmessage!: (payload: unknown) => void;
    terminate = vi.fn();
    postMessage() {
      jobs.push(this);
    }
  }
  vi.stubGlobal('Worker', MockWorker);
  const go = vi.fn();
  const mount = () => render(<Recorded session={session} go={go} />);
  const panel = mount();
  const select = () =>
    fireEvent.change(screen.getByLabelText('Open OTLP trace'), {
      target: { files: [new File([example], 'example.json')] },
    });
  const finish = (index: number) =>
    act(() => jobs[index].onmessage({ data: { traces: parseOTLP(example) } }));
  select();
  finish(0);
  expect(jobs[0].terminate).toHaveBeenCalledOnce();
  expect(screen.getByText(/6 of 6 spans/)).toBeInTheDocument();
  expect(screen.getByTitle('src/App.tsx · L10')).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('Service'), { target: { value: 'payments' } });
  expect(screen.getByText(/3 of 6 spans/)).toBeInTheDocument();
  expect(screen.queryByText('Ask Auri')).toBeNull();
  fireEvent.click(screen.getByText('Parent span'));
  expect(screen.getByText(/6 of 6 spans/)).toBeInTheDocument();
  panel.unmount();
  expect(recordedActive({})).toBe(false);
  expect(recordedActive(session)).toBe(true);
  mount();
  expect(screen.getByText(/6 of 6 spans/)).toBeInTheDocument();
  select();
  fireEvent.click(screen.getByText('Clear trace'));
  finish(1);
  expect(recordedActive(session)).toBe(false);
  expect(screen.queryByText(/6 of 6 spans/)).toBeNull();
});

it('opens Auri only for a unique recorded source match, without forwarding span data', async () => {
  const go = vi.fn();
  const old = window.yggdrasil;
  const query = vi
    .fn()
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce([{ path: 'src/App.tsx', line: 1, kind: 'TypeScript', label: 'App.tsx' }]);
  Object.defineProperty(window, 'yggdrasil', { value: { query }, configurable: true });
  class MockWorker {
    onmessage!: (payload: unknown) => void;
    terminate = vi.fn();
    postMessage() {
      this.onmessage({ data: { traces: parseOTLP(example) } });
    }
  }
  vi.stubGlobal('Worker', MockWorker);
  try {
    render(<Recorded session={{}} go={go} />);
    fireEvent.change(screen.getByLabelText('Open OTLP trace'), {
      target: { files: [new File([example], 'trace.json')] },
    });
    expect(query).not.toHaveBeenCalled();
    const ask = screen.getByText('Ask Auri');
    vi.spyOn(ask, 'getClientRects').mockReturnValue({ length: 1 } as DOMRectList);
    await act(async () => {
      fireEvent.click(ask);
    });
    expect(screen.getByText('No unique source match in this workspace.')).toBeInTheDocument();
    expect(go).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.click(ask);
    });
    expect(go.mock.calls).toEqual([['src/App.tsx', 'Assist', 10]]);
    expect(query.mock.calls).toEqual([
      [{ type: 'search', mode: 'files', query: 'App.tsx' }],
      [{ type: 'search', mode: 'files', query: 'App.tsx' }],
    ]);
  } finally {
    Object.defineProperty(window, 'yggdrasil', { value: old, configurable: true });
  }
});
