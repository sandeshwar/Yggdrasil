import { Blob as NodeBlob } from 'node:buffer';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { afterEach, describe, it, expect, vi } from 'vitest';
import { validateRequest, parseAnswer, askProvider } from '../main/assistant/provider.js';
import { commitBatch, prepareEdit } from '../main/assistant/edits.js';
import { chatGPT } from '../main/assistant/chatgpt.js';
import { providers } from '../shared/model.js';
import { AssistantController } from '../main/assistant/controller.js';
import type { Session } from '../main/session.js';
import { WorkspaceIndex } from '../main/core/index.js';
import { inspect } from '../shared/inspection.js';
import { MemoryIndex } from '../renderer/browser/memory.js';

const req = {
  endpoint: 'http://127.0.0.1:11434/v1/chat/completions',
  model: 'local',
  key: 'private',
  workspace: 'test',
  path: 'file.ts',
  start: 1,
  prompt: 'Explain this.',
  evidence: '{}',
  excerpt: 'const y = 2;',
};
const edit = { reason: 'Check value.', before: 'const y = 2;', after: 'const y = 3;' };
const roots: string[] = [];
function temp() {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'auri-')));
  roots.push(dir);
  return dir;
}
afterEach(() => {
  vi.unstubAllGlobals();
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});
function mockModel() {
  const fetch = vi.fn(async () =>
    Response.json({
      choices: [
        {
          message: {
            content: JSON.stringify({
              answer: 'One change.',
              findings: [
                { title: 'Check', detail: 'Value', line: 1, path: 'file.ts' },
                { title: 'Invalid', detail: 'Hidden', line: 1, path: 'other.ts' },
              ],
              edit,
            }),
          },
        },
      ],
    }),
  );
  vi.stubGlobal('fetch', fetch);
  return fetch;
}
describe('Auri connection', () => {
  it.each([
    'http://example.com',
    'file:///project/a',
    'https://key@localhost',
    'https://host/path?token=x',
    'https://host/#x',
    'http://localhost.invalid',
  ])('blocks %s', (endpoint) => expect(() => validateRequest({ ...req, endpoint })).toThrow());
  it('uses an explicit endpoint with no redirects or account details in the payload', async () => {
    const fetch = mockModel();
    const answer = await askProvider(req, new AbortController().signal);
    expect(answer.edit).toEqual(edit);
    const [, options] = fetch.mock.calls[0] as unknown as [URL, RequestInit];
    expect(options.redirect).toBe('error');
    expect(options.body).not.toContain('private');
    expect(options.headers).toMatchObject({ authorization: 'Bearer private' });
    expect(validateRequest({ ...req, endpoint: 'https://example.com/v1/chat/completions' }).protocol).toBe(
      'https:',
    );
  });
  it('treats responses as text and drops bad suggestions and invalid path links', () => {
    expect(parseAnswer('<img>')).toEqual({ answer: '<img>', findings: [] });
    const result = parseAnswer(
      JSON.stringify({
        answer: 'x',
        findings: [{ title: 'a', detail: 'b', path: '../x', line: 1 }],
        edit: { ...edit, after: '\u202e' },
      }),
    );
    expect(result.edit).toBeUndefined();
    expect(result.findings).toEqual([]);
    expect(result.note).toBeTruthy();
  });
  it('rejects oversized responses and omits provider error bodies', async () => {
    vi.stubGlobal('fetch', async () => new Response('x'.repeat(524289)));
    await expect(askProvider(req, new AbortController().signal)).rejects.toThrow(/512/);
    vi.stubGlobal('fetch', async () => new Response('sensitive', { status: 401 }));
    await expect(askProvider(req, new AbortController().signal)).rejects.toThrow(
      /^Model request failed \(HTTP 401\). Check the endpoint, model and key\.$/,
    );
  });
});
describe('reviewed writes', () => {
  it('preserves UTF-8 BOM and CRLF, rejects stale undo, and writes exact originals', () => {
    const root = temp(),
      file = path.join(root, req.path);
    const text = req.excerpt + '\r\nconst a = 1;\r\n';
    fs.writeFileSync(file, '\uFEFF' + text);
    const { change } = prepareEdit(root, req.path, req.excerpt, 1, edit, text);
    const reverse = commitBatch([change])[0];
    expect(fs.readFileSync(file, 'utf8')).toBe('\uFEFF' + text.replace('2', '3'));
    commitBatch([reverse]);
    expect(fs.readFileSync(file, 'utf8')).toBe('\uFEFF' + text);
    fs.writeFileSync(file, 'Edited outside');
    expect(() => commitBatch([change])).toThrow(/changed/);
    expect(fs.readFileSync(file, 'utf8')).toBe('Edited outside');
  });
  it('rejects ambiguous matches, unshared lines, hard links and replaced paths', () => {
    const root = temp(),
      file = path.join(root, req.path),
      text = req.excerpt + '\n' + req.excerpt;
    fs.writeFileSync(file, text);
    expect(() => prepareEdit(root, req.path, req.excerpt, 1, edit, text)).toThrow(/unique/);
    expect(() => prepareEdit(root, req.path, '', 1, edit, text)).toThrow(/exactly/);
    fs.writeFileSync(file, req.excerpt);
    const { change } = prepareEdit(root, req.path, req.excerpt, 1, edit, req.excerpt);
    fs.linkSync(file, path.join(root, 'link'));
    expect(() => commitBatch([change])).toThrow();
    if (process.platform !== 'win32') {
      fs.unlinkSync(file);
      fs.symlinkSync('link', file);
      expect(() => commitBatch([change])).toThrow();
    }
  });
  it('does not replace a read-only file or another inode containing identical code', () => {
    const root = temp(),
      file = path.join(root, req.path);
    fs.writeFileSync(file, req.excerpt);
    const { change } = prepareEdit(root, req.path, req.excerpt, 1, edit, req.excerpt);
    fs.chmodSync(file, 0o444);
    expect(() => prepareEdit(root, req.path, req.excerpt, 1, edit, req.excerpt)).toThrow();
    fs.chmodSync(file, 0o644);
    fs.renameSync(file, path.join(root, 'other.ts'));
    fs.writeFileSync(file, req.excerpt);
    expect(() => commitBatch([change])).toThrow(/changed/);
    expect(fs.readFileSync(file, 'utf8')).toEqual(req.excerpt);
  });
  function reviewedEdit() {
    const root = temp(),
      file = path.join(root, req.path);
    fs.writeFileSync(file, req.excerpt);
    const session = {
      project: { id: 'test' },
      root,
      query: async (q: { type: string; path: string }) => {
        if (q.path !== req.path) throw new Error();
        return q.type === 'source' ? [req.excerpt] : { lines: 1 };
      },
    } as unknown as Session;
    const consent = vi.fn(async () => false);
    const assistant = new AssistantController(() => session, consent);
    return { assistant, file, consent };
  }
  it.each([null, '', false, 'length', 'tool_calls'])(
    'discards unfinished Chat Completions edits and revokes prior suggestions (finish_reason = %s)',
    async (finish_reason) => {
      const { assistant, file, consent } = reviewedEdit();
      consent.mockResolvedValue(true);
      mockModel();
      const prior = await assistant.ask(req);
      const content = JSON.stringify({ answer: 'One change.', edit });
      vi.stubGlobal('fetch', async () =>
        Response.json({ choices: [{ finish_reason, message: { content } }] }),
      );
      await expect(assistant.ask(req)).rejects.toThrow(/complete text response/);
      await expect(assistant.write(prior.suggestion!.id, false)).rejects.toThrow(/No matching edit/);
      expect(consent).not.toHaveBeenCalled();
      expect(fs.readFileSync(file, 'utf8')).toBe(req.excerpt);
    },
  );
  it.each([
    { status: null },
    { status: 'completed', message: 'incomplete' },
    { status: 'completed', message: 'in_progress' },
  ])('discards unfinished Responses edits (%j) even with aggregated text', async ({ status, message }) => {
    const { assistant, consent, file } = reviewedEdit();
    mockModel();
    const prior = await assistant.ask(req);
    const text = JSON.stringify({ answer: 'One change.', edit });
    vi.stubGlobal('fetch', async () =>
      Response.json({
        status,
        output_text: text,
        output: [{ type: 'message', status: message, content: [{ type: 'output_text', text }] }],
      }),
    );
    await expect(assistant.ask({ ...req, provider: 'responses' })).rejects.toThrow(/complete text response/);
    await expect(assistant.write(prior.suggestion!.id, false)).rejects.toThrow(/No matching edit/);
    expect(consent).not.toHaveBeenCalled();
    expect(fs.readFileSync(file, 'utf8')).toBe(req.excerpt);
  });
  it.each(['stop', 'omitted'])('accepts Chat Completions with finish_reason %s', async (reason) => {
    const { assistant, file, consent } = reviewedEdit();
    const content = JSON.stringify({ answer: 'One change.', edit });
    const choice = { message: { content }, ...(reason === 'stop' ? { finish_reason: reason } : {}) };
    vi.stubGlobal('fetch', async () => Response.json({ choices: [choice] }));
    const { suggestion } = await assistant.ask(req);
    expect(await assistant.write(suggestion!.id, false)).toBe(false);
    consent.mockResolvedValue(true);
    expect(await assistant.write(suggestion!.id, false)).toBe(true);
    expect(fs.readFileSync(file, 'utf8')).toBe(edit.after);
  });
  it.each([
    'max_tokens',
    'model_context_window_exceeded',
    'refusal',
    'pause_turn',
    'tool_use',
    'unknown',
    null,
    undefined,
  ])('discards incomplete Messages responses and prior edits (stop_reason = %s)', async (stop_reason) => {
    const { assistant, file, consent } = reviewedEdit();
    consent.mockResolvedValue(true);
    mockModel();
    const prior = await assistant.ask(req);
    const text = JSON.stringify({ answer: 'One change.', edit });
    vi.stubGlobal('fetch', async () =>
      Response.json({ type: 'message', stop_reason, content: [{ type: 'text', text }] }),
    );
    await expect(assistant.ask({ ...req, provider: 'anthropic' })).rejects.toThrow(/complete text response/);
    await expect(assistant.write(prior.suggestion!.id, false)).rejects.toThrow(/No matching edit/);
    expect(consent).not.toHaveBeenCalled();
    expect(fs.readFileSync(file, 'utf8')).toBe(req.excerpt);
  });
  it.each(['end_turn', 'stop_sequence'])('stages a completed Messages edit (%s)', async (stop_reason) => {
    const { assistant, file, consent } = reviewedEdit();
    consent.mockResolvedValue(true);
    const text = JSON.stringify({ answer: 'One change.', edit });
    vi.stubGlobal('fetch', async () =>
      Response.json({ type: 'message', stop_reason, content: [{ type: 'text', text }] }),
    );
    const { suggestion } = await assistant.ask({ ...req, provider: 'anthropic' });
    expect(await assistant.write(suggestion!.id, false)).toBe(true);
    expect(fs.readFileSync(file, 'utf8')).toBe(edit.after);
  });
  it('requires native confirmation and one-use IDs and never applies a metadata-only response', async () => {
    const { assistant, file, consent } = reviewedEdit();
    mockModel();
    expect((await assistant.ask({ ...req, excerpt: '' })).suggestion).toBeUndefined();
    const result = await assistant.ask(req);
    expect(result.findings).toHaveLength(1);
    const id = result.suggestion!.id;
    await expect(assistant.write('unknown', false)).rejects.toThrow();
    expect(await assistant.write(id, false)).toBe(false);
    expect(fs.readFileSync(file, 'utf8')).toEqual(req.excerpt);
    consent.mockResolvedValue(true);
    expect(await assistant.write(id, false)).toBe(true);
    expect(fs.readFileSync(file, 'utf8')).toEqual(edit.after);
    await expect(assistant.write(id, false)).rejects.toThrow();
    expect(await assistant.write(req.workspace, true)).toBe(true);
    expect(fs.readFileSync(file, 'utf8')).toEqual(req.excerpt);
  });
});
it('finds repeated code with source evidence in both index modes', async () => {
  const root = temp(),
    index = new WorkspaceIndex(root, ':memory:');
  const copy = Array.from({ length: 7 }, (_, i) => 'const quantity' + i + ' = order' + i + '.items;').join(
    '\n',
  );
  const files = new Map([
    ['app.ts', "import './other';\nimport './missing';\n" + copy],
    ['other.ts', copy],
  ]);
  try {
    for (const [name, text] of files) fs.writeFileSync(path.join(root, name), text);
    index.refresh();
    const local = inspect(index, 'app.ts');
    expect(local.duplicates[0]).toEqual({ line: 3, path: 'other.ts', otherLine: 1, length: 6 });
    expect(local.issues[0].line).toBe(2);
    const memory = await MemoryIndex.build({
      name: 'test',
      files: new Map([...files].map(([name, text]) => [name, new NodeBlob([text]) as unknown as Blob])),
      skipped: 0,
    });
    expect(memory.execute({ type: 'inspect', path: 'app.ts' })).toEqual(local);
  } finally {
    index.close();
  }
});

