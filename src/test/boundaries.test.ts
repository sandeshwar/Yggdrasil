// @vitest-environment node
import { expect, it } from 'vitest';
import { checkBoundaries, parseBoundaries, validBoundaries, type BoundaryPolicy } from '../shared/boundaries';
import { validate } from '../main/validation';

const rule = { id: 'private-store', from: 'ui', to: 'data', allow: ['data/public'], excludeTypes: true };
const policy: BoundaryPolicy = {
  version: 1,
  rules: [rule, { id: 'api', from: 'ui/page.ts', to: 'data/a.ts', severity: 'warning' }],
};
const files = [
  'ui/page.ts',
  'ui-other/page.ts',
  'data/a.ts',
  'data/public/list.ts',
  'data/publicity/x.ts',
  'data-old/a.ts',
].map((path) => ({ path }));
const link = { from: 'ui/page.ts', to: 'data/a.ts', line: 1, typeOnly: false };

it('checks directed imports once per matching rule and respects exact folders and type-only filters', () => {
  const edges = [
    link,
    { ...link, typeOnly: true, line: 2 },
    { ...link, to: 'data/public/list.ts' },
    { ...link, to: 'data/publicity/x.ts' },
    { ...link, from: 'ui-other/page.ts' },
    { ...link, to: 'data-old/a.ts' },
    { ...link, from: 'data/a.ts', to: 'ui/page.ts' },
  ];
  const result = checkBoundaries(files, edges, policy);
  expect(result).toMatchObject({
    files: 6,
    imports: 7,
    warnings: 2,
    errors: 2,
    partial: false,
    missing: [],
    rules: [
      { id: 'private-store', violations: 2, allowed: 1 },
      { id: 'api', violations: 2, allowed: 0 },
    ],
  });
  expect(result.findings).toContainEqual({
    ...link,
    id: 'api',
    severity: 'warning',
    typeOnly: true,
    line: 2,
  });
  expect(result.findings).toContainEqual({
    ...link,
    to: 'data/publicity/x.ts',
    id: 'private-store',
    severity: 'error',
  });
});

it('fails closed on missing scopes and index warnings, while clipping detail never hides counts', () => {
  expect(checkBoundaries(files.slice(0, 3), [link], policy)).toMatchObject({
    partial: true,
    missing: ['data/public'],
  });
  expect(checkBoundaries(files, [], policy, 1)).toMatchObject({ partial: true, indexWarnings: 1 });
  const report = checkBoundaries(
    files,
    Array.from({ length: 300 }, () => link),
    policy,
  );
  expect(report.findings).toHaveLength(200);
  expect(report.errors).toBe(300);
  expect(report.warnings).toBe(300);
  expect(report.partial).toBe(false);
});

it('accepts only declarative, bounded policies across both CLI and IPC', () => {
  const request = { type: 'boundaries', policy };
  expect(() => validate(request)).not.toThrow();
  expect(parseBoundaries(JSON.stringify(policy))).toEqual(policy);
  expect(() => parseBoundaries(' '.repeat(65537))).toThrow(/64 KiB/);
  expect(() => parseBoundaries('{')).toThrow(/JSON/);
  const bad: unknown[] = [
    null,
    {},
    { ...policy, version: 2 },
    { ...policy, execute: 'bad' },
    { version: 1, rules: [] },
    { version: 1, rules: [rule, rule] },
    { version: 1, rules: Array.from({ length: 65 }, (_, i) => ({ ...rule, id: String(i) })) },
    ...[
      { allow: ['data'] },
      { allow: ['unrelated'] },
      { id: 'space here' },
      { from: '../out' },
      { to: '*' },
      { from: '/absolute' },
      { from: 'C:\\source' },
      { excludeTypes: 'false' },
      { severity: 'off' },
      { from: 'src\u202e/a' },
      { mispelled: 'field' },
    ].map((p) => ({ version: 1, rules: [{ ...rule, ...p }] })),
  ];
  for (const item of bad) {
    expect(validBoundaries(item)).toBe(false);
    expect(() => validate({ ...request, policy: item })).toThrow();
  }
});
