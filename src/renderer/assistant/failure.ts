import { classifyFailure, mapFrames, parseIncident, type FrameMap } from '../../shared/incident';
import type { Platform, Workspace } from '../../shared/platform';
import type { Reference } from '../../shared/assistant';
import { traceValues } from '../../shared/dataflow/trace';
import { looksLikeTest } from '../../shared/reports';
import { failureRoute, type RouteStep } from './route';
import { rankHypotheses, type Hypothesis } from './hypotheses';
import { research, type ResearchResult, type Trail } from './agent';

export type RuntimeSummary = {
  status: 'Error' | 'OK' | 'Unset';
  elapsed: string;
  self: string;
  longest: boolean;
  uncertain: boolean;
  compared?: { status: 'OK' | 'Error' | 'Unset'; delta: string; baseline: string; selfDelta: string };
  sourceChecked?: boolean;
};
export type IncidentInput = { stackText: string; runtime?: RuntimeSummary };
export type Incident = {
  runtime?: RuntimeSummary;
  stackText: string;
  ci: boolean;
  debuggerStack?: string;
};
export type FailureReport = ResearchResult & {
  incident: {
    locations: FrameMap;
    label: string;
    recent: Trail[];
    values: Trail[];
    hypotheses: Hypothesis[];
    route: RouteStep[];
    resumed?: boolean;
    checks: Trail[];
    ci?: Reference;
    runtime?: Reference;
  };
};
type Options = {
  log: string;
  ci?: Reference;
  runtime?: Reference;
  history: boolean;
  compiler?: boolean;
  resume?: { title: string; refs: Reference[] };
  changes?: Workspace['changes'];
};
type Index = Pick<Platform, 'query'>;

// Unlike a general value explorer, require a direct connection to the
// reported line. The nearest unrelated function would be a misleading lead.
async function relatedValues(
  index: Index,
  target: Reference,
  signal: AbortSignal,
  warnings: string[],
): Promise<Trail[]> {
  const { path, line } = target;
  try {
    const graph = await index.query({ type: 'dataflow', path, line });
    signal.throwIfAborted();
    if (graph.root === undefined) return [];
    const root = graph.root;
    const anchor = graph.nodes[root];
    if (
      !anchor ||
      anchor.path !== path ||
      (anchor.line !== line &&
        !graph.edges.some((e) => e.path === path && e.line === line && (e.from === root || e.to === root)))
    )
      return [];
    const trace = traceValues(graph, root, 4);
    if (trace.values.length < 2) return [];
    if (graph.truncated || trace.truncated || trace.values.length > 8)
      warnings.push('Value tracing stopped at its local sample limit.');
    if (trace.stopped) warnings.push('Value tracing stopped at an external operation.');
    const upstream = trace.values
      .filter((v) => v.level < 0 && v.node.kind !== 'literal')
      .slice(0, 4)
      .reverse();
    const downstream = trace.values.filter((v) => v.level > 0).slice(0, 3);
    return [...upstream, trace.values[0], ...downstream].map(({ node, level }) => ({
      path: node.path,
      line: node.line,
      text: [
        level < 0 ? 'Possible input' : level > 0 ? 'Possible use' : 'Selected value',
        node.label,
        node.kind,
      ].join(' · '),
    }));
  } catch {
    signal.throwIfAborted();
    warnings.push('Could not trace local values at the reported location.');
    return [];
  }
}

async function nearbyChanges(
  index: Index,
  target: Reference,
  signal: AbortSignal,
  warnings: string[],
): Promise<Trail | undefined> {
  const { path, line } = target;
  try {
    const revisions = await index.query({ type: 'history', path });
    // The most recent snapshot detects local edits. The previous one also
    // covers changes introduced by the most recent commit affecting this file.
    for (const [i, revision] of revisions.slice(0, 2).entries()) {
      signal.throwIfAborted();
      const patch = await index.query({ type: 'compare', path, revision: revision.hash });
      signal.throwIfAborted();
      if (patch.truncated) warnings.push('Only a partial comparison was available for ' + path + '.');
      const nearest = patch.rows
        .filter((row) => row.type === 'add' && row.after && Math.abs(row.after - line) <= 3)
        .sort((a, b) => Math.abs(a.after! - line) - Math.abs(b.after! - line))[0];
      if (nearest) {
        return {
          path,
          line: nearest.after!,
          git: true,
          text:
            'Line added or changed since ' +
            revision.hash.slice(0, 8) +
            (i
              ? '. Includes the latest file commit and local edits.'
              : ', the latest local commit touching this file.'),
        };
      }
    }
  } catch {
    signal.throwIfAborted();
    warnings.push('Could not compare recent revisions of ' + path + '.');
  }
}