describe('Auri evidence revisions', () => {
  const attachments = [
    { path: 'factor.ts', start: 1, text: 'export const factor=2;' },
    { path: 'unit.ts', start: 1, text: 'export const unit="USD";' },
  ];
  function setup(duringRead = false) {
    const root = temp();
    const file = path.join(root, req.path);
    fs.writeFileSync(file, req.excerpt);
    const session = {
      project: { id: req.workspace },
      root,
      indexRevision: 1,
      updating: false,
      status: () => ({ updating: session.updating }),
      query: async (q: { type: string; path: string }) => {
        if (q.type === 'detail') return { lines: 1 };
        if (q.path === attachments[1].path && duringRead) session.indexRevision++;
        if (q.path === attachments[0].path && session.indexRevision > 1) return ['export const factor=99;'];
        return [attachments.find((item) => item.path === q.path)?.text ?? req.excerpt];
      },
    };
    const confirm = vi.fn(async () => true);
    const assistant = new AssistantController(() => session as unknown as Session, confirm);
    return { assistant, session, confirm, file };
  }
  it.each(['chat', 'investigation'])('blocks mixed revisions before sending %s', async (kind) => {
    const { assistant, confirm } = setup(true);
    const fetch = mockModel();
    const request =
      kind === 'chat'
        ? assistant.ask({ ...req, attachments })
        : assistant.inquire({
            workspace: req.workspace,
            connection: req,
            question: 'Explain',
            excerpts: attachments,
          });
    await expect(request).rejects.toThrow(/Evidence changed/);
    expect(fetch).not.toHaveBeenCalled();
    await expect(assistant.write('forged', false)).rejects.toThrow(/No matching edit/);
    expect(confirm).not.toHaveBeenCalled();
  });
  it('rechecks after the provider waits for a token and before sending any source', async () => {
    const { assistant, session } = setup();
    const fetch = mockModel();
    const token = vi.spyOn(chatGPT, 'token').mockImplementationOnce(async () => {
      session.indexRevision++;
      return 'fixture';
    });
    try {
      await expect(
        assistant.ask({ ...req, attachments, provider: 'chatgpt', endpoint: providers.chatgpt.endpoint }),
      ).rejects.toThrow(/Evidence changed/);
      expect(token).toHaveBeenCalledOnce();
      expect(fetch).not.toHaveBeenCalled();
    } finally {
      token.mockRestore();
    }
  });
  it.each(['renewal', 'reply'])(
    'rejects a shared cache change during %s without a local revision update',
    async (phase) => {
      const { assistant, session, confirm } = setup();
      const fetch = mockModel();
      const invalidate = () =>
        Object.assign(session, {
          checkGeneration: async () => {
            throw new Error('The workspace index changed.');
          },
        });
      const token = vi.spyOn(chatGPT, 'token').mockImplementationOnce(async () => {
        if (phase === 'renewal') invalidate();
        return 'fixture';
      });
      fetch.mockImplementationOnce(async () => {
        invalidate();
        const output_text = JSON.stringify({ answer: 'One change.', edit });
        return new Response(
          'data: ' +
            JSON.stringify({ type: 'response.completed', response: { status: 'completed', output_text } }) +
            '\n\n',
        );
      });
      try {
        await expect(
          assistant.ask({ ...req, attachments, provider: 'chatgpt', endpoint: providers.chatgpt.endpoint }),
        ).rejects.toThrow(/index changed/);
        expect(fetch).toHaveBeenCalledTimes(phase === 'renewal' ? 0 : 1);
        expect(confirm).not.toHaveBeenCalled();
      } finally {
        token.mockRestore();
      }
    },
  );
  it('does not transmit evidence while a reconciliation is still pending after token renewal', async () => {
    const { assistant, session } = setup();
    const fetch = mockModel();
    const token = vi.spyOn(chatGPT, 'token').mockImplementationOnce(async () => {
      session.updating = true;
      return 'fixture';
    });
    try {
      await expect(
        assistant.ask({ ...req, attachments, provider: 'chatgpt', endpoint: providers.chatgpt.endpoint }),
      ).rejects.toThrow(/indexing/);
      expect(fetch).not.toHaveBeenCalled();
    } finally {
      token.mockRestore();
    }
  });
  it('holds a single-file write during an unfinished scan and permits retry after no change', async () => {
    const { assistant, session, confirm, file } = setup();
    mockModel();
    const { suggestion } = await assistant.ask({ ...req, attachments });
    confirm.mockImplementationOnce(async () => {
      session.updating = true;
      return true;
    });
    await expect(assistant.write(suggestion!.id, false)).rejects.toThrow(/indexing/);
    expect(fs.readFileSync(file, 'utf8')).toBe(req.excerpt);
    session.updating = false;
    expect(await assistant.write(suggestion!.id, false)).toBe(true);
  });
  it('rejects edits returned after the attachments were superseded', async () => {
    const { assistant, session } = setup();
    const fetch = mockModel();
    const respond = fetch.getMockImplementation()!;
    fetch.mockImplementationOnce(async () => {
      session.indexRevision++;
      return respond();
    });
    await expect(assistant.ask({ ...req, attachments })).rejects.toThrow(/Evidence changed/);
    expect(fetch).toHaveBeenCalledOnce();
  });
  it('rechecks the shared cache after approval even when the local revision is unchanged', async () => {
    const { assistant, session, confirm, file } = setup();
    mockModel();
    const { suggestion } = await assistant.ask({ ...req, attachments });
    confirm.mockImplementationOnce(async () => {
      Object.assign(session, {
        checkGeneration: async () => {
          throw new Error('The workspace index changed.');
        },
      });
      return true;
    });
    await expect(assistant.write(suggestion!.id, false)).rejects.toThrow(/index changed/);
    expect(fs.readFileSync(file, 'utf8')).toBe(req.excerpt);
  });
  it('preserves the original evidence revision through native approval', async () => {
    const { assistant, session, confirm, file } = setup();
    mockModel();
    const { suggestion } = await assistant.ask({ ...req, attachments });
    confirm.mockImplementationOnce(async () => {
      session.indexRevision++;
      return true;
    });
    await expect(assistant.write(suggestion!.id, false)).rejects.toThrow(/Evidence changed/);
    expect(fs.readFileSync(file, 'utf8')).toBe(req.excerpt);
  });
});
