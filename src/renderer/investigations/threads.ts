// Events are immutable. Parents name every visible tip at posting time, so a
// concurrent reply survives a resolution even on machines with skewed clocks.
export type DiscussionEvent = {
  id: string;
  parents: string[];
  author: string;
  at: number;
  action: 'comment' | 'resolve' | 'reopen';
  text: string;
};
export type Thread = { id: string; events: DiscussionEvent[]; tips: DiscussionEvent[]; resolved: boolean };
export const newId = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');

export function post(
  author: string,
  action: DiscussionEvent['action'],
  text: string,
  thread?: Thread,
): DiscussionEvent {
  return {
    id: newId(),
    parents: thread?.tips.map((e) => e.id).sort() ?? [],
    author: author.trim(),
    at: Date.now(),
    action,
    text: text.trim(),
  };
}

const invalid = 'Invalid discussion. Check names, text and reply links.';
const issue = () => {
  throw new Error(invalid);
};
const validId = (v: unknown) => typeof v === 'string' && /^[0-9a-f]{32}$/.test(v);
const clean = (v: unknown, limit: number) =>
  typeof v === 'string' &&
  v.length <= limit &&
  !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u202A-\u202E\u2066-\u2069]/.test(v);

export function checkedEvents(events: DiscussionEvent[], used: Set<string>): DiscussionEvent[] {
  if (!Array.isArray(events)) throw new Error(invalid);
  if (events.length > 128) throw new Error('Keep up to 128 comments and status changes per step.');
  const roots = new Map<string, string>();
  const depth = new Map<string, number>();
  // Each export is in topological order. A parent has to exist earlier on the
  // same step. This rules out cycles and bounds work on malformed input.
  return events
    .map((event) => {
      if (!event || typeof event !== 'object') throw new Error(invalid);
      const { id, parents, author, at, action, text } = event;
      if (
        !validId(id) ||
        used.has(id) ||
        !Array.isArray(parents) ||
        parents.length > 128 ||
        new Set(parents).size !== parents.length
      )
        issue();
      if (
        !clean(author, 60) ||
        !author.trim() ||
        /[\t\r\n]/.test(author) ||
        !Number.isSafeInteger(at) ||
        at < 0 ||
        at > 8640000000000000
      )
        issue();
      if (action === 'comment') {
        if (!clean(text, 2000) || !text.trim()) issue();
      } else if ((action !== 'resolve' && action !== 'reopen') || !parents.length || text !== '') issue();
      const root = parents.length ? roots.get(parents[0]) : id;
      if (!root || parents.some((parent) => roots.get(parent) !== root)) throw new Error(invalid);
      roots.set(id, root);
      depth.set(id, 1 + Math.max(0, ...parents.map((parent) => depth.get(parent)!)));
      used.add(id);
      return { id, parents: parents.slice().sort(), author, at, action, text };
    })
    .sort((a, b) => depth.get(a.id)! - depth.get(b.id)! || a.at - b.at || (a.id < b.id ? -1 : 1));
}

export function threads(events: DiscussionEvent[] = []): Thread[] {
  const items: Thread[] = [];
  const byEvent = new Map<string, Thread>();
  const superseded = new Set<string>();
  for (const event of events) {
    const thread: Thread = byEvent.get(event.parents[0]) ?? {
      id: event.id,
      events: [],
      tips: [],
      resolved: false,
    };
    if (!event.parents.length) items.push(thread);
    thread.events.push(event);
    byEvent.set(event.id, thread);
    for (const parent of event.parents) superseded.add(parent);
  }
  for (const item of items) {
    item.tips = item.events.filter((e) => !superseded.has(e.id));
    item.resolved = item.tips.every((e) => e.action === 'resolve');
  }
  return items;
}
