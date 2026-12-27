import { File as NodeFile } from 'node:buffer';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { WorkspaceIndex } from '../main/core/index.js';
import { MemoryIndex } from '../renderer/browser/memory.js';
import { knowledge, type KnowledgeResult } from '../shared/knowledge.js';

const main = 'cmd/main.go';
const api = 'api/v2/order.go';
const sources = {
  'go.mod': 'module store.local/shop',
  [main]: [
    'package main',
    'import (',
    '  "store.local/shop/api/v2"',
    '  pay "store.local/shop/payment"',
    ')',
    'func main() {',
    '  total := order.Quote[int](3)',
    '  pay.Charge(total)',
    '}',
    'func shadow(pay func(int), order int) { pay(2); order.Quote(3) }',
  ].join('\r\n'),
  [api]: [
    'package order',
    'func Quote[T ~int](n T) int { return price(int(n)) }',
    'func price(count int) int { return count * 4 }',
  ].join('\n'),
  'payment/run.go': 'package payment\nfunc Charge(total int) {}',
};
function calls(data: KnowledgeResult) {
  const labels = new Map(data.nodes.map((n) => [n.id, n.label]));
  return data.steps.map(({ edge }) => {
    const { from, to, line } = data.edges[edge];
    return [labels.get(from), labels.get(to), line];
  });
}
async function browser(project: Record<string, string>) {
  const files = new Map(
    Object.entries(project).map(([name, body]) => [name, new NodeFile([body], name) as unknown as File]),
  );
  return MemoryIndex.build({ name: 'shop', files, skipped: 0 });
}

describe('Go call tracing', () => {
  it('uses declared package names and explicit aliases in both workers, including callers and generics', async () => {
    const memory = await browser(sources);
    const query = { type: 'knowledge', path: main, line: 6 } as const;
    const data = memory.execute(query) as KnowledgeResult;
    expect(data.mode).toBe('calls');
    expect(data.truncated).toBe(false);
    expect(calls(data)).toEqual([
      ['main', 'Quote', 7],
      ['Quote', 'price', 2],
      ['main', 'Charge', 8],
    ]);
    expect(data.unresolved.map((n) => n.label)).toEqual(expect.arrayContaining(['pay', 'order.Quote']));
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ygg-go-'));
    const index = new WorkspaceIndex(root, ':memory:');
    try {
      for (const [name, body] of Object.entries(sources)) {
        const file = path.join(root, name);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, body);
      }
      index.refresh();
      expect(knowledge(index, query)).toEqual(data);
      const incoming = knowledge(index, { ...query, path: api, line: 3, direction: 'in' });
      expect(calls(incoming)).toEqual([
        ['Quote', 'price', 2],
        ['main', 'Quote', 7],
      ]);
    } finally {
      index.close();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('isolates receiver methods and avoids guesses for dynamic calls, closures, shadowed names and duplicate definitions', async () => {
    const memory = await browser({
      'server.go': [
        'package app',
        'type Server struct{}',
        'type Client struct{}',
        'func (s *Server) Serve() { s.read(); other.read(); go run(); defer run(); dup(); s.stop() }',
        'func (c *Client) read() {}',
        'func (s *Server) read() { s.Serve() }',
        'func run() { f := func() { run() }; f() }',
        'func shadow() { run := callback; run() }',
        'func dup() {}',
        'func dup() {}',
        'func (*Server) stop() {}',
      ].join('\n'),
    });
    const data = memory.execute({ type: 'knowledge', path: 'server.go', line: 4 }) as KnowledgeResult;
    expect(calls(data)).toEqual([
      ['Serve', 'read', 4],
      ['read', 'Serve', 6],
      ['Serve', 'run', 4],
      ['Serve', 'run', 4],
      ['Serve', 'stop', 4],
    ]);
    expect(data.steps[1].revisit).toBe('cycle');
    expect(data.unresolved.map((n) => n.label)).toEqual(['other.read', 'dup', 'f', 'run']);
    expect(data.edges.filter((e) => e.kind === 'calls')).toHaveLength(5);
  });
});
