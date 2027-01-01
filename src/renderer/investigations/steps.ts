import { validRef, validReviewPath as validPath } from '../../shared/review';
import { checkedEvents, type DiscussionEvent } from './threads';
import type { Workspace } from '../../shared/platform';
import type { Location } from '../navigation';

export type Step = {
  id: string;
  name: string;
  note: string;
  location: Location;
  mode: '2d' | '3d';
  discussion?: DiscussionEvent[];
};
export const maxSteps = 64;
export const maxBytes = 256 * 1024;
const format = 'investigations-v2';
const views = new Set([
  'Map',
  'Architecture',
  'Zoom',
  'Atlas',
  'Source',
  'Impact',
  'Flow',
  'Review',
  'History',
]);
const issue = 'Invalid investigation data. Use a JSON export from this workspace.';
const ensure = (ok: unknown): void => {
  if (!ok) throw new Error(issue);
};
const clean = (s: unknown, max: number) =>
  typeof s === 'string' && s.length <= max && !/[\x00-\x1f\x7f\u202A-\u202E\u2066-\u2069]/.test(s);
const line = (n: number) => Number.isSafeInteger(n) && n > 0 && n <= 2000000;
const directory = (s: string) => s === '' || validPath(s);
const object = (v: unknown) => v !== null && typeof v === 'object' && !Array.isArray(v);

export function workspaceKey(workspace: Workspace, desktop: boolean) {
  if (workspace.id === 'demo') return 'demo';
  if (desktop) {
    ensure(/^[a-f0-9]{64}$/.test(workspace.id));
    return workspace.id;
  }
  // Browser folders share the same picker ID. Only explicit imports can
  // transfer notes across sessions, and paths are rechecked when opening.
  ensure(clean(workspace.name, 255));
  return 'browser-' + workspace.name;
}

// Keep explicit allowlists at the serialization boundary. In particular,
// never save a graph, a profile, a prompt, a patch, a token or a source blob.
export function capture(current: Location): Location {
  ensure(object(current));
  const { path, line: at, depth, root } = current;
  const view =
    current.view === 'Overview' || current.view === 'Assist' || current.view === 'Profile'
      ? 'Source'
      : current.view;
  ensure(views.has(view) && validPath(path) && line(at));
  ensure(root === null || validPath(root));
  ensure(Number.isInteger(depth) && depth >= 1 && depth <= 4);
  const result: Location = {
    view,
    path,
    line: at,
    depth,
    root,
    route: undefined,
    comparison: undefined,
    zoom: undefined,
    dir: undefined,
    filter: undefined,
    folder: undefined,
    grouped: false,
    excludeTypes: current.excludeTypes === true,
  };
  if (view === 'Architecture') result.simulation = current.simulation === true;
  if (view === 'Map') {
    if (current.dir !== undefined) {
      ensure(directory(current.dir));
      result.dir = current.dir;
    }
    result.grouped = current.grouped === true;
    if (current.folder !== undefined) {
      ensure(current.folder === '.' || validPath(current.folder));
      result.folder = current.folder;
    }
    if (current.filter !== undefined) {
      ensure(object(current.filter));
      const { direction, language, path } = current.filter;
      ensure(['in', 'out', 'both'].includes(direction) && clean(language, 64) && clean(path, 256));
      result.filter = { direction, language, path };
    }
  }
  if (view === 'Zoom' && current.zoom !== undefined) {
    ensure(object(current.zoom));
    const { dir, file, line: at, selected } = current.zoom;
    ensure(directory(dir));
    if (file !== undefined) {
      ensure(validPath(file) && file === path && file.split('/').slice(0, -1).join('/') === dir);
    }
    if (at !== undefined) ensure(!!file && line(at));
    if (selected !== undefined) ensure(validPath(selected));
    result.zoom = { dir, file, line: at, selected };
  }
  if (view === 'Review') {
    if (current.live === true) result.live = true;
    if (!result.live && current.activity === true) result.activity = true;
    result.timeline = !result.live && !result.activity && current.timeline === true;
    if (!result.live && !result.timeline && !result.activity) {
      if (current.evolution === true) result.evolution = true;
      else if (current.github === true) result.github = true;
    }
  }
  if (view === 'Review' && !result.live && !result.activity && current.reviewRange !== undefined) {
    ensure(object(current.reviewRange));
    const { base, head } = current.reviewRange;
    ensure(validRef(base) && validRef(head));
    result.reviewRange = { base, head };
  }
  return result;
}

