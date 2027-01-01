import { validIndexedPath } from './indexValidation.js';
import { looksLikeTest } from './reports/index.js';
import { validRef } from './review.js';
import { words } from './words.js';

export type SentinelQuery = {
  type: 'sentinel';
  /** Specific workspace-relative files to inspect. Omit on desktop to inspect uncommitted edits. */
  paths?: string[];
  /** Optional Git base ref for contract/change discovery (defaults to HEAD). */
  base?: string;
};

export type ReinventionHit = {
  path: string;
  symbol: string;
  kind: string;
  line: number;
  existingPath: string;
  existingSymbol: string;
  existingKind: string;
  existingLine: number;
  /** Similarity percentage (0-100). */
  similarity: number;
  basis: 'semantic' | 'hybrid' | 'lexical';
  sharedTerms: string[];
  reason: string;
};

export type ForgottenTwin = {
  path: string;
  twinPath: string;
  /** Conditional probability P(twin | path) as 0-100 integer. */
  confidence: number;
  coChanges: number;
  totalChanges: number;
};

export type TriggeredDecision = {
  id: string;
  title: string;
  excerpt: string;
  citedPath: string;
  citedLine: number;
  matchedPath: string;
  relation: 'direct' | 'dependent';
};

export type ContractDrift = {
  path: string;
  kind: string;
  name: string;
  line: number;
  change: 'added' | 'removed' | 'changed';
  detail?: string;
};

export type SentinelResult = {
  targets: string[];
  reinventions: ReinventionHit[];
  twins: ForgottenTwin[];
  decisions: TriggeredDecision[];
  contracts: ContractDrift[];
  partial: boolean;
  reasons: string[];
};

export type SentinelSymbol = { name: string; kind: string; line: number };

export interface ReinventionSource {
  paths(): Iterable<string>;
  definitions(path: string): SentinelSymbol[];
  readSource(path: string): string;
  /** Optional local Model2Vec embedder returning an L2-normalized or raw vector. */
  embed?(text: string): Float32Array;
}

export const SENTINEL_MAX_PATHS = 24;
const MAX_REINVENTIONS = 16;
const MAX_BODY_LINES = 18;
const MAX_BODY_CHARS = 720;
const MAX_CANDIDATE_FILES = 1600;
const MAX_CANDIDATE_SYMBOLS = 4000;

export function isSentinelQuery(q: unknown): q is SentinelQuery {
  if (!q || typeof q !== 'object' || Array.isArray(q)) return false;
  const obj = q as Record<string, unknown>;
  if (obj.type !== 'sentinel') return false;
  if (!Object.keys(obj).every((k) => k === 'type' || k === 'paths' || k === 'base')) return false;
  if (obj.base !== undefined && !validRef(obj.base)) return false;
  if (obj.paths !== undefined) {
    if (!Array.isArray(obj.paths) || obj.paths.length < 1 || obj.paths.length > SENTINEL_MAX_PATHS)
      return false;
    if (!obj.paths.every((p) => typeof p === 'string' && validIndexedPath(p))) return false;
  }
  return true;
}

const GENERIC_NAMES = new Set([
  'id',
  'get',
  'set',
  'run',
  'init',
  'main',
  'render',
  'default',
  'index',
  'app',
  'test',
  'setup',
  'start',
  'stop',
  'open',
  'close',
  'read',
  'write',
  'load',
  'save',
  'next',
  'prev',
  'step',
  'draw',
  'update',
  'reset',
  'clear',
  'check',
  'parse',
  'format',
  'create',
  'build',
  'make',
  'apply',
  'handle',
]);

