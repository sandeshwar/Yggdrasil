import { includedReviewPath } from '../review.js';
import { configName, cssGroup, CssOmissions } from './inputs.js';
import { absenceRules, validCssFolder } from './rules.js';
import type { CssParityReport, CssSelection } from './types.js';

const encoder = new TextEncoder();
export const cssLimits = {
  paths: 120000,
  packageFolders: 120000,
  files: 2000,
  bytes: 4 * 1024 * 1024,
  file: 512 * 1024,
  config: 64 * 1024,
  tokenFiles: 16,
  tokenBytes: 1024 * 1024,
  output: 4 * 1024 * 1024,
};

interface AuditExports extends WebAssembly.Exports {
  memory: WebAssembly.Memory;
  alloc(size: number): number;
  audit(pointer: number, size: number): number;
  result_len(): number;
}

type Input = CssSelection & {
  files: { path: string; text: string; package: string }[];
  config?: string;
  tokens: Record<string, string>;
};

// Reuse compiled code only. Dropping this instance releases both the request
// and result buffers, and prevents any state crossing workspace boundaries.
function analyze(module: WebAssembly.Module, input: Input): CssParityReport {
  const engine = new WebAssembly.Instance(module).exports as AuditExports;
  const payload = encoder.encode(JSON.stringify(input));
  let output: string;
  try {
    const ptr = engine.alloc(payload.length);
    if (!ptr) throw new RangeError();
    new Uint8Array(engine.memory.buffer, ptr, payload.length).set(payload);
    const result = engine.audit(ptr, payload.length);
    const length = engine.result_len();
    if (!result || !length || length > cssLimits.output) throw new RangeError();
    output = new TextDecoder('utf-8', { fatal: true }).decode(
      new Uint8Array(engine.memory.buffer, result, length),
    );
  } catch {
    throw new Error('CSS analysis could not finish. Try a smaller folder.');
  }
  const report = JSON.parse(output);
  if (typeof report.error === 'string') throw new Error(report.error.slice(0, 300));
  if (report.tool !== 'css-parity' || report.schemaVersion !== '1.2')
    throw new Error('Incompatible CSS analyzer. Rebuild the application.');
  return report;
}

function folder(path: string) {
  return path.slice(0, Math.max(0, path.lastIndexOf('/')));
}

type Source = { path: string; bytes: number };
interface CssIndex {
  sources(dir: string): Iterable<Source>;
  sourceBytes(path: string): number | undefined;
  readSource(path: string): string;
  summary(): { warnings?: string[] };
  cssOmissions(): string[] | null;
}

// A manifest can be above the selected directory or beyond the path cap.
// Look up only ancestors of admitted sources and never read manifest bodies.
function packageResolver(index: CssIndex, check: () => void) {
  const known = new Map<string, string>();
  let remaining = cssLimits.packageFolders;
  return (path: string) => {
    let dir = folder(path);
    const visited: string[] = [];
    while (dir && !known.has(dir)) {
      if (remaining-- <= 0) return;
      check();
      visited.push(dir);
      if (index.sourceBytes(dir + '/package.json') !== undefined) break;
      dir = folder(dir);
    }
    const nearest = known.get(dir) ?? dir;
    for (const child of visited) known.set(child, nearest);
    return nearest;
  };
}

// Exact lookups keep the root configuration and its indexed token documents
// independent of the selected folder and its path budget.
function configuration(index: CssIndex, read: (path: string) => string) {
  const tokens: Record<string, string> = Object.create(null);
  const size = index.sourceBytes(configName);
  if (size === undefined) return { tokens };
  if (size > cssLimits.config) throw new Error('CSS parity configuration exceeds 64 KiB.');
  const config = read(configName);
  let parsed;
  try {
    parsed = JSON.parse(config);
  } catch {
    throw new Error('Invalid JSON in css-parity.config.json.');
  }
  const tokenFiles: unknown = parsed?.tokenFiles ?? [];
  if (!Array.isArray(tokenFiles) || tokenFiles.length > cssLimits.tokenFiles)
    throw new Error('Choose up to 16 indexed JSON token files in css-parity.config.json.');
  let total = 0;
  for (const path of tokenFiles) {
    const bytes =
      typeof path === 'string' &&
      /\.json$/i.test(path) &&
      includedReviewPath(path) &&
      encoder.encode(path).length <= 1024
        ? index.sourceBytes(path)
        : undefined;
    if (bytes === undefined)
      throw new Error('Each CSS token file must be an indexed workspace-relative JSON path.');
    if (path in tokens) continue;
    total += bytes;
    if (total > cssLimits.tokenBytes) throw new Error('CSS token files exceed 1 MiB.');
    tokens[path] = read(path);
  }
  return { config, tokens };
}

