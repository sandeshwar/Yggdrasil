import { useState } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Detail, Graph, Platform, Query, Workspace } from '../shared/platform';
import { SemanticMap } from '../renderer/map/SemanticMap';
import { blocks, city, partition, ZoomGesture } from '../renderer/map/semantic';

vi.mock('../renderer/Source', () => ({
  default: ({ line }: { line: number }) => <div className="source-pane">Reading line {line}</div>,
}));

const graph: Graph = {
  nodes: [
    { path: 'src', count: 2048, language: 'Folder' },
    { path: 'test', count: 5, language: 'Folder' },
    { path: 'app.ts', language: 'TypeScript', count: 1 },
  ],
  edges: [
    { from: 'test', to: 'src', weight: 12 },
    { from: 'app.ts', to: 'src' },
    { from: 'src', to: 'src' },
    { from: 'src', to: 'omitted' },
  ],
  truncated: true,
};

describe('semantic layout', () => {
  it('partitions space without gaps or overlaps and ignores hidden links', () => {
    const items = blocks(graph);
    expect(items[0]).toMatchObject({ path: 'src', incoming: 13, outgoing: 0 });
    expect(items[1].outgoing).toBe(12);
    const total = items.reduce((n, b) => n + b.weight, 0);
    for (const [width, height] of [
      [1000, 80],
      [80, 1000],
      [720, 540],
    ]) {
      const tiles = partition(items, width, height);
      expect(tiles).toHaveLength(3);
      for (const a of tiles) {
        expect(a.width * a.height).toBeCloseTo((width * height * a.block.weight) / total);
        expect(a.x + a.width).toBeLessThanOrEqual(width + 1e-6);
        expect(a.y + a.height).toBeLessThanOrEqual(height + 1e-6);
        for (const b of tiles) {
          if (a === b) continue;
          expect(
            a.x + a.width <= b.x + 1e-6 ||
              a.y + a.height <= b.y + 1e-6 ||
              b.x + b.width <= a.x + 1e-6 ||
              b.y + b.height <= a.y + 1e-6,
          ).toBe(true);
        }
      }
    }
    expect(partition([], 10, 10)).toEqual([]);
    expect(partition(items, 0, 0)).toEqual([]);
  });
  it('uses painter order for city orbit and fits all vertices to the viewport', () => {
    const items = blocks(graph);
    const viewport = { x: 350, y: 250 };
    const view = city(items, viewport, 0.72, 0.51);
    const back = city(items, viewport, 0.72 + Math.PI, 0.51);
    expect(view.map((p) => p.index)).toEqual(back.map((p) => p.index).reverse());
    for (const plot of [...view, ...back]) {
      for (const face of [plot.side, plot.front, plot.roof]) {
        for (const vertex of face.split(' ')) {
          const [x, y] = vertex.split(',').map(Number);
          expect(x).toBeGreaterThanOrEqual(0);
          expect(y).toBeGreaterThanOrEqual(0);
          expect(x).toBeLessThanOrEqual(viewport.x);
          expect(y).toBeLessThanOrEqual(viewport.y);
        }
      }
    }
  });
  it('changes one level per trackpad gesture and clears momentum on reversal', () => {
    const wheel = new ZoomGesture();
    expect(wheel.step(-42, 0)).toBe(0);
    expect(wheel.step(60, 10)).toBe(0);
    expect(wheel.step(15, 20)).toBe(-1);
    expect(wheel.step(100, 40)).toBe(0);
    expect(wheel.step(-100, 250)).toBe(1);
  });
});

const detail: Detail = {
  path: 'src/main.ts',
  language: 'TypeScript',
  bytes: 222,
  lines: 44,
  imports: [],
  dependents: [],
  symbols: [
    { name: 'main', kind: 'function', line: 5 },
    { name: 'dispatch', kind: 'function', line: 19 },
  ],
};
const workspace: Workspace = {
  id: 'w',
  name: 'code',
  location: 'w',
  entry: detail.path,
  summary: {
    files: 2054,
    symbols: 2,
    edges: 13,
    skipped: 0,
    languages: [],
    updated: 0,
  },
};
const query = vi.fn(async (q: Query) => {
  if (q.type === 'architecture')
    return q.dir === ''
      ? graph
      : { nodes: [{ path: detail.path, language: detail.language }], edges: [], truncated: false };
  throw new Error('missing file');
});
const go = vi.fn();
function Zoom() {
  const [mode, change] = useState<'2d' | '3d'>('2d');
  return (
    <SemanticMap
      workspace={workspace}
      detail={detail}
      line={19}
      lookup={vi.fn()}
      go={go}
      mode={mode}
      onMode={change}
    />
  );
}
const button = (name: string) =>
  screen.findByLabelText(name, { selector: 'button,[role="button"]' }, { timeout: 3500 });