const CODE_STOP = new Set([
  'the',
  'and',
  'for',
  'with',
  'from',
  'into',
  'that',
  'this',
  'else',
  'then',
  'when',
  'while',
  'return',
  'const',
  'let',
  'var',
  'function',
  'class',
  'interface',
  'type',
  'export',
  'import',
  'default',
  'async',
  'await',
  'true',
  'false',
  'null',
  'undefined',
  'void',
  'string',
  'number',
  'boolean',
  'object',
  'unknown',
  'any',
  'never',
  'readonly',
  'private',
  'public',
  'protected',
  'static',
  'extends',
  'implements',
  'new',
  'throw',
  'catch',
  'try',
  'finally',
  'switch',
  'case',
  'break',
  'continue',
  'typeof',
  'instanceof',
  'def',
  'self',
  'cls',
  'none',
  'pass',
  'elif',
  'lambda',
  'func',
  'struct',
  'impl',
  'pub',
  'mut',
  'ref',
  'val',
  'fun',
  'final',
  'override',
  'super',
  'get',
  'set',
  'data',
  'item',
  'items',
  'value',
  'values',
  'result',
  'results',
  'list',
  'array',
  'map',
  'record',
  'opts',
  'options',
  'props',
  'state',
  'args',
  'err',
  'error',
  'res',
  'req',
  'ctx',
  'node',
  'out',
  'tmp',
  'len',
  'idx',
  'key',
  'name',
  'kind',
  'line',
]);

const ELIGIBLE_KINDS = new Set([
  'function',
  'method',
  'class',
  'component',
  'const',
  'variable',
  'arrow',
  'struct',
  'trait',
  'macro',
  'interface',
  'type',
  'enum',
  'def',
  'fn',
]);

type KindGroup = 'callable' | 'class' | 'type' | 'value';

function kindGroup(kind: string): KindGroup {
  const k = kind.toLowerCase();
  if (
    k === 'function' ||
    k === 'method' ||
    k === 'arrow' ||
    k === 'def' ||
    k === 'fn' ||
    k === 'component' ||
    k === 'macro'
  )
    return 'callable';
  if (k === 'class') return 'class';
  if (k === 'interface' || k === 'type' || k === 'enum' || k === 'struct' || k === 'trait') return 'type';
  return 'value';
}

function kindsCompatible(a: KindGroup, b: KindGroup): boolean {
  if (a === b) return true;
  // Arrow functions or helpers bound to const/variable can match functions/methods.
  return (a === 'callable' && b === 'value') || (a === 'value' && b === 'callable');
}

function looksLikeSignatureOnly(body: string, group: KindGroup): boolean {
  if (group === 'type') return false;
  const trimmed = body.trim();
  if (!trimmed) return true;
  // Interface or ambient method signatures end in `;` with no implementation body (`{`, `=>`, `=`, or indented Python block `:`).
  const firstLine = trimmed.split('\n', 1)[0].trim();
  if (
    firstLine.endsWith(';') &&
    !firstLine.includes('{') &&
    !firstLine.includes('=>') &&
    !firstLine.includes('=')
  ) {
    return true;
  }
  return !/[{}=:]/.test(trimmed);
}

function isCodeFile(path: string) {
  return /\.(?:[cm]?[jt]sx?|vue|svelte|py|go|rs|java|kt|scala|cs|rb|php|c|cc|cpp|h|hpp|swift)$/i.test(path);
}

function tokenizeDomain(text: string): string[] {
  const out: string[] = [];
  for (const raw of words(text)) {
    const token = raw.toLowerCase();
    if (token.length < 3 || CODE_STOP.has(token) || /^\d+$/.test(token)) continue;
    out.push(token);
  }
  return out;
}

function extractBody(lines: string[], startLine: number, nextLine: number): string {
  const from = Math.max(0, startLine - 1);
  const to = Math.min(
    lines.length,
    Math.min(from + MAX_BODY_LINES, nextLine > startLine ? nextLine - 1 : from + MAX_BODY_LINES),
  );
  return lines
    .slice(from, to)
    .join('\n')
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/\/\/[^\n]*/g, ' ')
    .replace(/#[^\n]*/g, ' ')
    .slice(0, MAX_BODY_CHARS);
}

type PreparedSymbol = {
  path: string;
  name: string;
  kind: string;
  group: KindGroup;
  line: number;
  isTest: boolean;
  body: string;
  nameTokens: Set<string>;
  bodyTokens: Map<string, number>;
  allTokens: Map<string, number>;
  embedText: string;
  vector?: Float32Array;
};

