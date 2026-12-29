import { afterEach, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { Catalog } from '../renderer/systems/Catalog';
import { TeamSearch } from '../renderer/systems/TeamSearch';
import { IndexRevision } from '../renderer/ui';
import type { HubBridge, HubProject, HubResult } from '../shared/hub';
import type { Workspace } from '../shared/platform';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const project = (id: string): HubProject => ({
  id,
  revision: 'a'.repeat(40),
  files: 1,
  symbols: 1,
  partial: false,
  published: 1,
});
const result: HubResult = {
  account: 'Alex',
  projects: [project('one'), project('two')],
  hits: [],
  more: false,
};
const workspace = { id: 'checkout' } as Workspace;
const input = (name: string, value: string) =>
  fireEvent.change(screen.getByLabelText(name), { target: { value } });
async function click(label: string) {
  await act(async () => {
    fireEvent.click(screen.getByText(label));
  });
}

it('retains Team search across linked and primary revisions and disconnects once on leaving', async () => {
  vi.useFakeTimers();
  const request = vi.fn<HubBridge['request']>(async () => result);
  const query = vi.fn(async () => ({ id: 'local', definitions: [], packages: [], files: 1, symbols: 1 }));
  vi.stubGlobal('yggdrasil', { query, hub: { request } });
  const catalog = (revision: string) => (
    <IndexRevision.Provider value={revision}>
      <Catalog workspace={workspace} ask={vi.fn()} go={vi.fn()} />
    </IndexRevision.Provider>
  );
  const view = render(catalog('1/0'));
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
  await click('Team search');
  await click('Connect team search');
  input('Team symbol prefix', 'Cart');
  input('Team repository', 'two');
  for (const revision of ['1/1', '2/1']) {
    view.rerender(catalog(revision));
    expect(screen.getByLabelText('Team symbol prefix')).toHaveValue('Cart');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(screen.getByLabelText('Team repository')).toHaveValue('two');
    expect(request).toHaveBeenCalledTimes(1);
  }
  await click('Search team');
  expect(request).toHaveBeenLastCalledWith({
    kind: 'search',
    workspace: workspace.id,
    term: 'Cart',
    project: 'two',
  });
  await click('Packages');
  view.unmount();
  expect(request.mock.calls.map(([r]) => r.kind)).toEqual(['connect', 'search', 'disconnect']);
});

it('resets an expired publication filter before the next search', async () => {
  const remaining = { ...result, projects: [project('two')] };
  const request = vi.fn<HubBridge['request']>(async (req) => {
    if (req.kind === 'connect') return result;
    if (req.kind === 'search' && req.term && !req.project)
      return { ...remaining, hits: [{ project: 'two', name: 'Cart', path: 'shop.ts', line: 7 }] };
    return remaining;
  });
  render(<TeamSearch workspace={workspace.id} bridge={{ request }} />);
  await click('Connect team search');
  input('Team repository', 'one');
  await click('Refresh indexes');
  expect(screen.getByLabelText('Team repository')).toHaveValue('');
  expect(screen.queryByRole('option', { name: 'one' })).toBeNull();
  input('Team symbol prefix', 'Cart');
  await click('Search team');
  expect(request).toHaveBeenLastCalledWith({
    kind: 'search',
    workspace: workspace.id,
    term: 'Cart',
    project: '',
  });
  expect(screen.getByText('shop.ts · 7')).toBeInTheDocument();
});
