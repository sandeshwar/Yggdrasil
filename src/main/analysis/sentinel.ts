import {
  detectReinventions,
  SENTINEL_MAX_PATHS,
  type ContractDrift,
  type ForgottenTwin,
  type SentinelQuery,
  type SentinelResult,
  type TriggeredDecision,
} from '../../shared/sentinel.js';
import type { WorkspaceIndex } from '../core/index.js';
import { contractChanges } from './contracts.js';
import { reader } from './gitReader.js';
import { readHistory } from './historyReader.js';
import { readDiff, resolveComparison } from './review.js';
import { unstagedEntries } from './working.js';

type CoChangeIndex = {
  head: string;
  commits: number;
  counts: Map<string, number>;
  pairs: Map<string, Map<string, number>>;
};

const COCHANGE_WINDOW = 160;
const MAX_COMMIT_FILES = 25;
const MIN_COCHANGES = 3;
const MIN_CONFIDENCE = 60;
const MAX_TWINS = 12;
const MAX_DECISIONS = 12;
const MAX_CONTRACTS = 24;

// Keep a tiny per-worker cache keyed by root + HEAD so repeated saves are instant.
const cochangeCache = new Map<string, CoChangeIndex>();

function buildCoChange(root: string, head: string): CoChangeIndex {
  const key = root + '\0' + head;
  const cached = cochangeCache.get(key);
  if (cached) return cached;

  const git = reader(root);
  const history = readHistory(
    git,
    head,
    '.',
    COCHANGE_WINDOW,
    'Cannot read commit history for co-change analysis.',
    'Unexpected Git history output.',
  );
  const counts = new Map<string, number>();
  const pairs = new Map<string, Map<string, number>>();
  let commits = 0;

  while (!history.done()) {
    const rev = history.header();
    if (!rev) break;
    const files: string[] = [];
    for (const change of history.changes('')) {
      if (change.status === 'D') continue;
      files.push(change.path);
    }
    const unique = [...new Set(files)];
    if (unique.length < 2 || unique.length > MAX_COMMIT_FILES) continue;
    commits++;
    for (const file of unique) counts.set(file, (counts.get(file) ?? 0) + 1);
    for (let i = 0; i < unique.length; i++) {
      const a = unique[i];
      let mapA = pairs.get(a);
      if (!mapA) pairs.set(a, (mapA = new Map()));
      for (let j = 0; j < unique.length; j++) {
        if (i === j) continue;
        const b = unique[j];
        mapA.set(b, (mapA.get(b) ?? 0) + 1);
      }
    }
  }

  const built: CoChangeIndex = { head, commits, counts, pairs };
  if (cochangeCache.size >= 4) {
    const oldest = cochangeCache.keys().next().value;
    if (oldest !== undefined) cochangeCache.delete(oldest);
  }
  cochangeCache.set(key, built);
  return built;
}

type GitWorking = {
  head: string;
  base: string;
  edited: Map<string, { oldPath?: string; before?: string; status: 'A' | 'D' | 'M' | 'R' | 'T' }>;
  git: ReturnType<typeof reader>;
  truncated: boolean;
};

function collectGitTargets(root: string, index: WorkspaceIndex, base = 'HEAD'): GitWorking | undefined {
  try {
    const git = reader(root);
    const pair = resolveComparison(git, { base });
    const diff = readDiff(
      git,
      ['--cached', '--find-renames=60%', '-l200', pair.mergeBase, '--', '.'],
      'Cannot inspect staged changes.',
    );
    const edited = new Map<
      string,
      { oldPath?: string; before?: string; status: 'A' | 'D' | 'M' | 'R' | 'T' }
    >();
    for (const { file, previous, allowed } of diff.changes) {
      if (!allowed || file.status === 'D') continue;
      edited.set(file.path, {
        oldPath: file.oldPath,
        before: file.status === 'A' ? undefined : previous,
        status: file.status,
      });
    }
    const disk = unstagedEntries(root, index);
    for (const { file, previous } of disk.entries) {
      if (file.status === 'D') {
        edited.delete(file.path);
        continue;
      }
      if (!edited.has(file.path)) {
        edited.set(file.path, {
          before: file.status === 'A' ? undefined : previous,
          status: file.status,
        });
      }
    }
    return {
      head: pair.head,
      base: pair.mergeBase,
      edited,
      git,
      truncated: diff.truncated || disk.truncated,
    };
  } catch {
    return undefined;
  }
}

export type SentinelOptions = {
  git?: boolean;
  memory?: boolean;
  budgetMs?: number;
  check?: () => void;
};

