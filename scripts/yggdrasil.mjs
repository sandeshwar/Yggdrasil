#!/usr/bin/env node
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';

const usage = `Usage: node scripts/yggdrasil.mjs <workspace> <command> [arguments] [--no-cache]

  catalog <repository-id>             Portable package and symbol directory for team search
  summary                              Index size, reuse, warnings and languages
  list [directory] [offset]            Children, folders first
  detail <file>                        Symbols, imports and direct dependents
  source <file> [line]                 Source lines starting at line 1 by default
  search <files|symbols|text> <query>  Literal search (text needs 3 characters)
  investigate <query>                  Ranked feature matches, linked tests and repeated blocks
  inspect <file>                       Local diagnostics and duplicate block candidates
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
--exclude-types   Skip explicit type-only links for impact and trace
--no-cache    Index in memory for this command only
--help        Show this help`;

function number(input, name, min, max) {
  if (!/^\d+$/.test(input) || Number(input) < min || Number(input) > max) {
    throw new Error(`${name} must be an integer from ${min} to ${max}.`);
  }
  return Number(input);
}

function inside(root, dest) {
  const rel = path.relative(root, dest);
  return !path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + path.sep);
}

function cacheFile(root) {
  const cacheRoot =
    process.env.YGGDRASIL_CACHE_DIR || process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache');
  if (!path.isAbsolute(cacheRoot)) throw new Error('Choose an absolute cache directory or use --no-cache.');
  const dir = path.join(cacheRoot, 'yggdrasil-cli');
  // Resolve existing ancestors first to reject an in-repo symlink destination
  // before creating even the cache directory.
  let existing = dir;
  while (!fs.existsSync(existing)) {
    const parent = path.dirname(existing);
    if (parent === existing) throw new Error('Cache volume unavailable.');
    existing = parent;
  }
  const destination = path.resolve(fs.realpathSync.native(existing), path.relative(existing, dir));
  if (inside(root, dir) || inside(root, destination)) {
    throw new Error('Cache must be outside the workspace. Set YGGDRASIL_CACHE_DIR or use --no-cache.');
  }
  fs.mkdirSync(destination, { recursive: true, mode: 0o700 });
  const stat = fs.lstatSync(destination);
  if (
    fs.realpathSync.native(destination) !== destination ||
    !stat.isDirectory() ||
    (process.getuid && (stat.uid !== process.getuid() || stat.mode & 0o077))
  ) {
    throw new Error('Use a private cache directory or --no-cache.');
  }
  const file = path.join(destination, createHash('sha256').update(root).digest('hex') + '.sqlite');
  if (fs.lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error('Invalid cache file.');
  return file;
}

async function main() {
  const { values, positionals } = parseArgs({
    options: {
      'no-cache': { type: 'boolean' },
      callers: { type: 'boolean' },
      'exclude-types': { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
      limit: { type: 'string', default: '80' },
      depth: { type: 'string', default: '2' },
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
  const excludeTypes = values['exclude-types'];
  if (excludeTypes && !['impact', 'trace'].includes(command))
    throw new Error('--exclude-types is supported for impact and trace only.');
  const range = arity.get(command);
  if (!workspace || !range || args.length < range[0] || args.length > range[1]) throw new Error(usage);
  const limit = number(values.limit, 'limit', 1, 500);
  const depth = number(values.depth, 'depth', 1, 4);
  const [first, second] = args;
  if (command === 'search') {
    if (!['files', 'symbols', 'text'].includes(first)) throw new Error('Choose files, symbols or text.');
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
  const { WorkspaceIndex } = await import(moduleURL.href);
  const { report } = await import('../dist-electron/main/shared/reports/index.js');
  const { impact, trace } = await import('../dist-electron/main/shared/traversal.js');
  const { investigate } = await import('../dist-electron/main/shared/investigate.js');
  const { inspect } = await import('../dist-electron/main/shared/inspection.js');
  const { knowledge } = await import('../dist-electron/main/shared/knowledge.js');
  const { timeline } = await import('../dist-electron/main/main/analysis/timeline.js');
  const { review } = await import('../dist-electron/main/main/analysis/review.js');
  const { validate } = await import('../dist-electron/main/main/validation.js');
  const index = new WorkspaceIndex(root, values['no-cache'] ? ':memory:' : cacheFile(root));
  try {
    const summary = index.refresh();
    if (command !== 'summary') {
      for (const warning of summary.warnings ?? []) console.error(warning);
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
        };
        validate(q);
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
      search: () => index.search(first, second, limit),
      architecture: () => index.architecture(first ?? '', limit),
      graph: () => index.graph(first ?? null, depth, limit),
      report: () => report(index.detail(first), impact(index, first)),
      impact: () => impact(index, first, undefined, excludeTypes),
      trace: () => trace(index, first, second, undefined, excludeTypes),
    }[command]();
    console.log(JSON.stringify(result));
  } finally {
    index.close();
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
