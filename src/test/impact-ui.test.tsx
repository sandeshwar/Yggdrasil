import { useState } from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { useDomMethods } from './domMethods';
import { Impact } from '../renderer/Insights';
import { Toolbar } from '../renderer/Toolbar';
import { Affected } from '../renderer/review/Affected';
import type { Location } from '../renderer/navigation';
import type { View } from '../renderer/ui';
import type { AffectedResult } from '../shared/affected';
import type { Detail, Query, Workspace } from '../shared/platform';

useDomMethods();
afterEach(() => vi.unstubAllGlobals());

function Tabs({ desktop, change }: { desktop: boolean; change: (view: View) => void }) {
  const [view, set] = useState<View>('Map');
  return (
    <Toolbar
      desktop={desktop}
      current={{ path: 'a.ts', view, line: 1, root: 'a.ts', depth: 1 }}
      workspaceName="shop"
      filtered={false}
      changeView={(next) => {
        change(next);
        set(next);
      }}
      setModal={vi.fn()}
      scope={vi.fn()}
      drill={vi.fn()}
    />
  );
}
it('keeps four main tabs and shows the menu view in use beside them', () => {
  const change = vi.fn();
  const { rerender } = render(<Tabs desktop change={change} />);
  const nav = screen.getByLabelText('Workspace views');
  const menu = nav.querySelector('details')!;
  const main = () =>
    Array.from(nav.querySelectorAll(':scope > button:not(.export)')).map((button) => button.textContent);
  expect(main()).toEqual(['Map', 'Source', 'Impact', 'Review']);
  menu.open = true;
  fireEvent.click(within(menu).getByText('Flow'));
  expect(change).toHaveBeenCalledWith('Flow');
  expect(menu.open).toBe(false);
  expect(main()).toEqual(['Map', 'Source', 'Impact', 'Review', 'Flow']);
  expect(within(menu).queryByText('Flow')).toBeNull();
  menu.open = true;
  fireEvent.keyDown(within(menu).getByText('Zoom'), { key: 'Escape' });
  expect(menu.open).toBe(false);
  expect(menu.querySelector('summary')).toHaveFocus();
  rerender(<Tabs desktop={false} change={change} />);
  for (const name of ['Review', 'Overview', 'History']) expect(within(nav).queryByText(name)).toBeNull();
});

const detail: Detail = {
  path: 'src/cart.ts',
  language: 'TypeScript',
  bytes: 1,
  lines: 9,
  imports: [],
  dependents: [],
  symbols: [
    { name: 'total', kind: 'function', line: 1 },
    { name: 'gone', kind: 'function', line: 5 },
  ],
};
const workspace: Workspace = {
  id: 'shop',
  name: 'shop',
  location: 'shop',
  entry: detail.path,
  summary: { files: 4, symbols: 2, edges: 2, skipped: 0, languages: [], updated: 1 },
};
function View({ go }: { go: () => void }) {
  const [filters, set] = useState<Location['impactFilters']>();
  return (
    <Impact
      detail={detail}
      line={1}
      workspace={workspace}
      go={go}
      onMap={vi.fn()}
      excludeTypes={false}
      setExcludeTypes={vi.fn()}
      filters={filters}
      setFilters={set}
      choose={vi.fn()}
    />
  );
}
it('narrows impact to one declaration and warns about imports that lead nowhere', async () => {
  const query = vi.fn(async (q: Query) => {
    if (q.type === 'impact')
      return {
        affected: [
          { path: 'src/checkout.ts', depth: 1 },
          { path: 'src/other.ts', depth: 1 },
        ],
        cycle: [],
        truncated: false,
        gaps: { total: 1, possible: [{ path: 'src/lazy.ts', line: 3, specifier: '~/cart' }] },
      };
    if (q.type === 'symbolImpact') {
      if (q.symbol === 'gone') throw new Error('This file does not declare gone at the top level.');
      return {
        path: q.path,
        symbol: q.symbol,
        names: [q.symbol],
        affected: [{ path: 'src/checkout.ts', depth: 1, line: 1, symbols: [], from: q.path }],
        truncated: false,
      };
    }
  });
  vi.stubGlobal('yggdrasil', { query });
  const go = vi.fn();
  render(<View go={go} />);
  expect(await screen.findByText('src/other.ts')).toBeInTheDocument();
  fireEvent.click(screen.getByTitle('src/lazy.ts'));
  expect(go).toHaveBeenCalledWith('src/lazy.ts', 'Source', 3);
  const pick = screen.getByLabelText('Changed declaration');
  fireEvent.change(pick, { target: { value: 'total' } });
  expect(await screen.findByText('src/checkout.ts')).toBeInTheDocument();
  expect(screen.queryByText('src/other.ts')).toBeNull();
  expect(screen.queryByText('This list may be incomplete')).toBeNull();
  fireEvent.change(pick, { target: { value: 'gone' } });
  expect(await screen.findByText(/does not declare gone/)).toBeInTheDocument();
  fireEvent.change(pick, { target: { value: '' } });
  expect(await screen.findByText('src/other.ts')).toBeInTheDocument();
});

it('lists affected files and tests only when the reviewed head is checked out', async () => {
  const head = 'a'.repeat(40);
  const result: AffectedResult = {
    base: 'b'.repeat(40),
    head,
    mergeBase: 'b'.repeat(40),
    changed: [{ path: 'src/cart.ts', status: 'M', symbols: ['total'] }],
    affected: [
      {
        path: 'src/checkout.ts',
        depth: 1,
        line: 4,
        symbols: [{ name: 'pay', line: 4 }],
        from: 'src/cart.ts',
      },
      { path: 'test/cart.test.ts', depth: 1, line: 1, symbols: [], from: 'src/cart.ts' },
    ],
    tests: [{ path: 'test/cart.test.ts', depth: 1, line: 1, from: 'src/cart.ts' }],
    broken: [{ path: 'src/old.ts', line: 2, specifier: './removed' }],
    untraced: [{ path: 'package.json', reason: 'config' }],
    truncated: false,
  };
  const query = vi.fn(async () => result);
  vi.stubGlobal('yggdrasil', { query });
  const go = vi.fn();
  const { rerender } = render(<Affected base={result.base} head={head} go={go} />);
  expect(query).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('Find affected files and tests'));
  fireEvent.click(await screen.findByTitle('src/checkout.ts'));
  expect(go).toHaveBeenCalledWith('src/checkout.ts', 'Source', 4);
  expect(screen.getAllByTitle('test/cart.test.ts')).toHaveLength(1);
  expect(screen.getByText('./removed no longer exists')).toBeInTheDocument();
  expect(screen.getByText(/package\.json: Project configuration/)).toBeInTheDocument();
  rerender(<Affected base={result.base} head={'c'.repeat(40)} go={go} />);
  expect(screen.getByRole('alert')).toHaveTextContent('Check out this head revision');
  expect(screen.queryByTitle('src/checkout.ts')).toBeNull();
});