export async function traceFailure(
  index: Index,
  { log, ci, runtime, history, changes, resume, compiler }: Options,
  signal: AbortSignal,
  progress: (step: string) => void,
): Promise<FailureReport> {
  if (!ci && !runtime && !resume?.refs.length && !log.trim())
    throw new Error('Paste a stack trace, error message or failed build output.');
  signal.throwIfAborted();
  const firstStep = resume
    ? 'Rechecking saved locations in this checkout'
    : 'Matching reported locations against the current index';
  progress(firstStep);
  const parsed = parseIncident(log);
  const locations = await mapFrames(index, parsed, signal);
  signal.throwIfAborted();
  const anchors = locations.frames.map(({ path, line, kind, row }) => ({
    path,
    line,
    why: kind + ' · input line ' + row,
  }));
  if (resume) {
    for (const { path, line } of resume.refs)
      anchors.push({ path, line, why: 'Saved location · unchanged at last refresh' });
  }
  if (runtime) anchors.unshift({ ...runtime, why: 'Recorded span · current checkout' });
  if (ci) anchors.unshift({ ...ci, why: 'CI annotation · current checkout' });
  // This query is local. It must never become an implicit model prompt or
  // diagnosis report as error messages can include credentials and user data.
  const terms = anchors.slice(0, 3).map((a) => a.path.split('/').pop()!.split('.')[0]);
  const query = [parsed.query, ...terms].join(' ').trim().slice(0, 256);
  const { label, check } =
    runtime && !parsed.query
      ? {
          label: 'Runtime investigation',
          check:
            'Compare a slow or failing request with a healthy request on the same deployment. Separate time in child spans from local processing.',
        }
      : classifyFailure(parsed.query, resume?.title);
  const question =
    label === 'Investigation' || !!runtime
      ? 'Review these current source excerpts. Cite supporting lines and propose a verification step.'
      : 'Assess the likely cause of this ' +
        label.toLowerCase() +
        ' using the selected source. Cite the relevant lines, explain uncertainty and propose a regression test.';
  const result = query
    ? await research(index, query, undefined, [], signal, progress, anchors, {
        query: parsed.query,
        compiler,
      })
    : ({
        question,
        summary: '',
        steps: [],
        trail: [],
        warnings: [],
        evidence: [],
        memories: [],
      } as ResearchResult);
  result.question = question;
  result.steps.unshift(firstStep);
  if (locations.limited) result.warnings.push('Some long input lines or additional frames were left out.');
  const recent: Trail[] = [];
  const checks: Trail[] = [];
  const source = result.evidence.filter((item) => !item.test);
  const candidates = source.length ? source : result.evidence;
  if (candidates.length) {
    const step = 'Checking recent changes and planning a reproduction';
    progress(step);
    result.steps.push(step);
    const leads = rankHypotheses(label, result.evidence, anchors, [], result.trail);
    for (const item of leads.slice(0, 2)) {
      signal.throwIfAborted();
      const edit = history ? await nearbyChanges(index, item, signal, result.warnings) : undefined;
      signal.throwIfAborted();
      if (edit) recent.push(edit);
      else if (changes && (changes.added.includes(item.path) || changes.modified.includes(item.path)))
        recent.push({
          path: item.path,
          line: item.line,
          text: 'File changed in the latest index update. Check whether this line was affected.',
        });
    }
  }
  let values: Trail[] = [];
  const hypotheses = rankHypotheses(label, result.evidence, anchors, recent, result.trail);
  const primary = hypotheses[0];
  const route = primary ? failureRoute(primary, anchors, result.trail) : [];
  if (primary) {
    const mapped = anchors.find((a) => a.path === primary.path && a.line === primary.line);
    const target = { path: primary.path, line: primary.line };
    if ((mapped || route.length) && /\.[mc]?[jt]sx?$/i.test(target.path)) {
      const step = 'Tracing inputs and uses around the mapped line';
      progress(step);
      result.steps.push(step);
      values = await relatedValues(index, target, signal, result.warnings);
      signal.throwIfAborted();
    }
    checks.push({ ...target, text: check });
    const caller = anchors.find((a) => a.path !== target.path && !looksLikeTest(a.path));
    if (caller)
      checks.push({
        path: caller.path,
        line: caller.line,
        text: resume
          ? 'Check how these two saved locations interact on the current revision.'
          : 'Check the values crossing this second reported location. Confirm that both frames belong to the same failing request.',
      });
    const test = result.evidence.find((item) => item.test);
    if (test)
      checks.push({
        path: test.path,
        line: test.line,
        text: 'Reproduce with this test or a nearby case. Confirm the failure before changing code, then rerun the same check.',
      });
    else
      checks.push({
        ...target,
        text: 'Add a focused regression test here. Check both the failing input and a known good input.',
      });
    result.summary =
      (mapped
        ? resume
          ? 'Saved location'
          : 'Reported location'
        : 'Inferred from local search and static structure') +
      ' · ' +
      target.path +
      ' L' +
      target.line +
      '. ' +
      (mapped
        ? resume
          ? 'Review the current behavior before reusing your previous findings.'
          : 'Verify that your checkout matches the failing revision.'
        : 'Confirm this lead against the failing build before editing.');
  } else {
    result.summary =
      'No reliable lead. Include a project-relative location with a valid line or a distinctive error message.';
  }
  return {
    ...result,
    incident: { locations, label, recent, values, checks, hypotheses, route, resumed: !!resume, ci, runtime },
  };
}
