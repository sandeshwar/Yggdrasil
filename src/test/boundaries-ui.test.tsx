import { expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { checkBoundaries, type BoundaryPolicy, type BoundaryQuery } from '../shared/boundaries';
import Boundaries from '../renderer/simulation/Boundaries';

it('checks imports, opens the exact site, asks Auri and clears the rule', async () => {
  const query = vi.fn(async (q: BoundaryQuery) =>
    checkBoundaries(
      [{ path: 'views/page.ts' }, { path: 'infra/api.ts' }],
      [{ from: 'views/page.ts', to: 'infra/api.ts', typeOnly: false, line: 4 }],
      q.policy,
    ),
  );
  const prior = window.yggdrasil;
  Object.defineProperty(window, 'yggdrasil', { configurable: true, value: { query } });
  try {
    const go = vi.fn();
    function Editor() {
      const [policy, setPolicy] = useState<BoundaryPolicy>();
      return <Boundaries policy={policy} setPolicy={setPolicy} go={go} />;
    }
    render(<Editor />);
    for (const [name, value] of [
      ['Rule ID', 'page'],
      ['From', 'views'],
      ['To', 'infra'],
    ]) {
      fireEvent.change(screen.getByLabelText(name), { target: { value } });
    }
    fireEvent.click(screen.getByText('Add rule'));
    expect(await screen.findByText('Errors found', {}, { timeout: 5000 })).toBeInTheDocument();
    expect(query).toHaveBeenCalledWith(expect.objectContaining({ type: 'boundaries' }));
    fireEvent.click(screen.getByText('views/page.ts · L4'));
    expect(go).toHaveBeenLastCalledWith('views/page.ts', 'Source', 4);
    fireEvent.click(screen.getByText('Ask Auri'));
    expect(go).toHaveBeenLastCalledWith('views/page.ts', 'Assist', 4);
    fireEvent.click(screen.getByLabelText('Remove rule page'));
    expect(screen.queryByText('Export policy')).not.toBeInTheDocument();
  } finally {
    Object.defineProperty(window, 'yggdrasil', { configurable: true, value: prior });
  }
}, 15000);
