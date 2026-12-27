import { File as NodeFile } from 'node:buffer';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { WorkspaceIndex } from '../main/core/index.js';
import { MemoryIndex } from '../renderer/browser/memory.js';
import { isKnowledgeQuery, knowledge, type KnowledgeResult } from '../shared/knowledge.js';
import { focused } from '../shared/knowledge/focus.js';
import type { Detail } from '../shared/platform.js';

type Project = Record<string, string>;
function project(files: Project, check: (index: WorkspaceIndex) => void) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ygg-graph-'));
  const index = new WorkspaceIndex(root, ':memory:');
  try {
    for (const [name, body] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
      fs.writeFileSync(path.join(root, name), body);
    }
    index.refresh();
    check(index);
  } finally {
    index.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
}
function steps(result: KnowledgeResult) {
  const names = new Map(result.nodes.map((node) => [node.id, node.label]));
  return result.steps.map((step) => {
    const edge = result.edges[step.edge];
    return [
      names.get(edge.from),
      edge.kind,
      names.get(edge.to),
      edge.path,
      edge.line,
      step.depth,
      step.revisit ?? '',
    ];
  });
}
const query = { type: 'knowledge', path: 'entry.tsx' } as const;
const example = {
  'entry.tsx':
    "import { Item as Product } from './widgets';\nexport function Page(){\n  return <Product />;\n}",
  'widgets.ts': "export { default as Item } from './view';",
  'view.tsx':
    "import * as fmt from './format';\nexport default function View(){\n  return <span>{fmt.price(5)}</span>\n}",
  'format.ts': 'export const price = (n:number) => n.toFixed(2);',
};

describe('local knowledge snapshot', () => {
  it('binds JSX, re-exports, aliases and namespace members with source evidence on desktop and browser', async () => {
    const files = new Map(
      Object.entries(example).map(([name, body]) => [name, new NodeFile([body], name) as unknown as File]),
    );
    const browser = await MemoryIndex.build({ name: 'shop', files, skipped: 0 });
    const data = browser.execute(query) as KnowledgeResult;
    expect(steps(data)).toEqual([
      ['Page', 'renders', 'View', 'entry.tsx', 3, 1, ''],
      ['View', 'calls', 'price', 'view.tsx', 3, 2, ''],
    ]);
    const ids = new Set(data.nodes.map((node) => node.id));
    expect(ids.size).toBe(data.nodes.length);
    for (const edge of data.edges) expect(ids.has(edge.from) && ids.has(edge.to)).toBe(true);
    expect(data.edges.some((edge) => edge.kind === 'imports')).toBe(true);
    expect(data.edges.some((edge) => edge.kind === 'defines')).toBe(true);
    expect(data.truncated).toBe(false);
    project(example, (index) => {
      expect(knowledge(index, query)).toEqual(data);
      const inverse = knowledge(index, { ...query, path: 'format.ts', direction: 'in' });
      expect(steps(inverse)).toEqual([
        ['View', 'calls', 'price', 'view.tsx', 3, 1, ''],
        ['Page', 'renders', 'View', 'entry.tsx', 3, 2, ''],
      ]);
    });
  });
  it('separates parameter shadowing, callback bodies and imported functions', () => {
    project(
      {
        'entry.tsx':
          "import { run } from './api';\nfunction local(run:()=>void) { run() }\nfunction handler(){ return () => run() }\nfunction outer(){run()}",
        'api.ts': 'export function run(){}',
      },
      (index) => {
        const data = knowledge(index, { ...query, line: 2 });
        expect(data.steps).toEqual([]);
        expect(data.unresolved).toContainEqual(expect.objectContaining({ line: 2, label: 'run' }));
        expect(data.edges.filter((edge) => edge.kind === 'calls')).toHaveLength(2);
        const callback = data.nodes.find((node) => node.category === 'callback')!;
        expect(steps(focused(data, { ...query, symbol: callback.id }))[0]).toEqual([
          'callback',
          'calls',
          'run',
          'entry.tsx',
          3,
          1,
          '',
        ]);
        expect(() => focused(data, { ...query, symbol: 'made-up' })).toThrow();
      },
    );
  });
  it('finds concrete overload bodies and closes recursive branches', () => {
    project(
      {
        'entry.tsx':
          'function first(){}\nfunction sum(x:number):number;\nfunction sum(x:number){return x?sum(x-1):x}',
      },
      (index) => {
        const result = knowledge(index, { ...query, line: 2, depth: 4 });
        expect(steps(result)).toEqual([['sum', 'calls', 'sum', 'entry.tsx', 3, 1, 'cycle']]);
        expect(result.nodes.find((node) => node.id === result.root)?.line).toBe(3);
      },
    );
  });
  it('tracks class instantiation and method references, keeps actual repeated line numbers', () => {
    project(
      {
        'entry.tsx':
          'class Task {\n constructor(){this.start()}\n start(){}\n}\nfunction run(){\n new Task();\n new Task();\n}',
      },
      (index) => {
        const data = knowledge(index, { ...query, line: 5 });
        expect(steps(data)).toEqual([
          ['run', 'constructs', 'Task', 'entry.tsx', 6, 1, ''],
          ['Task', 'calls', 'start', 'entry.tsx', 2, 2, ''],
          ['run', 'constructs', 'Task', 'entry.tsx', 7, 1, 'shared'],
        ]);
      },
    );
  });
  it('stays inside the indexed snapshot and does not read unsupported code', () => {
    const detail = (path: string): Detail => ({
      path,
      language: 'Rust',
      bytes: 10,
      lines: 4,
      symbols: [{ name: 'go', line: 1, kind: 'function' }],
      imports:
        path === 'app.rs'
          ? [
              { line: 2, target: 'helpers.rs', specifier: 'helpers' },
              { line: 3, target: 'helpers.rs', specifier: 'helpers' },
            ]
          : [],
      dependents: [],
    });
    const readSource = vi.fn();
    const data = knowledge({ detail, readSource }, { ...query, path: 'app.rs' });
    expect(data.mode).toBe('imports');
    expect(steps(data)).toEqual([['app.rs', 'imports', 'helpers.rs', 'app.rs', 2, 1, '']]);
    expect(data.edges.filter((edge) => edge.kind === 'imports')).toHaveLength(2);
    expect(readSource).not.toHaveBeenCalled();
  });
  it('labels high fan-out partial, caps query work and does not swallow stale reads', () => {
    const detail = vi.fn((path: string): Detail => ({
      path,
      language: 'TypeScript',
      bytes: 100,
      lines: 1,
      symbols: [],
      dependents: [],
      imports:
        path === query.path
          ? Array.from({ length: 200 }, (_, i) => ({ target: i + '.ts', line: i + 1, specifier: './' + i }))
          : [],
    }));
    const data = knowledge({ detail, readSource: () => '' }, query);
    expect(data.truncated).toBe(true);
    expect(detail).toHaveBeenCalledTimes(24);
    expect(() =>
      knowledge(
        {
          detail,
          readSource: () => {
            throw new Error('stale file');
          },
        },
        query,
      ),
    ).toThrow('stale file');
  });
  it('bounds cycles, depths and the number of displayed steps', () => {
    project({ 'entry.tsx': 'function run(){' + 'send();'.repeat(205) + '}\nfunction send(){}' }, (index) => {
      const data = knowledge(index, query);
      expect(data.steps.length).toBe(200);
      expect(data.truncated).toBe(true);
    });
  });
  it('validates inputs before reading anything', () => {
    expect(isKnowledgeQuery(query)).toBe(true);
    for (const bad of [
      { depth: 0 },
      { depth: 5 },
      { line: -1 },
      { line: 0.5 },
      { direction: 'both' },
      { path: '../outside' },
      { path: '/tmp/file' },
      { symbol: 123 },
      { path: 'a\\b' },
    ]) {
      expect(isKnowledgeQuery({ ...query, ...bad })).toBe(false);
    }
  });
});

