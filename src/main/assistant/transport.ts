import { randomUUID } from 'node:crypto';
import type { Connection } from '../../shared/assistant.js';
import {
  completionBody,
  endpointUrl,
  modelsUrl,
  needsKey,
  openCode,
  providers,
  type ModelOption,
  type ModelSource,
} from '../../shared/model.js';
import { chatGPT } from './chatgpt.js';

export function validateSource(source: ModelSource, listing = false) {
  if (!source || typeof source.key !== 'string' || source.key.length > 8192 || /[\r\n\0]/.test(source.key))
    throw new Error('Invalid connection settings.');
  const url = listing ? modelsUrl(source) : endpointUrl(source);
  if (!source.key.trim() && needsKey(source) && !(listing && openCode(source.provider)))
    throw new Error(
      source.provider === 'chatgpt' ? 'Sign in with ChatGPT first.' : 'Enter your API key first.',
    );
  return url;
}

// Independent of project paths and user identity. Rotate on workspace change.
let conversation = randomUUID();
export function resetProviderSession() {
  conversation = randomUUID();
  chatGPT.cancelLogin();
}

async function request(
  url: URL,
  source: ModelSource,
  signal: AbortSignal,
  body?: string,
  beforeSend?: () => Promise<void>,
) {
  const listing = body === undefined;
  const headers: Record<string, string> = {};
  if (!listing) headers['content-type'] = 'application/json';
  if (source.provider === 'anthropic') {
    headers['anthropic-version'] = '2023-06-01';
    if (source.key.trim()) headers['x-api-key'] = source.key.trim();
  } else if (source.provider === 'chatgpt') {
    // A session handle can never authorize a custom destination.
    const expected = listing ? modelsUrl(source) : endpointUrl(source);
    if (url.origin !== expected.origin || url.pathname !== expected.pathname)
      throw new Error('Invalid ChatGPT endpoint.');
    headers.authorization = 'Bearer ' + (await chatGPT.token(source.key));
  } else if (source.key.trim()) headers.authorization = 'Bearer ' + source.key.trim();
  if (openCode(source.provider)) {
    headers['user-agent'] = 'Yggdrasil-Auri/0.2';
    if (!listing) headers['x-opencode-session'] = conversation;
  }
  // Token renewal can yield after the evidence was collected.
  signal.throwIfAborted();
  if (beforeSend) await beforeSend();
  signal.throwIfAborted();
  let response: Response;
  try {
    response = await fetch(url, {
      method: listing ? 'GET' : 'POST',
      redirect: 'error',
      signal,
      headers,
      ...(listing ? {} : { body }),
    });
  } catch {
    throw new Error(
      'Cannot reach the model server. Check the endpoint, network and TLS settings. Redirects are disabled.',
    );
  }
  if (!response.ok || !response.body) {
    await response.body?.cancel().catch(() => {});
    if (listing)
      throw new Error(
        'Cannot fetch models (HTTP ' +
          response.status +
          '). Check the endpoint and credentials or enter a model ID.',
      );
    throw new Error(
      'Model request failed (HTTP ' + response.status + '). Check the endpoint, model and key.',
    );
  }
  // Catalog metadata and the repeated snapshots in SSE events can be larger
  // than an ordinary completion. Always enforce the limit on decoded bytes.
  const limit = listing || source.provider === 'chatgpt' ? 4096 : 512;
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let size = 0,
    text = '';
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit * 1024) throw new Error();
      text += decoder.decode(value, { stream: true });
    }
    return text + decoder.decode();
  } catch {
    throw new Error('Model response interrupted or larger than ' + limit + ' KiB.');
  } finally {
    await reader.cancel().catch(() => {});
  }
}

function identifier(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    !!value.trim() &&
    value.length <= 256 &&
    !/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/.test(value)
  );
}

