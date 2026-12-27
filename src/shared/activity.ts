export const MAX_LOG_BYTES = 2 * 1024 * 1024;
export const actions = ['read', 'create', 'edit', 'delete', 'test', 'review', 'note'] as const;
export const outcomes = ['ok', 'failed', 'skipped'] as const;

export type LogEvent = {
  time: number;
  actor: string;
  action: (typeof actions)[number];
  outcome: (typeof outcomes)[number];
  summary: string;
  path?: string;
  line?: number;
};
export type ActivityLog = { title: string; events: LogEvent[] };
export class LogError extends Error {}

function text(value: unknown, max: number): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= max &&
    value.trim() === value &&
    !/[\x00-\x1f\x7f-\x9f\u2028-\u202e\u2066-\u2069]/.test(value)
  );
}

function event(value: unknown, i: number): LogEvent {
  const invalid = () =>
    new LogError('Check event ' + (i + 1) + ' in the input file. A field is missing or invalid.');
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid();
  const { at, actor, action, outcome, summary, path, line } = value as Partial<LogEvent> & { at?: unknown };
  if (!text(at, 24) || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(at)) throw invalid();
  const time = Date.parse(at);
  if (!Number.isFinite(time) || new Date(time).toISOString() !== at.replace(/(\d\d:\d\d:\d\d)Z$/, '$1.000Z'))
    throw invalid();
  if (
    !text(actor, 80) ||
    !text(summary, 600) ||
    !action ||
    !actions.includes(action) ||
    !outcome ||
    !outcomes.includes(outcome)
  )
    throw invalid();
  if (
    path !== undefined &&
    (!text(path, 4096) || /[:\\]/.test(path) || path.split('/').some((p) => !p || p === '.' || p === '..'))
  )
    throw invalid();
  if (!path && (action === 'read' || action === 'edit' || action === 'create' || action === 'delete'))
    throw invalid();
  if (line !== undefined && (!path || !Number.isSafeInteger(line) || line < 1 || line > 2_000_000))
    throw invalid();
  return { time, actor, action, outcome, summary, path, line };
}

export function parseActivity(input: string): ActivityLog {
  if (input.length > MAX_LOG_BYTES || new TextEncoder().encode(input).length > MAX_LOG_BYTES)
    throw new LogError('Choose an activity log up to 2 MiB.');
  let parsed;
  try {
    parsed = JSON.parse(input);
  } catch {
    throw new LogError('Invalid JSON in activity log.');
  }
  if (parsed?.version !== 1 || !text(parsed?.title, 160) || !Array.isArray(parsed.events))
    throw new LogError('Expected an activity log with version 1, title and events.');
  if (!parsed.events.length || parsed.events.length > 5000) throw new LogError('Expected 1 to 5,000 events.');
  const events: LogEvent[] = parsed.events.map(event);
  if (new Set(events.map((e) => e.actor)).size > 128) throw new LogError('Expected at most 128 actors.');
  // Stable sort retains input order for identical timestamps.
  return { title: parsed.title, events: events.sort((a, b) => a.time - b.time) };
}

export const allEvents = { actor: '', path: '', action: '', outcome: '', from: '', to: '' };
export function filteredEvents(log: ActivityLog, filters: typeof allEvents) {
  const origin = log.events[0].time;
  const path = filters.path.trim().toLowerCase();
  const start = filters.from ? Number(filters.from) : 0;
  const end = filters.to ? Number(filters.to) : Infinity;
  return log.events.filter(
    (e) =>
      (e.time - origin) / 1000 >= start &&
      (e.time - origin) / 1000 <= end &&
      (!filters.actor || filters.actor === e.actor) &&
      (!filters.action || filters.action === e.action) &&
      (!filters.outcome || filters.outcome === e.outcome) &&
      (!path || e.path?.toLowerCase().includes(path)),
  );
}

export function changed(event: LogEvent) {
  return event.outcome === 'ok' && ['edit', 'create', 'delete'].includes(event.action);
}

export function summarize(events: LogEvent[]) {
  const writers = new Map<string, Set<string>>();
  const actors = new Set<string>();
  let failures = 0,
    tests = 0,
    passed = 0;
  for (const event of events) {
    const { actor, action, outcome, path } = event;
    actors.add(actor);
    if (outcome === 'failed') failures++;
    if (action === 'test') {
      tests++;
      if (outcome === 'ok') passed++;
    }
    if (path && changed(event)) {
      if (!writers.has(path)) writers.set(path, new Set());
      writers.get(path)!.add(actor);
    }
  }
  const overlaps = Array.from(writers).filter(([, names]) => names.size > 1);
  return { actors: actors.size, files: writers.size, tests, passed, failures, overlaps };
}

// Whitelist exported fields even for native events. A log cannot transport
// connection settings, request objects or arbitrary extension metadata.
export function encodeActivity(log: ActivityLog) {
  const events = log.events.map(({ time, actor, action, outcome, summary, path, line }) => ({
    at: new Date(time).toISOString(),
    actor,
    action,
    outcome,
    summary,
    path,
    line,
  }));
  const encoded = JSON.stringify({ version: 1, title: log.title, events });
  if (new TextEncoder().encode(encoded).length > MAX_LOG_BYTES)
    throw new LogError('The export exceeds 2 MiB. Narrow the filters.');
  return encoded;
}
