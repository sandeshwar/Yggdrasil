// @vitest-environment node
import { describe, it, expect, vi } from 'vitest';
import { mapFrames, parseIncident, classifyFailure, frameLimit, incidentLimit } from '../shared/incident';
import { failureRoute, type CallTarget, type RouteStep } from '../renderer/assistant/route';
import { localize } from '../renderer/assistant/localize';
import { traceFailure } from '../renderer/assistant/failure';
import type { Platform, Query } from '../shared/platform';
import { MemoryIndex } from '../renderer/browser/memory';

const signal = new AbortController().signal;
function api(query: (q: Query) => Promise<unknown>) {
  return { query } as Pick<Platform, 'query'>;
}
function locations(paths: string[]) {
  return api(async (q) => {
    if (q.type === 'search') return paths.filter((p) => p.includes(q.query)).map((path) => ({ path }));
    if (q.type === 'detail' && paths.includes(q.path)) return { lines: 20 };
    throw new Error('Unexpected query');
  });
}
describe('local failure evidence', () => {
  it('recognizes stack frames and CI diagnostic coordinates without executing input', async () => {
    const log = [
      'TypeError: Cannot read properties of undefined',
      '    at total (file:///root/shop/src/order.ts:3:10)',
      '::error file=lib/price.ts,line=2,col=7::invalid checkout',
      'src/order.ts(4,10): error TS1000: invalid expression',
      'service/account.go:17:22: error: parse',
      '    at shop.main(App.java:5)',
      '  at invoke (C:\\build\\service\\account.go:8:9)',
      '  --> src/lib.rs:12:6',
    ].join('\n');
    const parsed = parseIncident(log);
    expect(classifyFailure(parsed.query).label).toBe('Missing value');
    const result = await mapFrames(
      locations(['src/order.ts', 'lib/price.ts', 'service/account.go', 'App.java', 'src/lib.rs']),
      parsed,
      signal,
    );
    expect(result.frames.map((f) => [f.path, f.line])).toEqual([
      ['src/order.ts', 3],
      ['lib/price.ts', 2],
      ['src/order.ts', 4],
      ['service/account.go', 17],
      ['App.java', 5],
      ['service/account.go', 8],
      ['src/lib.rs', 12],
    ]);
    expect(result.missing).toHaveLength(0);
  });
  it('starts with the innermost Python frame and preserves the original row numbers', async () => {
    const parsed = parseIncident(
      'Traceback (most recent call last):\n  File "/srv/task.py", line 5, in run\n  File "/srv/db.py", line 2, in connect\nTimeoutError: request failed',
    );
    expect(parsed.frames.map((f) => f.row)).toEqual([3, 2]);
    expect(classifyFailure(parsed.query).label).toBe('Timeout');
  });
  it('refuses ambiguous, traversing, partial and stale locations', async () => {
    const paths = [
      'web/cart.ts',
      'api/cart.ts',
      'db.py',
      ...Array.from({ length: 80 }, (_, i) => i + '/data.ts'),
    ];
    const parsed = parseIncident(
      [
        'cart.ts:1',
        '../db.py:2',
        'db.py:21',
        'data.ts:4',
        'missing.js:5',
        'file:///work/%2e%2e/db.py:1',
      ].join('\n'),
    );
    const result = await mapFrames(locations(paths), parsed, signal);
    expect(result.frames).toEqual([]);
    expect(result.missing.map((f) => f.reason)).toEqual([
      'Ambiguous filename',
      'Unsupported path or line',
      'Line outside the indexed file',
      'File search reached its limit',
      'No matching indexed path',
      'Unsupported path or line',
    ]);
  });
  it('bounds fan-out, rejects oversized logs and respects cancellation before the next query', async () => {
    expect(() => parseIncident('x'.repeat(incidentLimit + 1))).toThrow('16,000');
    const input = parseIncident(Array.from({ length: 80 }, (_, i) => 'test.ts:' + (i + 1)).join('\n'));
    expect(input.frames).toHaveLength(frameLimit);
    expect(input.limited).toBe(true);
    const controller = new AbortController();
    const query = vi.fn(async () => {
      controller.abort();
      return [{ path: 'test.ts' }];
    });
    await expect(mapFrames(api(query), input, controller.signal)).rejects.toThrow();
    expect(query).toHaveBeenCalledTimes(1);
  });
  it('prioritizes reported lines and cites nearby edits, callers and a regression test without returning a raw log', async () => {
    const memory = await MemoryIndex.build({
      name: 'app',
      skipped: 0,
      files: new Map(
        Object.entries({
          'cart.ts': "import {tax} from './tax';\nexport function charge(order){return tax(order)}",
          'tax.ts': 'export function tax(order){\n  return order.total * 0.1;\n}',
          'tests/cart.test.ts': "import {charge} from '../cart';\ncharge({total:1});",
        }).map(([path, source]) => [path, new Blob([source])]),
      ),
    });
    await memory.loadMeanings();
    const controller = vi.fn(async (q: Query) => {
      if (q.type === 'history') return [{ hash: 'a'.repeat(40) }];
      if (q.type === 'compare') return { rows: [{ type: 'add', after: 2 }] };
      return memory.execute(q);
    });
    const log =
      'TypeError: Cannot read properties of undefined (reading total) build token 8276-PRIVATE\n at tax (/srv/tax.ts:2:7)\n at charge (/srv/cart.ts:2:38)';
    const report = await traceFailure(api(controller), { log, history: true }, signal, () => {});
    expect(report.evidence.slice(0, 2).map((item) => [item.path, item.line])).toEqual([
      ['tax.ts', 2],
      ['cart.ts', 2],
    ]);
    expect(report.incident.recent[0]).toMatchObject({ path: 'tax.ts', line: 2 });
    expect(
      report.incident.values.some((item) => item.path === 'cart.ts' && item.text.includes('Possible input')),
    ).toBe(true);
    expect(report.incident.hypotheses[0].path).toBe('tax.ts');
    expect(report.incident.route).toContainEqual(
      expect.objectContaining({
        path: 'cart.ts',
        line: 2,
        to: 'tax.ts',
      }),
    );
    expect(report.incident.checks.some((check) => check.path === 'tests/cart.test.ts')).toBe(true);
    expect(report.trail.some((item) => item.text.includes('charge calls tax'))).toBe(true);
    expect(JSON.stringify(report)).not.toContain('8276-PRIVATE');
    expect(controller.mock.calls.length).toBeLessThanOrEqual(45);
    const semantic = await traceFailure(
      api(controller),
      { log, history: false, compiler: true },
      signal,
      () => {},
    );
    expect(semantic.steps.some((item) => item.includes('Checking TypeScript bindings across'))).toBe(true);
    expect(semantic.incident.route.some((link) => link.call.compiler && link.path === 'cart.ts')).toBe(true);
  }, 30000);
});