describe('Python call evidence', () => {
  const files = {
    'pkg/__init__.py': '',
    'pkg/main.py': [
      'from .util import cost as total',
      'from . import util',
      'def entry():',
      '    """total() in a docstring"""',
      '    # total() in a comment',
      '    return total(util.tax())',
      'def shadow(total):',
      '    return total()',
      'def override():',
      '    total = 42',
      '    return total()',
    ].join('\n'),
    'pkg/util.py': 'def cost(amount):\n    return amount\ndef tax():\n    return 2',
  };
  const start = { type: 'knowledge', path: 'pkg/main.py', line: 3 } as const;
  it('binds relative imports and module properties and separates shadowed names', async () => {
    const selection = new Map(
      Object.entries(files).map(([path, text]) => [path, new NodeFile([text], path) as unknown as File]),
    );
    const browser = await MemoryIndex.build({ name: 'python', files: selection, skipped: 0 });
    project(files, (index) => {
      const data = knowledge(index, start);
      expect(data.mode).toBe('calls');
      expect(steps(data)).toEqual([
        ['entry', 'calls', 'cost', 'pkg/main.py', 6, 1, ''],
        ['entry', 'calls', 'tax', 'pkg/main.py', 6, 1, ''],
      ]);
      expect(data.unresolved.map((site) => site.line)).toEqual([8, 11]);
      expect(browser.execute(start)).toEqual(data);
      expect(steps(knowledge(index, { ...start, path: 'pkg/util.py', line: 1, direction: 'in' }))).toEqual([
        ['entry', 'calls', 'cost', 'pkg/main.py', 6, 1, ''],
      ]);
    });
  });
  it('attributes instance calls to the right class and follows explicit constructors', () => {
    project(
      {
        'pkg/main.py':
          'class A:\n    def __init__(self):\n        self.go()\n    def go(self): pass\nclass B:\n    def go(self): pass\ndef main():\n    A()',
      },
      (index) => {
        const data = knowledge(index, { ...start, line: 7 });
        expect(steps(data)).toEqual([
          ['main', 'constructs', '__init__', 'pkg/main.py', 8, 1, ''],
          ['__init__', 'calls', 'go', 'pkg/main.py', 3, 2, ''],
        ]);
        expect(data.nodes.find((node) => node.id === data.edges[data.steps[1].edge].to)?.line).toBe(4);
      },
    );
  });
});

it('resolves Python exports sharing their module name', () => {
  project(
    { 'work.py': 'from util import util\ndef job(): util()', 'util.py': 'def util(): pass' },
    (index) => {
      expect(steps(knowledge(index, { type: 'knowledge', path: 'work.py' }))[0]).toEqual([
        'job',
        'calls',
        'util',
        'work.py',
        2,
        1,
        '',
      ]);
    },
  );
});

it('avoids calling explicitly erased type aliases in a mixed import', () => {
  project(
    {
      'entry.tsx': "import {type erased, run} from './api';\nfunction go(){erased();run()}",
      'api.ts': 'export function erased(){}\nexport function run(){}',
    },
    (index) => {
      expect(steps(knowledge(index, query))).toEqual([['go', 'calls', 'run', 'entry.tsx', 2, 1, '']]);
    },
  );
});
