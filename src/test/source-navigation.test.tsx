import { EditorView } from '@codemirror/view';
import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import Source from '../renderer/Source';
import type { Detail } from '../shared/platform';
import { useDomMethods } from './domMethods';

useDomMethods([
  [Range.prototype, 'getClientRects', () => []],
  [Range.prototype, 'getBoundingClientRect', () => new DOMRect()],
]);
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('follows only the clicked specifier on a shared line and preserves single-import jumps', async () => {
  const lines = [
    'import {a} from "./a"; import {b} from "./b";',
    'import {c} from "./c";',
    'import x from "dual"; const y = require("dual");',
    'import x from "./x"; const another = "./x"; import y from "./y";',
    'import z from "./z"; const example = "unrelated";',
    `const label="it's fine"; import p from "./p"; import q from './q';`,
  ];
  const detail: Detail = {
    path: 'src/main.ts',
    language: 'TypeScript',
    bytes: 140,
    lines: 506,
    dependents: [],
    symbols: [],
    imports: [
      { line: 501, specifier: './a', target: 'src/a.ts' },
      { line: 501, specifier: './b', target: 'src/b.ts' },
      { line: 502, specifier: './c', target: 'src/c.ts' },
      { line: 503, specifier: 'dual', target: 'src/module.ts' },
      { line: 503, specifier: 'dual', target: 'src/common.ts' },
      { line: 504, specifier: './x', target: 'x.ts' },
      { line: 504, specifier: './y', target: 'y.ts' },
      { line: 505, specifier: './z', target: 'z.ts' },
      { line: 506, specifier: './p', target: 'p.ts' },
      { line: 506, specifier: './q', target: 'q.ts' },
    ],
  };
  vi.stubGlobal('yggdrasil', { query: async () => lines });
  const go = vi.fn();
  const pos = vi.spyOn(EditorView.prototype, 'posAtCoords');
  render(<Source detail={detail} line={501} go={go} lookup={vi.fn()} />);
  const code = await screen.findByLabelText('Source code');
  function click(token: string, metaKey = false) {
    pos.mockReturnValue(lines.join('\n').indexOf(token) + 1);
    fireEvent.mouseDown(code, { ctrlKey: !metaKey, metaKey });
  }
  click('./a');
  click('./b', true);
  click('{b}');
  click('{c}');
  click('dual');
  click('./x');
  click('./y');
  click('unrelated');
  click('./q');
  expect(go.mock.calls).toEqual([
    ['src/a.ts', 'Source'],
    ['src/b.ts', 'Source'],
    ['src/c.ts', 'Source'],
    ['y.ts', 'Source'],
    ['q.ts', 'Source'],
  ]);
});
