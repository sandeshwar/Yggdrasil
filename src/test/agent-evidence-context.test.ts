import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { readEvidence, type EvidenceResult } from '../shared/evidence/read.js';
import { desktopProject } from './indexFixtures.js';

const check = () => {};
const project = {
  'ledger.ts': '// internal sentinelZebra\r\nexport function chargeFee(){ return "private-body" }',
  'a.ts': "import './ledger'",
  'b.ts': "import { chargeFee } from './ledger'\nexport function pay(){\n  return chargeFee()\n}",
  'near.test.ts': "import './ledger'",
  'far.test.ts': "import './b'\n// branch-key",
};
const task = { type: 'context', task: 'Where is chargeFee implemented?' } as const;
const pin = { ...task, path: 'ledger.ts', line: 2, includeSource: true };
type Item = { path: string; line: number; role: string; text?: string; start?: number; end?: number };
const rows = (result: EvidenceResult) => result.data.items as Item[];

describe('task evidence', () => {
  it('only searches metadata unless both permissions allow source and never seeds an arbitrary file', () => {
    desktopProject(project, (index) => {
      const source = vi.spyOn(index, 'readSource');
      const search = vi.spyOn(index, 'search');
      const investigate = readEvidence(index, task, false, check);
      expect(rows(investigate)[0]).toMatchObject({
        path: 'ledger.ts',
        line: 2,
        role: 'target',
        evidence: ['symbol'],
      });
      expect(rows(investigate)[1]).toMatchObject({
        path: 'a.ts',
        line: 1,
        role: 'caller',
        evidence: ['import'],
      });
      expect(rows(investigate)[2]).toMatchObject({
        path: 'near.test.ts',
        line: 1,
        role: 'test',
        evidence: ['import_path'],
      });
      expect(JSON.stringify(investigate)).not.toContain('private-body');
      expect(readEvidence(index, { ...task, focus: 'branch-key' }, true, check)).toEqual(investigate);
      expect(() => readEvidence(index, pin, false, check)).toThrow('OUT_OF_SCOPE');
      for (const query of ['sentinelZebra', 'where is the', 'neverfound']) {
        const result = readEvidence(index, { ...task, task: query }, true, check);
        expect(result).toMatchObject({
          reasons: ['no_match'],
          data: { items: [], candidates: 0, returned: 0 },
        });
      }
      expect(source).not.toHaveBeenCalled();
      expect(search.mock.calls.every(([mode]) => mode !== 'text')).toBe(true);
      const literal = readEvidence(
        index,
        { ...task, task: 'sentinelZebra', includeSource: true },
        true,
        check,
      );
      expect(rows(literal)[0]).toMatchObject({ path: 'ledger.ts', line: 1, evidence: ['literal'] });
    });
  });

  it('selects one target, a bound static call and a literal test with complete one-based ranges', () => {
    desktopProject(project, (index) => {
      const source = vi.spyOn(index, 'readSource');
      const q = { ...pin, focus: 'branch-key' };
      const result = readEvidence(index, q, true, check);
      const items = rows(result);
      expect(items.slice(0, 3)).toMatchObject([
        { role: 'target', path: 'ledger.ts', line: 2, start: 1, end: 2 },
        { role: 'caller', path: 'b.ts', line: 3, importLine: 1, evidence: ['static_call', 'import'] },
        { role: 'test', path: 'far.test.ts', line: 2, depth: 2, evidence: ['literal', 'import_path'] },
      ]);
      expect(source).toHaveBeenCalledTimes(items.length);
      expect(new Set(items.map((item) => item.path)).size).toBe(items.length);
      for (const item of items) {
        expect(item.text).toBe(project[item.path as keyof typeof project].replaceAll('\r\n', '\n'));
        expect(item.start).toBeLessThanOrEqual(item.line);
        expect(item.end).toBeGreaterThanOrEqual(item.line);
      }
      expect(readEvidence(index, q, true, check)).toEqual(result);
    });
  });

  it('does not attribute calls to an unrelated declaration on the requested line', () => {
    desktopProject(
      {
        'lib.ts': 'export function first() {}\nexport const configuration = 42',
        'caller.ts': "import { first } from './lib'\nfirst()",
      },
      (index) => {
        const result = readEvidence(index, { ...pin, path: 'lib.ts' }, true, check);
        expect(rows(result)[1]).toMatchObject({ path: 'caller.ts', line: 1, evidence: ['import'] });
      },
    );
  });

  it('keeps ranked tests when a matching test also competes for a full implementation list', () => {
    const files: Record<string, string> = {
      'lib.ts': 'export function chargeFee() {}',
      'a.test.ts': "import './lib'",
      'b.test.ts': "import './lib'\nfunction chargeFee() {}",
    };
    for (let i = 0; i < 12; i++) files['caller' + i + '.ts'] = "import './lib'";
    desktopProject(files, (index) => {
      const result = readEvidence(index, task, false, check);
      expect(
        rows(result)
          .filter((item) => item.role === 'test')
          .map((item) => item.path),
      ).toEqual(['a.test.ts', 'b.test.ts']);
      expect(result.data).toMatchObject({ tests: 2, candidates: 15, returned: 14 });
    });
  });

  it('checks membership and the explicit line before any literal or source read', () => {
    desktopProject(project, (index) => {
      const source = vi.spyOn(index, 'readSource');
      const search = vi.spyOn(index, 'search');
      for (const args of [
        { line: 0 },
        { line: 3 },
        { path: undefined },
        { path: 'other.ts' },
        { path: '../ledger.ts' },
      ]) {
        expect(() => readEvidence(index, { ...pin, focus: 'branch-key', ...args }, true, check)).toThrow(
          'OUT_OF_SCOPE',
        );
      }
      expect(search).not.toHaveBeenCalled();
      expect(source).not.toHaveBeenCalled();
    });
  });

  it('omits unreadable optional source, preserves incomplete searches and fails closed on a stale target', () => {
    desktopProject(project, (index, root) => {
      writeFileSync(join(root, 'far.test.ts'), '// changed branch-key');
      const tests = readEvidence(index, { type: 'tests', path: pin.path, focus: 'branch-key' }, true, check);
      expect(tests).toMatchObject({ partial: true, truncated: false, reasons: ['search_incomplete'] });
      expect(JSON.stringify(tests)).not.toContain('literal');
      const partial = readEvidence(index, { ...pin, focus: 'branch-key' }, true, check);
      expect(partial.partial).toBe(true);
      expect(partial.reasons).toEqual(expect.arrayContaining(['search_incomplete', 'source_unavailable']));
      expect(rows(partial).find((item) => item.path === 'far.test.ts')?.text).toBeUndefined();
      expect(JSON.stringify(partial)).not.toContain(root);
      writeFileSync(join(root, pin.path), '// new version');
      expect(() => readEvidence(index, pin, true, check)).toThrow('STALE_SNAPSHOT');
    });
  });

  it('keeps expiry outside optional read error handling', () => {
    desktopProject(project, (index) => {
      const read = vi.spyOn(index, 'readSource');
      const expired = () => {
        if (read.mock.calls.length === 1) throw Error('BUSY');
      };
      expect(() => readEvidence(index, pin, true, expired)).toThrow('BUSY');
      expect(read).toHaveBeenCalledTimes(1);
    });
  });

  it('charges literal verification and excerpts to the same budget before each source read', () => {
    const marker = 'uniqueToken';
    const large = '//' + marker + ' ' + 'x'.repeat(280 * 1024);
    desktopProject({ 'big.ts': large, 'huge.ts': large + large }, (index) => {
      const read = vi.spyOn(index, 'readSource');
      const result = readEvidence(
        index,
        { ...task, path: 'big.ts', focus: marker, includeSource: true },
        true,
        check,
      );
      expect(result).toMatchObject({ partial: true, truncated: true, reasons: ['input_limit'] });
      expect(rows(result)[0]).toMatchObject({
        path: 'big.ts',
        evidence: ['literal'],
        sourceOmitted: 'input_limit',
      });
      expect(read).not.toHaveBeenCalled();
      const hits = readEvidence(index, { type: 'search', mode: 'text', query: marker }, true, check);
      expect(hits.data.lowerBound).toBe(true);
      expect(rows(hits).map((row) => row.path)).toEqual(['big.ts']);
      expect(index.search('text', marker, 40)).toHaveLength(2);
    });
  });

  it('caps implementation candidates and excerpt reads, skipping large files using indexed sizes', () => {
    const files: Record<string, string> = { 'lib.ts': '//' + 'x'.repeat(512 * 1024) };
    for (let i = 0; i < 20; i++) files['caller' + i + '.ts'] = "import './lib'\n" + '// sample\n'.repeat(30);
    desktopProject(files, (index) => {
      const source = vi.spyOn(index, 'readSource');
      const result = readEvidence(index, { ...task, path: 'lib.ts', includeSource: true }, true, check);
      expect(result).toMatchObject({
        partial: true,
        truncated: true,
        data: { skippedLarge: 1, candidates: 21, returned: 12 },
      });
      expect(result.reasons).toEqual(
        expect.arrayContaining(['input_limit', 'excerpt_limit', 'selection_limit']),
      );
      expect(source).not.toHaveBeenCalledWith('lib.ts');
      expect(source).toHaveBeenCalledTimes(8);
      expect(rows(result).filter((item) => item.text)).toHaveLength(8);
      for (const { text } of rows(result)) {
        if (!text) continue;
        expect(text.length).toBeLessThanOrEqual(4000);
        expect(text.split('\n').length).toBeLessThanOrEqual(21);
      }
    });
  });

  it('accounts for the cumulative source budget and attributes each skipped file', () => {
    desktopProject(project, (index) => {
      const detail = index.detail.bind(index);
      vi.spyOn(index, 'detail').mockImplementation((path) => ({
        ...detail(path),
        bytes: path === pin.path ? 400 * 1024 : path === 'a.ts' ? 120 * 1024 : 1024,
      }));
      const read = vi.spyOn(index, 'readSource');
      const result = readEvidence(index, pin, true, check);
      expect(result).toMatchObject({ partial: true, truncated: true, data: { skippedLarge: 1 } });
      expect(rows(result).find((i) => i.path === 'a.ts')).toMatchObject({ sourceOmitted: 'input_limit' });
      expect(read).not.toHaveBeenCalledWith('a.ts');
      expect(read).toHaveBeenCalledWith('b.ts');
    });
  });

  it('fails explicitly when the target citation cannot fit', () => {
    desktopProject(project, (index) => {
      const path = '界'.repeat(390) + '.ts';
      const detail = index.detail(pin.path);
      vi.spyOn(index, 'detail').mockReturnValue({ ...detail, path });
      expect(() => readEvidence(index, { ...task, path, maxBytes: 2048 }, false, check)).toThrow('TOO_LARGE');
    });
  });

  it('measures escaped UTF-8, preserves priority citations and never slices an oversized line', () => {
    const line = '// ' + '漢😀"\\'.repeat(8);
    const padding = (line + '\n').repeat(24);
    const files = {
      'lib.ts': padding + 'export const word=1\n' + padding,
      'caller.ts': padding + "import './lib'\n" + padding,
      'lib.test.ts': padding + "import './lib'\n" + padding,
      'other.ts': "import './lib'\n" + 'z'.repeat(4300),
    };
    desktopProject(files, (index) => {
      const q = { ...task, path: 'lib.ts', line: 25, includeSource: true, maxBytes: 2048 };
      const result = readEvidence(index, q, true, check);
      expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThanOrEqual(2048);
      expect(result.truncated).toBe(true);
      expect(result.reasons).toContain('byte_limit');
      expect(
        rows(result)
          .slice(0, 3)
          .map((row) => row.role),
      ).toEqual(['target', 'caller', 'test']);
      for (const item of rows(result).slice(0, 3)) {
        const lines = files[item.path as keyof typeof files].split('\n');
        expect(item.start).toBeLessThanOrEqual(item.line);
        expect(item.end).toBeGreaterThanOrEqual(item.line);
        expect(item.text).toBe(lines.slice(item.start! - 1, item.end).join('\n'));
      }
      const oversized = readEvidence(index, { ...q, path: 'other.ts', line: 2 }, true, check);
      expect(oversized.reasons).toContain('excerpt_limit');
      expect(rows(oversized)[0]).toMatchObject({ path: 'other.ts', line: 2 });
      expect(rows(oversized)[0]).not.toHaveProperty('text');
    });
  });
});
