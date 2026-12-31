import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { readEvidence, type EvidenceRequest, type EvidenceResult } from '../shared/evidence/read.js';
import { rankTests } from '../shared/evidence/tests.js';
import { inspect } from '../shared/inspection.js';
import { looksLikeTest, report } from '../shared/reports/index.js';
import { impact } from '../shared/traversal.js';
import { browserProject, desktopProject } from './indexFixtures.js';

const check = () => {};
const paths = (result: EvidenceResult) => (result.data.items as { path: string }[]).map((i) => i.path);

describe('test evidence', () => {
  it('retains the full impact set and promotes the fourth and 34th tests on one literal search', () => {
    const path = 'src/shared/packageExports.ts';
    const project: Record<string, string> = {
      [path]: 'export const condition = "module-sync"',
      'src/main/assistant/repositories.ts': "import '../../shared/packageExports'",
      'src/main/languages/modules.ts': "import '../../shared/packageExports'",
      'src/main/second.ts': "import './languages/modules'",
      'src/main/third.ts': "import './second'",
      'src/main/fourth.ts': "import './third'",
      'src/main/fifth.ts': "import './fourth'",
      'src/test/a.test.ts': "import '../main/assistant/repositories'",
      'src/test/b.test.ts': "import '../main/assistant/repositories'\n// module sync",
      'src/test/indexFixtures.ts': "import '../main/assistant/repositories'",
      'src/test/repositories.test.ts':
        "import '../main/assistant/repositories'" +
        '\n'.repeat(641) +
        'expect("module-sync")\n// module-sync',
      'src/test/core.test.ts': "import '../main/fifth'" + '\n'.repeat(447) + 'expect("module-sync")',
      'unrelated.test.ts': 'expect("module-sync")',
    };
    for (let i = 0; i < 29; i++)
      project['src/test/other' + i + '.test.ts'] = "import '../main/languages/modules'";
    for (let i = 0; i < 6; i++) project['src/test/last' + i + '.test.ts'] = "import '../main/fifth'";
    desktopProject(project, (index) => {
      const graph = impact(index, path);
      const baseline = graph.affected.map((t) => t.path).filter(looksLikeTest);
      expect(baseline).toHaveLength(40);
      expect(baseline[3]).toBe('src/test/repositories.test.ts');
      expect(baseline[33]).toBe('src/test/core.test.ts');
      const inspection = inspect(index, path);
      const reportTests = report(index.detail(path), graph).find((f) => f.plugin === 'Test selection')!;
      const query = { type: 'tests', path } as const;
      const search = vi.spyOn(index, 'search');
      const source = vi.spyOn(index, 'readSource');
      const base = readEvidence(index, query, true, check);
      expect(paths(base)).toEqual(inspection.tests);
      expect(paths(base).slice(0, 5)).toEqual(reportTests.locations.map((l) => l.path));
      expect(readEvidence(index, { ...query, focus: 'module-sync' }, false, check)).toEqual(base);
      expect(search).not.toHaveBeenCalled();
      const ranked = readEvidence(index, { ...query, focus: 'module-sync', limit: 2 }, true, check);
      expect(ranked).toEqual({
        partial: false,
        truncated: true,
        reasons: ['selection_limit'],
        data: {
          path,
          candidates: 40,
          returned: 2,
          items: [
            { path: baseline[3], line: 642, depth: 2, evidence: ['literal', 'import_path'] },
            { path: baseline[33], line: 448, depth: 6, evidence: ['literal', 'import_path'] },
          ],
        },
      });
      expect(search).toHaveBeenCalledTimes(1);
      expect(search).toHaveBeenCalledWith(
        'text',
        'module-sync',
        41,
        '',
        expect.any(Function),
        expect.any(Function),
      );
      expect(source).not.toHaveBeenCalled();
      expect(inspect(index, path)).toEqual(inspection);
      const context = readEvidence(
        index,
        { type: 'context', task: 'package exports', path, focus: 'module-sync', includeSource: true },
        true,
        check,
      );
      expect(paths(context).slice(0, 4)).toEqual([
        path,
        'src/main/assistant/repositories.ts',
        baseline[3],
        'src/main/languages/modules.ts',
      ]);
      expect(context.data.tests).toBe(40);
    });
  });

  it('deduplicates candidates and keeps the earliest literal without claiming assertion evidence', () => {
    const helper = { path: 'test/helpers.ts', depth: 1 };
    const test = { path: 'feature.spec.ts', depth: 2 };
    const items = rankTests(
      [helper, helper, test],
      [],
      [
        { path: test.path, line: 20 },
        { path: test.path, line: 12 },
        { path: helper.path, line: 4 },
        { path: 'unrelated.test.ts', line: 1 },
      ],
    );
    expect(items).toEqual([
      { ...helper, line: 4, uncertain: true, evidence: ['literal', 'import_path'] },
      { ...test, line: 12, evidence: ['literal', 'import_path'] },
    ]);
  });

  it('uses the same static ordering and literal locations across index implementations', async () => {
    const project = {
      'lib.ts': 'export const answer = 42',
      'app.ts': "import './lib'",
      'near.test.ts': "import './lib'",
      'far.test.ts': "import './app'\r\n// fee$code\r\n// fee$code",
      'stray.test.ts': '// fee$code',
    };
    const browser = await browserProject(project);
    desktopProject(project, (index) => {
      const q = { type: 'tests', path: 'lib.ts', focus: 'fee$code' } as const;
      const result = readEvidence(index, q, true, check);
      expect(result).toEqual(readEvidence(browser, q, true, check));
      expect(result.data.items).toEqual([
        { path: 'far.test.ts', line: 2, depth: 2, evidence: ['literal', 'import_path'] },
        { path: 'near.test.ts', line: 1, depth: 1, evidence: ['import_path'] },
      ]);
    });
  });

  it('fills the requested limit from valid ranked test locations', () => {
    desktopProject(
      {
        'lib.ts': '',
        'a.test.ts': "\nimport './lib'",
        'b.test.ts': "import './lib'",
        'a.ts': "import './lib'",
        'b.ts': "import './lib'",
      },
      (index) => {
        vi.spyOn(index, 'lineCount').mockReturnValue(1);
        const result = readEvidence(index, { type: 'tests', path: 'lib.ts', limit: 1 }, false, check);
        expect(result).toMatchObject({
          partial: true,
          reasons: ['invalid_location'],
          data: { candidates: 2, returned: 1, items: [{ path: 'b.test.ts', line: 1 }] },
        });
        const context = readEvidence(index, { type: 'context', task: 'lib', path: 'lib.ts' }, false, check);
        expect(paths(context).slice(0, 3)).toEqual(['lib.ts', 'a.ts', 'b.test.ts']);
      },
    );
  });

  it('matches Greek sigma in context and keeps offsets in the original text when ranking tests', async () => {
    // Lowercasing the prefix would expand every dotted I to two code units.
    const project = {
      'lib.ts': '',
      'a.test.ts': "import './lib'",
      'z.test.ts': "import './lib'\n// " + 'İ'.repeat(120) + ' ΚΟΣΜΟΣ',
    };
    const browser = await browserProject(project);
    desktopProject(project, (index) => {
      for (const host of [index, browser]) {
        for (const query of ['ΚΟΣ', 'κοσ', 'κος']) {
          const found = readEvidence(host, { type: 'search', mode: 'text', query }, true, check);
          expect(found).toMatchObject({
            partial: false,
            data: { items: [{ path: 'z.test.ts', line: 2, text: 'İ'.repeat(79) + ' ΚΟΣΜΟΣ' }] },
          });
          const ranked = readEvidence(
            host,
            { type: 'tests', path: 'lib.ts', focus: query, limit: 1 },
            true,
            check,
          );
          expect(ranked.data.items).toMatchObject([
            { path: 'z.test.ts', line: 2, evidence: ['literal', 'import_path'] },
          ]);
        }
      }
    });
  });
});