beforeEach(() => {
  window.yggdrasil = { query } as unknown as Platform;
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(900);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(640);
});
afterEach(() => {
  delete window.yggdrasil;
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe('semantic exploration', () => {
  it(
    'drills by wheel and keyboard and returns to the selected symbol and folder',
    { timeout: 12000 },
    async () => {
      render(<Zoom />);
      fireEvent.wheel(await button('src'), { deltaY: -88 });
      const file = await button('src/main.ts');
      fireEvent.keyDown(file, { key: '+' });
      const main = await screen.findByTitle('function main · L5');
      fireEvent.keyDown(main, { key: 'ArrowDown' });
      expect(screen.getByTitle('function dispatch · L19').closest('button')).toHaveFocus();
      fireEvent.click(screen.getByTitle('function dispatch · L19'));
      expect(await screen.findByText('Reading line 19')).toBeInTheDocument();
      fireEvent.click(await button('Follow calls'));
      expect(go).toHaveBeenCalledWith(detail.path, 'Flow', 19);
      fireEvent.click(await button('Open source'));
      expect(go).toHaveBeenCalledWith(detail.path, 'Source', 19);
      fireEvent.click(await button('Zoom out one level'));
      expect(screen.getByTitle('function dispatch · L19').closest('button')).toHaveAttribute(
        'aria-pressed',
        'true',
      );
      fireEvent.keyDown(screen.getByLabelText('Semantic zoom'), { key: 'Backspace' });
      expect(await button('src/main.ts')).toHaveAttribute('aria-pressed', 'true');
      fireEvent.click(screen.getByTitle('code'));
      expect(await button('src')).toHaveAttribute('aria-pressed', 'true');
    },
  );
  it(
    'asks Auri about a file, focused symbol and code without changing zoom level',
    { timeout: 12000 },
    async () => {
      render(<Zoom />);
      const folder = await button('src');
      expect(screen.queryByLabelText('Ask Auri')).toBeNull();
      fireEvent.click(folder);
      const file = await button('src/main.ts');
      fireEvent.click(await button('Ask Auri'));
      expect(go).toHaveBeenLastCalledWith(detail.path, 'Assist', 1);
      expect(file).toHaveAttribute('aria-pressed', 'true');
      fireEvent.click(file);
      const dispatch = await screen.findByTitle('function dispatch · L19');
      fireEvent.mouseEnter(dispatch);
      const ask = await button('Ask Auri');
      expect(ask).toHaveAccessibleDescription('Ask Auri about src/main.ts · L19');
      fireEvent.click(ask);
      expect(go).toHaveBeenLastCalledWith(detail.path, 'Assist', 19);
      expect(dispatch).toHaveAttribute('aria-pressed', 'true');
      fireEvent.click(dispatch);
      fireEvent.click(await button('Ask Auri'));
      expect(go).toHaveBeenCalledTimes(3);
      expect(go).toHaveBeenLastCalledWith(detail.path, 'Assist', 19);
      expect(await screen.findByText('Reading line 19')).toBeInTheDocument();
    },
  );
  it(
    'keeps the active child across treemap, city and matrix and surfaces partial results',
    { timeout: 12000 },
    async () => {
      render(<Zoom />);
      fireEvent.mouseEnter(await button('test'));
      expect(screen.getByText(/Partial/)).toBeInTheDocument();
      fireEvent.click(await button('City'));
      expect(await button('test')).toHaveAttribute('aria-pressed', 'true');
      fireEvent.click(await button('Matrix'));
      expect(screen.getByLabelText('Import counts from each row into each column')).toBeInTheDocument();
      expect(screen.getByTitle('test → src · 12 imports')).toHaveTextContent('12');
      expect(await button('test')).toHaveAttribute('aria-pressed', 'true');
      fireEvent.click(await button('Treemap'));
      fireEvent.click(await button('app.ts'));
      expect(await screen.findByText('missing file')).toBeInTheDocument();
      fireEvent.click(await button('Zoom out one level'));
      expect(await button('app.ts')).toHaveAttribute('aria-pressed', 'true');
    },
  );
});
