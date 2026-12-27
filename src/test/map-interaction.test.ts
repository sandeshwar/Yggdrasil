import { createElement } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { it, expect, vi, afterEach, beforeEach } from 'vitest';
import DependencyMap from '../renderer/map/DependencyMap';
import type { Graph } from '../shared/platform';

const graph: Graph = {
  nodes: [
    { path: 'frontend', language: 'Folder', count: 8 },
    { path: 'main.ts', language: 'TypeScript' },
    { path: 'styles.css', language: 'CSS' },
  ],
  edges: [
    { from: 'main.ts', to: 'frontend', weight: 3 },
    { from: 'main.ts', to: 'styles.css' },
  ],
  truncated: false,
};
beforeEach(() => {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
});
afterEach(() => vi.restoreAllMocks());

it('keeps keyboard navigation and selection available without a graphics context', () => {
  const props = {
    graph,
    mode: '2d' as const,
    selected: 'main.ts',
    onMode: vi.fn(),
    onOpen: vi.fn(),
    onSelect: vi.fn(),
  };
  render(createElement(DependencyMap, props));
  const main = screen.getByRole('button', { name: 'main.ts' });
  const folder = screen.getByRole('button', { name: 'frontend' });
  expect(main).toHaveAttribute('aria-pressed', 'true');
  expect(folder).toHaveTextContent('8 files');
  fireEvent.click(folder);
  expect(props.onSelect).toHaveBeenCalledWith('frontend');
  fireEvent.keyDown(main, { key: 'ArrowLeft' });
  expect(folder).toHaveFocus();
  fireEvent.keyDown(folder, { key: 'Enter' });
  expect(props.onOpen).toHaveBeenCalledWith('frontend');
  fireEvent.click(screen.getByRole('button', { name: '3D' }));
  expect(props.onMode).toHaveBeenCalledWith('3d');
});

it('switches 3D layouts and clears stale state when the scope changes', () => {
  const props = {
    graph,
    mode: '3d' as const,
    selected: 'main.ts',
    onMode: vi.fn(),
    onOpen: vi.fn(),
    onSelect: vi.fn(),
  };
  const { rerender } = render(createElement(DependencyMap, props));
  fireEvent.click(screen.getByRole('button', { name: 'Cluster' }));
  expect(screen.getByRole('button', { name: 'Layers' })).toBeInTheDocument();
  fireEvent.doubleClick(screen.getByRole('button', { name: 'styles.css' }));
  expect(props.onOpen).toHaveBeenCalledWith('styles.css');
  rerender(createElement(DependencyMap, { ...props, graph: { nodes: [], edges: [], truncated: false } }));
  expect(screen.getByText('No files in this view')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Export map as SVG' })).toBeDisabled();
  expect(screen.queryByRole('button', { name: 'main.ts' })).toBeNull();
});

it.each(['2d', '3d'] as const)('finds and centers a loaded path in %s without filtering the map', (mode) => {
  const onSelect = vi.fn();
  const onOpen = vi.fn();
  const { container } = render(
    createElement(DependencyMap, {
      graph: {
        ...graph,
        nodes: [
          { path: 'api/src/index.ts', language: 'TypeScript' },
          { path: 'web/src/index.ts', language: 'TypeScript' },
          ...graph.nodes,
        ],
      },
      mode,
      selected: null,
      onMode: vi.fn(),
      onOpen,
      onSelect,
    }),
  );
  const toggle = screen.getByRole('button', { name: 'Find on map' });
  fireEvent.click(toggle);
  const input = screen.getByRole('combobox', { name: 'Find on map' });
  expect(input).toHaveFocus();
  fireEvent.change(input, { target: { value: 'unknown' } });
  fireEvent.keyDown(input, { key: 'Enter' });
  expect(screen.getByRole('status')).toHaveTextContent('No matching nodes');
  expect(onSelect).not.toHaveBeenCalled();
  fireEvent.change(input, { target: { value: 'SRC/INDEX' } });
  expect(screen.getAllByRole('option')).toHaveLength(2);
  fireEvent.keyDown(input, { key: 'ArrowUp' });
  fireEvent.keyDown(input, { key: 'Enter' });
  expect(onSelect).toHaveBeenCalledWith('web/src/index.ts');
  expect(onOpen).not.toHaveBeenCalled();
  expect(screen.getByRole('button', { name: 'web/src/index.ts' })).toHaveFocus();
  expect(container.querySelectorAll('[data-node]')).toHaveLength(5);
  expect(input).not.toBeInTheDocument();
  fireEvent.keyDown(document.activeElement!, { key: 'f', metaKey: true });
  fireEvent.keyDown(screen.getByRole('combobox'), { key: 'Escape' });
  expect(toggle).toHaveFocus();
});
