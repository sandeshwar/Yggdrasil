import type { Reference } from './assistant.js';

export type ReferenceState = Reference & { state: 'current' | 'changed' | 'missing' };
export type MemoryDraft = { title: string; note: string; refs: Reference[] };
export type MemoryEntry = Omit<MemoryDraft, 'refs'> & { id: string; time: number; refs: ReferenceState[] };
// Checkpoints never participate in semantic retrieval unless a user separately
// saves a note to repository memory. Both stores share the same reference format.
export type RecallQuery = { workspace: string; type: 'recall'; scope?: 'cases'; generation?: number } & (
  { action: 'list' } | { action: 'save'; draft: MemoryDraft } | { action: 'delete'; id: string }
);
export const memoryLimit = 80;
export const caseNoteLimit = 1200;

// A supplementary guard for manually entered notes. Never feed a raw log,
// prompt, model response or source excerpt into the checkpoint draft.
export function redactCase(value: string) {
  return value
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g, '')
    .replace(/-----BEGIN [^-\n]{0,40}PRIVATE KEY-----[\s\S]*/gi, '[private key removed]')
    .replace(
      /\b(?:bearer[ \t]+|(?:authorization|cookie|set-cookie|[\w-]*(?:secret|password|passwd|api[_-]?key|token|credential))\b["']?[ \t]*[:=][ \t]*)[^\r\n]+/gi,
      '[credential removed]',
    )
    .replace(
      /\b(?:gh[pousr]_|github_pat_|sk-|xox[baprs]-)[\w-]{8,}|\bAKIA[A-Z0-9]{16}\b|\beyJ[\w-]+\.[\w-]+\.[\w-]+/g,
      '[token removed]',
    )
    .replace(/\b[\w.+-]+:\/\/[^\s/]+@/g, '[credentials removed]@')
    .trim();
}
export function isRecall(q: RecallQuery) {
  if (typeof q.workspace !== 'string' || !q.workspace || q.workspace.length > 128) return false;
  if (q.scope !== undefined && q.scope !== 'cases') return false;
  if (q.scope === 'cases' || q.generation !== undefined) {
    if (!Number.isSafeInteger(q.generation) || !q.generation || q.generation < 1) return false;
  }
  if (q.action === 'delete') return typeof q.id === 'string' && /^[a-f\d-]{36}$/.test(q.id);
  if (q.action !== 'save') return q.action === 'list';
  const d = q.draft;
  const text = (s: unknown, max: number) =>
    typeof s === 'string' &&
    !!s.trim() &&
    s.length <= max &&
    !/[\x00-\x08\x0b\x0c\x0e-\x1f\u202a-\u202e\u2066-\u2069]/.test(s);
  return (
    !!d &&
    text(d.title, 140) &&
    !/[\r\n]/.test(d.title) &&
    (q.scope === 'cases'
      ? typeof d.note === 'string' && d.note.length <= caseNoteLimit
      : text(d.note, 8000)) &&
    Array.isArray(d.refs) &&
    d.refs.length > 0 &&
    d.refs.length <= 12 &&
    d.refs.every(
      (r) =>
        r &&
        text(r.path, 4096) &&
        !/[\x00-\x1f\\:]/.test(r.path) &&
        r.path.split('/').every((part) => part && part !== '.' && part !== '..') &&
        Number.isSafeInteger(r.line) &&
        r.line > 0 &&
        r.line <= 2000000,
    )
  );
}
