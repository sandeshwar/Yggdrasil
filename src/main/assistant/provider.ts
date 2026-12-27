import {
  attachmentLines,
  attachmentSize,
  maxAttachments,
  systemPrompt,
  type Connection,
  type ModelRequest,
  type Observation,
} from '../../shared/assistant.js';
import { validate } from '../validation.js';

export function validateRequest(req: ModelRequest) {
  if (!req || typeof req !== 'object') throw new Error('Missing request.');
  validate({ type: 'source', path: req.path, start: req.start, count: 1 });
  if (req.attachments !== undefined) {
    if (!Array.isArray(req.attachments) || req.attachments.length > maxAttachments)
      throw new Error('Too many attachments.');
    for (const item of req.attachments) {
      if (
        !item ||
        typeof item.text !== 'string' ||
        !item.text.trim() ||
        item.text.length > attachmentSize ||
        item.text.includes('\r')
      )
        throw new Error('Invalid source attachment.');
      const count = item.text.split('\n').length;
      if (count > attachmentLines) throw new Error('Attachment has too many lines.');
      validate({ type: 'source', path: item.path, start: item.start, count });
    }
  }
  for (const [key, limit] of Object.entries({
    workspace: 128,
    endpoint: 2048,
    key: 8192,
    model: 256,
    prompt: 8000,
    evidence: 64000,
    excerpt: 24000,
  })) {
    const value = req[key as keyof ModelRequest];
    if (
      typeof value !== 'string' ||
      value.length > limit ||
      (!['key', 'excerpt', 'evidence'].includes(key) && !value.trim())
    )
      throw new Error('Check the ' + key + ' field (maximum ' + limit + ' characters).');
  }
  if (/[\r\n\0]/.test(req.model + req.key + req.endpoint)) throw new Error('Invalid connection settings.');
  let url: URL;
  try {
    url = new URL(req.endpoint);
  } catch {
    throw new Error('Enter a full Chat Completions endpoint.');
  }
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (
    (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    throw new Error(
      'Use HTTPS or loopback HTTP. Remove credentials, query strings and fragments from the URL.',
    );
  return url;
}
export interface Proposal {
  before: string;
  after: string;
  reason: string;
}
export function parseAnswer(content: string): {
  answer: string;
  findings: Observation[];
  searches?: string[];
  verification?: string[];
  edit?: Proposal;
  note?: string;
} {
  let obj;
  const raw = content.trim();
  if (!raw || raw.length > 64000) throw new Error('Expected a nonempty answer of at most 64,000 characters.');
  try {
    obj = JSON.parse(raw.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, ''));
  } catch {
    return { answer: raw, findings: [] };
  }
  if (typeof obj?.answer !== 'string' || !obj.answer.trim()) return { answer: raw, findings: [] };
  const findings: Observation[] = [];
  for (const item of Array.isArray(obj.findings) ? obj.findings.slice(0, 20) : []) {
    if (typeof item?.title !== 'string' || typeof item.detail !== 'string') continue;
    try {
      validate({ type: 'source', path: item.path, start: item.line, count: 1 });
    } catch {
      continue;
    }
    findings.push({
      title: item.title.slice(0, 150),
      detail: item.detail.slice(0, 3000),
      path: item.path,
      line: item.line,
    });
  }
  const safeList = (items: unknown, limit: number, size: number) =>
    Array.isArray(items)
      ? [
          ...new Set(
            items
              .filter(
                (v): v is string =>
                  typeof v === 'string' &&
                  !!v.trim() &&
                  v.length <= size &&
                  !/[\x00-\x1f\u202a-\u202e\u2066-\u2069]/.test(v),
              )
              .map((v) => v.trim()),
          ),
        ].slice(0, limit)
      : [];
  const searches = safeList(obj.searches, 3, 80).filter((v) => /^[\p{L}\p{N}_ .-]{3,80}$/u.test(v));
  const verification = safeList(obj.verification, 5, 400);
  const extra = {
    ...(searches.length ? { searches } : {}),
    ...(verification.length ? { verification } : {}),
  };
  const answer = obj.answer;
  if (!obj.edit) return { answer, findings, ...extra };
  const { before, after, reason } = obj.edit;
  if (
    typeof before !== 'string' ||
    typeof after !== 'string' ||
    typeof reason !== 'string' ||
    !reason.trim() ||
    !before.trim() ||
    before.length > 12000 ||
    after.length > 16000 ||
    before === after ||
    /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(before + after)
  )
    return { answer, findings, ...extra, note: 'An incomplete or unsafe suggestion was discarded.' };
  return { answer, findings, ...extra, edit: { before, after, reason: reason.slice(0, 1000) } };
}
export async function askProvider(req: ModelRequest, signal: AbortSignal) {
  const url = validateRequest(req);
  const messages = [
    { role: 'system', content: systemPrompt },
    {
      role: 'user',
      content: JSON.stringify({
        question: req.prompt,
        path: req.path,
        startLine: req.start,
        excerpt: req.excerpt,
        ...(req.attachments?.length
          ? { attachments: req.attachments.map(({ path, start, text }) => ({ path, start, text })) }
          : {}),
        evidence: req.evidence,
      }),
    },
  ];
  return parseAnswer(await completion(url, req, messages, signal));
}
export async function completion(
  url: URL,
  req: Connection,
  messages: { role: string; content: string }[],
  signal: AbortSignal,
) {
  let response: Response;
  try {
    response = await fetch(url, {
      method: 'POST',
      redirect: 'error',
      signal,
      headers: {
        'content-type': 'application/json',
        ...(req.key ? { authorization: 'Bearer ' + req.key } : {}),
      },
      body: JSON.stringify({ model: req.model, messages, stream: false }),
    });
  } catch {
    throw new Error(
      'Cannot reach the model. Check the endpoint, network and TLS settings. Redirects are disabled.',
    );
  }
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw new Error(
      'Model request failed (HTTP ' + response.status + '). Check the endpoint, model and key.',
    );
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let size = 0,
    body = '';
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 512 * 1024) throw new Error('Response too large.');
      body += decoder.decode(value, { stream: true });
    }
    body += decoder.decode();
  } catch {
    throw new Error('Model response interrupted or larger than 512 KiB.');
  } finally {
    await reader.cancel().catch(() => {});
  }
  let content;
  try {
    content = JSON.parse(body).choices[0].message.content;
  } catch {
    /* fail closed below */
  }
  if (typeof content !== 'string') throw new Error('Expected a Chat Completions response with text content.');
  return content;
}