function prepareFileSymbols(path: string, defs: SentinelSymbol[], source: string): PreparedSymbol[] {
  const lines = source.split(/\r\n|[\r\n]/);
  const sorted = [...defs].sort((a, b) => a.line - b.line);
  const isTest = looksLikeTest(path);
  const out: PreparedSymbol[] = [];
  for (let i = 0; i < sorted.length; i++) {
    const sym = sorted[i];
    if (sym.name.length < 3 || sym.line < 1 || sym.line > lines.length) continue;
    if (sym.kind && !ELIGIBLE_KINDS.has(sym.kind.toLowerCase())) continue;
    const group = kindGroup(sym.kind || 'symbol');
    const nextLine = sorted[i + 1]?.line ?? lines.length + 1;
    const body = extractBody(lines, sym.line, nextLine);
    if (looksLikeSignatureOnly(body, group)) continue;
    const nonEmptyLines = body.split('\n').filter((l) => l.trim().length > 0).length;
    const nameList = tokenizeDomain(sym.name);
    const bodyList = tokenizeDomain(body);
    if (!nameList.length && bodyList.length < 4) continue;
    // Skip tiny 1-line trivial helpers or thin aliases unless they carry real body substance.
    if (nonEmptyLines < 2 && bodyList.length < 4) continue;

    const nameSet = new Set(nameList);
    const bodyTokens = new Map<string, number>();
    const allTokens = new Map<string, number>();
    for (const t of nameList) allTokens.set(t, (allTokens.get(t) ?? 0) + 2.4);
    for (const t of bodyList) {
      allTokens.set(t, (allTokens.get(t) ?? 0) + 1);
      if (!nameSet.has(t)) bodyTokens.set(t, (bodyTokens.get(t) ?? 0) + 1);
    }
    if (allTokens.size < 3) continue;

    const embedText = [...nameList, ...nameList, ...bodyList.slice(0, 48)].join(' ');
    out.push({
      path,
      name: sym.name,
      kind: sym.kind || 'symbol',
      group,
      line: sym.line,
      isTest,
      body,
      nameTokens: nameSet,
      bodyTokens,
      allTokens,
      embedText,
    });
  }
  return out;
}

function weightedJaccard(
  a: Map<string, number>,
  b: Map<string, number>,
): { score: number; shared: string[] } {
  let inter = 0;
  let union = 0;
  const shared: string[] = [];
  for (const [tok, wa] of a) {
    const wb = b.get(tok);
    if (wb !== undefined) {
      inter += Math.min(wa, wb);
      union += Math.max(wa, wb);
      shared.push(tok);
    } else {
      union += wa;
    }
  }
  for (const [tok, wb] of b) {
    if (!a.has(tok)) union += wb;
  }
  return { score: union > 0 ? inter / union : 0, shared };
}

function cosine(a: Float32Array, b: Float32Array): number {
  const len = Math.min(a.length, b.length);
  if (!len) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < len; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  const denom = Math.sqrt(na * nb);
  return denom > 1e-8 ? dot / denom : 0;
}

function alreadyReuses(body: string, existingName: string): boolean {
  const leaf = existingName.includes('.')
    ? existingName.slice(existingName.lastIndexOf('.') + 1)
    : existingName;
  if (leaf.length < 3) return false;
  const escaped = leaf.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // Calling or referencing the existing symbol inside the body indicates reuse, not reinvention.
  return new RegExp(`(?:^|[^\\w$])${escaped}\\s*\\(`).test(body);
}

/**
 * Semantic + structural Anti-Reinvention detector.
 * Flags symbols in `targetPaths` that closely duplicate existing symbols in other files,
 * using offline Model2Vec embeddings when available and weighted token/body overlap.
 */
