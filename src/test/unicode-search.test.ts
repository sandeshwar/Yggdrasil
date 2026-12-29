import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { readEvidence } from '../shared/evidence/read.js';
import { browserProject, desktopProject } from './indexFixtures.js';

it('finds both forms of Greek sigma in prefixes before ordering and limiting hits', async () => {
  const project = {
    'ΚΟΣΜΟΣ.ts': '// header\nexport const ΚΟΣΜΟΣ = 1;',
    'other/κοσ.ts': 'export const κοσ = 2;',
    'third/ΚΟΣ.ts': 'export const ΚΟΣ = 3;',
  };
  const browser = await browserProject(project);
  desktopProject(project, (desktop) => {
    for (const index of [browser, desktop]) {
      for (const query of ['ΚΟΣ', 'κοσ', 'κος', 'ΟΣ', 'ς']) {
        expect(index.search('files', query, 1)).toMatchObject([{ path: 'ΚΟΣΜΟΣ.ts', line: 1 }]);
        expect(index.search('symbols', query, 3).map((hit) => hit.label)).toEqual(
          query === 'κοσ' ? ['κοσ', 'ΚΟΣ', 'ΚΟΣΜΟΣ'] : ['ΚΟΣ', 'κοσ', 'ΚΟΣΜΟΣ'],
        );
        if (query.length === 3) {
          expect(index.search('text', query, 3)).toContainEqual(
            expect.objectContaining({ path: 'ΚΟΣΜΟΣ.ts', line: 2 }),
          );
        }
      }
    }
  });
});

const lower = 'თბილისი';
const upper = lower.toUpperCase();

it('bounds expansion for 256 variable letters and verifies the entire literal before limiting', async () => {
  const alphabet = 'აბგდევზთიკლმნოპჟრსტუფქღყშჩცძწჭხჯჰ';
  const query = Array.from(
    { length: 256 },
    (_, i) => alphabet[(i + Math.floor(i / 7)) % alphabet.length],
  ).join('');
  const mixed = [...query].map((letter, i) => (i % 2 ? letter : letter.toUpperCase())).join('');
  const project = {
    'a.txt': query.slice(0, 132) + ' ' + query.slice(132),
    'b.txt': 'first\n' + mixed + '\n' + query,
    'c.txt': 'unrelated',
  };
  const browser = await browserProject(project);
  desktopProject(project, (desktop) => {
    const allowRead = vi.fn(() => true);
    const hits = desktop.search('text', query, 1, '', undefined, allowRead);
    expect(hits).toEqual([{ path: 'b.txt', line: 2, label: mixed, kind: 'text' }]);
    expect(allowRead.mock.calls.length).toBeLessThanOrEqual(2);
    for (const index of [desktop, browser]) {
      expect(index.search('text', query.toUpperCase(), 1)).toEqual(hits);
      expect(index.search('text', query, 0)).toEqual([]);
      expect(() => index.search('text', query + 'ა', 1)).toThrow(/256/);
    }
  });
});

it('ranks a Georgian literal above an import-only test for either focus case', async () => {
  const project = {
    'lib.ts': '',
    'a.test.ts': "import './lib'",
    'z.test.ts': "import './lib'\n// " + upper,
  };
  const browser = await browserProject(project);
  desktopProject(project, (desktop) => {
    for (const index of [browser, desktop]) {
      for (const query of [lower, upper]) {
        const found = readEvidence(index, { type: 'search', mode: 'text', query }, true, () => {});
        expect(found).toMatchObject({
          partial: false,
          data: { items: [{ path: 'z.test.ts', line: 2, text: '// ' + upper }] },
        });
        const ranked = readEvidence(
          index,
          { type: 'tests', path: 'lib.ts', focus: query, limit: 1 },
          true,
          () => {},
        );
        expect(ranked).toMatchObject({
          partial: false,
          data: {
            candidates: 2,
            items: [{ path: 'z.test.ts', line: 2, evidence: ['literal', 'import_path'] }],
          },
        });
      }
    }
  });
});

it('reports incomplete results if disjoint trigrams exhaust the verification allowance', () => {
  const project = Object.fromEntries(Array.from({ length: 554 }, (_, i) => [i + '.txt', 'ᲐᲐᲐ']));
  desktopProject(project, (index) => {
    const incomplete = vi.fn();
    const allowRead = vi.fn(() => true);
    expect(index.search('text', 'ა'.repeat(256), 1, '', incomplete, allowRead)).toEqual([]);
    expect(allowRead).toHaveBeenCalledTimes(513);
    expect(incomplete).toHaveBeenCalledTimes(1);
    expect(incomplete).toHaveBeenCalledWith(expect.any(String), 'limit');
    expect(
      readEvidence(index, { type: 'search', mode: 'text', query: 'ა'.repeat(256) }, true, () => {}),
    ).toMatchObject({
      partial: true,
      truncated: true,
      reasons: ['search_limit'],
    });
  });
});

it('narrows mixed-case Unicode candidates in the index and honors scope, read limits and stale stamps', () => {
  const mixed = [...lower].map((letter, i) => (i % 2 ? letter : letter.toUpperCase())).join('');
  const name = 'src/' + mixed + '.ts';
  const source = 'export const ' + mixed + ' = 1;\n// ' + upper;
  desktopProject({ 'outside.ts': source, 'src/no.ts': '// unrelated', [name]: source }, (index, root) => {
    for (const mode of ['files', 'symbols'] as const)
      expect(index.search(mode, lower, 1, 'src')).toMatchObject([{ path: name }]);
    const allowRead = vi.fn(() => false);
    expect(index.search('text', lower, 1, 'src', undefined, allowRead)).toEqual([]);
    expect(allowRead.mock.calls).toEqual([[Buffer.byteLength(source), name]]);
    expect(index.search('text', lower, 1, 'src')).toMatchObject([{ path: name, line: 1 }]);
    writeFileSync(join(root, name), source + '\n');
    const stale = vi.fn();
    expect(index.search('text', lower, 1, 'src', stale)).toEqual([]);
    expect(stale.mock.calls).toEqual([[name]]);
  });
});