function checked(steps: Step[]) {
  ensure(Array.isArray(steps));
  if (steps.length > maxSteps) throw new Error('Keep up to ' + maxSteps + ' steps per workspace.');
  const ids = new Set<string>();
  return steps.map((step) => {
    ensure(object(step));
    const { id, name, note, mode, location } = step;
    ensure(typeof id === 'string' && /^[a-f0-9]{32}$/.test(id) && !ids.has(id));
    ids.add(id);
    ensure(
      clean(name, 100) &&
        name.trim() &&
        typeof note === 'string' &&
        clean(note.replace(/[\r\n\t]/g, ' '), 2000) &&
        note.length <= 2000,
    );
    ensure(mode === '2d' || mode === '3d');
    ensure(object(location) && views.has(location.view));
    const discussion = step.discussion === undefined ? [] : checkedEvents(step.discussion, ids);
    return {
      id,
      name,
      note,
      mode,
      location: capture(location),
      ...(discussion.length ? { discussion } : {}),
    };
  });
}

export function encode(workspace: string | null, steps: Step[]) {
  const json = JSON.stringify({ format, workspace, steps: checked(steps) });
  if (new TextEncoder().encode(json).length > maxBytes)
    throw new Error('Investigation data exceeds 256 KiB.');
  return json;
}

export function readExport(workspace: string, json: string, acceptPortable = false) {
  if (json.length > maxBytes || new TextEncoder().encode(json).length > maxBytes)
    throw new Error('Investigation data exceeds 256 KiB.');
  let parsed;
  try {
    parsed = JSON.parse(json);
  } catch {
    throw new Error(issue);
  }
  const legacy = parsed?.format === 'investigations-v1';
  ensure(object(parsed) && (parsed.format === format || legacy));
  const portable = !legacy && parsed.workspace === null;
  if (parsed.workspace !== workspace && !(portable && acceptPortable))
    throw new Error('This export belongs to another workspace.');
  const steps = checked(parsed.steps);
  if (legacy) ensure(steps.every((s) => !s.discussion));
  return { portable, steps };
}

export function decode(workspace: string, json: string) {
  return readExport(workspace, json).steps;
}

// The receiver keeps their own names, notes and order. A reused identity may
// never move a discussion to a different anchor or overwrite an existing event.
export function mergeSteps(current: Step[], incoming: Step[]) {
  const next = checked(current);
  let added = 0,
    events = 0,
    differences = 0;
  for (const step of checked(incoming)) {
    const local = next.find((s) => s.id === step.id);
    if (!local) {
      next.push(step);
      added++;
      events += step.discussion?.length ?? 0;
      continue;
    }
    if (local.mode !== step.mode || JSON.stringify(local.location) !== JSON.stringify(step.location))
      throw new Error('Conflicting step locations. No changes imported.');
    if (local.name !== step.name || local.note !== step.note) differences++;
    for (const event of step.discussion ?? []) {
      const existing = local.discussion?.find((e) => e.id === event.id);
      if (existing) {
        if (JSON.stringify(existing) !== JSON.stringify(event))
          throw new Error('Conflicting discussion entries. No changes imported.');
        continue;
      }
      (local.discussion ??= []).push(event);
      events++;
    }
  }
  return { steps: checked(next), added, events, differences };
}

export function move(steps: Step[], index: number, direction: 1 | -1) {
  const dest = index + direction;
  if (!steps[index] || !steps[dest]) return steps;
  const next = steps.slice();
  [next[index], next[dest]] = [steps[dest], steps[index]];
  return next;
}
