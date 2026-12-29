import {
  attachmentLines,
  attachmentSize,
  maxAttachments,
  systemPrompt,
  type ModelRequest,
  type Observation,
} from '../../shared/assistant.js';
import { completion, validateSource } from './transport.js';
import { replacementLength, revisionLength } from '../../shared/diagnosis.js';
import { validate } from '../validation.js';
export { completion };

export function validateRequest(req: ModelRequest) {
  if (!req || typeof req !== 'object') throw new Error('Missing request.');
  validate({ type: 'source', path: req.path, start: req.start, count: 1 });
  if (req.pinnedLine !== undefined)
    validate({ type: 'source', path: req.path, start: req.pinnedLine, count: 1 });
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
    model: 256,
    prompt: 8000,
    evidence: 64000,
    excerpt: 24000,
  })) {
    const value = req[key as keyof ModelRequest];
    if (
      typeof value !== 'string' ||
      value.length > limit ||
      (!['excerpt', 'evidence'].includes(key) && !value.trim())
    )
      throw new Error('Check the ' + key + ' field (maximum ' + limit + ' characters).');
  }
  if (/[\r\n\0]/.test(req.model)) throw new Error('Invalid model identifier.');
  return validateSource(req);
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
  const edit = parseProposal(obj.edit);
  if (!edit) return { answer, findings, ...extra, note: 'An incomplete or unsafe suggestion was discarded.' };
  return { answer, findings, ...extra, edit };
}

export function parseProposal(
  value: unknown,
  kind: 'fragment' | 'revision' = 'fragment',
): Proposal | undefined {
  if (!value || typeof value !== 'object') return;
  const { before, after, reason } = value as Partial<Proposal>;
  if (
    typeof before !== 'string' ||
    typeof after !== 'string' ||
    typeof reason !== 'string' ||
    !reason.trim() ||
    !before.trim() ||
    before.length > 12000 ||
    after.length > (kind === 'revision' ? revisionLength : replacementLength) ||
    before === after ||
    /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(before + after)
  )
    return;
  return { before, after, reason: reason.slice(0, 1000) };
}
export async function askProvider(req: ModelRequest, signal: AbortSignal, beforeSend?: () => Promise<void>) {
  const url = validateRequest(req);
  const messages = [
    { role: 'system', content: systemPrompt },
    {
      role: 'user',
      content: JSON.stringify({
        question: req.prompt,
        path: req.path,
        pinnedLine: req.pinnedLine,
        startLine: req.start,
        excerpt: req.excerpt,
        ...(req.attachments?.length
          ? { attachments: req.attachments.map(({ path, start, text }) => ({ path, start, text })) }
          : {}),
        evidence: req.evidence,
      }),
    },
  ];
  return parseAnswer(await completion(url, req, messages, signal, beforeSend));
}
