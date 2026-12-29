import { afterEach, it, expect, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { IndexRevision } from '../renderer/ui';
import { SavedLinks } from '../renderer/systems/Repositories';
import { Systems } from '../renderer/systems/Systems';
import { captures } from '../renderer/flow/captures';
import type { IndexStatus, Workspace } from '../shared/platform';
import type { FleetRequest } from '../shared/fleet';
import type { RecordedSpan } from '../shared/otlp';
const previous = window.yggdrasil;
afterEach(() => {
  Object.defineProperty(window, 'yggdrasil', { value: previous, configurable: true });
});
async function setup() {
  const workspace = { id: 'main', entry: 'index.ts' } as Workspace;
  let repos = [
    { alias: 'r0', name: 'web', files: 3 },
    { alias: 'r1', name: 'api', files: 4 },
  ];
  let hits = [
    { repo: 'r0', label: 'cart', path: 'src/cart.ts', line: 1 },
    { repo: 'r1', label: 'cart', path: 'src/cart.ts', line: 1 },
  ];
  const request = vi.fn(async (req: FleetRequest) => {
    if (req.kind === 'browse')
      return {
        kind: 'entries',
        entries: req.dir
          ? [{ path: 'src/cart.ts', directory: false, language: 'TypeScript' }]
          : [{ path: 'src', directory: true, language: '' }],
      };
    if (req.kind === 'find') return { kind: 'matches', hits, partial: [] };
    return { kind: 'links', saved: req.kind === 'save' ? 1 : 0, repos };
  });
  const source = vi.fn(async () => ['// linked checkout']);
  const query = vi.fn(async (req: { type: string }) =>
    req.type === 'systems'
      ? {
          nodes: [
            {
              kind: 'route',
              id: 0,
              label: '/orders/:id',
              repo: 'r1',
              path: 'src/cart.ts',
              line: 1,
              method: 'GET',
            },
          ],
          links: [],
          files: 1,
        }
      : ['// active workspace'],
  );
  let receive: ((status: IndexStatus) => void) | undefined;
  const monitor = {
    subscribe: (listener: typeof receive) => {
      receive = listener;
      return () => {
        receive = undefined;
      };
    },
  };
  const notify = (id = 'main', alias = 'r1', total = 1) =>
    act(() => {
      receive?.({ id, enabled: true, watching: 2, limited: false, linked: { alias, total } });
    });
  const list = vi.fn(async () => repos);
  const localUnlink = vi.fn(async () => {
    repos = repos.slice(0, 1);
    hits = hits.slice(0, 1);
    return repos;
  });
  Object.defineProperty(window, 'yggdrasil', {
    value: { monitor, query, lab: { list, source, unlink: localUnlink }, fleet: { request }, assistant: {} },
    configurable: true,
  });
  const go = vi.fn(),
    ask = vi.fn();
  const show = (revision: number) => (
    <IndexRevision.Provider value={revision}>
      <Systems {...{ workspace, go, ask }} />
    </IndexRevision.Provider>
  );
  const view = render(show(1));
  const reindex = (revision: number) => view.rerender(show(revision));
  await screen.findByText('2 repositories', { exact: false });
  function unlink() {
    repos = repos.slice(0, 1);
    hits = hits.slice(0, 1);
    notify('main', 'r1', 0);
  }
  return { go, ask, request, source, query, workspace, notify, reindex, unlink, list, localUnlink };
}
async function click(name: string) {
  fireEvent.click(await screen.findByText(name, { selector: 'button' }));
}
it('browses linked source by alias, saves paths explicitly and hands off the selected excerpt', async () => {
  const { request, source, ask, go } = await setup();
  await click('Repositories');
  await click('Save linked folders');
  await screen.findByText('Saved folder paths locally.');
  expect(request).toHaveBeenCalledWith({ kind: 'save', workspace: 'main' });
  fireEvent.click(screen.getByTitle('Browse api'));
  await waitFor(() =>
    expect(request).toHaveBeenCalledWith({
      kind: 'browse',
      alias: 'r1',
      dir: '',
      offset: 0,
      workspace: 'main',
    }),
  );
  fireEvent.click(await screen.findByTitle('src'));
  fireEvent.click(await screen.findByTitle('src/cart.ts'));
  await screen.findByText(/linked checkout/);
  expect(source).toHaveBeenCalledWith('main', 'r1', 'src/cart.ts', 1, 33);
  await click('Inspect with Auri');
  expect(ask).toHaveBeenCalledWith('index.ts', 1, { repo: 'r1', path: 'src/cart.ts', line: 1 });
  fireEvent.change(screen.getByLabelText('Search all repositories'), { target: { value: 'cart' } });
  await click('Search');
  await screen.findByText('2 matches');
  await screen.findByText(/active workspace/);
  await click('Open source');
  expect(go).toHaveBeenCalledWith('src/cart.ts', 'Source', 1);
  fireEvent.change(screen.getByLabelText('Filter repository results'), { target: { value: 'r1' } });
  await screen.findByText(/linked checkout/);
}, 15000);
it('shows trace uncertainty, filters identical paths and keeps trace fields out of Auri and index lookups', async () => {
  const { request, source, ask, go, workspace } = await setup();
  const parent = { id: 'p', service: 'web', duration: 55n, status: 'OK', name: 'checkout' } as RecordedSpan;
  const child = {
    id: 'c',
    service: 'api',
    parent: 'p',
    duration: 27n,
    status: 'Error',
    name: 'GET /orders/3',
    source: { file: '/secret/src/cart.ts', line: 1 },
  } as RecordedSpan;
  captures.set(workspace, {
    traces: [{ id: 'trace', start: 0n, duration: 55n, spans: [parent, child], missing: 0, errors: 1 }],
    index: 0,
    selected: 'p',
    active: false,
    offset: 0,
    filename: 'billing.json',
    service: '',
  });
  await click('Requests');
  source.mockClear();
  await screen.findByText('web → api');
  await click('Match recorded file');
  await screen.findByText(/Several paths match/);
  expect(source).not.toHaveBeenCalled();
  expect(request).toHaveBeenCalledWith({ kind: 'find', workspace: 'main', mode: 'files', query: 'cart.ts' });
  fireEvent.change(screen.getByLabelText('Service repository'), { target: { value: 'r1' } });
  await click('Match recorded file');
  await screen.findByText(/linked checkout/);
  await click('Inspect with Auri');
  expect(ask).toHaveBeenCalledWith('index.ts', 1, { repo: 'r1', path: 'src/cart.ts', line: 1 });
  await click('Find HTTP handlers');
  await screen.findByText(/1 inferred handler/);
  await click('Open waterfall');
  expect(go).toHaveBeenCalledWith('index.ts', 'Flow', 1);
  expect(captures.get(workspace)).toMatchObject({ selected: 'c', active: true });
  fireEvent.click(screen.getByLabelText('Error spans only'));
  await click('Clear trace');
  expect(captures.has(workspace)).toBe(false);
}, 15000);

it('refreshes a linked preview without changing the search, filter or pending input and ignores late results', async () => {
  const { request, source, notify } = await setup();
  await click('Repositories');
  const field = screen.getByLabelText('Search all repositories') as HTMLInputElement;
  fireEvent.change(field, { target: { value: 'cart' } });
  await click('Search');
  await screen.findByText('2 matches');
  fireEvent.change(screen.getByLabelText('Filter repository results'), { target: { value: 'r1' } });
  await screen.findByText(/linked checkout/);
  fireEvent.change(field, { target: { value: 'new query' } });
  request.mockClear();
  source.mockClear();
  notify('another workspace');
  expect(request).not.toHaveBeenCalled();
  let resolve!: (lines: string[]) => void;
  source.mockImplementationOnce(
    () =>
      new Promise<string[]>((done) => {
        resolve = done;
      }),
  );
  notify();
  await waitFor(() => expect(source).toHaveBeenCalledTimes(1));
  expect(screen.queryByText(/linked checkout/)).toBeNull();
  source.mockResolvedValueOnce(['latest source']);
  notify();
  await screen.findByText(/latest source/);
  await act(async () => {
    resolve(['outdated content']);
  });
  expect(screen.queryByText(/outdated content/)).toBeNull();
  expect(request).toHaveBeenLastCalledWith({
    kind: 'find',
    workspace: 'main',
    mode: 'symbols',
    query: 'cart',
  });
  expect((screen.getByLabelText('Filter repository results') as HTMLSelectElement).value).toBe('r1');
  expect(field.value).toBe('new query');
}, 15000);

it('refreshes linked contracts only when included and preserves the filter across scans', async () => {
  const { query, notify } = await setup();
  await screen.findByLabelText('Filter systems');
  const scans = () => query.mock.calls.filter(([q]) => q.type === 'systems').length;
  const original = scans();
  notify();
  fireEvent.click(screen.getByLabelText('Include linked repositories'));
  await screen.findByLabelText('Filter systems');
  expect(scans()).toBe(original + 1);
  fireEvent.change(screen.getByLabelText('Filter systems'), { target: { value: 'orders' } });
  notify();
  await waitFor(() => expect(scans()).toBe(original + 2));
  expect(((await screen.findByLabelText('Filter systems')) as HTMLInputElement).value).toBe('orders');
}, 15000);

it.each(['r0', 'r1'])('invalidates the selected HTTP handler when %s moves or removes it', async (repo) => {
  const { workspace, query, source, reindex, notify, go, ask } = await setup();
  const parent: RecordedSpan = {
    id: 'p',
    name: 'checkout',
    service: 'web',
    status: 'OK',
    start: 0n,
    duration: 55n,
    depth: 0,
  };
  const child: RecordedSpan = {
    ...parent,
    id: 'c',
    parent: 'p',
    service: 'api',
    name: 'GET /orders/3',
    depth: 1,
  };
  captures.set(workspace, {
    traces: [{ id: 'trace', start: 0n, duration: 55n, spans: [parent, child], missing: 0, errors: 0 }],
    index: 0,
    selected: 'p',
    active: false,
    offset: 0,
    filename: 'billing.json',
    service: '',
  });
  await click('Requests');
  let line = 1;
  const path = 'src/cart.ts';
  const lines = () => (line === 1 ? ['original handler'] : ['unrelated code', 'moved handler']);
  source.mockImplementation(async () => lines());
  query.mockImplementation(async ({ type }) =>
    type === 'systems'
      ? {
          nodes: line
            ? [{ kind: 'route', id: 0, label: '/orders/:id', repo, path, line, method: 'GET' }]
            : [],
          links: [],
          files: 1,
        }
      : lines(),
  );
  await click('Find HTTP handlers');
  await click(repo + ' / ' + path + ' · L1 · /orders/:id');
  expect(await screen.findByLabelText('System source preview')).toHaveTextContent('original handler');
  const refresh = (revision: number) => (repo === 'r0' ? reindex(revision) : notify());
  line = 2;
  refresh(2);
  expect(screen.queryByLabelText('System evidence')).toBeNull();
  await click(repo + ' / ' + path + ' · L2 · /orders/:id');
  const preview = await screen.findByLabelText('System source preview');
  expect(preview.querySelector('[data-focus="true"]')).toHaveTextContent('moved handler');
  if (repo === 'r0') {
    await click('Open source');
    await click('Ask Auri');
    expect(go).toHaveBeenCalledWith(path, 'Source', 2);
    expect(ask).toHaveBeenCalledWith(path, 2);
  } else {
    await click('Inspect with Auri');
    expect(ask).toHaveBeenCalledWith('index.ts', 1, { repo, path, line: 2 });
  }
  line = 0;
  refresh(3);
  await screen.findByText(/0 inferred handler/);
  expect(screen.queryByLabelText('System evidence')).toBeNull();
});

it('keeps restored links usable and reports unavailable cache accounting separately', async () => {
  const primary = { alias: 'r0', name: 'web', files: 1 };
  const restored = [primary, { alias: 'r1', name: 'orders', files: 2 }];
  const update = vi.fn();
  const request = async (req: FleetRequest) => ({
    kind: 'links' as const,
    saved: 1,
    repos: req.kind === 'saved' ? [primary] : restored,
    warning: req.kind === 'saved' ? 'Initial cache unavailable' : 'Could not measure linked indexes.',
  });
  await act(async () => {
    render(
      <SavedLinks
        bridge={{ request }}
        busy={false}
        setBusy={vi.fn()}
        repos={[primary]}
        id="main"
        update={update}
      />,
    );
  });
  expect(screen.getByRole('alert')).toHaveTextContent('Initial cache unavailable');
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Reopen 1 saved link' }));
  });
  expect(screen.getByRole('status')).toHaveTextContent('Reopened saved repositories.');
  expect(screen.getByRole('alert')).toHaveTextContent('Could not measure linked indexes.');
  expect(update).toHaveBeenCalledWith(restored);
});

