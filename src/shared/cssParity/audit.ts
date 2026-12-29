import { includedReviewPath } from '../review.js';
import type { SystemDocument } from '../systems.js';
import { validCssFolder } from './rules.js';
import type { CssParityReport, CssSelection } from './types.js';

const encoder = new TextEncoder();
const style = /\.(css|scss|sass|less)$/i;
const component = /\.(jsx|tsx|vue|svelte|astro|html?)$/i;
const script = /\.[cm]?[jt]s$/i;
const exclude = /\.(min\.(css|js)|d\.ts)$/i;
const configName = 'css-parity.config.json';
export const cssLimits = {
  paths: 120000,
  files: 2000,
  bytes: 4 * 1024 * 1024,
  file: 512 * 1024,
  config: 64 * 1024,
  tokenFiles: 16,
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

function packageOf(path: string, packages: Set<string>) {
  let dir = folder(path);
  while (dir && !packages.has(dir)) dir = folder(dir);
  return dir;
}

// The configuration selects indexed JSON documents only. The engine never
// receives a file handle, the root path, or permission to resolve paths.
function configuration(json: Map<string, SystemDocument>, read: (file: SystemDocument) => string) {
  const tokens: Record<string, string> = Object.create(null);
  const file = json.get(configName);
  if (!file) return { tokens };
  const config = read(file);
  if (encoder.encode(config).length > cssLimits.config)
    throw new Error('CSS parity configuration exceeds 64 KiB.');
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
    const doc = typeof path === 'string' && json.get(path);
    if (!doc) throw new Error('Each CSS token file must be an indexed workspace-relative JSON path.');
    if (path in tokens) continue;
    const body = read(doc);
    total += encoder.encode(body).length;
    if (total > 1024 * 1024) throw new Error('CSS token files exceed 1 MiB.');
    tokens[path] = body;
  }
  return { config, tokens };
}

export type CssAuditOptions = CssSelection & {
  check?: () => void;
  readSource?: (path: string) => string;
};

export function cssParity(
  documents: Iterable<SystemDocument>,
  dir: string,
  engine: WebAssembly.Module,
  indexWarnings: boolean,
  { ruleId, severity, check = () => {}, readSource }: CssAuditOptions = {},
): CssParityReport {
  if (!validCssFolder(dir)) throw new Error('Invalid CSS folder.');
  const packages = new Set<string>();
  const json = new Map<string, SystemDocument>();
  const candidates: SystemDocument[][] = [[], [], []];
  const warnings: string[] = [];
  if (indexWarnings) warnings.push('Some files could not be indexed. Check workspace warnings.');
  let paths = 0;
  for (const doc of documents) {
    if (++paths > cssLimits.paths) {
      warnings.push('Reached the workspace path limit.');
      break;
    }
    if (paths % 256 === 0) check();
    const { path } = doc;
    if (!includedReviewPath(path)) continue;
    if (/\.json$/i.test(path)) {
      if (path.endsWith('/package.json')) packages.add(folder(path));
      json.set(path, doc);
    }
    if ((dir && !path.startsWith(dir + '/')) || exclude.test(path)) continue;
    if (style.test(path)) candidates[0].push(doc);
    else if (component.test(path)) candidates[1].push(doc);
    else if (script.test(path)) candidates[2].push(doc);
  }
  const read = (file: SystemDocument) => {
    check();
    return readSource ? readSource(file.path) : file.read();
  };
  const input: Input = { files: [], ruleId, severity, ...configuration(json, read) };
  let used = 0;
  let skipped = 0;
  // Keep stylesheets ahead of ordinary scripts when we have to cut a scan.
  // Sort peers so browser selection order cannot affect the evidence.
  for (const group of candidates) {
    group.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
    for (const doc of group) {
      if (
        input.files.length >= cssLimits.files ||
        used >= cssLimits.bytes ||
        encoder.encode(doc.path).length > 1024
      ) {
        skipped++;
        continue;
      }
      const text = read(doc);
      const bytes = encoder.encode(text).length;
      used += bytes;
      if (bytes > cssLimits.file || used > cssLimits.bytes) {
        skipped++;
        continue;
      }
      input.files.push({
        path: doc.path,
        package: packageOf(doc.path, packages),
        // Normalize bare CR for the Rust line index, preserving byte offsets.
        text: text.replace(/\r(?!\n)/g, '\n'),
      });
    }
  }
  if (skipped) warnings.push(`${skipped} files omitted by CSS scan limits. Try a smaller folder.`);
  check();
  const result = analyze(engine, input);
  check();
  result.partial = !!(warnings.length || result.warnings.length);
  result.warnings = [...warnings, ...result.warnings].slice(0, 20);
  // An omitted file can override a token that otherwise appears constant.
  // Keep the suggestion, but never advertise a verified edit on partial evidence.
  if (result.partial) {
    result.summary.autoFixable = 0;
    for (const item of result.findings) {
      if (item.confidence === 'exact' && item.patch) item.confidence = 'medium';
      item.autoFixable = false;
      item.patch = null;
    }
  }
  return result;
}
