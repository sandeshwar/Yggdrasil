#!/usr/bin/env node
import fs from 'node:fs';
import { cacheFile } from './cache.mjs';
import path from 'node:path';
import { parseArgs } from 'node:util';

const installed = /(?:^|[\\/])ygg(?:\.mjs)?$/.test(process.argv[1] ?? '');
const usage = `Usage: ${
  installed
    ? `ygg <command> [arguments] [--root DIR]

  init [claude|cursor|vscode] [--source]  Connect a coding agent to this project
  mcp [--git] [--source]               Serve this project to a coding agent`
    : 'node scripts/yggdrasil.mjs <workspace> <command> [arguments] [--no-cache]'
}

  catalog <repository-id>             Portable package and symbol directory for team search
  summary                              Index size, reuse, warnings and languages
  list [directory] [offset]            Children, folders first
  detail <file>                        Symbols, imports and direct dependents
  source <file> [line]                 Source lines starting at line 1 by default
  search <files|symbols|text> <query>  Literal search (text needs 3 characters)
  search semantic <question>           Rank files for a question by meaning and wording
  investigate <query>                  Ranked feature matches, linked tests and repeated blocks
  context <task> [file]                Compact evidence with citations and optional excerpts
  affected [base]                      Everything the current change touches, and the tests to run
  sentinel [path...]                   Anti-reinvention, forgotten co-change twins and contract drift
  tests <file>                         Rank candidate tests (--limit 1–10, default 10)
  inspect <file>                       Local diagnostics and duplicate block candidates
  css-parity [directory]               Full CSS parity report (in memory, read only)
  knowledge <file> [line]              Bounded symbol, import and static call graph
  timeline [head] [limit]              First-parent commit timeline (1–100)
  review [base] [head] [file]          Local Git comparison from the merge base
  review-architecture [base] [head] [directory]  Historical import and impact changes
  report <file>                        Extension findings for one file
  impact <file>                        Transitive dependents and cycle evidence
  trace <from> <to>                    Shortest import route from one file to another
  architecture [directory]             Directory map with weighted import links
  graph [file]                         Overview or neighborhood of a file

Use workspace-relative paths with / separators.
--limit N     Maximum search results, graph nodes, directory entries or lines (1–500, default 80)
--depth N     Graph radius (1–4, default 2)
--callers     Follow incoming links in a knowledge graph
--semantic    Include TypeScript compiler relationships in a JS/TS knowledge graph
--exclude-types   Skip explicit type-only links for impact and trace
--no-cache    Index in memory for this command only
--symbol NAME Follow one declaration for impact or tests, for example total or Cart.add
--format F    Output of affected or sentinel: json, markdown (or tests for affected)
--source      Allow literal focus and context excerpts for tests or context
--focus TERM  Exact 3-80 character focus for tests or context with --source
--max-bytes N Context size in bytes (2048–32768)
--help        Show this help`;

function number(input, name, min, max) {
  if (!/^\d+$/.test(input) || Number(input) < min || Number(input) > max) {
    throw new Error(`${name} must be an integer from ${min} to ${max}.`);
  }
  return Number(input);
}

// Reject invalid options before opening a cache or scanning any source.
async function prepareEvidence(command, [first, second], values, limit) {
  if (command === 'css-parity') {
    if (values.limit !== undefined || values.depth !== undefined)
      throw new Error('--limit and --depth are unsupported for css-parity.');
    const { cssDirectory } = await import('../dist-electron/main/main/agents/tools.js');
    const dir = cssDirectory.safeParse(first ?? '');
    if (!dir.success) throw new Error('Use a workspace-relative CSS directory or leave it empty.');
    const { auditCss } = await import('../dist-electron/main/main/analysis/cssParity.js');
    return (_root, index) => auditCss(index, dir.data);
  }
  if (command !== 'context' && command !== 'tests') return;
  if (values.depth !== undefined) throw new Error('--depth is unsupported for tests and context.');
  if (command === 'context' && values.limit !== undefined) throw new Error('Use --max-bytes for context.');
  const { parseTool } = await import('../dist-electron/main/main/agents/tools.js');
  const { agentRead } = await import('../dist-electron/main/main/agents/read.js');
  const { cliEvidence } = await import('../dist-electron/main/main/agents/budget.js');
  const access = { source: !!values.source, git: false };
  const args =
    command === 'tests'
      ? { path: first, symbol: values.symbol, focus: values.focus, limit }
      : {
          task: first,
          path: second,
          includeSource: access.source,
          focus: values.focus,
          maxBytes:
            values['max-bytes'] === undefined
              ? undefined
              : number(values['max-bytes'], 'max-bytes', 2048, 32768),
        };
  const parsed = parseTool('ygg_' + command, args, access);
  return (root, index) => cliEvidence(agentRead(root, index, access, parsed.command), args.maxBytes);
}

