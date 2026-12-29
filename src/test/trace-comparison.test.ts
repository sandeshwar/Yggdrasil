// @vitest-environment node
import { expect, it } from 'vitest';
import { parseOTLP } from '../shared/otlp';
import { baselineIndex, compareTraces } from '../shared/traceComparison';

function recording(id: string, operation: string, parent = 'checkout', service = 'web') {
  const current = id === 'a';
  const common = { traceId: id.repeat(32), startTimeUnixNano: 0 };
  const root = { ...common, spanId: '1'.repeat(16), name: parent, endTimeUnixNano: 10_000_000 };
  const child = {
    ...common,
    spanId: '2'.repeat(16),
    parentSpanId: root.spanId,
    name: operation,
    endTimeUnixNano: current ? 9_000_000 : 2_000_000,
    status: { code: current ? 2 : 1 },
  };
  return {
    resource: { attributes: [{ key: 'service.name', value: { stringValue: service } }] },
    scopeSpans: [{ spans: [root, child] }],
  };
}
function imported(...resourceSpans: ReturnType<typeof recording>[]) {
  return structuredClone(parseOTLP(JSON.stringify({ resourceSpans })));
}

it.each([319, 320])('separates operations sharing a %i-character prefix', (length) => {
  const prefix = 'GET /'.padEnd(length, 'a');
  const [current, prior] = imported(recording('a', prefix + 'X'), recording('b', prefix + 'Y'));
  expect(current.spans[1].name).toHaveLength(320);
  const diff = compareTraces(current, prior);
  expect(diff).toMatchObject({ added: 1, removed: 1, repeated: 0 });
  const change = diff.selected(current.spans[1].id)!;
  expect(change.current?.representative.status).toBe('Error');
  expect(change.baseline).toBeUndefined();
  expect(change.durationDelta).toBe(9_000_000n);
});

it('matches identical long names without retaining their suffix in the projected trace', () => {
  const name = 'a'.repeat(320) + 'private suffix'.repeat(1000);
  const [current, prior] = imported(recording('a', name), recording('b', name));
  const projected = JSON.stringify(current.spans[1], (_, v) => (typeof v === 'bigint' ? String(v) : v));
  expect(projected.length).toBeLessThan(1024);
  expect(projected).not.toContain('private suffix');
  const diff = compareTraces(current, prior);
  expect(diff).toMatchObject({ added: 0, removed: 0 });
  expect(diff.selected(current.spans[1].id)).toMatchObject({
    baseline: { representative: { status: 'OK' } },
    durationDelta: 7_000_000n,
  });
});

it.each([
  ['a'.repeat(320), 'a'.repeat(321)],
  ['GET /cart', 'GET\t/cart'],
])('distinguishes an unchanged label from a lossy display of another name', (first, second) => {
  const [current, prior] = imported(recording('a', first), recording('b', second));
  expect(current.spans[1].name).toBe(prior.spans[1].name);
  expect(compareTraces(current, prior)).toMatchObject({ added: 1, removed: 1 });
});

it.each(['service', 'parent'])('keeps descendants and baseline selection distinct by exact %s', (field) => {
  const group = (id: string, suffix: string) => {
    const name = 'a'.repeat(320) + suffix;
    return recording(id, 'child', field === 'parent' ? name : 'checkout', field === 'service' ? name : 'web');
  };
  const traces = imported(group('a', 'X'), group('b', 'Y'), group('c', 'X'));
  expect(compareTraces(traces[0], traces[1])).toMatchObject({ added: 2, removed: 2 });
  expect(baselineIndex(traces, 0)).toBe(2);
});

it.each([9, 11])('chooses by the real root when an orphan starts at %i', (start) => {
  const current = recording('a', 'read');
  const [root, child] = current.scopeSpans[0].spans;
  root.startTimeUnixNano = 10;
  Object.assign(child, { parentSpanId: '9'.repeat(16), startTimeUnixNano: start });
  const traces = imported(current, recording('b', 'child', 'read'), recording('c', 'child', 'checkout'));
  expect(traces[0].missing).toBe(1);
  expect(baselineIndex(traces, 0)).toBe(2);
  // A matching orphan on a candidate must not earn a root match bonus.
  expect(baselineIndex([traces[1], traces[0], traces[2]], 0)).toBe(2);
});
