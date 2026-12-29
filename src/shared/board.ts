import { validReviewPath } from './review.js';

export const boardLimit = 512;
export const reviewStates = ['Requested', 'In review', 'Blocked', 'Reviewed'] as const;
export type ReviewState = (typeof reviewStates)[number];
export type BoardMember = { name: string; role: 'reviewer' | 'contributor' | 'viewer' };
export type TeamAccess = BoardMember & { central?: boolean; project: string; members: BoardMember[] };
export type ReviewNote = {
  line?: number;
  path: string;
  version: string;
  author: string;
  assignee: string;
  state: ReviewState;
  note: string;
};
export type BoardEvent = ReviewNote & { at: number; sequence: number; eventId?: string; proof?: string };
export type BoardRequest = { workspace: string } & (
  | { kind: 'service' | 'read' | 'connect' | 'managed' | 'leave' }
  | { kind: 'publish'; room: string; previous: number; previousId?: string; change: ReviewNote }
);
export type BoardSnapshot = { room?: string; name?: string; team?: TeamAccess; events: BoardEvent[] };
export interface BoardBridge {
  identity?(workspace: string): Promise<string>;
  request(input: BoardRequest): Promise<BoardSnapshot>;
}

const person = (s: unknown) =>
  typeof s === 'string' &&
  s.length <= 80 &&
  s.trim() !== '' &&
  !/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(s);
export function validNote(note: unknown): note is ReviewNote {
  if (!note || typeof note !== 'object') return false;
  const n = note as ReviewNote;
  return (
    validReviewPath(n.path) &&
    (n.line === undefined || (Number.isSafeInteger(n.line) && n.line >= 1 && n.line <= 2000000)) &&
    n.path.length <= 1024 &&
    typeof n.version === 'string' &&
    /^[\da-f]{64}$/.test(n.version) &&
    person(n.author) &&
    person(n.assignee) &&
    reviewStates.includes(n.state) &&
    typeof n.note === 'string' &&
    n.note.trim() !== '' &&
    n.note.length <= 1500 &&
    !/[\x00-\x08\x0b-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(n.note)
  );
}
export function latestReviews(events: BoardEvent[]) {
  const map = new Map<string, BoardEvent>();
  for (const event of events) map.set(event.path, event);
  return [...map.values()].sort((a, b) => b.sequence - a.sequence);
}
