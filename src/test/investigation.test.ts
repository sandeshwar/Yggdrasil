import { Blob as NodeBlob } from 'node:buffer';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { investigate, investigationBrief, keywords } from '../shared/investigate.js';
import { MemoryIndex } from '../renderer/browser/memory';
import { WorkspaceIndex } from '../main/core/index.js';
import { AssistantController } from '../main/assistant/controller.js';
import { parseAnswer, validateRequest } from '../main/assistant/provider.js';
import { validate } from '../main/validation.js';
import type { Session } from '../main/session.js';
import type { Workspace } from '../shared/platform.js';
import { useRecording, record, clearRecording, transferRecording } from '../renderer/assistant/recording';
import { encodeActivity, parseActivity } from '../shared/activity';

afterEach(() => vi.unstubAllGlobals());
describe('feature investigation', () => {
  it('links matches, nearby tests and duplicates across disconnected files in both workers', async () => {
    const copy = Array.from(
      { length: 8 },
      (_, i) => 'const amount' + i + ' = payload.items[' + i + '].value;',
    ).join('\n');
    const files = new Map([
      ['billing.ts', "import './fees';\nexport function refundOrder(){\n" + copy + '\n}'],
      ['legacy.ts', '// refundOrder support should never upload this string\n' + copy],
      ['fees.ts', 'export const fee = 20;'],
      ['billing.test.ts', "import './billing';"],
    ]);
    const root = mkdtempSync(path.join(tmpdir(), 'research-'));
    const db = new WorkspaceIndex(root, ':memory:');
    try {
      for (const [name, body] of files) writeFileSync(path.join(root, name), body);
      db.refresh();
      const query = 'Where does refundOrder work?';
      const data = investigate(db, query);
      expect(data.matches[0]).toMatchObject({ path: 'billing.ts', line: 2 });
      expect(data.related).toContainEqual(expect.objectContaining({ path: 'billing.test.ts', test: true }));
      expect(data.imports).toContainEqual({ from: 'billing.ts', to: 'fees.ts', line: 1, typeOnly: false });
      expect(data.duplicates).toContainEqual({
        path: 'legacy.ts',
        line: 2,
        otherPath: 'billing.ts',
        otherLine: 3,
      });
      expect(investigationBrief(data)).toContain('billing.test.ts:1');
      expect(investigationBrief(data)).not.toContain('never upload');
      expect(JSON.stringify(data)).not.toContain('payload.items');
      const browser = await MemoryIndex.build({
        name: 'demo',
        files: new Map([...files].map(([name, source]) => [name, new NodeBlob([source]) as unknown as Blob])),
        skipped: 0,
      });
      expect(browser.execute({ type: 'investigate', query })).toEqual(data);
      expect(investigate(db, 'zzzz').matches).toEqual([]);
    } finally {
      db.close();
      rmSync(root, { recursive: true, force: true });
    }
  });
  it('flags an empty investigation when the index could not read a matching file', async () => {
    const file = new NodeBlob(['console.log("quokka")']) as unknown as Blob;
    const files = new Map([['source.ts', file]]);
    vi.spyOn(file, 'arrayBuffer').mockRejectedValueOnce(new Error('read failed'));
    const run = async () =>
      investigate(await MemoryIndex.build({ name: 'app', files, skipped: 0 }), 'quokka');
    expect(await run()).toMatchObject({ partial: true, matches: [] });
    expect(await run()).toMatchObject({ partial: false, matches: [{ path: 'source.ts' }] });
  });
  it('bounds the search and separates meaningful terms', () => {
    expect(keywords('Where does getOrder_total work?')).toEqual(['getOrder_total', 'Order', 'total']);
    expect(keywords('one two three four five six seven')).toHaveLength(5);
    for (const query of ['  ', 'one\ntwo', null, 'a'.repeat(257)])
      expect(() => validate({ type: 'investigate', query })).toThrow();
    const search = vi.fn(() => []);
    investigate({ search, readSource: vi.fn(), detail: vi.fn() }, 'one two three four five six seven');
    expect(search).toHaveBeenCalledTimes(15);
  });
});
describe('Auri cross-file context', () => {
  const req = {
    endpoint: 'http://localhost:11434/v1/chat/completions',
    key: '',
    model: 'test',
    workspace: 'local',
    path: 'api.ts',
    start: 1,
    prompt: 'Explain',
    evidence: '{}',
    excerpt: '',
  };
  const item = { path: 'other.ts', text: 'const total = 15;', start: 2 };
  it('rejects unsafe, empty or oversized context', () => {
    for (const attachments of [
      [{ ...item, path: '../x' }],
      [{ ...item, start: 0 }],
      [{ ...item, text: 'a'.repeat(4001) }],
      [{ ...item, text: 'x\n'.repeat(17) }],
      [{ ...item, text: '' }],
      Array(5).fill(item),
    ])
      expect(() => validateRequest({ ...req, attachments })).toThrow();
  });
  it('refuses stale attachments before network access, and attached lines cannot be edited', async () => {
    const session = {
      project: { id: 'local' },
      query: async (q: { type: string }) => (q.type === 'source' ? [item.text] : { lines: 8 }),
    } as unknown as Session;
    const controller = new AssistantController(
      () => session,
      async () => true,
    );
    const fetch = vi.fn(async () =>
      Response.json({
        choices: [
          {
            message: {
              content: JSON.stringify({
                answer: 'Check.',
                edit: { before: item.text, after: 'let total = 15;', reason: 'reason' },
              }),
            },
          },
        ],
      }),
    );
    vi.stubGlobal('fetch', fetch);
    await expect(controller.ask({ ...req, attachments: [{ ...item, text: 'stale' }] })).rejects.toThrow(
      /changed/,
    );
    expect(fetch).not.toHaveBeenCalled();
    const answer = await controller.ask({ ...req, attachments: [item] });
    expect(answer.suggestion).toBeUndefined();
    expect(fetch).toHaveBeenCalledOnce();
    expect(
      JSON.parse(
        JSON.parse((fetch.mock.calls[0] as unknown as [URL, { body: string }])[1].body).messages[1].content,
      ).attachments,
    ).toEqual([item]);
  });
  it('parses bounded search suggestions and checklists as inert text', () => {
    const result = parseAnswer(
      JSON.stringify({
        answer: 'Check',
        searches: ['refund', 'refund', '../oops', 'rm;cmd'],
        verification: ['Run tests', 'Run tests', '\n', 'a'.repeat(500)],
      }),
    );
    expect(result.searches).toEqual(['refund']);
    expect(result.verification).toEqual(['Run tests']);
  });
  it('records outcomes in memory, retains only a capped session across refresh, clears on demand', () => {
    const space = { id: 'local' } as Workspace;
    const refreshed = { ...space };
    const other = { id: 'other' } as Workspace;
    const hook = renderHook(() => useRecording(refreshed));
    for (let i = 0; i < 201; i++) record(space, 'suggested', 'api.ts', 1);
    record(space, 'applied', 'api.ts');
    transferRecording(space, other);
    expect(renderHook(() => useRecording(other)).result.current).toBeUndefined();
    transferRecording(space, refreshed);
    act(() => record(refreshed, 'restored', 'api.ts'));
    const data = hook.result.current!;
    expect(data.events).toHaveLength(200);
    expect(parseActivity(encodeActivity(data))).toEqual(data);
    expect(data.events[199]).toMatchObject({ actor: 'Reviewer', action: 'edit', outcome: 'ok' });
    act(() => clearRecording(refreshed));
    expect(hook.result.current).toBeUndefined();
  });
});
