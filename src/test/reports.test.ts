import { describe, expect, it } from 'vitest';
import type { Detail, Impact } from '../shared/platform.js';
import { createReporter, report, type Finding } from '../shared/reports/index.js';

const detail: Detail = {
  path: 'src/model.ts',
  language: 'TypeScript',
  lines: 120,
  bytes: 1090,
  symbols: [],
  imports: [],
  dependents: [],
};
const impact: Impact = { affected: [], cycle: [], truncated: false };

describe('built-in impact checks', () => {
  it('keeps source evidence for unresolved relative imports and skips packages, URLs and resolved edges', () => {
    const imports = [
      { line: 1, specifier: 'react' },
      { line: 2, specifier: '@team/lib' },
      { line: 3, specifier: 'https://example.org/code.js' },
      { line: 4, specifier: './model', target: 'src/model.ts' },
      { line: 5, specifier: '../absent?key=private' },
      { line: 5, specifier: './other' },
      { line: 10, specifier: './another' },
    ];
    const checks = report({ ...detail, imports }, impact);
    expect(checks).toHaveLength(1);
    expect(checks[0].level).toBe('warning');
    expect(checks[0].description).toContain('../absent');
    expect(checks[0].description).not.toContain('private');
    expect(checks[0].locations).toEqual([
      { path: detail.path, line: 5 },
      { path: detail.path, line: 10 },
    ]);
  });

  it.each([
    ['Python', '..api', 'os'],
    ['Rust', 'crate::config', 'std::io'],
  ])('recognizes explicit local-only syntax for %s', (language, local, external) => {
    const imports = [
      { line: 1, specifier: local },
      { line: 2, specifier: external },
    ];
    expect(report({ ...detail, language, imports }, impact)[0].locations).toEqual([
      { path: detail.path, line: 1 },
    ]);
  });

  it('orders likely tests by distance and opens direct import sites when available', () => {
    const dependents = [{ path: 'src/model.test.ts', line: 18 }];
    const affected = [
      { path: 'src/CacheTests.cs', depth: 4 },
      { path: 'internal/test_db.py', depth: 2 },
      { path: 'src/model.test.ts', depth: 1 },
      { path: 'src/cache_test.go', depth: 3 },
      { path: 'tests/helpers.json', depth: 1 },
      { path: 'src/Contest.java', depth: 2 },
      { path: '__tests__/model.ts', depth: 5 },
      { path: 'src/latest.js', depth: 1 },
    ];
    const [tests] = report({ ...detail, dependents }, { ...impact, affected, truncated: true });
    expect(tests.description).toContain('Only part');
    expect(tests.locations).toEqual([
      { path: 'src/model.test.ts', line: 18 },
      { path: 'internal/test_db.py', line: 1 },
      { path: 'src/cache_test.go', line: 1 },
      { path: 'src/CacheTests.cs', line: 1 },
      { path: '__tests__/model.ts', line: 1 },
    ]);
    expect(affected[0].depth).toBe(4);
  });

  it('samples direct import lines from different folders and excludes test paths', () => {
    const dependents = Array.from({ length: 8 }, (_, i) => ({
      path: 'area' + (i % 3) + '/view' + i + '.ts',
      line: i + 2,
    }));
    expect(
      report(
        {
          ...detail,
          dependents: dependents.slice(1).concat(dependents[1], { path: 'test/file.ts', line: 1 }),
        },
        impact,
      ),
    ).toEqual([]);
    expect(
      report(
        { ...detail, dependents: dependents.map((item) => ({ ...item, path: 'same/' + item.line + '.ts' })) },
        impact,
      ),
    ).toEqual([]);
    const [scope] = report({ ...detail, dependents, truncated: true }, impact);
    expect(scope.description).toContain('at least 3 folders');
    expect(scope.locations).toEqual(dependents.slice(0, 3));
  });

  it('does not repeat cycle and counts already presented in the impact view', () => {
    expect(report(detail, { ...impact, cycle: [detail.path, 'src/api.ts', detail.path] })).toEqual([]);
  });
});

describe('report plugin registry', () => {
  const ok: Finding = {
    level: 'info',
    title: 'Review',
    description: 'Check line 4',
    locations: [{ path: detail.path, line: 4 }],
  };

  it('isolates failures, validates evidence and protects inputs against accidental edits', () => {
    const custom = createReporter([
      { name: '', analyze: () => [ok] },
      {
        name: 'Broken',
        analyze: () => {
          throw new Error('Unavailable');
        },
      },
      {
        name: 'Writes',
        analyze: (file) => {
          file.dependents.push({ path: 'fake', line: 9 });
          return [ok];
        },
      },
      {
        name: 'Invalid',
        analyze: () => [
          { ...ok, title: '' },
          { ...ok, locations: [{ path: '../outside', line: 10 }] },
          { ...ok, locations: [{ path: detail.path, line: 0 }] },
        ],
      },
      { name: 'Working', analyze: () => [ok] },
      { name: 'Working', analyze: () => [ok] },
    ]);
    expect(custom(detail, impact)).toEqual([{ ...ok, plugin: 'Working' }]);
    expect(detail.dependents).toEqual([]);
    expect(Object.isFrozen(detail.dependents)).toBe(false);
  });

  it('keeps the output and location count bounded', () => {
    const custom = createReporter(
      Array.from({ length: 8 }, (_, i) => ({
        name: 'Rule ' + i,
        analyze: () =>
          Array.from({ length: 8 }, () => ({
            ...ok,
            locations: Array.from({ length: 10 }, (_, i) => ({ path: detail.path, line: i + 1 })),
          })),
      })),
    );
    const findings = custom(detail, impact);
    expect(findings).toHaveLength(12);
    expect(findings.filter((item) => item.plugin === 'Rule 0')).toHaveLength(3);
    expect(findings.every((item) => item.locations.length === 5)).toBe(true);
  });
});
