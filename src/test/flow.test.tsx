import { expect, it, vi } from 'vitest';
import { render, fireEvent, screen, within } from '@testing-library/react';
import { Flow } from '../renderer/flow/Flow';
import { knowledge, type KnowledgeQuery } from '../shared/knowledge';
import type { Detail } from '../shared/platform';

it(
  'lets a reviewer inspect call sites, collapse branches, refocus locally and explore relationship evidence',
  { timeout: 15000 },
  async () => {
    const path = 'billing.ts';
    const detail: Detail = {
      path,
      language: 'TypeScript',
      bytes: 200,
      lines: 6,
      symbols: [],
      imports: [],
      dependents: [],
    };
    const index = {
      detail: () => detail,
      readSource: () =>
        'function charge(){\n check()\n}\nfunction check(){\n validate()\n}\nfunction validate(){}',
    };
    const query = vi.fn(async (request: KnowledgeQuery) => knowledge(index, request));
    const old = window.yggdrasil;
    Object.defineProperty(window, 'yggdrasil', { value: { query }, configurable: true });
    try {
      const go = vi.fn();
      render(<Flow detail={detail} line={1} go={go} />);
      const tree = within(await screen.findByRole('list', {}, { timeout: 4000 }));
      expect(tree.getByText('validate')).toBeInTheDocument();
      expect(go).not.toHaveBeenCalled();
      fireEvent.click(screen.getByText('Ask Auri'));
      expect(go).toHaveBeenLastCalledWith(path, 'Assist', 1);
      fireEvent.click(tree.getByLabelText('Ask Auri about check at billing.ts:2'));
      expect(go).toHaveBeenLastCalledWith(path, 'Assist', 2);

      fireEvent.click(tree.getByTitle('Open check in billing.ts at line 2'));
      expect(go).toHaveBeenCalledWith(path, 'Source', 2);
      fireEvent.click(tree.getByLabelText('Toggle check'));
      expect(tree.queryByText('validate')).toBeNull();
      fireEvent.click(tree.getByTitle('Focus on check'));
      expect(screen.getByRole('list')).toHaveTextContent('validate');
      fireEvent.click(screen.getByText('Ask Auri'));
      expect(go).toHaveBeenLastCalledWith(path, 'Assist', 4);
      expect(query).toHaveBeenCalledTimes(1);
      fireEvent.click(screen.getByText('Knowledge graph'));
      fireEvent.change(screen.getByLabelText('Relationship'), { target: { value: 'calls' } });
      expect(screen.getByRole('status')).toHaveTextContent('2 matching links');
      fireEvent.change(screen.getByLabelText('Filter graph'), { target: { value: 'charge' } });
      expect(screen.getByRole('status')).toHaveTextContent('1 matching');
      fireEvent.click(screen.getByLabelText('Ask Auri about check at billing.ts:2'));
      expect(go).toHaveBeenLastCalledWith(path, 'Assist', 2);
      expect(query).toHaveBeenCalledTimes(1);
      fireEvent.click(screen.getByText('Call tree'));
      fireEvent.change(screen.getByLabelText('Direction'), { target: { value: 'in' } });
      expect(await screen.findByRole('list', {}, { timeout: 4000 })).toHaveTextContent('charge');
    } finally {
      Object.defineProperty(window, 'yggdrasil', { value: old, configurable: true });
    }
  },
);
