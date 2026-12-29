import { createHash } from 'node:crypto';
import { includedReviewPath } from '../shared/review.js';
import { validLine } from '../shared/indexValidation.js';
import { decisionLimit, type SharedDecision } from '../shared/live.js';
import { redactCase, type MemoryEntry } from '../shared/recall.js';
import type { Detail } from '../shared/platform.js';

// These are the only worker reads available to the coordinator. In particular,
// an agent never supplies a recall query, scope, workspace or reference.
export interface CoordinationReads {
  memory(): Promise<MemoryEntry[]>;
  detail(path: string): Promise<Detail>;
  version(path: string): Promise<string>;
}
export type Approval = { decision: SharedDecision; fingerprint: string };

function plain(value: unknown, limit: number): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= limit &&
    !/[\p{Cc}\p{Cf}\p{Cs}\u2028\u2029]/u.test(value) &&
    value === value.trim()
  );
}

export function safeText(value: unknown, limit: number): value is string {
  return plain(value, limit) && redactCase(value) === value && !/\b[a-f0-9]{64}\b/i.test(value);
}

export function eligiblePath(path: unknown): path is string {
  return plain(path, 4096) && Buffer.byteLength(path) <= 512 && includedReviewPath(path);
}

export function validSelections(selections: SharedDecision[]) {
  return (
    Array.isArray(selections) &&
    selections.length > 0 &&
    selections.length <= decisionLimit &&
    selections.every(
      (d) =>
        d &&
        typeof d.id === 'string' &&
        /^[a-f0-9-]{36}$/.test(d.id) &&
        safeText(d.summary, 600) &&
        Array.isArray(d.refs) &&
        d.refs.length > 0 &&
        d.refs.length <= 12 &&
        d.refs.every((r) => r && eligiblePath(r.path) && validLine(r.line)),
    ) &&
    new Set(selections.map((d) => d.id)).size === selections.length &&
    selections.reduce((n, d) => n + d.refs.length, 0) <= 24
  );
}

// Rebuild the public projection from the protected store. Bind consent to
// the saved record and checked file versions without retaining note bodies.
export async function resolveDecisions(
  read: CoordinationReads,
  selections: SharedDecision[],
): Promise<Approval[]> {
  if (!selections.length) return [];
  const entries = await read.memory();
  const approvals: Approval[] = [];
  for (const { id, summary, refs } of selections) {
    const saved = entries.find((entry) => entry.id === id);
    if (
      !saved ||
      (summary !== saved.title && !saved.note.includes(summary)) ||
      saved.refs.length !== refs.length ||
      !saved.refs.every(
        (ref, i) => ref.state === 'current' && ref.path === refs[i].path && ref.line === refs[i].line,
      )
    )
      continue;
    const versions = [];
    try {
      for (const ref of saved.refs) {
        const detail = await read.detail(ref.path);
        if (detail.path !== ref.path || ref.line > detail.lines) throw new Error();
        versions.push(await read.version(ref.path));
      }
    } catch {
      // A missing, redirected or dirty file invalidates the whole decision.
      continue;
    }
    const decision = { id, summary, refs: saved.refs.map(({ path, line }) => ({ path, line })) };
    const fingerprint = createHash('sha256')
      .update(JSON.stringify([saved, versions]))
      .digest('hex');
    approvals.push({ decision, fingerprint });
  }
  // Note deletion does not advance the index revision.
  const latest = await read.memory();
  return approvals.filter(({ decision }) => {
    const before = entries.find((e) => e.id === decision.id);
    const after = latest.find((e) => e.id === decision.id);
    return after && JSON.stringify(before) === JSON.stringify(after);
  });
}
