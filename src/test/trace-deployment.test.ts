// @vitest-environment node
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, realpathSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { WorkspaceIndex } from '../main/core/index';
import { validate } from '../main/validation';
import { checkTraceSource } from '../main/analysis/traceSource';
import { parseOTLP, joinTrace, type RecordedSpan, type RecordedTrace } from '../shared/otlp';
import { baselineIndex, compareTraces } from '../shared/traceComparison';

it('retains only full, unambiguous resource or span commit IDs and rejects conflicting retries', () => {
  const attr = (value: string, key = 'vcs.ref.head.revision') => ({ key, value: { stringValue: value } });
  const id = 'C'.repeat(40);
  function trace(attrs: ReturnType<typeof attr>[], resource = [attr(id)]) {
    return parseOTLP(
      JSON.stringify({
        resourceSpans: [
          {
            resource: { attributes: resource },
            scopeSpans: [
              {
                spans: [
                  {
                    traceId: 'a'.repeat(32),
                    spanId: 'b'.repeat(16),
                    attributes: attrs,
                    startTimeUnixNano: 1,
                    endTimeUnixNano: 2,
                  },
                ],
              },
            ],
          },
        ],
      }),
    )[0];
  }
  const original = trace([]);
  expect(original.spans[0].revision).toBe(id.toLowerCase());
  expect(trace([attr('a'.repeat(64), 'vcs.repository.ref.revision')], []).spans[0].revision).toBe(
    'a'.repeat(64),
  );
  expect(trace([attr('do-not-retain', 'vcs.revision')]).spans[0].revision).toBeNull();
  expect(trace([attr('main'), attr(id)]).spans[0].revision).toBeNull();
  expect(trace([attr('0'.repeat(40))], []).spans[0].revision).toBeNull();
  expect(trace([attr(id, 'service.version')], []).spans[0].revision).toBeUndefined();
  expect(() => joinTrace(original, trace([attr('b'.repeat(40))]))).toThrow(/Conflicting span IDs/);
});

it(
  'checks a nested indexed path against the recorded commit even when HEAD advanced',
  { timeout: 15000 },
  () => {
    const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'trace-rev-')));
    const dir = join(root, 'sub');
    mkdirSync(dir);
    const index = new WorkspaceIndex(dir, ':memory:');
    const git = (...args: string[]) =>
      execFileSync(
        'git',
        [
          '-C',
          root,
          '-c',
          'core.hooksPath=.disabled',
          '-c',
          'core.autocrlf=false',
          '-c',
          'commit.gpgsign=false',
          '-c',
          'user.name=Trace',
          '-c',
          'user.email=trace@example.org',
          ...args,
        ],
        { encoding: 'utf8' },
      ).trim();
    const commit = () => {
      git('add', '--all');
      git('commit', '-qm', 'test');
      return git('rev-parse', 'HEAD');
    };
    try {
      git('init', '-q');
      writeFileSync(join(root, 'cart.ts'), 'export const wrong = true;');
      const path = 'cart.ts';
      writeFileSync(join(dir, path), 'export const price = 1;\n');
      const revision = commit();
      writeFileSync(join(dir, 'new.ts'), 'export const newPrice = 2;');
      const head = commit();
      writeFileSync(join(dir, path), 'export const price = 1;\r\n');
      index.refresh();
      const q = { type: 'traceSource', path, revision, line: 1 };
      validate(q);
      for (const bad of [
        { path: '../cart.ts' },
        { line: 0 },
        { revision: 'main' },
        { revision: '0'.repeat(40) },
        { revision: '-x' },
        { revision: revision.slice(0, 8) },
      ]) {
        expect(() => validate({ ...q, ...bad })).toThrow();
      }
      expect(checkTraceSource(dir, index, q)).toEqual({ kind: 'deployment', head, outcome: 'match' });
      expect(checkTraceSource(dir, index, { ...q, line: 4 }).outcome).toBe('line');
      expect(checkTraceSource(dir, index, { ...q, path: 'new.ts' }).outcome).toBe('missing');
      expect(checkTraceSource(dir, index, { ...q, revision: 'b'.repeat(40) }).outcome).toBe('unavailable');
      writeFileSync(join(dir, path), 'export const newerPrice = 222;');
      expect(checkTraceSource(dir, index, q).outcome).toBe('stale');
      index.refresh();
      expect(checkTraceSource(dir, index, q).outcome).toBe('changed');
    } finally {
      index.close();
      rmSync(root, { recursive: true, force: true, maxRetries: 3 });
    }
  },
);

function span(
  id: string,
  name: string,
  parent?: string,
  status: RecordedSpan['status'] = 'OK',
): RecordedSpan {
  return { id, name, parent, depth: 0, duration: 10n, start: 0n, status, service: 'checkout' };
}
function capture(...spans: RecordedSpan[]): RecordedTrace {
  return {
    id: spans[0].id,
    spans,
    duration: 10n,
    start: 0n,
    missing: 0,
    errors: spans.filter((s) => s.status === 'Error').length,
  };
}
it('matches by full operation ancestry, groups retries and keeps anonymous spans separate', () => {
  const root = span('root', 'pay');
  const prior = capture(
    root,
    span('before', 'fetch', 'root'),
    span('nested', 'tax', 'before'),
    span('u', 'Unnamed span', 'root'),
  );
  const after = capture(
    span('new', 'pay'),
    span('newNested', 'tax', 'new'),
    span('retry', 'fetch', 'new'),
    span('error', 'fetch', 'new', 'Error'),
    span('unknown', 'Unnamed span', 'new'),
  );
  const comparison = compareTraces(after, prior);
  expect(comparison).toMatchObject({ added: 2, removed: 2, repeated: 1 });
  expect(comparison.rows[0]).toMatchObject({
    errorDelta: 1,
    current: { calls: 2, representative: { id: 'error' } },
    selfDelta: 20n,
    durationDelta: 10n,
  });
  expect(comparison.selected('retry')).toBe(comparison.rows[0]);
  expect(comparison.selected('newNested')?.baseline).toBeUndefined();
  expect(
    baselineIndex(
      [after, capture(span('other', 'unrelated')), capture(span('unset', 'pay', undefined, 'Unset')), prior],
      0,
    ),
  ).toBe(3);
});
it('compares deep traces without recursing or claiming that missing parent calls match', () => {
  const spans = Array.from({ length: 5000 }, (_, i) =>
    span(String(i), 'nested', i ? String(i - 1) : undefined),
  );
  const comparison = compareTraces(capture(...spans), capture(...spans));
  expect(comparison.rows.length).toBe(5000);
  expect(comparison.added).toBe(0);
  const missing = capture(span('a', 'handler', 'missing'), span('b', 'db', 'a'));
  expect(compareTraces(missing, missing)).toMatchObject({ added: 2, removed: 2 });
});
