import { validLine } from '../indexValidation.js';
import type { ResearchIndex } from '../investigate.js';
import type { Detail, SearchMode } from '../platform.js';
import { includedReviewPath } from '../review.js';
import type { SemanticHit } from '../meaning.js';
import { impact, type Neighbors } from '../traversal.js';
import type { EvidenceResult } from './read.js';
import { usesOf, type NamedIndex } from '../symbolImpact.js';
import { gapsFor, type Gaps } from '../unresolved.js';

export type EvidenceIndex = ResearchIndex &
  Neighbors & {
    // Avoid loading all imports and symbols for a line bounds check.
    lineCount?(path: string): number;
  } & Partial<Pick<NamedIndex, 'usage' | 'importers' | 'unresolved'>>;
export const defaultBytes = 12 * 1024;
const encoder = new TextEncoder();

export function bytes(value: unknown) {
  return encoder.encode(JSON.stringify(value)).byteLength;
}

// State belongs to a single synchronous worker read. Keep deadline checks
// outside IO error handlers so cancellation never degrades into partial data.
export class Scope implements Neighbors {
  private partial = false;
  private truncated = false;
  private reasons = new Set<string>();
  private literals = 40;
  private remaining = 512 * 1024;
  private details = new Map<string, Detail>();
  private failedVerifications = new Set<string>();

  constructor(
    private index: EvidenceIndex,
    readonly source: boolean,
    readonly check: () => void,
  ) {
    check();
    if (index.summary?.().warnings?.length) this.incomplete('index_warnings');
  }

  incomplete(reason: string) {
    this.partial = true;
    this.reasons.add(reason);
  }

  limit(reason: string, incomplete = true) {
    this.truncated = true;
    if (incomplete) this.partial = true;
    this.reasons.add(reason);
  }

  detail(path: string, line?: number): Detail {
    this.check();
    let detail = this.details.get(path);
    if (!detail) {
      if (!includedReviewPath(path)) throw new Error('OUT_OF_SCOPE');
      try {
        detail = this.index.detail(path);
      } catch {
        throw new Error('NOT_FOUND');
      }
      if (detail.path !== path) throw new Error('OUT_OF_SCOPE');
      this.details.set(path, detail);
    }
    if (line !== undefined && (!validLine(line) || line > detail.lines)) throw new Error('OUT_OF_SCOPE');
    return detail;
  }

  // Do not emit a line that the follow-up context read would reject.
  validLocation(path: string, line: number) {
    if (includedReviewPath(path) && validLine(line)) {
      if (line === 1) return true;
      this.check();
      const lines = this.details.get(path)?.lines ?? this.index.lineCount?.(path) ?? this.detail(path).lines;
      if (line <= lines) return true;
    }
    this.incomplete('invalid_location');
    return false;
  }

  neighbors(path: string, direction: 'in' | 'out', limit: number, excludeTypes?: boolean) {
    this.check();
    const links = this.index.neighbors(path, direction, limit, excludeTypes);
    return links.filter((next) => {
      if (includedReviewPath(next)) return true;
      this.incomplete('invalid_path');
      return false;
    });
  }

  impact(path: string, excludeTypes = false) {
    const graph = impact(this, path, undefined, excludeTypes);
    if (graph.truncated) this.limit('graph_limit');
    return graph;
  }

  /** Files that use one declaration of a file. */
  uses(path: string, symbol: string, excludeTypes = false) {
    this.detail(path);
    const { usage, importers } = this.index;
    if (!usage || !importers) throw new Error('UNAVAILABLE');
    const scope = this;
    let graph;
    try {
      graph = usesOf(
        {
          neighbors: (...args) => scope.neighbors(...args),
          usage: (file) => usage.call(this.index, file),
          importers: (file, limit) => {
            scope.check();
            return importers.call(this.index, file, limit).filter((item) => includedReviewPath(item.path));
          },
          detail: (file) => scope.detail(file),
          unresolved: () => [],
          summary: () => ({}),
        },
        path,
        symbol,
        excludeTypes,
      );
    } catch (error) {
      if (error instanceof Error && /^This file does not declare/.test(error.message))
        throw new Error('UNKNOWN_SYMBOL');
      throw error;
    }
    if (graph.truncated) this.limit('graph_limit');
    if (graph.affected.some((item) => item.wholeFile)) this.reasons.add('file_level');
    return graph;
  }

  /** Imports the index could not follow that may lead to one of these files. */
  gaps(paths: string[]): { unresolved?: Gaps } {
    const { unresolved, summary } = this.index;
    if (!unresolved || !summary) return {};
    this.check();
    const gaps = gapsFor(
      { unresolved: (n) => unresolved.call(this.index, n), summary: () => summary.call(this.index) },
      paths,
    );
    if (!gaps) return {};
    gaps.possible = gaps.possible.filter(
      ({ path, specifier }) => includedReviewPath(path) && specifier.length <= 256,
    );
    if (gaps.possible.length) this.incomplete('unresolved_imports');
    return { unresolved: gaps };
  }

