import { describe, expect, it } from 'vitest';
import { servicePairs, servicePath, traceFile, routeCandidates } from '../shared/requests';
import { parseOTLP, type RecordedSpan } from '../shared/otlp';
import type { SystemNode } from '../shared/systems';
import type { FleetHit } from '../shared/fleet';
import type { Workspace } from '../shared/platform';
import { continueWorkspace, workspaceSession } from '../renderer/session';
import { captures } from '../renderer/flow/captures';
function group(service: string, rows: [number, number, number?, number?, number?][]) {
  return {
    resource: { attributes: service ? [{ key: 'service.name', value: { stringValue: service } }] : [] },
    scopeSpans: [
      {
        spans: rows.map(([trace, id, parent, duration = 1, status = 1]) => ({
          traceId: trace.toString(16).padStart(32, '0'),
          spanId: id.toString(16).padStart(16, '0'),
          parentSpanId: parent?.toString(16).padStart(16, '0'),
          startTimeUnixNano: '10',
          endTimeUnixNano: String(duration + 10),
          status: { code: status },
        })),
      },
    ],
  };
}
describe('recorded crossings', () => {
  it('joins direct parents in trace scope, ignores missing and unnamed edges and retains repeat visits', () => {
    const traces = parseOTLP(
      JSON.stringify({
        resourceSpans: [
          group('db', [
            [1, 4, 3, 25, 2],
            [2, 4, 3, 5],
            [3, 4, 3, 3],
          ]),
          group('api', [
            [1, 2, 1],
            [1, 3, 2],
            [2, 3],
          ]),
          group('web', [
            [1, 1],
            [1, 5, 4],
          ]),
          group('', [[1, 6, 5]]),
        ],
      }),
    );
    const report = servicePairs(traces);
    expect(report).toMatchObject({ missing: 1, unnamed: 1, services: 3, total: 4 });
    expect(report.rows).toHaveLength(3);
    expect(report.rows[0]).toMatchObject({ from: 'api', to: 'db', p95: 25n, failures: 1 });
    expect(report.rows[0].calls).toHaveLength(2);
    const crossing = report.rows.find((row) => row.from === 'db')!.calls[0];
    expect(servicePath(crossing).map((s) => s.service)).toEqual(['web', 'api', 'db', 'web']);
  });
  it.each([319, 320])(
    'retains different services with %i shared characters in crossings and paths',
    (length) => {
      const prefix = 'x'.repeat(length);
      const traces = parseOTLP(
        JSON.stringify({
          resourceSpans: [
            group(prefix + 'A', [
              [1, 1],
              [1, 2, 1],
              [1, 4, 3],
            ]),
            group(prefix + 'B', [[1, 3, 2]]),
          ],
        }),
      );
      const report = servicePairs(traces);
      expect(report).toMatchObject({ total: 2, services: 2 });
      expect(report.rows).toHaveLength(2);
      const [a, b] = report.rows;
      expect(a.from).not.toEqual(a.to);
      expect(b).toMatchObject({ from: a.to, to: a.from });
      const crossing = report.rows.flatMap((row) => row.calls).find((c) => c.child.id.endsWith('4'))!;
      const names = servicePath(crossing).map(report.serviceLabel);
      expect(names).toEqual([
        report.serviceLabel(crossing.child),
        report.serviceLabel(crossing.parent),
        report.serviceLabel(crossing.child),
      ]);
      if (length === 320) expect(names.join('')).not.toContain(prefix + 'A');
    },
  );

  it('measures child P95 using nearest rank and sorts slowest first without overwriting samples', () => {
    const traces = parseOTLP(
      JSON.stringify({
        resourceSpans: [
          group('a', [[1, 1]]),
          group(
            'b',
            Array.from({ length: 20 }, (_, i) => [1, i + 2, 1, i + 1]),
          ),
        ],
      }),
    );
    const pair = servicePairs(traces).rows[0];
    expect(pair.p95).toBe(19n);
    expect(pair.calls[0].child.duration).toBe(20n);
    expect(traces[0].spans[1].duration).toBe(1n);
  });
  it('avoids following arbitrary URLs, accepting traversal and conflating leaf paths', () => {
    const lookup = traceFile('C:\\deploy\\src\\app.ts?token=secret')!;
    expect(lookup.name).toBe('app.ts');
    expect(lookup.matches({ path: 'src/app.ts' } as FleetHit)).toBe(true);
    expect(lookup.matches({ path: 'other/app.ts' } as FleetHit)).toBe(false);
    expect(traceFile('../app.ts')).toBeUndefined();
    expect(traceFile('%2e%2e%5capp.ts')).toBeUndefined();
    expect(traceFile('x%0a.ts')).toBeUndefined();
    expect(traceFile('src/a%23b.js?foo')?.name).toBe('a#b.js');
    expect(traceFile('unsafe\n.ts')).toBeUndefined();
    expect(traceFile('app.ts')?.matches({ path: 'lib/app.ts' } as FleetHit)).toBe(true);
  });
  it('suggests all matching handlers without crossing a user-selected repository', () => {
    const span = { name: 'GET /api/1?user=unknown' } as RecordedSpan;
    const nodes = ['r0', 'r1'].map(
      (repo) => ({ repo, method: 'GET', kind: 'route', label: '/api/:id' }) as SystemNode,
    );
    const list = [...nodes, { ...nodes[0], dynamic: true }, { ...nodes[0], method: 'PUT' }];
    expect(routeCandidates(span, list, '')).toEqual(nodes);
    expect(routeCandidates(span, list, 'r1')).toEqual([nodes[1]]);
    expect(routeCandidates({ ...span, name: 'GET /api/1/2' }, list, '')).toEqual([]);
  });
  it('only transfers local traces to the same workspace during background refresh', () => {
    const old = { id: 'a', summary: { updated: 1 } } as Workspace,
      next = { ...old },
      other = { ...old, id: 'b' };
    captures.set(old, {
      active: false,
      filename: 'local',
      index: 0,
      selected: 'x',
      offset: 0,
      service: '',
      traces: [],
    });
    continueWorkspace(old, other);
    expect(captures.has(workspaceSession(other))).toBe(false);
    expect(captures.has(workspaceSession({ ...old }))).toBe(false);
    continueWorkspace(old, next);
    expect(captures.get(workspaceSession(next))).toBe(captures.get(old));
    captures.delete(workspaceSession(next));
    expect(captures.has(old)).toBe(false);
  });
});
