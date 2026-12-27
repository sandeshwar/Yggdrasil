import type { Reference } from './assistant.js';

export type ReferenceState = Reference & { state: 'current' | 'changed' | 'missing' };
export type MemoryDraft = { title: string; note: string; refs: Reference[] };
export type MemoryEntry = Omit<MemoryDraft, 'refs'> & { id: string; time: number; refs: ReferenceState[] };
export type RecallQuery = { workspace: string; type: 'recall' } & (
  { action: 'list' } | { action: 'save'; draft: MemoryDraft } | { action: 'delete'; id: string }
);
export const memoryLimit = 80;
export function isRecall(q: RecallQuery) {
  if (typeof q.workspace !== 'string' || !q.workspace || q.workspace.length > 128) return false;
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
    text(d.note, 8000) &&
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
