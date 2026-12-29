import { File as NodeFile } from 'node:buffer';
import { fireEvent, render, screen, within, waitFor } from '@testing-library/react';
import { it, vi, expect, afterEach } from 'vitest';
import { Systems } from '../renderer/systems/Systems';
import { MemoryIndex } from '../renderer/browser/memory';
import { combineSystems, systems } from '../shared/systems';
import type { Query, Workspace } from '../shared/platform';

const previous = window.yggdrasil;
afterEach(() => {
  Object.defineProperty(window, 'yggdrasil', { value: previous, configurable: true });
});
const workspace = { id: 'checkout' } as Workspace;
const files = {
  'front.ts': "fetch('/api/orders/3')",
  'server.ts':
    "app.get('/api/orders/:id', async ()=>{\\n await db.query('select * from orders');\\n bus.publish('order.read',data);\\n});".replaceAll(
      '\\n',
      '\n',
    ),
  'db/schema.sql':
    'CREATE TABLE people(id INT PRIMARY KEY);\nCREATE TABLE orders (\n  id INTEGER,\n  customer_id INT REFERENCES people(id)\n);',
  'messages.py': "bus.subscribe('order.read', count)",
};
async function setup() {
  const index = await MemoryIndex.build({
    name: 'workspace',
    skipped: 0,
    files: new Map(
      Object.entries(files).map(([name, str]) => [name, new NodeFile([str], name) as unknown as File]),
    ),
  });
  const query = vi.fn(async (q: Query) => index.execute(q));
  Object.defineProperty(window, 'yggdrasil', { value: { query }, configurable: true });
  const props = { workspace, go: vi.fn(), ask: vi.fn() };
  render(<Systems {...props} />);
  return { query, ...props };
}
it('follows a request through same-file evidence to tables and foreign keys, with source and Auri handoff', async () => {
  const { query, go, ask } = await setup();
  // This first render waits for an actual in-memory systems scan.
  await screen.findByRole('region', { name: 'System map' }, { timeout: 5000 });
  expect(screen.getByText('4 candidate links')).toBeInTheDocument();
  const diagram = () => within(screen.getByRole('region', { name: 'System map' }));
  expect(diagram().getByRole('button', { name: /Client · GET/ })).toHaveTextContent('/api/orders/3');
  fireEvent.click(diagram().getByRole('button', { name: /Same file · Read/ }));
  fireEvent.click(diagram().getByRole('button', { name: /Reads · orders/ }));
  expect(diagram().getByRole('button', { name: /References.*people/ })).toHaveTextContent('people');
  fireEvent.click(screen.getByRole('button', { name: /customer_id INT L4/i }));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Ask Auri' })).toBeEnabled());
  fireEvent.click(screen.getByRole('button', { name: 'Ask Auri' }));
  expect(ask).toHaveBeenCalledWith('db/schema.sql', 4);
  fireEvent.click(screen.getByRole('button', { name: 'Open source' }));
  expect(go).toHaveBeenCalledWith('db/schema.sql', 'Source', 4);
  fireEvent.click(diagram().getByRole('button', { name: /References.*people/ }));
  expect(diagram().getByRole('button', { name: /Referenced by/ })).toHaveTextContent('orders');
  fireEvent.click(screen.getByRole('button', { name: 'Back to previous system location' }));
  expect(await screen.findByLabelText('System source preview')).toHaveTextContent('customer_id');
  fireEvent.change(screen.getByLabelText('System category'), { target: { value: 'messages' } });
  expect(diagram().getByRole('button', { name: /Consumed by/ })).toHaveTextContent('messages.py');
  fireEvent.click(screen.getByText('Connections by file'));
  fireEvent.change(await screen.findByLabelText('Find connected files'), { target: { value: 'reads' } });
  fireEvent.click(screen.getByTitle('server.ts → db/schema.sql'));
  expect(screen.getByRole('heading', { name: 'orders' })).toBeInTheDocument();
  expect(query.mock.calls.filter(([q]) => q.type === 'systems')).toHaveLength(1);
  fireEvent.change(screen.getByLabelText('Filter systems'), { target: { value: 'missing' } });
  expect(screen.getByText('No matching locations.')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
  fireEvent.change(screen.getByLabelText('Systems folder'), { target: { value: 'db/' } });
  fireEvent.click(screen.getByRole('button', { name: 'Scan folder' }));
  expect(await screen.findByText('1 candidate link')).toBeInTheDocument();
  expect(query).toHaveBeenCalledWith({ type: 'systems', dir: 'db' });
}, 15000);

it('returns from a connected table to the exact foreign-key reference', async () => {
  const { go, ask } = await setup();
  fireEvent.click(await screen.findByText('Connections by file', {}, { timeout: 5000 }));
  fireEvent.change(await screen.findByLabelText('Find connected files'), { target: { value: 'references' } });
  fireEvent.click(screen.getByTitle('db/schema.sql → db/schema.sql'));
  fireEvent.click(screen.getByRole('button', { name: 'Back to previous system location' }));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Open source' })).toBeEnabled());
  fireEvent.click(screen.getByRole('button', { name: 'Open source' }));
  expect(go).toHaveBeenCalledWith('db/schema.sql', 'Source', 4);
  fireEvent.click(screen.getByRole('button', { name: 'Ask Auri' }));
  expect(ask).toHaveBeenCalledWith('db/schema.sql', 4);
}, 15000);

it(
  'only reads linked source by alias, supports opt-out and explicit unlink',
  { timeout: 15000 },
  async () => {
    const local = systems([{ path: 'api.ts', read: () => "app.get('/api',fn)" }], {
      type: 'systems',
      dir: '',
    });
    const remote = systems([{ path: 'api.ts', read: () => "fetch('/api')" }], { type: 'systems', dir: '' });
    const data = combineSystems([
      { repo: 'r0', data: local },
      { repo: 'r1', data: remote },
    ]);
    const query = vi.fn(async (q: Query) =>
      q.type === 'systems' ? (q.linked ? data : local) : ["app.get('/api',fn)"],
    );
    const primary = { alias: 'r0', name: 'API', files: 1 };
    const lab = {
      list: vi.fn(async () => [primary]),
      link: vi.fn(async () => [primary, { alias: 'r1', name: 'UI', files: 1 }]),
      unlink: vi.fn(async () => [primary]),
      source: vi.fn(async () => ["fetch('/api')"]),
    };
    Object.defineProperty(window, 'yggdrasil', { value: { query, lab }, configurable: true });
    render(<Systems workspace={workspace} ask={vi.fn()} go={vi.fn()} />);
    await screen.findByText('0 candidate links');
    fireEvent.click(screen.getByRole('button', { name: 'Link repository to systems' }));
    fireEvent.click(await screen.findByRole('button', { name: /Client · GET/ }));
    await waitFor(() =>
      expect(screen.getByLabelText('System source preview')).toHaveTextContent("fetch('/api')"),
    );
    expect(lab.source).toHaveBeenCalledWith('checkout', 'r1', 'api.ts', 1, 7);
    expect(screen.queryByRole('button', { name: 'Open source' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Ask Auri' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByLabelText('Include linked repositories'));
    await screen.findByText('0 candidate links');
    fireEvent.click(screen.getByText(/2 repositories/));
    fireEvent.click(screen.getByRole('button', { name: 'Unlink' }));
    expect(lab.unlink).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Confirm unlink' }));
    await waitFor(() => expect(lab.unlink).toHaveBeenCalledWith('checkout', 'r1'));
  },
);
