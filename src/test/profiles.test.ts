import { describe, expect, it } from 'vitest';
import { MAX_PROFILE_BYTES, parseProfile } from '../shared/profiles.js';

const parse = (input: unknown) => parseProfile(JSON.stringify(input));
const node = (id: number, functionName: string, children: number[] = []) => ({
  id,
  children,
  callFrame: { functionName, url: 'file:///project/src/api.ts', lineNumber: 4 },
});
const v8 = {
  nodes: [
    node(4, 'parse'),
    node(1, '(root)', [2, 5]),
    node(2, 'work', [3]),
    node(3, 'work', [4]),
    node(5, 'parse'),
  ],
  samples: [4, 3, 2, 5, 4],
  timeDeltas: [3000, 1000, 2000, 3000, 1000],
};
const speed = {
  shared: {
    frames: ['first', 'second', 'shared', 'a', 'b'].map((name) => ({ name, file: 'src/core.py', line: 11 })),
  },
  profiles: [
    {
      name: 'Program',
      type: 'sampled',
      unit: 'microseconds',
      samples: [
        [0, 2, 3],
        [0, 2, 4],
        [1, 2],
        [0, 2, 3],
      ],
      weights: [1000, 3000, 4000, 1000],
    },
  ],
};

describe('V8 CPU profiles', () => {
  it('computes bottom-up self and inclusive time, preserving recursion only in stacks', () => {
    const result = parse(v8);
    expect(result).toMatchObject({ format: 'V8', unit: 'ms', total: 10, samples: 5, warnings: [] });
    expect(result.rows.map((row) => [row.name, row.self, row.total])).toEqual([
      ['parse', 7, 7],
      ['work', 3, 7],
      ['(root)', 0, 10],
    ]);
    expect(result.rows[0].stack.map((row) => row.name)).toEqual(['(root)', 'work', 'work']);
    expect(result.rows[0]).toMatchObject({ file: 'file:///project/src/api.ts', line: 5 });
    expect(result.rows[1].stack.map((row) => row.name)).toEqual(['(root)']);
    expect(result.flames[0].path.map((frame) => frame.name)).toEqual(['(root)', 'work', 'work', 'parse']);
    expect(result.flames.map((row) => row.value)).toEqual([4, 3, 2, 1]);
    expect(result.rows.reduce((n, row) => n + row.self, 0)).toBe(result.total);
  });

  it('uses sample counts or hit counts when deltas are unavailable', () => {
    const result = parse({ nodes: v8.nodes, samples: v8.samples });
    expect(result).toMatchObject({ unit: 'samples', total: 5, samples: 5 });
    expect(result.warnings).toHaveLength(1);
    const hit = parse({ nodes: [{ ...node(1, 'fallback'), hitCount: 15 }] });
    expect(hit).toMatchObject({ unit: 'samples', total: 15, samples: 15 });
    expect(hit.rows[0].self).toBe(15);
  });

  it('treats opaque URLs as strings and preserves unknown line positions', () => {
    const url = 'https://example.invalid/script.js';
    const result = parseProfile(
      '\uFEFF' +
        JSON.stringify({
          nodes: [{ id: 1, callFrame: { functionName: '', url, lineNumber: -1 } }],
          samples: [1],
        }),
    );
    expect(result.rows[0]).toMatchObject({ name: '(anonymous)', file: url, line: 0 });
  });

  it.each([
    [{ nodes: [node(1, 'A'), node(1, 'B')] }, /Duplicate/],
    [{ nodes: [node(1, 'A', [3])] }, /Unknown/],
    [{ nodes: [node(1, 'A', [2]), node(2, 'B', [1])] }, /Cyclic/],
    [{ nodes: [node(1, 'A', [2]), node(2, 'B'), node(3, 'C', [2])] }, /multiple parents/],
    [{ ...v8, samples: [1] }, /differ in length/],
    [{ nodes: v8.nodes, samples: [42] }, /Unknown/],
    [{ ...v8, timeDeltas: [1, 1, 1, 1, -1] }, /nonnegative/],
  ])('rejects malformed V8 tree or samples %#', (data, message) => {
    expect(() => parse(data)).toThrow(message);
  });

  it('checks path depth without a recursive descent', () => {
    const chain = Array.from({ length: 513 }, (_, i) => node(i, 'fn', i === 0 ? [] : [i - 1]));
    expect(() => parse({ nodes: chain, samples: [512] })).toThrow(/512 frames/);
  });
});