describe('search, impact and trace', () => {
  it('keeps regular expression syntax literal during Unicode verification', () => {
    const query = 'a.*[b]';
    desktopProject({ 'sample.txt': 'ab\n' + query }, (index) => {
      const result = readEvidence(index, { type: 'search', mode: 'text', query }, true, check);
      expect(result.data.items).toEqual([{ path: 'sample.txt', line: 2, kind: 'text', text: query }]);
    });
  });

  it('only returns projected metadata and never exposes warnings or incomplete search diagnostics', () => {
    const project = { 'src/lib.ts': '// private TOKEN\nexport function greet(){}', '.env': 'TOKEN' };
    desktopProject(project, (index, root) => {
      const files = readEvidence(index, { type: 'search', mode: 'files', query: 'lib' }, false, check);
      expect(files).toMatchObject({
        partial: false,
        truncated: false,
        data: { items: [{ path: 'src/lib.ts', line: 1 }] },
      });
      const symbols = readEvidence(index, { type: 'search', mode: 'symbols', query: 'greet' }, false, check);
      expect(symbols.data.items).toEqual([{ path: 'src/lib.ts', line: 2, name: 'greet', kind: 'function' }]);
      expect(JSON.stringify([files, symbols])).not.toContain('TOKEN');
      const q = { type: 'search', mode: 'text', query: 'TOKEN' } as const;
      expect(() => readEvidence(index, q, false, check)).toThrow('OUT_OF_SCOPE');
      expect(readEvidence(index, q, true, check).data.items).toEqual([
        { path: 'src/lib.ts', line: 1, kind: 'text', text: '// private TOKEN' },
      ]);
      const summary = index.summary();
      vi.spyOn(index, 'summary').mockReturnValue({ ...summary, warnings: ['secret ' + root] });
      writeFileSync(join(root, 'src/lib.ts'), '// moved TOKEN');
      const stale = readEvidence(index, q, true, check);
      expect(stale).toMatchObject({
        partial: true,
        truncated: false,
        reasons: ['index_warnings', 'search_incomplete'],
        data: { items: [], lowerBound: true },
      });
      expect(JSON.stringify(stale)).not.toContain(root);
      expect(JSON.stringify(stale)).not.toContain('TOKEN');
    });
  });

  it('skips disallowed search paths before they consume the source budget', () => {
    const body = '// findToken ' + 'x'.repeat(270 * 1024);
    desktopProject({ 'a\u202e.ts': body, 'z.ts': body }, (index) => {
      const result = readEvidence(index, { type: 'search', mode: 'text', query: 'findToken' }, true, check);
      expect(paths(result)).toEqual(['z.ts']);
      expect(result).toMatchObject({
        partial: true,
        truncated: false,
        reasons: ['invalid_path'],
        data: { lowerBound: true },
      });
    });
  });

  it('omits invalid symbol locations when analyzer lines exceed indexed lines', () => {
    desktopProject({ 'single.ts': '\nexport function chargeFee() {}' }, (index) => {
      vi.spyOn(index, 'lineCount').mockReturnValue(1);
      const result = readEvidence(
        index,
        { type: 'search', mode: 'symbols', query: 'chargeFee' },
        false,
        check,
      );
      expect(result).toMatchObject({ partial: true, reasons: ['invalid_location'], data: { items: [] } });
    });
  });

  it('keeps expressions and comments in computed method keys out of metadata', () => {
    const source = [
      'class Ledger {',
      '  [/* quokka */ Symbol.iterator]() { return this; }',
      '  [key("wombat")]() {}',
      '  chargeFee() {}',
      '}',
    ].join('\n');
    desktopProject({ 'lib.ts': source }, (index) => {
      for (const query of ['quokka', 'wombat']) {
        expect(
          readEvidence(index, { type: 'search', mode: 'symbols', query }, false, check).data.candidates,
        ).toBe(0);
        expect(readEvidence(index, { type: 'context', task: query }, false, check).data.items).toEqual([]);
        expect(paths(readEvidence(index, { type: 'search', mode: 'text', query }, true, check))).toEqual([
          'lib.ts',
        ]);
      }
      const method = readEvidence(
        index,
        { type: 'search', mode: 'symbols', query: 'chargeFee' },
        false,
        check,
      );
      expect(method.data.items).toEqual([{ path: 'lib.ts', line: 4, name: 'chargeFee', kind: 'method' }]);
    });
  });

  it('preserves type filtering, counts, one shortest route and cycle evidence', () => {
    desktopProject(
      {
        'root.ts': "import './use'\nexport type Name=string",
        'use.ts': "import './root'",
        'more.ts': "import './use'",
        'types.ts': "import type {Name} from './root'",
        'start.ts': "import './more'\nimport './types'",
      },
      (index) => {
        const query = { type: 'impact', path: 'root.ts' } as const;
        for (const excludeTypes of [false, true]) {
          const expected = impact(index, 'root.ts', undefined, excludeTypes);
          const result = readEvidence(index, { ...query, excludeTypes }, false, check);
          expect(result).toMatchObject({
            partial: false,
            truncated: false,
            data: {
              direct: excludeTypes ? 1 : 2,
              reachable: excludeTypes ? 3 : 4,
              cycle: ['root.ts', 'use.ts', 'root.ts'],
              items: expected.affected,
            },
          });
        }
        const trace = { type: 'trace', from: 'start.ts', to: 'root.ts' } as const;
        expect(paths(readEvidence(index, trace, false, check))).toEqual(['start.ts', 'types.ts', 'root.ts']);
        expect(paths(readEvidence(index, { ...trace, excludeTypes: true }, false, check))).toEqual([
          'start.ts',
          'more.ts',
          'use.ts',
          'root.ts',
        ]);
        expect(paths(readEvidence(index, { ...trace, from: 'root.ts' }, false, check))).toEqual(['root.ts']);
        for (const bad of ['missing.ts', '../file.ts', '.env', '/absolute', 'node_modules/package.ts']) {
          const queries: EvidenceRequest[] = [
            { ...trace, from: bad },
            { ...trace, to: bad },
            { ...trace, from: bad, to: bad },
            { ...query, path: bad },
            { type: 'tests', path: bad },
          ];
          const code = bad === 'missing.ts' ? 'NOT_FOUND' : 'OUT_OF_SCOPE';
          for (const q of queries) expect(() => readEvidence(index, q, false, check)).toThrow(code);
        }
      },
    );
  });

  it('distinguishes display caps from exhausted traversal and propagates deadlines', () => {
    desktopProject({ 'a.ts': '', 'b.ts': '' }, (index) => {
      const names = Array.from({ length: 501 }, (_, i) => 'link' + i + '.test.ts');
      const neighbors = vi
        .spyOn(index, 'neighbors')
        .mockImplementation((path, _, limit) => (path === 'a.ts' ? names.slice(0, Math.min(64, limit)) : []));
      const q = { type: 'impact', path: 'a.ts' } as const;
      expect(readEvidence(index, q, false, check)).toMatchObject({
        partial: false,
        truncated: true,
        reasons: ['selection_limit'],
        data: { candidates: 64, returned: 50 },
      });
      neighbors.mockImplementation((path, _, limit) => (path === 'a.ts' ? names.slice(0, limit) : []));
      expect(readEvidence(index, q, false, check)).toMatchObject({
        partial: true,
        truncated: true,
        reasons: ['graph_limit', 'selection_limit'],
        data: { lowerBound: true, candidates: 500, returned: 50 },
      });
      expect(readEvidence(index, { type: 'trace', from: 'a.ts', to: 'b.ts' }, false, check)).toMatchObject({
        partial: true,
        truncated: true,
        reasons: ['graph_limit'],
        data: { found: false, items: [] },
      });
      expect(readEvidence(index, { type: 'tests', path: 'a.ts' }, false, check).data).toMatchObject({
        lowerBound: true,
        candidates: 500,
        returned: 10,
      });
      expect(neighbors.mock.calls.every((call) => call[2] <= 501)).toBe(true);
      let checks = 0;
      expect(() =>
        readEvidence(index, q, false, () => {
          if (++checks === 8) throw Error('BUSY');
        }),
      ).toThrow('BUSY');
    });
  });

  it('reports hit limits and keeps an intact trace prefix when paths exceed the byte budget', () => {
    desktopProject({ 'a.ts': '// word\n'.repeat(45), 'b.ts': '' }, (index) => {
      const result = readEvidence(index, { type: 'search', mode: 'text', query: 'word' }, true, check);
      expect(result).toMatchObject({
        partial: true,
        truncated: true,
        reasons: ['search_limit'],
        data: { candidates: 41, returned: 40, lowerBound: true },
      });
      const route = ['a.ts', ...Array.from({ length: 70 }, (_, i) => '漢'.repeat(100) + i + '.ts'), 'b.ts'];
      vi.spyOn(index, 'neighbors').mockImplementation((path) => [route[route.indexOf(path) + 1]]);
      const trace = readEvidence(index, { type: 'trace', from: 'a.ts', to: 'b.ts' }, false, check);
      expect(trace).toMatchObject({
        partial: false,
        truncated: true,
        reasons: ['byte_limit'],
        data: { found: true, candidates: route.length },
      });
      expect(paths(trace)).toEqual(route.slice(0, Number(trace.data.returned)));
      expect(Buffer.byteLength(JSON.stringify(trace))).toBeLessThanOrEqual(12288);
    });
  });
});
