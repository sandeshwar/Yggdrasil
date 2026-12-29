import { desktopProject, browserProject as browser } from './indexFixtures.js';
import { describe, it, expect, vi } from 'vitest';
import { dataflow, isDataflowQuery, type DataflowResult } from '../shared/dataflow.js';
import { traceValues } from '../shared/dataflow/trace.js';
import type { Detail } from '../shared/platform.js';

const query = { type: 'dataflow', path: 'entry.ts' } as const;
const app = {
  'entry.ts': [
    "import { subtotal as charge } from './public';",
    'const count = 10;',
    'const other = 2;',
    'const total = charge(count);',
    'const test = charge(other);',
    'save(total);',
    'if (test) show(test);',
  ].join('\n'),
  'public.ts': "export {price as subtotal} from './price';",
  'price.ts': 'export const price = (quantity:number) => quantity * 4;',
};
async function analyze(files: Record<string, string>, path = 'entry.ts', line = 1) {
  return (await browser(files)).execute({ ...query, path, line }) as DataflowResult;
}
function find(data: DataflowResult, label: string, line?: number) {
  const node = data.nodes.find((n) => n.label === label && (!line || n.line === line));
  expect(node, label).toBeDefined();
  return node!.id;
}
function labels(data: DataflowResult, id: number, cross = false) {
  return traceValues(data, id, 12, cross).values.map((v) => v.node.label);
}
describe('data flow', () => {
  it('binds imports and re-exports, walks through exact arguments and returns, and preserves source evidence', async () => {
    const data = await analyze(app, 'entry.ts', 4);
    expect(data.truncated).toBe(false);
    expect(data.root).toBe(find(data, 'total'));
    const values = labels(data, data.root!);
    expect(values).toEqual(
      expect.arrayContaining(['total', 'charge()', 'return · price', 'quantity', '*', 'count', 'save()']),
    );
    expect(values).not.toContain('other');
    const forward = labels(data, find(data, 'count'));
    expect(forward).toContain('total');
    expect(forward).not.toContain('test');
    const param = find(data, 'quantity');
    expect(labels(data, param)).toEqual(expect.arrayContaining(['test', 'total', 'count', 'other']));
    expect(data.edges.filter((e) => e.to === param).map((e) => [e.path, e.line, e.column])).toEqual([
      ['entry.ts', 4, 22],
      ['entry.ts', 5, 21],
    ]);
    expect(new Set(data.edges.flatMap((e) => [e.from, e.to])).size).toBeLessThanOrEqual(data.nodes.length);
    desktopProject(app, (db) => {
      expect(dataflow(db, { ...query, line: 4 })).toEqual(data);
    });
  });
  it('keeps opaque calls bounded by default, supports explicit crossing and skips literals in exports', async () => {
    const data = await analyze({
      'entry.ts':
        "const token='dummy-secret';const response=fetch(token); const body=await response.json(); send(body);",
    });
    expect(JSON.stringify(data)).not.toContain('dummy-secret');
    const token = find(data, 'token');
    expect(labels(data, token)).toContain('fetch()');
    expect(labels(data, token)).not.toContain('response');
    expect(traceValues(data, token, 8).stopped).toBe(true);
    expect(labels(data, token, true)).toContain('send()');
  });
  it('separates homonyms, assignments, shorthand properties and type references', async () => {
    const data = await analyze({
      'entry.ts': [
        "import {type shadow, valid} from './mod';",
        'function outer(){let n=1; n+=2; return {n};}',
        'function inner(n:number) { return n-1; }',
        'const value=inner(4);',
        'shadow(value);',
        'const output=outer();',
      ].join('\n'),
      'mod.ts': 'export function shadow(input){return input};export const valid=1;',
    });
    expect(labels(data, find(data, 'n', 2))).toEqual(
      expect.arrayContaining(['n ←', 'Build object', 'return · outer', 'output']),
    );
    expect(labels(data, find(data, 'n', 2))).not.toContain('value');
    expect(labels(data, find(data, 'value'))).not.toContain('input');
    expect(data.nodes.find((n) => n.label === 'shadow()')?.kind).toBe('external');
  });
  it('maps JSX props and children to their own destructured parameters', async () => {
    const data = await analyze(
      {
        'entry.tsx':
          "import {Card} from './card';const title='abc';const child='body';export function App(){return <Card caption={title}>{child}</Card>}",
        'card.tsx':
          'export function Card({caption:heading,children}){return <div><h3>{heading}</h3><p>{children}</p></div>}',
      },
      'entry.tsx',
    );
    const values = labels(data, find(data, 'title'));
    expect(values).toContain('heading');
    expect(values).toContain('<h3>');
    expect(values).not.toContain('children');
    expect(values).toContain('return · App');
  });
  it('follows default imports, rest arguments, method calls and recursion with bounds', async () => {
    const data = await analyze({
      'entry.ts':
        "import sum from './util'; class Store{get(price:number){return sum(1,price)}} const store=new Store(); const amount=4;const total=store.get(amount);",
      'util.ts': 'export default function sum(...nums:number[]){return nums[1]||sum(1)}',
    });
    const amount = find(data, 'amount');
    expect(labels(data, amount)).toEqual(expect.arrayContaining(['nums', 'price', 'total']));
    expect(traceValues(data, amount, 3).truncated).toBe(true);
    expect(traceValues(data, amount, 100).values.length).toBeLessThanOrEqual(60);
  });
  it('validates input and never reads unsupported, oversized or out-of-scope files', () => {
    const detail = vi.fn((path: string): Detail => ({
      path,
      language: 'Python',
      lines: 1,
      symbols: [],
      imports: [],
      dependents: [],
      bytes: 10,
    }));
    const readSource = vi.fn(() => '');
    for (const path of ['../entry', '/a', 'c:\\a', 'a//b', 'a\n', ''])
      expect(isDataflowQuery({ ...query, path })).toBe(false);
    for (const line of [0, 1.5, 2_000_001, NaN])
      expect(() => dataflow({ detail, readSource }, { ...query, line })).toThrow();
    expect(detail).not.toHaveBeenCalled();
    expect(dataflow({ detail, readSource }, query).notice).toMatch(/implementation/);
    const huge = { ...detail('entry.ts'), language: 'TypeScript', bytes: 524289 };
    expect(dataflow({ detail: () => huge, readSource }, query).truncated).toBe(true);
    expect(readSource).not.toHaveBeenCalled();
    expect(() =>
      dataflow(
        {
          detail: () => ({ ...huge, bytes: 10 }),
          readSource: () => {
            throw new Error('stale');
          },
        },
        query,
      ),
    ).toThrow('stale');
  });
  it('marks syntax failures, high fan-out and expensive graphs as partial', async () => {
    const broken = await analyze({ 'entry.ts': 'const x = ;' });
    expect(broken.truncated).toBe(true);
    expect(broken.notice).toMatch(/syntax/);
    const big = await analyze({ 'entry.ts': 'send(1);'.repeat(5200) });
    expect(big.truncated).toBe(true);
    expect(big.nodes.length).toBeLessThanOrEqual(2400);
    const files: Record<string, string> = {};
    for (let i = 0; i < 24; i++) files[i + '.ts'] = 'export const a=2;';
    files['entry.ts'] = Array.from({ length: 24 }, (_, i) => "import './" + i + "';").join('\n');
    const many = await analyze(files);
    expect(many.truncated).toBe(true);
    expect(many.files.length).toBeLessThanOrEqual(18);
  });
});