describe('Speedscope sampled profiles', () => {
  it('chooses the most expensive aggregate caller context instead of a single terminal sample', () => {
    const result = parse(speed);
    expect(result).toMatchObject({ format: 'Speedscope', name: 'Program', unit: 'ms', total: 9, samples: 4 });
    expect(result.rows[0]).toMatchObject({
      name: 'shared',
      self: 4,
      total: 9,
      line: 11,
      file: 'src/core.py',
    });
    expect(result.rows[0].stack.map((row) => row.name)).toEqual(['first']);
    expect(result.flames.map((stack) => stack.value)).toEqual([4, 3, 2]);
  });

  it('handles recursion and empty samples without losing weights', () => {
    const result = parse({ ...speed, profiles: [{ type: 'sampled', samples: [[1, 1, 1], [], [1]] }] });
    expect(result).toMatchObject({ total: 3, samples: 3, unit: 'samples' });
    expect(result.rows.map((row) => [row.name, row.self, row.total])).toEqual([
      ['second', 2, 2],
      ['(no stack)', 1, 1],
    ]);
  });

  it.each([
    ['seconds', 2000, 'ms'],
    ['nanoseconds', 0.000002, 'ms'],
    ['milliseconds', 2, 'ms'],
    ['bytes', 2, 'bytes'],
    ['none', 2, 'none'],
  ])('normalizes %s units', (unit, total, expected) => {
    const profile = { type: 'sampled', unit, samples: [[0]], weights: [2] };
    const result = parse({ ...speed, profiles: [profile] });
    expect(result).toMatchObject({ unit: expected, total });
  });

  it('prefers an active sampled profile and reports omitted recordings', () => {
    const profiles = [...speed.profiles, { ...speed.profiles[0], name: 'Focus' }];
    const result = parse({ ...speed, profiles, activeProfileIndex: 1 });
    expect(result.name).toBe('Focus');
    expect(result.warnings).toHaveLength(1);
    const fallback = parse({ ...speed, profiles: [{ type: 'evented' }, ...profiles] });
    expect(fallback.name).toBe('Program');
  });

  it.each([
    [{ type: 'evented' }, /sampled/],
    [{ samples: [[99]] }, /Unknown/],
    [{ samples: [[-1]] }, /Invalid/],
    [{ samples: [[0]], weights: [-1] }, /nonnegative/],
    [{ samples: [[0]], weights: [0] }, /positive/],
    [{ samples: [[0]], weights: [1], unit: 'invalid' }, /unit/],
    [{ samples: [[0]], weights: [] }, /differ in length/],
    [{ samples: [Array(513).fill(0)] }, /Too many/],
  ])('rejects malformed or unsupported samples %#', (fields, message) => {
    expect(() => parse({ ...speed, profiles: [{ type: 'sampled', ...fields }] })).toThrow(message);
  });
});

describe('profile limits', () => {
  it('rejects oversized input, invalid JSON and unknown formats', () => {
    expect(() => parseProfile(' '.repeat(MAX_PROFILE_BYTES + 1))).toThrow(/16 MiB/);
    expect(() => parseProfile('['.repeat(65))).toThrow(/too complex/);
    expect(() => parseProfile('{invalid')).toThrow(/Invalid profile JSON/);
    expect(() => parse({})).toThrow(/Expected a V8/);
  });
  it('caps output size independently of totals and warns about clipping', () => {
    const frames = Array.from({ length: 4001 }, (_, i) => ({ name: 'fn' + i }));
    const result = parse({
      shared: { frames },
      profiles: [
        {
          type: 'sampled',
          unit: 'none',
          samples: frames.map((_, i) => [i]),
          weights: frames.map((_, i) => i + 1),
        },
      ],
    });
    expect(result.rows).toHaveLength(2000);
    expect(result.flames).toHaveLength(4000);
    expect(result.rows[0].name).toBe('fn4000');
    expect(result.total).toBe((4001 * 4002) / 2);
    expect(result.warnings).toHaveLength(2);
  });
});