it('localizes a specific statement from a distant declaration and bounds wide scans', () => {
  const lines = [
    'export function invoiceTotal(invoice) {',
    '// posting a deferred discount should reduce debit',
    ...Array(45).fill(''),
    ' if (invoice.deferred) {',
    '  return debit - invoice.discount;',
    ' }',
    '}',
  ];
  const hint = localize('Invoice missing deferred discount on debit', lines, 202, 202);
  expect(hint?.line).toBe(250);
  expect(hint?.kind).toBe('Return statement');
  expect(JSON.stringify(hint)).not.toMatch(/discount|debit/);
  expect(localize('debit', Array(500).fill('').concat('return debit'), 1, 1)).toBeUndefined();
  expect(localize('debit', ['// debit', 'import debit from "./debit"'], 1, 1)).toBeUndefined();
});

it('keeps inferred lines inside a precise excerpt and preserves explicit coordinates over guesses', async () => {
  const memory = await MemoryIndex.build({
    name: 'demo',
    skipped: 0,
    files: new Map([
      [
        'discount.ts',
        new Blob([
          [
            'export function discount(invoice) {',
            ' // unrelated-marker',
            ...Array(30).fill(''),
            ' return invoice.discounts - invoice.deposit;',
            '}',
          ].join('\n'),
        ]),
      ],
    ]),
  });
  await memory.loadMeanings();
  const index = api(async (q: Query) => memory.execute(q));
  const input = 'Missing deposit on discount';
  const inferred = await traceFailure(index, { log: input, history: false }, signal, () => {});
  expect(inferred.incident.hypotheses[0]).toMatchObject({ path: 'discount.ts', line: 33 });
  expect(inferred.evidence[0].sample.text).not.toContain('unrelated-marker');
  expect(inferred.evidence[0].sample.text).toContain('return invoice.discounts');
  const pinned = await traceFailure(
    index,
    { log: input + '\\n at checkout (discount.ts:1)', history: false },
    signal,
    () => {},
  );
  expect(pinned.incident.hypotheses[0].line).toBe(1);
  expect(pinned.evidence[0].statement).toBeUndefined();
}, 30000);

it('builds a connected route without jumping between functions in a file or repeating a cycle', () => {
  const node = (id: string, line: number): CallTarget => ({ id, path: 'lib.ts', line, end: line + 3 });
  const link = (from: CallTarget, to: CallTarget): RouteStep => ({
    path: from.path,
    line: from.line + 1,
    call: { from, to, compiler: false },
    text: from.id + ' to ' + to.id,
  });
  const root = node('root', 8),
    unrelated = node('other', 13),
    caller = node('caller', 20),
    child = node('child', 25);
  const trail = [link(unrelated, child), link(root, child), link(child, root), link(caller, root)];
  expect(
    failureRoute({ path: 'lib.ts', line: 10 }, [{ path: 'lib.ts', line: 21 }], trail).map((e) => e.text),
  ).toEqual(['caller to root', 'root to child']);
  expect(failureRoute({ path: 'lib.ts', line: 4 }, [], trail)).toEqual([]);
});