it('preserves field identity across object packing, renamed destructuring, calls and array reads', async () => {
  const result = await analyze({
    'entry.ts': [
      'function select({price:cost, tax}) { return cost; }',
      'const amount=10, extra=2;',
      'const row={price:amount,tax:extra};',
      'const subtotal=select(row);',
      'const surcharge=row.tax;',
      'const pair=[amount,extra];',
      'const [first]=pair;',
      'const second=pair[1];',
    ].join('\n'),
  });
  const amount = labels(result, find(result, 'amount'));
  expect(amount).toContain('subtotal');
  expect(amount).toContain('first');
  expect(amount).not.toContain('surcharge');
  expect(amount).not.toContain('second');
  expect(labels(result, find(result, 'subtotal'))).not.toContain('extra');
  expect(labels(result, find(result, 'surcharge'))).toContain('extra');
});

it('keeps constructor and setter parameters local to each body', async () => {
  const data = await analyze({
    'entry.ts': [
      'class Store{',
      'constructor(amount:number){this.count=amount}',
      'set value(amount:number){const raised=amount+1;this.count=raised}',
      'get value(){return this.count}',
      '}',
    ].join('\n'),
  });
  const first = find(data, 'amount', 2),
    second = find(data, 'amount', 3);
  expect(data.nodes[first].owner).toBe('constructor');
  expect(data.nodes[second].owner).toBe('set value');
  expect(labels(data, second)).toContain('this.count ←');
  expect(labels(data, first)).not.toContain('raised');
});

