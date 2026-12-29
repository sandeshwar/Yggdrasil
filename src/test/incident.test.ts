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
      'src/order.ts:18:3: error: see /other/App.java:7',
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
      ['src/order.ts', 18],
    ]);
    expect(result.missing).toHaveLength(0);
  });
  it('keeps spaces in stack paths when mapping the frame and ranking the leading hypothesis', async () => {
    const memory = await MemoryIndex.build({
      name: 'app',
      skipped: 0,
      files: new Map([
        ['src/order handler.js', new Blob(['const order = null;\nconsole.log(order.price);\n'])],
        ['lib/handler.js', new Blob(['const ok = 2;\nconsole.log(ok);\n'])],
      ]),
    });
    await memory.loadMeanings();
    const index = api(async (q) => memory.execute(q));
    for (const frame of [
      'at /work/src/order handler.js:2:13',
      'at run (/work/src/order handler.js:2:13)',
      'at file:///work/src/order%20handler.js:2:13',
      'at async C:\\build dir\\src\\order handler.js:2:13',
      'src/order handler.js:2',
    ]) {
      const log = "TypeError: Cannot read properties of null (reading 'price')\n    " + frame;
      const { incident } = await traceFailure(index, { log, history: false }, signal, () => {});
      const target = { path: 'src/order handler.js', line: 2 };
      expect(incident.locations.frames, frame).toEqual([{ ...target, row: 2, kind: 'Stack' }]);
      expect(incident.hypotheses[0], frame).toMatchObject(target);
    }
  });
  it('never falls back to the last word of an ambiguous or unmatched stack path', async () => {
    const index = locations(['lib/handler.js', 'a/order handler.js', 'b/order handler.js']);
    const parsed = parseIncident('at order handler.js:2:13\nat /missing/order handler.js:3:13');
    const result = await mapFrames(index, parsed, signal);
    expect(result.frames).toEqual([]);
    expect(result.missing).toEqual([
      { row: 1, reason: expect.stringMatching(/ambiguous.*project-relative path/i) },
      { row: 2, reason: 'No matching indexed path' },
    ]);
  });
  it.each(['#', '?'])('keeps an encoded %s in a filename distinct from a URL suffix', async (char) => {
    const draft = 'src/regular.mjs' + char + 'draft.mjs';
    const other = 'src/regular.mjs';
    const memory = await MemoryIndex.build({
      name: 'app',
      skipped: 0,
      files: new Map([
        [draft, new Blob(['throw new Error("draft")'])],
        [other, new Blob(['export const ok=true;'])],
      ]),
    });
    await memory.loadMeanings();
    const index = api(async (q) => memory.execute(q));
    const log =
      'Error: draft\n    at file:///work/src/regular.mjs' + encodeURIComponent(char) + 'draft.mjs:1:7';
    const { incident } = await traceFailure(index, { log, history: false }, signal, () => {});
    expect(incident.locations.frames).toEqual([{ path: draft, line: 1, row: 2, kind: 'Stack' }]);
    expect(incident.hypotheses[0]).toMatchObject({ path: draft, line: 1 });
    const parsed = parseIncident('at file:///work/src/regular.mjs' + char + 'fragment:1:7');
    expect((await mapFrames(index, parsed, signal)).frames[0].path).toBe(other);
  });

  it('deduplicates recursive Python tracebacks starting with the innermost occurrence', async () => {
    const memory = await MemoryIndex.build({
      name: 'app',
      skipped: 0,
      files: new Map([
        [
          'src/cycle.py',
          new Blob([
            'def step(n):\n    return (advance if n else None)(n)\ndef advance(n):\n    return step(n-1)\nstep(1)',
          ]),
        ],
      ]),
    });
    await memory.loadMeanings();
    const log = [
      'Traceback (most recent call last):',
      ...[5, 2, 4, 2].map((line) => '  File "/work/src/cycle.py", line ' + line + ', in step'),
      "TypeError: 'NoneType' object is not callable",
    ].join('\n');
    const { incident } = await traceFailure(
      api(async (q) => memory.execute(q)),
      { log, history: false },
      signal,
      () => {},
    );
    expect(incident.locations.frames.map((f) => [f.line, f.row])).toEqual([
      [2, 5],
      [4, 4],
      [5, 2],
    ]);
    expect(incident.hypotheses[0]).toMatchObject({ path: 'src/cycle.py', line: 2 });
    expect(parseIncident('at src/a.js:2\nat src/a.js:4\nat src/a.js:2').frames.map((f) => f.row)).toEqual([
      1, 2,
    ]);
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
      'Ambiguous filename. Include a project-relative path.',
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
