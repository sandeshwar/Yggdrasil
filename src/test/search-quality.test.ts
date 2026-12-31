import { resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import questions from '../../scripts/search-questions.json' with { type: 'json' };
import { WorkspaceIndex } from '../main/core/index.js';

let index: WorkspaceIndex;
beforeAll(() => {
  index = new WorkspaceIndex(resolve('src'), ':memory:');
  index.refresh();
  for (const text of [true, false]) index.find('read every file', 1, '', text, 60000);
}, 60000);
afterAll(() => index?.close());

const all = [...questions.src.tuned, ...questions.src.heldOut];
const hitsAt = (limit: number, text: boolean) =>
  all.filter(({ ask, files }) =>
    index.find(ask, limit, '', text).hits.some((hit) => files.includes(hit.path)),
  ).length;

// The floors sit a little below the current results, so moving a file does not
// fail the suite. See docs/intelligence.md for the full benchmark.
describe('search accuracy on this repository', () => {
  it('knows where each answer lives', () => {
    for (const { ask, files } of all)
      expect(
        files.some((file) => index.contains(file)),
        ask,
      ).toBe(true);
  });
  it('finds code from plain questions with and without permission to read source', () => {
    expect(hitsAt(1, true)).toBeGreaterThanOrEqual(28);
    expect(hitsAt(5, true)).toBeGreaterThanOrEqual(37);
    expect(hitsAt(5, false)).toBeGreaterThanOrEqual(34);
  });
  it('puts the definition of a named identifier first, also inside a question', () => {
    for (const query of ['skippedEdits', 'where is importsLeadingTo used?', 'embeddingStore'])
      expect(index.find(query, 1).hits[0], query).toMatchObject({ kind: 'definition' });
    expect(index.find('where is importsLeadingTo used?', 1).hits[0].path).toBe('main/core/index.ts');
  });
});
