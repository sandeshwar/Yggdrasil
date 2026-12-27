import { localize, scanLines, type StatementHint } from './localize';
import type { CallTarget } from './route';
import type { Attachment, Reference } from '../../shared/assistant';
import type { Platform } from '../../shared/platform';
import type { MemoryEntry } from '../../shared/recall';
import { keywords } from '../../shared/investigate';
import { looksLikeTest } from '../../shared/reports/index';
import { excerptChars, excerptLines, maxExcerpts } from '../../shared/inquiry';

export type Evidence = Reference & {
  why: string;
  sample: Attachment;
  test: boolean;
  statement?: StatementHint;
};
export type Trail = Reference & {
  text: string;
  to?: string;
  git?: boolean;
  call?: { from: CallTarget; to: CallTarget; compiler: boolean };
};
export type ResearchResult = {
  question: string;
  summary: string;
  evidence: Evidence[];
  trail: Trail[];
  warnings: string[];
  memories: string[];
  steps: string[];
};
type Candidate = Reference & { why: string; weight: number; depth: number };

// Use the local index as a bounded tool set. Only the queue below decides which
// source to inspect. Neither model text nor saved notes become executable actions.
export async function research(
  api: Pick<Platform, 'query'>,
  question: string,
  pin: Reference | undefined,
  memories: MemoryEntry[],
  signal: AbortSignal,
  progress: (step: string) => void,
  anchors?: (Reference & { why: string })[],
  focus?: { query: string; compiler?: boolean },
): Promise<ResearchResult> {
  const term = question.replace(/\s+/g, ' ').trim().slice(0, 256);
  if (!term) throw new Error('Describe the behavior to investigate.');
  const steps: string[] = [],
    warnings = new Set<string>(),
    trail: Trail[] = [],
    evidence: Evidence[] = [];
  const seen = new Set<string>();
  const frontier = new Map<string, Candidate>();
  const say = (message: string) => {
    signal.throwIfAborted();
    progress(message);
    steps.push(message);
  };
  function offer(ref: Reference, why: string, weight: number, depth = 0) {
    if (seen.has(ref.path) || (frontier.get(ref.path)?.weight ?? 0) >= weight) return;
    frontier.set(ref.path, { path: ref.path, line: ref.line, why, weight, depth });
  }
  if (pin) offer(pin, 'Pinned starting point', 200);
  // Stack and CI coordinates outrank search results. Leave room in the
  // excerpt budget for callers and tests even for a long stack.
  const anchored = new Set<string>();
  for (const point of anchors ?? []) {
    if (anchored.has(point.path)) continue;
    offer(point, point.why, 180 - anchored.size);
    anchored.add(point.path);
    if (anchored.size >= 5) break;
  }
  say(
    anchors
      ? 'Finding similar definitions in the local index'
      : 'Looking for related definitions and saved evidence',
  );
  const semantic = await api.query({ type: 'semantic', query: term, withMemory: !!memories.length });
  signal.throwIfAborted();
  if (semantic.partial) warnings.add('Semantic results were limited.');
  // Stack-free failure descriptions are usually prose. Fuse semantic and
  // literal ranks rather than comparing cosine scores with keyword counts.
  // Keep exact reported locations above both, even for a long stack.
  const semanticRanks = new Map<string, number>();
  for (const [i, hit] of semantic.hits.slice(0, anchors ? maxExcerpts : 6).entries()) {
    if (hit.score < 0.18) continue;
    const weight = anchors ? 80 + 80 / (i + 2) : 62 + hit.score * 38 - i * 3;
    semanticRanks.set(hit.path, weight);
    offer(hit, 'Semantic match · ' + hit.label, weight);
  }
  for (const id of semantic.memories ?? []) {
    const memo = memories.find((item) => item.id === id);
    for (const ref of memo?.refs ?? [])
      if (ref.state === 'current') offer(ref, 'Related repository memory', 72);
  }
  if (keywords(term).length) {
    say('Checking identifiers, imports and possible tests');
    const local = await api.query({ type: 'investigate', query: term });
    if (local.partial) warnings.add('Only a sample of text and import matches was examined.');
    for (const [i, lead] of local.matches.entries()) {
      const weight = lead.reason.startsWith('Definition') ? 92 : lead.test ? 70 : 66;
      if (anchors) {
        const semantic = semanticRanks.get(lead.path);
        if (semantic) {
          const existing = frontier.get(lead.path)!;
          offer(existing, existing.why + ' and literal match', semantic + 32 / (i + 2));
        } else offer(lead, lead.reason, 76 + 32 / (i + 2));
      } else offer(lead, lead.reason, weight + lead.terms.length * 2 - i * 3);
    }
    for (const related of local.related) offer(related, related.reason, 52);
  }
  const best = () =>
    [...frontier.values()].sort((a, b) => b.weight - a.weight || a.path.localeCompare(b.path))[0];
  if (focus?.query && !anchors?.length)
    say('Comparing statements and nearby identifiers across candidate files');
  let expanded = 0,
    attempts = 0;
  while (frontier.size && evidence.length < maxExcerpts && attempts++ < 12) {
    const target = best();
    const { path, depth, why } = target;
    let line = target.line;
    frontier.delete(path);
    seen.add(path);
    say('Inspecting ' + path + ' · L' + line);
    // Never relocate an observed location or put the wider local scan in an attachment.
    const scan = focus?.query && !anchors?.length && !looksLikeTest(path);
    let start = Math.max(1, line - (scan ? 225 : 6));
    let statement: StatementHint | undefined;
    let lines: string[];
    try {
      lines = await api.query({ type: 'source', path, start, count: scan ? scanLines : excerptLines });
      signal.throwIfAborted();
      if (scan && focus) {
        if (start > 1 || lines.length === scanLines)
          warnings.add('Statement ranking used up to 500 lines around each candidate.');
        statement = localize(focus.query, lines, start, line);
        line = statement?.line ?? line;
        const first = Math.max(0, line - start - 6);
        lines = lines.slice(first, first + excerptLines);
        start += first;
      }
      if (!lines.length) throw new Error('Missing evidence. Refresh the workspace.');
    } catch (error) {
      signal.throwIfAborted();
      if (pin?.path === path || !(error instanceof Error) || !error.message.includes('Refresh the workspace'))
        throw error;
      warnings.add('Skipped unavailable evidence in ' + path + '. Refresh the workspace.');
      continue;
    }
    signal.throwIfAborted();
    // Retain a contiguous, exact excerpt around the citation, never a
    // silently truncated line that cannot be checked against the source.
    let offset = 0;
    while (lines.join('\n').length > excerptChars && lines.length) {
      if (line - start - offset >= lines.length / 2) {
        lines.shift();
        offset++;
      } else lines.pop();
    }
    const text = lines.join('\n');
    if (!text.trim() || line < start + offset || line >= start + offset + lines.length) {
      warnings.add('Skipped a blank or oversized excerpt in ' + path + '.');
      continue;
    }
    const test = looksLikeTest(path);
    evidence.push({ path, line, why, test, statement, sample: { path, start: start + offset, text } });
    if ((test && !anchored.has(path)) || depth > 1 || expanded >= 3) continue;
    expanded++;
    say('Tracing callers, dependencies and local checks for ' + path);
    const facts = await api.query({ type: 'inspect', path });
    signal.throwIfAborted();
    for (const issue of facts.issues.slice(0, 3))
      trail.push({ path, line: issue.line, text: issue.title + ' · ' + issue.detail });
    for (const item of facts.duplicates.slice(0, 2)) {
      trail.push({
        path,
        line: item.line,
        text: 'Repeated block also found at ' + item.path + ' L' + item.otherLine,
      });
      offer({ path: item.path, line: item.otherLine }, 'Shares a repeated block with ' + path, 64, depth + 1);
    }
    if (facts.cycle.length)
      trail.push({ path, line, text: 'Dependency cycle · ' + facts.cycle.slice(0, 6).join(' → ') });
    if (facts.partial || facts.truncated)
      warnings.add('Some neighbors or affected files exceeded inspection limits.');
    for (const [i, testPath] of facts.tests.slice(0, 3).entries())
      offer({ path: testPath, line: 1 }, 'Possible test for ' + path, (anchors ? 94 : 84) - i * 7, depth + 1);
    for (const direction of ['out', 'in'] as const) {
      signal.throwIfAborted();
      const graphRequest = { type: 'knowledge', path, line, direction, depth: 2 } as const;
      const compiler = focus?.compiler && expanded === 1 && /\.[mc]?[jt]sx?$/i.test(path);
      const graph = compiler
        ? await api.query({ ...graphRequest, semantic: true })
        : await api.query(graphRequest);
      if (compiler && !graph.compiler)
        warnings.add('Compiler analysis unavailable for the leading location. Check static leads manually.');
      signal.throwIfAborted();
      const nodes = new Map(graph.nodes.map((n) => [n.id, n]));
      if (graph.truncated) warnings.add('The static graph was truncated.');
      if (compiler && graph.compiler && direction === 'out') {
        say('Checking TypeScript bindings across ' + graph.compiler.files + ' files');
        for (const link of graph.edges
          .filter(
            (edge) =>
              (edge.from === graph.root || edge.to === graph.root) &&
              ['writes', 'implements', 'overrides', 'extends', 'references'].includes(edge.kind),
          )
          .slice(0, 5)) {
          const from = nodes.get(link.from);
          const to = nodes.get(link.to);
          if (from && to)
            trail.push({
              path: link.path,
              line: link.line,
              text:
                'TypeScript · ' +
                from.label +
                ' ' +
                link.kind +
                ' ' +
                to.label +
                ' · ' +
                to.path +
                ' L' +
                to.line,
            });
        }
      }
      for (const [i, step] of graph.steps.slice(0, 5).entries()) {
        const edge = graph.edges[step.edge];
        const source = nodes.get(edge.from),
          dest = nodes.get(edge.to);
        if (!source || !dest || edge.typeOnly) continue;
        const target = direction === 'out' ? dest : source;
        const text = source.label + ' ' + edge.kind + ' ' + dest.label + ' · ' + dest.path + ' L' + dest.line;
        if (!trail.some((t) => t.path === edge.path && t.line === edge.line && t.text === text))
          trail.push({
            path: edge.path,
            line: edge.line,
            text,
            to: edge.kind === 'calls' ? dest.path : undefined,
            call:
              edge.kind === 'calls' && source.kind === 'symbol' && dest.kind === 'symbol'
                ? {
                    from: { id: source.id, path: source.path, line: source.line, end: source.endLine },
                    to: { id: dest.id, path: dest.path, line: dest.line, end: dest.endLine },
                    compiler: !!graph.compiler,
                  }
                : undefined,
          });
        offer(
          target,
          direction === 'out' ? 'Reached from ' + source.label : 'Caller of ' + dest.label,
          87 - depth * 9 - step.depth * 3 - i,
          depth + step.depth,
        );
      }
    }
  }
  signal.throwIfAborted();
  if (frontier.size)
    warnings.add('Stopped at the investigation budget. Narrow the question to explore other leads.');
  if (!evidence.some((e) => e.test))
    warnings.add('No related test was found in this sample. Check coverage separately.');
  const first = evidence[0];
  const summary = first
    ? 'Start with ' +
      first.path +
      ' at line ' +
      first.line +
      ' (' +
      first.why +
      '). ' +
      evidence.length +
      (evidence.length === 1 ? ' source excerpt' : ' source excerpts') +
      ' and ' +
      trail.length +
      (trail.length === 1 ? ' static observation' : ' static observations') +
      ' collected.'
    : 'No reliable match. Try a specific symbol, error message or pinned entry point.';
  return {
    question,
    summary,
    evidence,
    steps,
    trail,
    warnings: [...warnings],
    memories: semantic.memories ?? [],
  };
}

export function brief(result: ResearchResult) {
  return [
    result.summary,
    ...result.trail.map((t) => t.path + ' L' + t.line + ' · ' + t.text),
    ...result.warnings,
  ]
    .join('\n')
    .slice(0, 8000);
}