it('drops an externally unlinked filter and shows the remaining primary result', async () => {
  const { unlink, go } = await setup();
  await click('Repositories');
  const field = screen.getByLabelText('Search all repositories');
  fireEvent.change(field, { target: { value: 'cart' } });
  await click('Search');
  await screen.findByText('2 matches');
  fireEvent.change(screen.getByLabelText('Filter repository results'), { target: { value: 'r1' } });
  await screen.findByText(/linked checkout/);
  fireEvent.change(field, { target: { value: 'pending input' } });
  unlink();
  await screen.findByText(/active workspace/);
  expect(screen.getByLabelText('Filter repository results')).toHaveValue('');
  expect(screen.getByText('1 match')).toBeVisible();
  expect(field).toHaveValue('pending input');
  await click('Open source');
  expect(go).toHaveBeenCalledWith('src/cart.ts', 'Source', 1);
});

it('returns the browser to the primary root when another panel unlinks its checkout', async () => {
  const { unlink, request } = await setup();
  await click('Repositories');
  fireEvent.click(screen.getByTitle('Browse api'));
  fireEvent.click(await screen.findByTitle('src'));
  fireEvent.click(await screen.findByTitle('src/cart.ts'));
  await screen.findByText(/linked checkout/);
  request.mockClear();
  const input = screen.getByLabelText('Search all repositories');
  fireEvent.change(input, { target: { value: 'draft search' } });
  unlink();
  await waitFor(() =>
    expect(request).toHaveBeenCalledWith({
      kind: 'browse',
      alias: 'r0',
      workspace: 'main',
      dir: '',
      offset: 0,
    }),
  );
  expect(screen.queryByText(/linked checkout/)).toBeNull();
  expect(screen.getByTitle('Browse web')).toHaveAttribute('aria-pressed', 'true');
  expect(input).toHaveValue('draft search');
});

it('does not resurrect a locally unlinked repository when an earlier monitor list arrives late', async () => {
  const { list, localUnlink, notify } = await setup();
  const old = await list();
  let finish!: () => void;
  list.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = () => resolve(old);
      }),
  );
  notify();
  await waitFor(() => expect(finish).toBeDefined());
  await click('Unlink');
  list.mockClear();
  await click('Confirm unlink');
  await waitFor(() => expect(localUnlink).toHaveBeenCalled());
  await act(async () => finish());
  expect(list).not.toHaveBeenCalled();
  expect(screen.queryByText('2 repositories', { exact: false })).toBeNull();
  expect(screen.queryByLabelText('Include linked repositories')).toBeNull();
});