export type CssAuditOptions = CssSelection & {
  check?: () => void;
  readSource?: (path: string) => string;
};

// Ask the engine to apply its own directory and ignore-pattern semantics.
// Empty bodies are used only to count eligible names, never as evidence.
function omittedSources(engine: WebAssembly.Module, input: Input, paths: string[] | null) {
  if (!paths || paths.some((path) => encoder.encode(path).length > 1024)) return undefined;
  if (!paths.length) return 0;
  const files = paths.map((path) => ({ path, text: '', package: '' }));
  return analyze(engine, { ...input, files }).summary.filesScanned;
}

function partialConfig(config?: string) {
  const parsed = config ? JSON.parse(config) : {};
  parsed.rules ??= {};
  for (const id of absenceRules) parsed.rules[id] = 'off';
  return JSON.stringify(parsed);
}

export function cssParity(
  index: CssIndex,
  dir: string,
  engine: WebAssembly.Module,
  { ruleId, severity, check = () => {}, readSource = (path) => index.readSource(path) }: CssAuditOptions = {},
): CssParityReport {
  if (!validCssFolder(dir)) throw new Error('Invalid CSS folder.');
  const read = (path: string) => {
    check();
    return readSource(path);
  };
  const input: Input = { files: [], ruleId, severity, ...configuration(index, read) };
  const packageOf = packageResolver(index, check);
  const candidates: Source[][] = [[], [], []];
  const warnings: string[] = [];
  if (index.summary().warnings?.length)
    warnings.push('Some files could not be indexed. Check workspace warnings.');
  const omitted = new CssOmissions();
  const omissions = index.cssOmissions();
  if (!omissions) warnings.push('CSS index coverage is unknown. Refresh or select a smaller workspace.');
  else
    for (const path of omissions) {
      const inScope = !dir || path.startsWith(dir + '/');
      if (
        path === configName ||
        (path.endsWith('/package.json') && (inScope || dir.startsWith(folder(path) + '/')))
      ) {
        warnings.push('CSS configuration or package information could not be indexed.');
        break;
      }
      if (inScope) omitted.add(path);
    }

  let paths = 0;
  for (const { path, bytes } of index.sources(dir)) {
    if (++paths > cssLimits.paths) {
      warnings.push('Reached the path limit in the selected scope.');
      break;
    }
    if (paths % 256 === 0) check();
    if (!includedReviewPath(path)) continue;
    const group = cssGroup(path);
    if (group !== undefined) candidates[group].push({ path, bytes });
  }
  let used = 0;

  // Both hosts know the byte count of each immutable or stamp-checked
  // source. Reject before opening it, leaving room for smaller files.
  for (const group of candidates) {
    group.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
    for (const { path, bytes } of group) {
      if (
        input.files.length >= cssLimits.files ||
        bytes > cssLimits.file ||
        used + bytes > cssLimits.bytes ||
        encoder.encode(path).length > 1024
      ) {
        omitted.add(path);
        continue;
      }
      const owner = packageOf(path);
      if (owner === undefined) {
        omitted.add(path);
        continue;
      }
      const text = read(path);
      used += bytes;
      input.files.push({
        path,
        package: owner,
        // Normalize bare CR for the Rust line index, preserving byte offsets.
        text: text.replace(/\r(?!\n)/g, '\n'),
      });
    }
  }
  check();
  const skipped = omittedSources(engine, input, omitted.paths);
  if (skipped !== 0) {
    const label = skipped === 1 ? '1 file' : (skipped ?? 'Some') + ' files';
    warnings.push(label + ' omitted by indexing or CSS scan limits. Try a smaller folder.');
  }
  check();
  // Turn off absence rules before counting, selection and the location cap.
  // If the engine itself reports omissions, or a user config needs validation
  // first, repeat only the in-memory analysis when those rules had hits.
  if (warnings.length && input.config === undefined) input.config = partialConfig();
  let result = analyze(engine, input);
  check();
  if (warnings.length || result.warnings.length) {
    warnings.push(...result.warnings);
    if (absenceRules.some((id) => result.summary.byRule[id])) {
      result = analyze(engine, { ...input, config: partialConfig(input.config) });
      check();
    }
    result.summary.parityScore = null;
    result.summary.autoFixable = 0;
    for (const item of result.findings) {
      if (item.confidence === 'exact') item.confidence = 'medium';
      if (item.patch || item.ruleId.startsWith('hardcoded-'))
        item.agentGuidance =
          'Check omitted files for token definitions and overrides before changing this value.';
      item.autoFixable = false;
      item.patch = null;
    }
  }
  result.partial = warnings.length > 0;
  result.warnings = warnings.slice(0, 20);
  return result;
}
