import { describe, it, expect, vi } from 'vitest';
import { combineSystems, systems, systemLimits, type SystemsResult } from '../shared/systems';
import { validate } from '../main/validation';

function scan(files: Record<string, string>, dir = '') {
  return systems(
    Object.entries(files).map(([path, body]) => ({ path, read: () => body })),
    { type: 'systems', dir },
  );
}
function pairs(result: SystemsResult) {
  return result.links.map((e) => [result.nodes[e.from].label, e.kind, result.nodes[e.to].label]);
}
describe('service contracts', () => {
  it('resolves route shapes and methods across languages without exposing headers, credentials or query values', () => {
    const graph = scan({
      'client.ts': [
        'fetch(`https://user:secret@host/api/orders/${id}?token=secret#hint`)',
        "axios.post('/api/orders/3', data)",
        "fetch('/api/orders/15',{method:'PATCH',headers:{Authorization:'secret'}})",
        "fetch('/api/users/1');fetch('/api/orders/'+unknown)",
      ].join('\n'),
      'web.py': "@app.route('/api/orders/<int:key>', methods=['GET','PATCH'])\ndef get(key): pass",
      'api.java': '@PostMapping("/api/orders/{orderId}")',
      'api.go': 'http.HandleFunc("GET /api/users/{user}",handler)',
    });
    expect(pairs(graph)).toEqual([
      ['/api/orders/:param', 'calls', '/api/orders/:key'],
      ['/api/orders/3', 'calls', '/api/orders/:orderId'],
      ['/api/orders/15', 'calls', '/api/orders/:key'],
      ['/api/users/1', 'calls', '/api/users/:user'],
    ]);
    expect(graph.nodes.find((n) => n.dynamic)).toMatchObject({ line: 4, label: 'Dynamic URL' });
    expect(graph.limited).toBe(false);
    expect(JSON.stringify(graph)).not.toMatch(/secret|Authorization|token=|user:|#hint/);
  });
  it('marks duplicate candidates across repositories without conflating identical relative paths', () => {
    const a = scan({ 'app.ts': "app.get('/items/:id',fn);fetch('/items/3')" });
    const b = scan({ 'app.ts': "app.get('/items/3',fn);app.post('/items/3',fn)" });
    const joined = combineSystems([
      { repo: 'r0', data: a },
      { repo: 'r1', data: b },
    ]);
    expect(joined.links).toHaveLength(2);
    expect(joined.links.every((e) => e.ambiguous)).toBe(true);
    expect(joined.links.map((e) => joined.nodes[e.to].repo)).toEqual(['r0', 'r1']);
    expect(a.links[0].ambiguous).toBe(false);
    expect(b.nodes[0].id).toBe(0);
  });
  it('keeps unresolved calls and ignores comments, declarations and dynamic methods', () => {
    const graph = scan({
      'a.ts': [
        "// fetch('/fake')",
        "/*\napp.get('/fake',handler) */",
        'const sample="app.get(\'/fake\', fn)";',
        'function fetch(url){return 0}',
        "fetch(url);fetch('/items',options);fetch('/items',{method:verb});fetch('/items',{...options})",
        "fetch('/items/x');app.get('/items',f);map.get('abc');",
      ].join('\n'),
      'a.py': "# requests.post('/fake')\nrequests.delete('/items')",
    });
    expect(graph.nodes.filter((n) => n.dynamic)).toHaveLength(4);
    expect(graph.nodes.some((n) => n.label.includes('fake'))).toBe(false);
    expect(graph.links).toHaveLength(0);
  });
  it('links literal topics independently of payloads and preserves fan-out', () => {
    const graph = scan({
      'orders.ts': "bus.publish('order.paid', payment);bus.publish(dynamic, payment)",
      'accounting.py': "event.subscribe('order.paid',book)",
      'metrics.ts': "queue.consume('order.paid',count);queue.consume('order.created',track)",
    });
    expect(graph.links).toHaveLength(2);
    expect(graph.links.every((e) => e.kind === 'delivers' && !e.ambiguous)).toBe(true);
    expect(JSON.stringify(graph)).not.toContain('payment');
  });
});
describe('data stores', () => {
  it('tracks Flask blueprint prefixes, tuple methods and adjacent Python SQL fragments', () => {
    const graph = scan({
      'auth.py': [
        "bp = Blueprint('auth', __name__, url_prefix='/auth')",
        "@bp.route('/register', methods=('GET','POST'))",
        'def register():',
        '    "Select accounts from server."',
        '    return db.execute(',
        "       'SELECT name'",
        "       ' FROM users'",
        "       ' JOIN posts ON posts.author=users.id')",
      ].join('\n'),
      'schema.sql': 'CREATE TABLE users(id INT);CREATE TABLE posts(author INT);',
      'register.js': "fetch('/auth/register',{method:'POST'})",
    });
    expect(graph.nodes.filter((n) => n.kind === 'route').map((n) => n.method)).toEqual(['GET', 'POST']);
    expect(graph.nodes.filter((n) => n.kind === 'read').map((n) => n.line)).toEqual([7, 8]);
    expect(pairs(graph)).toEqual([
      ['users', 'reads', 'users'],
      ['posts', 'reads', 'posts'],
      ['/auth/register', 'calls', '/auth/register'],
    ]);
  });
  it('records columns at their source lines, inline and table foreign keys, reads, joins and writes', () => {
    const graph = scan({
      'db/schema.sql': [
        '-- CREATE TABLE bogus (id BIGINT);',
        'CREATE TABLE IF NOT EXISTS public.people ("id" INTEGER PRIMARY KEY);',
        'CREATE TABLE orders (',
        '  id INT,',
        '  total DECIMAL(10, 2) DEFAULT 0,',
        '  owner_id INT REFERENCES public.people(id),',
        '  PRIMARY KEY (id),',
        '  CONSTRAINT manager FOREIGN KEY (owner_id) REFERENCES people(id)',
        ');',
      ].join('\r\n'),
      'worker.py':
        'cursor.execute("""SELECT id, total\\nFROM orders o\\nJOIN people p ON p.id=o.owner_id\\nWHERE secret=7""")'.replaceAll(
          '\\n',
          '\n',
        ),
      'worker.ts':
        "db.query('INSERT INTO orders (id) VALUES ($1)');db.query(`UPDATE orders SET total=3`);db.query('DELETE FROM orders')",
    });
    const orders = graph.nodes.find((n) => n.kind === 'table' && n.label === 'orders');
    expect(orders?.columns).toEqual([
      { name: 'id', type: 'INT', primary: true, line: 4 },
      { name: 'total', type: 'DECIMAL', line: 5 },
      { name: 'owner_id', type: 'INT', line: 6 },
    ]);
    expect(orders?.references).toEqual([
      { table: 'public.people', column: 'owner_id', target: 'id', line: 6 },
      { table: 'people', column: 'owner_id', target: 'id', line: 8 },
    ]);
    expect(graph.nodes.filter((n) => n.kind === 'read').map((n) => n.line)).toEqual([2, 3]);
    expect(graph.links.map((e) => e.kind)).toEqual([
      'references',
      'references',
      'reads',
      'reads',
      'writes',
      'writes',
      'writes',
    ]);
    expect(JSON.stringify(graph)).not.toMatch(/secret|bogus|DECIMAL\(/);
  });
  it('handles Prisma mapped tables and literal relation targets', () => {
    const graph = scan({
      'schema.prisma': [
        'model Account {',
        ' id Int @id',
        ' @@map("accounts")',
        '}',
        'model Order {',
        ' id Int @id',
        ' accountId Int',
        ' account Account @relation(fields: [accountId], references: [id])',
        '}',
      ].join('\n'),
      'order.ts': 'prisma.account.findMany();prisma.order.update({data})',
    });
    expect(pairs(graph)).toEqual([
      ['Order', 'references', 'accounts'],
      ['account', 'reads', 'accounts'],
      ['order', 'writes', 'Order'],
    ]);
    expect(graph.links[0]).toMatchObject({ column: 'accountId', target: 'id', line: 8 });
  });
});
describe('resource and scope boundaries', () => {
  it('scopes before touching files and reports unavailable source', () => {
    const ignored = vi.fn();
    const graph = systems(
      [
        { path: 'apps/ui/passwords.env', read: ignored },
        { path: 'apps/ui-other/file.ts', read: ignored },
        {
          path: 'apps/ui/db.sql',
          read: () => {
            throw Error('Stale file');
          },
        },
        { path: 'apps/ui/app.ts', read: () => "fetch('/hi')" },
      ],
      { type: 'systems', dir: 'apps/ui' },
    );
    expect(ignored).not.toHaveBeenCalled();
    expect(graph).toMatchObject({ files: 1, skipped: 1 });
    expect(() => validate({ type: 'systems', dir: '../outside' })).toThrow();
  });
  it('bounds malformed or excessive inputs', () => {
    const graph = scan({ 'client.ts': "fetch('/f');".repeat(systemLimits.nodes + 1) });
    expect(graph.nodes.length).toEqual(systemLimits.nodes);
    expect(graph.limited).toBe(true);
    expect(scan({ 'a.sql': 'CREATE TABLE bad (foo INTEGER' }).limited).toBe(true);
    expect(scan({ 'x.py': '#'.repeat(systemLimits.maxFile + 1) }).skipped).toBe(1);
  });
  it('limits pathological fan-out and does not silently truncate a candidate set', () => {
    const graph = scan({
      'client.ts': "fetch('/f');".repeat(140),
      'app.ts': "app.get('/f', fn);".repeat(140),
    });
    expect(graph.limited).toBe(true);
    expect(graph.links.length).toBeLessThanOrEqual(systemLimits.links);
    expect(graph.links.length % 140).toBe(0);
    expect(graph.links.every((l) => l.ambiguous)).toBe(true);
  });
});
