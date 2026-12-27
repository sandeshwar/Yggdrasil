import { fireEvent, render, screen, within } from '@testing-library/react';
import { it, expect, vi, afterEach } from 'vitest';
import type { Graph } from '../shared/platform';
import DependencyMap from '../renderer/map/DependencyMap';
import { measureMap } from '../renderer/map/lenses';
import { topology } from '../renderer/map/layout';
import { graphSvg } from '../renderer/map/export';

const graph: Graph = {
  nodes: ['a.ts', 'b.ts', 'c.ts', 'd.ts', 'e.test.ts', 'folder', 'f.ts'].map((path) => ({
    path,
    language: path === 'folder' ? 'Folder' : 'TypeScript',
  })),
  edges: [
    { from: 'a.ts', to: 'b.ts', weight: 4 },
    { from: 'b.ts', to: 'a.ts' },
    { from: 'b.ts', to: 'c.ts' },
    { from: 'b.ts', to: 'c.ts' },
    { from: 'c.ts', to: 'c.ts' },
    { from: 'd.ts', to: 'b.ts' },
    { from: 'e.test.ts', to: 'b.ts' },
    { from: 'e.test.ts', to: 'folder' },
    { from: 'folder', to: 'f.ts' },
    { from: 'other.test.ts', to: 'd.ts' },
  ],
  truncated: true,
};
const net = topology(graph);
const index = (path: string) => net.ids.get(path)!;
afterEach(() => vi.restoreAllMocks());

it('measures distinct neighbors without duplicate, self or missing links', () => {
  const overlay = measureMap(net, 'coupling', 'light')!;
  expect(overlay.ranked[0]).toBe(index('b.ts'));
  expect(overlay.measures[index('b.ts')].badge).toBe('4');
  expect(overlay.measures[index('c.ts')].badge).toBe('1');
  expect(overlay.measures[index('a.ts')].badge).toBe('1');
  expect(overlay.measures[index('d.ts')].badge).toBe('1');
  expect(measureMap(net, 'language', 'dark')).toBeUndefined();
});

it('distinguishes groups closed by return paths from adjacent cycles and self links', () => {
  const overlay = measureMap(net, 'cycles', 'dark')!;
  expect(overlay.ranked.map((i) => net.nodes[i].path)).toEqual(['a.ts', 'b.ts', 'c.ts']);
  expect(overlay.measures[index('a.ts')].badge).toBe('C1');
  expect(overlay.measures[index('b.ts')].badge).toBe('C1');
  expect(overlay.measures[index('c.ts')].badge).toBe('C2');
  expect(overlay.description).toMatch(/Folder links/);
  expect(measureMap(topology({ ...graph, edges: [] }), 'cycles', 'light')!.ranked).toHaveLength(0);
});

it('finds shortest visible directed test paths without walking through folder groups', () => {
  const overlay = measureMap(net, 'tests', 'light')!;
  expect(overlay.measures[index('e.test.ts')].badge).toBe('T');
  expect(overlay.measures[index('b.ts')].badge).toBe('1');
  expect(overlay.measures[index('c.ts')].badge).toBe('2');
  expect(overlay.measures[index('d.ts')].description).toBe('No test path visible');
  expect(overlay.measures[index('f.ts')].description).toBe('No test path visible');
  expect(overlay.ranked).toHaveLength(4);
  const next = topology({
    ...graph,
    nodes: [...graph.nodes, { path: 'test/b.ts', language: 'TypeScript' }],
    edges: [...graph.edges, { from: 'test/b.ts', to: 'c.ts' }],
  });
  expect(measureMap(next, 'tests', 'light')!.measures[next.ids.get('c.ts')!].badge).toBe('1');
});

it.each([true, false])('exports the active lens, including node evidence in SVG (spatial %s)', (spatial) => {
  const projected = net.nodes.map((_, i) => ({ x: i * 270, y: 0, z: 0, scale: 1 }));
  const result = graphSvg(net, projected, 1, spatial, 0, undefined, 'dark', 'cycles');
  const doc = new DOMParser().parseFromString(result, 'image/svg+xml');
  expect(doc.querySelector('parsererror')).toBeNull();
  expect(doc.documentElement.textContent).toContain('Cycles · 2 cycle groups in view');
  expect(doc.querySelector('g title')?.textContent).toContain('Cycle group C1');
});

it('retains the lens across 2D and 3D, ranks, selects, restores keyboard focus and clears the lens', () => {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  const props = { graph, selected: 'd.ts', onMode: vi.fn(), onOpen: vi.fn(), onSelect: vi.fn() };
  const { rerender, container } = render(<DependencyMap {...props} mode="2d" />);
  const lens = (name: string) => within(screen.getByLabelText('Color nodes by')).getByText(name);
  const node = screen.getByLabelText('b.ts');
  const transform = node.style.transform;
  fireEvent.click(screen.getByLabelText('Map lenses'));
  fireEvent.click(lens('Coupling'));
  expect(node.style.transform).toBe(transform);
  expect(node).toHaveAttribute('aria-description', '4 distinct neighbors in this view');
  expect(screen.getByText(/Partial · 7 in view/)).toBeInTheDocument();
  const results = screen.getByRole('list', { name: 'Coupling results' });
  fireEvent.click(within(results).getAllByRole('button')[0]);
  expect(props.onSelect).toHaveBeenCalledWith('b.ts');
  expect(props.onOpen).not.toHaveBeenCalled();
  expect(node).toHaveFocus();
  rerender(<DependencyMap {...props} mode="3d" />);
  expect(container.querySelector('.ym-scene')).toHaveAttribute('data-lens', 'coupling');
  fireEvent.click(screen.getByLabelText('Map lenses'));
  fireEvent.click(lens('Cycles'));
  expect(screen.getByLabelText('a.ts')).toHaveAttribute(
    'aria-description',
    expect.stringContaining('Cycle group C1'),
  );
  fireEvent.click(lens('Test links'));
  expect(screen.getByLabelText('e.test.ts')).toHaveAttribute(
    'aria-description',
    'Likely test by name in this view',
  );
  fireEvent.click(lens('Language'));
  expect(screen.getByLabelText('e.test.ts')).not.toHaveAttribute('aria-description');
  fireEvent.keyDown(lens('Language'), { key: 'Escape' });
  expect(screen.getByLabelText('Map lenses')).toHaveFocus();
  expect(screen.getByLabelText('Map lenses')).toHaveAttribute('aria-expanded', 'false');
});
