// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest';
import { askProvider, validateRequest } from '../main/assistant/provider.js';
import { listModels } from '../main/assistant/transport.js';
import { chatGPT } from '../main/assistant/chatgpt.js';
import { modelsUrl, providers, resolvedConnection, type Provider } from '../shared/model.js';
import { systemPrompt } from '../shared/assistant.js';

const signal = new AbortController().signal;
const source = (provider: Provider) => ({
  provider,
  endpoint: providers[provider].endpoint,
  key: 'private-token',
});
const request = (provider: Provider) => ({
  ...source(provider),
  workspace: 'repo',
  path: 'main.ts',
  start: 1,
  prompt: 'Explain.',
  model: 'test',
  excerpt: 'source',
  evidence: '{}',
});
function mock(...responses: Response[]) {
  const fetch = vi.fn(async (_url: URL, _init: RequestInit) => responses.shift()!);
  vi.stubGlobal('fetch', fetch);
  return fetch.mock.calls;
}
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it.each([
  ['chat', 'http://127.0.0.1:11434/v1', '/v1/chat/completions', '/v1/models'],
  ['chat', 'http://localhost:11434', '/v1/chat/completions', '/v1/models'],
  ['openai-chat', 'https://example.org/proxy/v1/', '/proxy/v1/chat/completions', '/proxy/v1/models'],
  ['responses', 'https://example.org/v1/', '/v1/responses', '/v1/models'],
  ['anthropic', 'https://example.org/v1', '/v1/messages', '/v1/models'],
  ['chat', 'https://example.org/v1/chat/completions/', '/v1/chat/completions', '/v1/models'],
  ['chat', 'https://example.org/custom', '/custom', '/custom/models'],
] as const)('resolves %s requests and discovery from %s', (provider, endpoint, path, catalog) => {
  const input = { ...request(provider), endpoint };
  const preview = resolvedConnection(input);
  expect(preview.endpoint).toBe(new URL(path, endpoint).href);
  expect(validateRequest(input).href).toBe(preview.endpoint);
  expect(validateRequest({ ...input, ...preview }).href).toBe(preview.endpoint);
  expect(modelsUrl(input).href).toBe(new URL(catalog, endpoint).href);
});

it('sends Responses instructions and input, skips reasoning and parses all output text', async () => {
  const calls = mock(
    Response.json({
      output: [
        { type: 'reasoning', content: [{ type: 'output_text', text: 'private' }] },
        {
          type: 'message',
          content: [
            { type: 'output_text', text: '{"answer":' },
            { type: 'output_text', text: '"OK"}' },
          ],
        },
      ],
    }),
  );
  expect((await askProvider(request('responses'), signal)).answer).toBe('OK');
  const [url, options] = calls[0];
  expect(url.href).toBe('https://api.openai.com/v1/responses');
  expect(options.headers).toMatchObject({ authorization: 'Bearer private-token' });
  expect(JSON.parse(String(options.body))).toEqual({
    model: 'test',
    stream: false,
    store: false,
    instructions: systemPrompt,
    input: [{ role: 'user', content: expect.stringContaining('Explain.') }],
  });
  expect(options.body).not.toContain('private-token');
});

it('uses Anthropic headers, paginates with a bounded cursor, and reads Messages text blocks', async () => {
  const calls = mock(
    Response.json({
      data: [{ id: 'first', display_name: 'First' }],
      last_id: 'first',
      has_more: true,
      next: 'https://invalid.test',
    }),
    Response.json({ data: [{ id: 'second' }, { id: 'second' }, { id: '\nbroken' }] }),
    Response.json({
      stop_reason: 'end_turn',
      content: [
        { type: 'thinking', thinking: 'internal' },
        { type: 'text', text: 'use ' },
        { type: 'text', text: 'this' },
      ],
    }),
  );
  expect(await listModels(source('anthropic'), signal)).toEqual([
    { id: 'first', name: 'First' },
    { id: 'second' },
  ]);
  expect((await askProvider(request('anthropic'), signal)).answer).toBe('use this');
  expect(calls.map(([url]) => url.href)).toEqual([
    'https://api.anthropic.com/v1/models',
    'https://api.anthropic.com/v1/models?after_id=first',
    'https://api.anthropic.com/v1/messages',
  ]);
  for (const [, options] of calls) {
    expect(options.headers).toMatchObject({
      'x-api-key': 'private-token',
      'anthropic-version': '2023-06-01',
    });
    expect(options.headers).not.toHaveProperty('authorization');
  }
  expect(JSON.parse(String(calls[2][1].body))).toEqual({
    model: 'test',
    stream: false,
    system: systemPrompt,
    max_tokens: 8192,
    messages: [{ role: 'user', content: expect.any(String) }],
  });
});

