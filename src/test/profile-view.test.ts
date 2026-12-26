import { describe, expect, it } from 'vitest';
import { parseProfile } from '../shared/profiles';
import { aggregate, chart, lineage, amount, percent } from '../renderer/profile/frames';

function sampled(samples: number[][], weights: number[], count = 4) {
  return parseProfile(
    JSON.stringify({
      shared: {
        frames: Array.from({ length: count }, (_, i) => ({ name: 'f' + i, file: 'src/file.ts', line: i + 1 })),
      },
      profiles: [{ name: 'test', type: 'sampled', unit: 'milliseconds', samples, weights }],
    }),
  );
}

describe('Profile flame graph', () => {
  it('keeps callers distinct and chooses the correct hottest stack', () => {
    const data = aggregate(
      sampled(
        [
          [0, 1],
          [0, 1, 2],
          [0, 3, 2],
        ],
        [2, 7, 4],
      ),
    );
    const leaf = data.rows.findIndex((r) => r.name === 'f2');
    const calls = data.nodes.filter((n) => n.frame.name === 'f2');
    expect(calls.map((c) => c.self)).toEqual([7, 4]);
    const stack = lineage(data, data.hottest[leaf]).map((i) => data.nodes[i].frame.name);
    expect(stack).toEqual(['f0', 'f1', 'f2']);
    expect(data.nodes[data.roots[0]].total).toBe(13);
    const root = data.nodes.findIndex((n) => n.frame.name === 'f1');
    const { segments } = chart(data, root, 720);
    expect(segments).toHaveLength(2);
    expect(segments[0].width).toBe(1);
    expect(segments[1].width).toBeCloseTo(7 / 9);
  });

  it('distinguishes recursion from repeated calls', () => {
    const data = aggregate(
      sampled(
        [
          [0, 0, 1],
          [0, 0, 1],
          [0, 2],
        ],
        [3, 4, 2],
      ),
    );
    expect(data.nodes.filter((n) => n.frame.name === 'f0').map((n) => n.total)).toEqual([9, 7]);
    expect(data.rows.find((n) => n.name === 'f0')?.total).toBe(9);
    expect(
      lineage(
        data,
        data.nodes.findIndex((n) => n.frame.name === 'f1'),
      ),
    ).toHaveLength(3);
  });

  it('avoids substituting the wrong caller when a stack is missing', () => {
    const profile = sampled(
      [
        [0, 1],
        [2, 1],
      ],
      [10, 2],
    );
    profile.flames.shift();
    const data = aggregate(profile);
    const row = data.rows.findIndex((r) => r.name === 'f1');
    expect(data.hottest[row]).toBe(-1);
    expect(data.rows[row].stack[0].name).toBe('f0');
    expect(chart(data, -1, 100).segments[0].width).toBeCloseTo(2 / 12);
  });

  it('bounds chart complexity and lets focused rows be explored at a larger scale', () => {
    const data = aggregate(
      sampled(
        Array.from({ length: 1000 }, (_, i) => [i]),
        Array(1000).fill(1),
        1000,
      ),
    );
    expect(chart(data, -1, 4000).segments).toHaveLength(800);
    const narrow = chart(data, -1, 320);
    expect(narrow.segments).toHaveLength(0);
    expect(narrow.clipped).toBe(true);
    expect(chart(data, data.hottest[25], 320).segments[0].width).toBe(1);
  });

  it('formats sub-unit costs without reporting zero', () => {
    expect(amount(0.001, 'ms')).toBe('<0.01 ms');
    expect(percent(0.0001, 100)).toBe('<0.1%');
  });
});