export function sentinel(
  root: string,
  index: WorkspaceIndex,
  q: SentinelQuery,
  options: SentinelOptions = {},
): SentinelResult {
  const { git: allowGit = true, memory: allowMemory = true, budgetMs = 900, check } = options;
  check?.();
  const reasons = new Set<string>();
  let partial = false;

  const working = allowGit ? collectGitTargets(root, index, q.base ?? 'HEAD') : undefined;
  if (allowGit && !working) reasons.add('git_unavailable');
  if (working?.truncated) {
    partial = true;
    reasons.add('git_limit');
  }

  let targets: string[];
  if (q.paths?.length) {
    targets = [...new Set(q.paths)].filter((p) => index.contains(p)).slice(0, SENTINEL_MAX_PATHS);
  } else if (working) {
    targets = [...working.edited.keys()].filter((p) => index.contains(p)).slice(0, SENTINEL_MAX_PATHS);
    if (working.edited.size > SENTINEL_MAX_PATHS) {
      partial = true;
      reasons.add('target_limit');
    }
  } else {
    targets = [];
  }

  if (!targets.length) {
    return {
      targets: [],
      reinventions: [],
      twins: [],
      decisions: [],
      contracts: [],
      partial,
      reasons: [...reasons],
    };
  }

  // 1. Semantic + structural Anti-Reinvention
  check?.();
  const anti = detectReinventions(index.sentinelSource(), targets, budgetMs, check);
  if (anti.partial) {
    partial = true;
    reasons.add('reinvention_limit');
  }

  // 2. Forgotten Twins (Git co-change history)
  check?.();
  const twins: ForgottenTwin[] = [];
  if (allowGit && working) {
    try {
      const co = buildCoChange(root, working.head);
      const alreadyTouched = new Set([...working.edited.keys(), ...targets]);
      const seenTwin = new Set<string>();
      for (const target of targets) {
        // Only warn about forgotten co-change twins when the target file actually has edits.
        if (!working.edited.has(target)) continue;
        const totalChanges = co.counts.get(target) ?? 0;
        if (totalChanges < MIN_COCHANGES) continue;
        const partners = co.pairs.get(target);
        if (!partners) continue;
        for (const [twinPath, coChanges] of partners) {
          if (coChanges < MIN_COCHANGES || alreadyTouched.has(twinPath) || !index.contains(twinPath))
            continue;
          const confidence = Math.round((coChanges / totalChanges) * 100);
          if (confidence < MIN_CONFIDENCE) continue;
          const key = target + '\0' + twinPath;
          if (seenTwin.has(key)) continue;
          seenTwin.add(key);
          twins.push({ path: target, twinPath, confidence, coChanges, totalChanges });
        }
      }
      twins.sort(
        (a, b) =>
          b.confidence * Math.log2(1 + b.coChanges) - a.confidence * Math.log2(1 + a.coChanges) ||
          b.coChanges - a.coChanges ||
          a.twinPath.localeCompare(b.twinPath),
      );
      if (twins.length > MAX_TWINS) twins.length = MAX_TWINS;
    } catch {
      reasons.add('history_unavailable');
    }
  }

  // 3. Active Repository Memory Triggers (desktop only; stays private from MCP)
  const decisions: TriggeredDecision[] = [];
  if (allowMemory) {
    try {
      const entries = index.recall({ type: 'recall', workspace: 'current', action: 'list' });
      if (entries.length) {
        const targetSet = new Set(targets);
        const dependentOf = new Map<string, string>();
        for (const target of targets) {
          for (const dep of index.neighbors(target, 'in', 24)) {
            if (!targetSet.has(dep) && !dependentOf.has(dep)) dependentOf.set(dep, target);
          }
        }
        const seenDecision = new Set<string>();
        for (const entry of entries) {
          // Prefer a direct ref match over a 1-hop dependent match when a note cites multiple files.
          const directRef = entry.refs.find((ref) => targetSet.has(ref.path));
          const depRef = directRef ? undefined : entry.refs.find((ref) => dependentOf.has(ref.path));
          const ref = directRef ?? depRef;
          if (!ref) continue;
          const direct = !!directRef;
          const matched = direct ? ref.path : dependentOf.get(ref.path)!;
          const key = entry.id + '\0' + ref.path;
          if (seenDecision.has(key)) continue;
          seenDecision.add(key);
          decisions.push({
            id: entry.id,
            title: entry.title,
            excerpt: entry.note.replace(/\s+/g, ' ').trim().slice(0, 200),
            citedPath: ref.path,
            citedLine: ref.line,
            matchedPath: matched,
            relation: direct ? 'direct' : 'dependent',
          });
          if (decisions.length >= MAX_DECISIONS) break;
        }
      }
    } catch {
      reasons.add('memory_locked');
    }
  }

  // 4. Live Contract Drift (exports, routes, tables, columns, topics)
  const contracts: ContractDrift[] = [];
  if (allowGit && working) {
    const blobsToRead: string[] = [];
    const checkList: { path: string; oldPath?: string; before: string }[] = [];
    for (const target of targets) {
      const edit = working.edited.get(target);
      if (edit?.before) {
        blobsToRead.push(edit.before);
        checkList.push({ path: target, oldPath: edit.oldPath, before: edit.before });
      }
    }
    if (blobsToRead.length) {
      try {
        const { text } = working.git.pageBlobs([...new Set(blobsToRead)]);
        for (const item of checkList) {
          const prev = text.get(item.before);
          if (prev === undefined) continue;
          let current: string;
          try {
            current = index.readSource(item.path);
          } catch {
            partial = true;
            continue;
          }
          const diff = contractChanges(
            {
              path: item.path,
              oldPath: item.oldPath,
              status: item.oldPath ? 'R' : 'M',
              additions: 0,
              deletions: 0,
              binary: false,
              indexed: true,
              modeChanged: false,
            },
            prev,
            current,
          );
          if (diff.contractsLimited) partial = true;
          const currentLines = Math.max(1, current.split(/\r\n|[\r\n]/).length);
          for (const c of diff.contracts) {
            if (c.change === 'added') continue; // Focus Sentinel alerts on breaking/mutating drift.
            const safeLine = Math.max(1, Math.min(c.line, currentLines));
            contracts.push({
              path: item.path,
              kind: c.kind,
              name: c.name,
              line: safeLine,
              change: c.change,
              ...(c.detail ? { detail: c.detail } : {}),
            });
            if (contracts.length >= MAX_CONTRACTS) break;
          }
          if (contracts.length >= MAX_CONTRACTS) break;
        }
      } catch {
        reasons.add('contracts_unavailable');
      }
    }
  }

  return {
    targets,
    reinventions: anti.hits,
    twins,
    decisions,
    contracts,
    partial,
    reasons: [...reasons],
  };
}
