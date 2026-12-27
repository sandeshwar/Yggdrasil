import { File as NodeFile } from 'node:buffer';
import { render, screen, fireEvent, within, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { MemoryIndex } from '../renderer/browser/memory';
import { Flow } from '../renderer/flow/Flow';
import type { Detail, Query } from '../shared/platform';

it(
  'explores source locations, keyboard links, boundaries and Auri without recomputing the graph',
  { timeout: 15000 },
  async () => {
    const files = {
      'cart.ts': "import {price} from './price';\nconst input=3;\nconst total=price(input);\nsave(total);",
      'price.ts': 'export function price(quantity:number) {\nreturn quantity * 4;\n}',
    };
    const index = await MemoryIndex.build({
      name: 'UI',
      skipped: 0,
      files: new Map(Object.entries(files).map(([p, s]) => [p, new NodeFile([s], p) as unknown as File])),
    });
    const detail = index.execute({ type: 'detail', path: 'cart.ts' }) as Detail;
    const query = vi.fn(async (q: Query) => index.execute(q));
    const go = vi.fn();
    const old = window.yggdrasil;
    Object.defineProperty(window, 'yggdrasil', { value: { query }, configurable: true });
    try {
      const view = render(<Flow detail={detail} line={3} go={go} />);
      fireEvent.click(screen.getByRole('button', { name: 'Data flow' }));
      const graph = within(await screen.findByRole('region', { name: 'Data flow graph' }, { timeout: 5000 }));
      const selected = graph.getByRole('button', { pressed: true });
      expect(selected).toHaveTextContent('total');
      expect(await screen.findByLabelText('Source preview')).toHaveTextContent('const total');
      fireEvent.keyDown(selected, { key: 'ArrowLeft' });
      expect(graph.getByRole('button', { pressed: true })).toHaveTextContent('price()');
      fireEvent.click(graph.getByText('quantity'));
      await waitFor(() =>
        expect(screen.getByLabelText('Source preview')).toHaveTextContent('price(quantity:number)'),
      );
      fireEvent.click(screen.getByRole('button', { name: 'Ask Auri' }));
      expect(go).toHaveBeenLastCalledWith('price.ts', 'Assist', 1);
      fireEvent.click(screen.getByRole('button', { name: 'Open source' }));
      expect(go).toHaveBeenLastCalledWith('price.ts', 'Source', 1);
      fireEvent.click(screen.getByRole('button', { name: 'Focus value' }));
      expect(screen.getByLabelText('Trace value')).toHaveDisplayValue(/quantity/);
      fireEvent.change(screen.getByLabelText('Range'), { target: { value: '1' } });
      expect(graph.queryByText('save()')).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Reset value' }));
      expect(graph.getByRole('button', { pressed: true })).toHaveTextContent('total');
      fireEvent.click(screen.getByRole('checkbox', { name: 'Follow unknown calls' }));
      expect(query.mock.calls.filter(([q]) => q.type === 'dataflow')).toHaveLength(1);
      fireEvent.click(screen.getByRole('button', { name: 'Recorded trace' }));
      expect(screen.queryByRole('region', { name: 'Data flow graph' })).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Call tree' }));
      expect(await screen.findByRole('list')).toHaveClass('flow-tree');
      view.unmount();
    } finally {
      Object.defineProperty(window, 'yggdrasil', { value: old, configurable: true });
    }
  },
);