export function detectReinventions(
  source: ReinventionSource,
  targetPaths: string[],
  budgetMs = 900,
  check?: () => void,
): { hits: ReinventionHit[]; partial: boolean; semanticUsed: boolean } {
  const start = performance.now();
  const deadline = start + budgetMs;
  const scanDeadline = start + Math.max(150, budgetMs * 0.55);
  const targetSet = new Set(targetPaths);
  const targets: PreparedSymbol[] = [];
  let partial = false;
  const embed = source.embed;
  let semanticUsed = false;

  for (const path of targetPaths) {
    check?.();
    if (!isCodeFile(path)) continue;
    let body: string;
    try {
      body = source.readSource(path);
    } catch {
      partial = true;
      continue;
    }
    const defs = source.definitions(path);
    const prepared = prepareFileSymbols(path, defs, body);
    for (const sym of prepared) {
      if (embed && sym.embedText) {
        sym.vector = embed(sym.embedText);
        semanticUsed = true;
      }
      targets.push(sym);
    }
  }

  if (!targets.length) return { hits: [], partial, semanticUsed };

  // Build inverted index of target tokens for fast pre-filtering on large repos.
  const targetTokens = new Set<string>();
  for (const t of targets) for (const tok of t.allTokens.keys()) targetTokens.add(tok);

  const candidates: PreparedSymbol[] = [];
  let filesScanned = 0;
  for (const path of source.paths()) {
    if (targetSet.has(path) || !isCodeFile(path)) continue;
    if (++filesScanned > MAX_CANDIDATE_FILES || performance.now() > scanDeadline) {
      partial = true;
      break;
    }
    if ((filesScanned & 31) === 0) check?.();
    const defs = source.definitions(path);
    if (!defs.length) continue;
    // Past the small-repo threshold, skip candidate files whose path and symbol names share no tokens with targets.
    if (filesScanned > (embed ? 240 : 120)) {
      const pathAndNames = tokenizeDomain(path + ' ' + defs.map((d) => d.name).join(' '));
      if (!pathAndNames.some((tok) => targetTokens.has(tok))) continue;
    }
    let body: string;
    try {
      body = source.readSource(path);
    } catch {
      partial = true;
      continue;
    }
    const prepared = prepareFileSymbols(path, defs, body);
    for (const sym of prepared) {
      if (candidates.length >= MAX_CANDIDATE_SYMBOLS) {
        partial = true;
        break;
      }
      candidates.push(sym);
    }
    if (candidates.length >= MAX_CANDIDATE_SYMBOLS) break;
  }

  const hits: ReinventionHit[] = [];
  let semanticBudgetLeft = 350;
  for (const target of targets) {
    check?.();
    if (performance.now() > deadline) {
      partial = true;
      break;
    }
    const genericName = GENERIC_NAMES.has(target.name.toLowerCase());
    let best: ReinventionHit | undefined;

    for (const cand of candidates) {
      if (cand.isTest !== target.isTest) continue;
      if (!kindsCompatible(target.group, cand.group)) continue;
      if (genericName && GENERIC_NAMES.has(cand.name.toLowerCase()) && target.name === cand.name) {
        // Common lifecycle/interface method names like `render` or `init` need strong body overlap.
        const bodyCheck = weightedJaccard(target.allTokens, cand.allTokens);
        if (bodyCheck.score < 0.72) continue;
      }
      // If target already calls this existing symbol, the developer is reusing it, not reinventing it.
      if (alreadyReuses(target.body, cand.name) || alreadyReuses(cand.body, target.name)) continue;

      const { score: allLex, shared: allShared } = weightedJaccard(target.allTokens, cand.allTokens);
      const { score: bodyLex, shared: bodyShared } =
        target.bodyTokens.size >= 4 && cand.bodyTokens.size >= 4
          ? weightedJaccard(target.bodyTokens, cand.bodyTokens)
          : { score: 0, shared: [] as string[] };
      const useBody = bodyShared.length >= 4 && bodyLex > allLex;
      const lex = useBody ? bodyLex : allLex;
      const shared = useBody ? bodyShared : allShared;

      let cos = 0;
      let combined = lex;
      let basis: ReinventionHit['basis'] = 'lexical';

      if (embed && target.vector) {
        // Embed candidate lazily if lexical signal is plausible OR repository is small enough for pure semantic synonym matching.
        const trySemantic = lex >= 0.14 || (candidates.length <= 280 && semanticBudgetLeft > 0);
        if (trySemantic) {
          if (!cand.vector && cand.embedText && semanticBudgetLeft > 0 && performance.now() <= deadline) {
            cand.vector = embed(cand.embedText);
            semanticBudgetLeft--;
          }
          if (cand.vector) {
            cos = Math.max(0, cosine(target.vector, cand.vector));
            combined = 0.62 * cos + 0.38 * lex;
            basis = cos >= 0.84 && lex < 0.3 ? 'semantic' : shared.length >= 1 ? 'hybrid' : 'semantic';
          }
        }
      }

      const qualifies =
        basis === 'semantic'
          ? cos >= 0.84 && target.allTokens.size >= 3 && cand.allTokens.size >= 3
          : basis === 'hybrid'
            ? (combined >= 0.66 && cos >= 0.66 && lex >= 0.24) || (lex >= 0.56 && shared.length >= 2)
            : lex >= 0.56 && shared.length >= 2;

      if (!qualifies) continue;
      const pct = Math.min(99, Math.round((basis === 'semantic' ? cos : combined) * 100));
      if (!best || pct > best.similarity) {
        const sameName = target.name.toLowerCase() === cand.name.toLowerCase();
        const reason =
          basis === 'semantic'
            ? `${pct}% semantic match — different name, similar intent`
            : sameName
              ? `${pct}% match — duplicate symbol name and overlapping implementation`
              : basis === 'hybrid'
                ? `${pct}% meaning + implementation match with existing ${cand.kind}`
                : `${pct}% lexical and body overlap (${shared.slice(0, 4).join(', ')})`;
        best = {
          path: target.path,
          symbol: target.name,
          kind: target.kind,
          line: target.line,
          existingPath: cand.path,
          existingSymbol: cand.name,
          existingKind: cand.kind,
          existingLine: cand.line,
          similarity: pct,
          basis,
          sharedTerms: shared.slice(0, 6),
          reason,
        };
      }
    }
    if (best) hits.push(best);
  }

  hits.sort((a, b) => b.similarity - a.similarity || a.path.localeCompare(b.path) || a.line - b.line);
  return { hits: hits.slice(0, MAX_REINVENTIONS), partial, semanticUsed };
}