it.each([
  ['jsx', 'function Card(props){return <b>{props.title}</b>}', '<Card title={heading} secret={hidden}/>'],
  ['rest', 'function first(...args){return args[0]}', 'first(heading,hidden)'],
  ['later spread', 'function first(...args){return args[0]}', 'first(heading,...hidden)'],
  ['later spread in destructuring', 'function first(...[a,b]){return a}', 'first(heading,...hidden)'],
  ['later spread in a tail', 'function first(...[a,...tail]){return tail[0]}', 'first(0,heading,...hidden)'],
  ['offset after spread', 'function first(...args){return args[0]}', 'first(...heading,0,hidden)'],
  ['offset rest', 'function first(prefix,...args){return args[0]}', 'first(0,heading,hidden)'],
  ['rest tail', 'function first(...[head,...tail]){return tail[0]}', 'first(hidden,heading)'],
  [
    'JSX rest exclusion',
    'function Card({secret,...other}){return <b>{other.secret}{other.title}</b>}',
    '<Card title={heading} secret={hidden}/>',
  ],
  ['destructured rest', 'function first(...[a,b]){return a}', 'first(heading,hidden)'],
])('keeps unrelated %s arguments out of return paths in both directions', async (_, fn, call) => {
  const graph = await analyze(
    { 'entry.tsx': fn + '\nconst heading="x",hidden="y";const view=' + call },
    'entry.tsx',
  );
  expect(graph.truncated).toBe(false);
  expect(labels(graph, find(graph, 'heading'))).toContain('view');
  expect(labels(graph, find(graph, 'hidden'))).not.toContain('view');
  const inputs = labels(graph, find(graph, 'view'));
  expect(inputs).toContain('heading');
  expect(inputs).not.toContain('hidden');
});

it('keeps a possible path from an unknown spread into rest parameters', async () => {
  const graph = await analyze({
    'entry.ts': 'function first(...args){return args[0]} const input=get(); const view=first(...input);',
  });
  expect(labels(graph, find(graph, 'input'))).toContain('view');
  expect(labels(graph, find(graph, 'view'))).toContain('input');
});

it('keeps fixed array slots separate from subsequent spreads in both directions', async () => {
  const graph = await analyze({
    'entry.ts':
      'const first=1, tail=get(), last=3; const list=[first,...tail,last]; const view=list[0]; const next=list[1];',
  });
  expect(labels(graph, find(graph, 'view'))).toContain('first');
  for (const source of ['tail', 'last']) {
    expect(labels(graph, find(graph, 'view'))).not.toContain(source);
    expect(labels(graph, find(graph, source))).not.toContain('view');
    expect(labels(graph, find(graph, source))).toContain('next');
  }
});

it('rebases a destructured array tail onto its own first slot', async () => {
  const graph = await analyze({
    'entry.ts': 'const first=1, second=2; const [head,...tail]=[first,second]; const view=tail[0];',
  });
  expect(labels(graph, find(graph, 'view'))).toContain('second');
  expect(labels(graph, find(graph, 'view'))).not.toContain('first');
  expect(labels(graph, find(graph, 'first'))).not.toContain('view');
  expect(labels(graph, find(graph, 'second'))).toContain('view');
});
