import { expect, it } from 'vitest';
import { contractChanges } from '../main/analysis/contracts.js';
import { dataflow } from '../shared/dataflow.js';
import { readEvidence } from '../shared/evidence/read.js';
import { knowledge } from '../shared/knowledge.js';
import { desktopProject } from './indexFixtures.js';

const check = () => {};
const file = {
  path: 'fees.ts',
  status: 'M' as const,
  binary: false,
  indexed: true,
  additions: 1,
  deletions: 1,
  modeChanged: false,
};

it.each(['\u2028', '\u2029'])(
  'keeps Unicode separator %j on the indexed line in declarations and contracts',
  (separator) => {
    const source = '// note' + separator + 'export function chargeFee() {}';
    desktopProject({ [file.path]: source }, (index) => {
      const found = readEvidence(
        index,
        { type: 'search', mode: 'symbols', query: 'chargeFee' },
        false,
        check,
      );
      expect(found).toMatchObject({
        partial: false,
        data: { items: [{ path: file.path, line: 1, name: 'chargeFee' }] },
      });
      for (const change of ['added', 'removed']) {
        const result =
          change === 'added' ? contractChanges(file, '', source) : contractChanges(file, source, '');
        expect(result.contracts).toEqual([{ kind: 'Export', name: 'chargeFee', line: 1, change }]);
      }
      const q = {
        type: 'context',
        path: file.path,
        line: 1,
        task: 'chargeFee',
        includeSource: true,
      } as const;
      expect(readEvidence(index, q, true, check).data.items).toMatchObject([
        { start: 1, end: 1, text: source },
      ]);
    });
  },
);

it.each(['\u2028', '\u2029'])(
  'keeps in-bounds Unicode separator %j citations on the actual code',
  (separator) => {
    const prefix = 'const sep = "' + separator + '";';
    const declaration = 'export function chargeFee() { return 42 }';
    const source = [prefix, declaration, 'export function other() {}'].join('\r\n');
    const call = 'const amount = chargeFee()';
    const caller = [prefix, "import { chargeFee } from './fees'", call, 'console.log(amount)'].join('\r');
    desktopProject({ [file.path]: source, 'user.ts': caller }, (index) => {
      const result = readEvidence(
        index,
        { type: 'context', task: 'chargeFee', path: file.path, includeSource: true },
        true,
        check,
      );
      expect(result.partial).toBe(false);
      const items = result.data.items as { line: number; start: number; text: string }[];
      expect(items).toMatchObject([
        { line: 2, role: 'target' },
        { line: 3, role: 'caller', importLine: 2, evidence: ['static_call', 'import'] },
      ]);
      expect(items.map(({ text, line, start }) => text.split('\n')[line - start])).toEqual([
        declaration,
        call,
      ]);
      expect(contractChanges(file, '', source).contracts).toContainEqual({
        name: 'chargeFee',
        kind: 'Export',
        change: 'added',
        line: 2,
      });
      const graph = knowledge(index, { type: 'knowledge', path: 'user.ts', semantic: true });
      expect(graph.nodes.find((node) => node.label === 'amount')).toMatchObject({ line: 3, endLine: 3 });
      expect(graph.edges.find((edge) => edge.kind === 'references' && edge.label === 'amount')).toMatchObject(
        { line: 4 },
      );
    });
  },
);

it('reports one-based data flow columns in the indexed UTF-16 line', () => {
  const body = 'const sep = "🌍\u2028"; const amount = 1';
  desktopProject({ 'user.ts': body }, (index) => {
    const data = dataflow(index, { type: 'dataflow', path: 'user.ts', line: 1 });
    expect(data.nodes.find((n) => n.label === 'amount')).toMatchObject({
      line: 1,
      column: body.indexOf('amount') + 1,
    });
  });
});