const code = (text: string) => '`' + text.replace(/`/g, "'") + '`';

export function sentinelMarkdown(result: SentinelResult): string {
  const total =
    result.reinventions.length + result.twins.length + result.decisions.length + result.contracts.length;
  const lines = [
    '### Architectural Sentinel',
    '',
    `Checked ${result.targets.length} ${result.targets.length === 1 ? 'file' : 'files'}: ${result.reinventions.length} anti-reinvention ${result.reinventions.length === 1 ? 'match' : 'matches'}, ${result.twins.length} forgotten ${result.twins.length === 1 ? 'twin' : 'twins'}, ${result.decisions.length} triggered ${result.decisions.length === 1 ? 'decision' : 'decisions'}, ${result.contracts.length} contract ${result.contracts.length === 1 ? 'change' : 'changes'}.`,
  ];
  if (result.reinventions.length) {
    lines.push('', '**Possible reinventions (reuse existing code?)**', '');
    for (const h of result.reinventions) {
      lines.push(
        `- ${code(h.path + ':' + h.line)} ${code(h.symbol)} looks ${h.similarity}% similar to ${code(h.existingPath + ':' + h.existingLine)} ${code(h.existingSymbol)} — ${h.reason}`,
      );
    }
  }
  if (result.twins.length) {
    lines.push('', '**Forgotten co-change twins**', '');
    for (const t of result.twins) {
      lines.push(
        `- ${code(t.twinPath)} changed in ${t.coChanges}/${t.totalChanges} commits (${t.confidence}%) touching ${code(t.path)}`,
      );
    }
  }
  if (result.decisions.length) {
    lines.push('', '**Triggered repository decisions**', '');
    for (const d of result.decisions) {
      lines.push(
        `- ${d.title} (${code(d.citedPath + ':' + d.citedLine)}, via ${d.relation} ${code(d.matchedPath)})`,
      );
    }
  }
  if (result.contracts.length) {
    lines.push('', '**Contract drift**', '');
    for (const c of result.contracts) {
      lines.push(
        `- ${c.change} ${c.kind} ${code(c.name)} in ${code(c.path + ':' + c.line)}${c.detail ? ' — ' + c.detail : ''}`,
      );
    }
  }
  if (!total) lines.push('', 'No sentinel warnings for the inspected files.');
  if (result.partial) lines.push('', `_Partial scan (${result.reasons.join(', ') || 'limit reached'})._`);
  return lines.join('\n') + '\n';
}