async function main() {
  const { values, positionals } = parseArgs({
    options: {
      'no-cache': { type: 'boolean' },
      source: { type: 'boolean' },
      focus: { type: 'string' },
      'max-bytes': { type: 'string' },
      callers: { type: 'boolean' },
      semantic: { type: 'boolean' },
      symbol: { type: 'string' },
      format: { type: 'string' },
      'exclude-types': { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
      limit: { type: 'string' },
      depth: { type: 'string' },
    },
    allowPositionals: true,
  });
  if (values.help) {
    console.log(usage);
    return;
  }
  const [workspace, command, ...args] = positionals;
  const arity = new Map([
    ['timeline', [0, 2]],
    ['investigate', [1, 1]],
    ['inspect', [1, 1]],
    ['css-parity', [0, 1]],
    ['context', [1, 2]],
    ['tests', [1, 1]],
    ['affected', [0, 1]],
    ['sentinel', [0, 24]],
    ['knowledge', [1, 2]],
    ['review', [0, 3]],
    ['review-architecture', [0, 3]],
    ['catalog', [1, 1]],
    ['summary', [0, 0]],
    ['list', [0, 2]],
    ['detail', [1, 1]],
    ['source', [1, 2]],
    ['search', [2, 2]],
    ['impact', [1, 1]],
    ['report', [1, 1]],
    ['trace', [2, 2]],
    ['graph', [0, 1]],
    ['architecture', [0, 1]],
  ]);
  if (values.callers && command !== 'knowledge') throw new Error('--callers requires knowledge.');
  if (values.semantic && command !== 'knowledge') throw new Error('--semantic requires knowledge.');
  const excludeTypes = values['exclude-types'];
  if (excludeTypes && !['impact', 'trace'].includes(command))
    throw new Error('--exclude-types is supported for impact and trace only.');
  if ((values.source || values.focus !== undefined) && !['context', 'tests'].includes(command))
    throw new Error('Source and focus options require context or tests.');
  if (values['max-bytes'] !== undefined && command !== 'context')
    throw new Error('--max-bytes requires context.');
  if (values.symbol !== undefined && !['impact', 'tests'].includes(command))
    throw new Error('--symbol requires impact or tests.');
  if (values.format !== undefined && !['affected', 'sentinel'].includes(command))
    throw new Error('--format requires affected or sentinel.');
  if (values.format !== undefined && !['json', 'markdown', 'tests'].includes(values.format))
    throw new Error('Choose json, markdown or tests as the format.');
  if (values.format === 'tests' && command !== 'affected')
    throw new Error('The tests format is supported for affected only.');
  const range = arity.get(command);
  if (!workspace || !range || args.length < range[0] || args.length > range[1]) throw new Error(usage);
  const limit =
    command === 'tests'
      ? number(values.limit ?? '10', 'limit', 1, 10)
      : number(values.limit ?? '80', 'limit', 1, 500);
  if (values.focus !== undefined && !values.source) throw new Error('--focus requires --source.');
  const depth = number(values.depth ?? '2', 'depth', 1, 4);
  const [first, second] = args;
  if (command === 'search') {
    if (!['files', 'symbols', 'text', 'semantic'].includes(first))
      throw new Error('Choose files, symbols, text or semantic.');
    if (!second || second.length > 256 || /[\r\n]/.test(second))
      throw new Error('Search one line of 1–256 characters.');
    if (first === 'text' && [...second].length < 3)
      throw new Error('Text search needs at least 3 characters.');
  }

  const root = fs.realpathSync.native(workspace);
  if (!fs.statSync(root).isDirectory()) throw new Error('Select a workspace directory.');
  const moduleURL = new URL('../dist-electron/main/main/core/index.js', import.meta.url);
  if (!fs.existsSync(moduleURL)) throw new Error('Run npm run build:main before using the CLI.');
  if (command === 'review-architecture') {
    const { reviewArchitecture } = await import('../dist-electron/main/main/analysis/reviewProof.js');
    console.log(JSON.stringify(reviewArchitecture(root, first, second, args[2])));
    return;
  }
  const evidence = await prepareEvidence(command, args, values, limit);
  const { WorkspaceIndex } = await import(moduleURL.href);
  const { report } = await import('../dist-electron/main/shared/reports/index.js');
  const { impact, fileImpact, trace } = await import('../dist-electron/main/shared/traversal.js');
  const { investigate } = await import('../dist-electron/main/shared/investigate.js');
  const { inspect } = await import('../dist-electron/main/shared/inspection.js');
  const { knowledge } = await import('../dist-electron/main/shared/knowledge.js');
  const { timeline } = await import('../dist-electron/main/main/analysis/timeline.js');
  const { review } = await import('../dist-electron/main/main/analysis/review.js');
  const { usesOf } = await import('../dist-electron/main/shared/symbolImpact.js');
  const { affectedMarkdown } = await import('../dist-electron/main/shared/affected.js');
  const { affected } = await import('../dist-electron/main/main/analysis/affected.js');
  const { sentinelMarkdown } = await import('../dist-electron/main/shared/sentinel.js');
  const { sentinel } = await import('../dist-electron/main/main/analysis/sentinel.js');
  const { validate } = await import('../dist-electron/main/main/validation.js');
  const index = new WorkspaceIndex(
    root,
    values['no-cache'] || command === 'css-parity' ? ':memory:' : cacheFile(root),
  );
  try {
    const summary = index.refresh();
    if (command !== 'summary') {
      for (const warning of summary.warnings ?? []) console.error(warning);
    }
    if (evidence) {
      if (index.summary().updated !== summary.updated) throw new Error('Refresh and retry.');
      const result = evidence(root, index);
      if (index.summary().updated !== summary.updated) throw new Error('Refresh and retry.');
      console.log(JSON.stringify(result));
      return;
    }
    if (['impact', 'trace'].includes(command)) {
      // Require membership even for identity paths and files without edges.
      for (const file of args) index.language(file);
    }
    const result = {
      catalog: () => index.catalog(first),
      summary: () => summary,
      investigate: () => investigate(index, first),
      inspect: () => inspect(index, first),
      knowledge: () => {
        const q = {
          type: 'knowledge',
          path: first,
          line: second ? number(second, 'line', 1, 2000000) : undefined,
          depth,
          direction: values.callers ? 'in' : 'out',
          semantic: values.semantic,
        };
        validate(q);
        if (q.line !== undefined) {
          index.language(first);
          if (q.line > index.lineCount(first)) throw new Error('Requested line is outside the indexed file.');
        }
        return knowledge(index, q);
      },
      timeline: () => {
        const q = {
          type: 'timeline',
          head: first,
          limit: second ? number(second, 'limit', 1, 100) : undefined,
        };
        validate(q);
        return timeline(root, q);
      },
      review: () => {
        const q = { type: 'review', base: first, head: second, path: args[2] };
        validate(q);
        return review(root, index, q);
      },
      list: () => index.list(first ?? '', number(second ?? '0', 'offset', 0, 100000000), limit),
      detail: () => index.detail(first),
      source: () => index.source(first, number(second ?? '1', 'line', 1, 2000000), limit),
      search: () =>
        first === 'semantic'
          ? index.find(second, limit, '', true, 20000)
          : index.search(first, second, limit),
      architecture: () => index.architecture(first ?? '', limit),
      graph: () => index.graph(first ?? null, depth, limit),
      report: () => report(index.detail(first), impact(index, first)),
      impact: () =>
        values.symbol === undefined
          ? fileImpact(index, first, excludeTypes)
          : usesOf(index, first, values.symbol, excludeTypes),
      affected: () => {
        const q = { type: 'affected', base: first };
        validate(q);
        return affected(root, index, q);
      },
      sentinel: () => {
        const q = { type: 'sentinel', ...(args.length ? { paths: args } : {}) };
        validate(q);
        return sentinel(root, index, q, { git: true, memory: false });
      },
      trace: () => trace(index, first, second, undefined, excludeTypes),
    }[command]();
    if (values.format === 'markdown')
      process.stdout.write(command === 'sentinel' ? sentinelMarkdown(result) : affectedMarkdown(result));
    else if (values.format === 'tests') for (const test of result.tests) console.log(test.path);
    else console.log(JSON.stringify(result));
  } finally {
    index.close();
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