  // FTS verification and explicit excerpts share one per-request allowance.
  reserve(bytes: number, held = 0) {
    this.check();
    if (!Number.isSafeInteger(bytes) || bytes < 0 || bytes > this.remaining - held) {
      this.limit('input_limit');
      return false;
    }
    this.remaining -= bytes;
    return true;
  }

  search(mode: SearchMode, query: string, target?: Detail) {
    this.check();
    const text = mode === 'text';
    if (text && !this.source) throw new Error('OUT_OF_SCOPE');
    const limit = text ? this.literals : 40;
    if (!limit) {
      this.limit('search_limit');
      return { hits: [], candidates: 0, lowerBound: true };
    }
    let lowerBound = false;
    // Leave room for one mandatory check even if other FTS candidates come
    // first. If FTS itself verifies the target, it uses that reservation.
    let held = target && target.bytes <= this.remaining ? target.bytes : 0;
    const found = this.index.search(
      mode,
      query,
      limit + 1,
      '',
      (path, reason) => {
        this.check();
        if (reason === 'limit') {
          lowerBound = true;
          this.limit('search_limit');
          return;
        }
        if (target && path === target.path) throw new Error('STALE_SNAPSHOT');
        this.failedVerifications.add(path);
        lowerBound = true;
        this.incomplete('search_incomplete');
      },
      (bytes, path) => {
        if (!includedReviewPath(path)) {
          this.check();
          this.incomplete('invalid_path');
          lowerBound = true;
          return false;
        }
        if (path === target?.path) held = 0;
        if (this.reserve(bytes, held)) return true;
        lowerBound = true;
        return false;
      },
    );
    this.check();
    if (found.length > limit) {
      lowerBound = true;
      this.limit('search_limit');
    }
    // The index verifies text hits against checked, stamp-matched source.
    const hits = found.slice(0, limit).filter(({ path, line }) => {
      if (this.validLocation(path, line)) return true;
      lowerBound = true;
      return false;
    });
    if (text) this.literals -= hits.length;
    return { hits, candidates: found.length, lowerBound };
  }

  /** Leads for a question. File contents count only with source permission. */
  find(query: string, limit: number): SemanticHit[] {
    this.check();
    const { find } = this.index;
    if (!find) return [];
    // Leave most of the request's time for reading what was found.
    const { hits, partial } = find.call(this.index, query, limit, '', this.source, 700, (path) =>
      this.failedVerifications.add(path),
    );
    if (partial) this.incomplete('embeddings_incomplete');
    this.check();
    return hits.filter(({ path }) => {
      if (this.failedVerifications.has(path)) this.incomplete('search_incomplete');
      return includedReviewPath(path);
    });
  }

  // A search can discover the target before we know which lead will win.
  // A failed stamp check must survive even if no excerpt read can fit.
  checkTarget(path: string) {
    this.check();
    if (this.failedVerifications.has(path)) throw new Error('STALE_SNAPSHOT');
  }

  readSource(path: string, mandatory: boolean) {
    this.check();
    if (!this.source) throw new Error('OUT_OF_SCOPE');
    try {
      return this.index.readSource(path);
    } catch (error) {
      if (mandatory || (error instanceof Error && error.message === 'STALE_SNAPSHOT'))
        throw new Error('STALE_SNAPSHOT');
      this.incomplete('source_unavailable');
      return undefined;
    }
  }

  result(
    fields: Record<string, unknown>,
    items: unknown[],
    candidates = items.length,
    maxBytes = defaultBytes,
  ): EvidenceResult {
    this.check();
    const data = { ...fields, candidates, returned: items.length, items };
    const result = () => ({
      data,
      partial: this.partial,
      truncated: this.truncated,
      reasons: [...this.reasons],
    });
    // A route can contain thousands of long paths. Stop serializing at the
    // first item that cannot fit and retain a contiguous prefix.
    let remaining = maxBytes - bytes({ ...result(), data: { ...data, items: [] } });
    if (remaining < 0) throw new Error('TOO_LARGE');
    let count = 0;
    for (const item of items) {
      remaining -= bytes(item) + Number(count > 0);
      if (remaining < 0) break;
      count++;
    }
    if (count < items.length) {
      if (!count) throw new Error('TOO_LARGE');
      this.limit('byte_limit', false);
      data.items = items.slice(0, count);
      data.returned = count;
      while (bytes(result()) > maxBytes) {
        if (data.returned <= 1) throw new Error('TOO_LARGE');
        data.items.pop();
        data.returned--;
      }
    }
    this.check();
    return result();
  }
}