it.each(['opencode', 'opencode-go'] as const)(
  'uses the %s catalog and a stable opaque coding session',
  async (provider) => {
    const answer = () => Response.json({ choices: [{ message: { content: 'OK' } }] });
    const calls = mock(
      Response.json({
        data: [
          { id: 'chat-id', type: 'chat' },
          { id: 'audio', type: 'speech' },
        ],
      }),
      answer(),
      answer(),
    );
    expect(await listModels({ ...source(provider), key: '' }, signal)).toEqual([{ id: 'chat-id' }]);
    const prefix =
      provider === 'opencode' ? 'https://opencode.ai/inference' : 'https://opencode.ai/inference/go';
    expect(calls[0][0].href).toBe(prefix + '/v1/models');
    expect(calls[0][1].body).toBeUndefined();
    for (let i = 1; i <= 2; i++) {
      await askProvider(request(provider), signal);
      expect(calls[i][0].href).toBe(prefix + '/openai/v1/chat/completions');
      expect(calls[i][1].headers).toMatchObject({
        'x-opencode-session': expect.stringMatching(/^[0-9a-f-]{36}$/),
        authorization: 'Bearer private-token',
      });
    }
    expect(calls[1][1].headers).toEqual(calls[2][1].headers);
  },
);

it('accepts only visible ChatGPT models and completed SSE replies, never a partial edit', async () => {
  vi.spyOn(chatGPT, 'token').mockResolvedValue('main-only');
  const delta = 'data: {"type":"response.output_text.delta","delta":"answer"}\r\n\r\n';
  const calls = mock(
    Response.json({
      models: [
        { slug: 'available', display_name: 'Chat', visibility: 'list' },
        { slug: 'hidden', visibility: 'hide' },
      ],
    }),
    new Response(delta + 'data: {"type":"response.completed","response":{"status":"completed"}}\n\n'),
    new Response(delta),
  );
  expect(await listModels(source('chatgpt'), signal)).toEqual([{ id: 'available', name: 'Chat' }]);
  expect((await askProvider(request('chatgpt'), signal)).answer).toBe('answer');
  expect(calls[1][1].headers).toMatchObject({ authorization: 'Bearer main-only' });
  expect(JSON.parse(String(calls[1][1].body))).toMatchObject({ store: false, stream: true });
  await expect(askProvider(request('chatgpt'), signal)).rejects.toThrow(/complete text/);
});

it('keeps listing on the selected origin and sends no source or identifier', async () => {
  const calls = mock(Response.json({ data: [{ id: 'local' }] }), new Response('secret', { status: 403 }));
  await listModels(
    { ...request('chat'), endpoint: 'http://localhost:8000/service/v1/chat/completions/' },
    signal,
  );
  expect(calls[0][0].href).toBe('http://localhost:8000/service/v1/models');
  expect(calls[0][1]).toMatchObject({ redirect: 'error', method: 'GET' });
  expect(calls[0][1].body).toBeUndefined();
  await expect(listModels(source('openai-chat'), signal)).rejects.toThrow(
    /^Cannot fetch models \(HTTP 403\).*model ID\.$/,
  );
  for (const endpoint of [
    'https://me:password@example.org',
    'http://remote.test',
    'https://example.org/secret?key=test',
    'https://example.org/#test',
  ]) {
    await expect(listModels({ ...source('chat'), endpoint }, signal)).rejects.toThrow();
  }
  expect(() => validateRequest({ ...request('chatgpt'), endpoint: 'https://elsewhere.test' })).toThrow();
  expect(() => validateRequest({ ...request('chat'), provider: 'invalid' as Provider })).toThrow();
  expect(calls).toHaveLength(2);
});

it('passes the validated chat pin to the provider separately from the excerpt start', async () => {
  const input = { ...request('chat'), pinnedLine: 47, start: 38 };
  expect(() => validateRequest({ ...input, pinnedLine: 0 })).toThrow();
  const calls = mock(Response.json({ choices: [{ message: { content: 'OK' } }] }));
  await askProvider(input, signal);
  const body = JSON.parse(String(calls[0][1].body));
  expect(JSON.parse(body.messages[1].content)).toMatchObject({ pinnedLine: 47, startLine: 38 });
});