export async function listModels(source: ModelSource, signal: AbortSignal): Promise<ModelOption[]> {
  const url = validateSource(source, true);
  const options = new Map<string, ModelOption>();
  const cursors = new Set<string>();
  for (let page = 0; page < 10; page++) {
    const text = await request(new URL(url), source, signal);
    let result;
    try {
      result = JSON.parse(text);
    } catch {
      throw new Error('Invalid model list. Enter the model ID manually.');
    }
    const rows = result?.data ?? result?.models;
    if (!Array.isArray(rows)) throw new Error('Expected a list of models. Enter the model ID manually.');
    for (const row of rows) {
      if (source.provider === 'chatgpt' && row?.visibility !== 'list') continue;
      if (openCode(source.provider) && row?.type && row.type !== 'chat') continue;
      const value = typeof row === 'string' ? row : (row?.slug ?? row?.id ?? row?.model ?? row?.name);
      if (!identifier(value)) continue;
      const id = value.trim();
      const name = row?.display_name ?? row?.name;
      options.set(id, { id, ...(identifier(name) && name !== id ? { name } : {}) });
      if (options.size >= 2000) break;
    }
    if (!result.has_more || options.size >= 2000) break;
    const cursor = result.last_id;
    if (!identifier(cursor) || cursors.has(cursor)) break;
    cursors.add(cursor);
    // Never follow a URL supplied by the provider.
    url.searchParams.set(source.provider === 'anthropic' ? 'after_id' : 'after', cursor);
  }
  return [...options.values()];
}

type TextBlock = { type?: string; text?: string };
type ResponseOutput = {
  status?: string;
  error?: unknown;
  output_text?: string;
  output?: { type?: string; role?: string; status?: string; content?: TextBlock[] }[];
};
function textBlocks(blocks: TextBlock[], type: string) {
  return blocks
    .filter((block) => block?.type === type && typeof block.text === 'string')
    .map((block) => block.text)
    .join('');
}
function responseText(result: ResponseOutput) {
  if (result.error || (result.status !== undefined && result.status !== 'completed')) throw new Error();
  const messages =
    result.output?.filter((m) => m?.type === 'message' && (!m.role || m.role === 'assistant')) ?? [];
  // Aggregated text can include an unfinished output item.
  if (messages.some((m) => m.status !== undefined && m.status !== 'completed')) throw new Error();
  if (typeof result.output_text === 'string') return result.output_text;
  return textBlocks(
    messages.flatMap((m) => m.content ?? []),
    'output_text',
  );
}

// Do not interpret partial streamed text as a proposed edit.
function completedStream(text: string) {
  let deltas = '';
  for (const event of text.split(/\r?\n\r?\n/)) {
    const data = event
      .split(/\r?\n/)
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).trimStart())
      .join('\n');
    if (!data || data === '[DONE]') continue;
    const item = JSON.parse(data);
    if (item.type === 'response.output_text.delta' && typeof item.delta === 'string') deltas += item.delta;
    if (item.type === 'response.completed') return responseText(item.response) || deltas;
    if (['error', 'response.failed', 'response.incomplete'].includes(item.type)) break;
  }
  throw new Error();
}

export async function completion(
  url: URL,
  req: Connection,
  messages: { role: string; content: string }[],
  signal: AbortSignal,
  beforeSend?: () => Promise<void>,
) {
  const text = await request(url, req, signal, JSON.stringify(completionBody(req, messages)), beforeSend);
  const api = providers[req.provider ?? 'chat'].api;
  let content;
  try {
    if (req.provider === 'chatgpt') content = completedStream(text);
    else {
      const result = JSON.parse(text);
      if (api === 'responses') content = responseText(result);
      else if (api === 'messages') {
        // A paused, refused or truncated turn can still contain valid edit JSON.
        if (result.type === 'error' || !['end_turn', 'stop_sequence'].includes(result.stop_reason))
          throw new Error();
        content = textBlocks(result.content, 'text');
      } else {
        const choice = result.choices[0];
        // Some compatible servers omit the field. An explicit null is still in progress.
        if ('finish_reason' in choice && choice.finish_reason !== 'stop') throw new Error();
        content = choice.message.content;
      }
    }
  } catch {
    /* Never expose provider error bodies. */
  }
  if (typeof content !== 'string' || !content.trim())
    throw new Error(
      'Expected a complete text response from the selected API. Check the model and API format.',
    );
  return content;
}
