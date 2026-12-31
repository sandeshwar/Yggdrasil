import type { Parser, SyntaxNode, SyntaxNodeRef, Tree } from '@lezer/common';
import { sourceLines } from '../../shared/sourceLines.js';
import type { Analysis } from './registry.js';

export interface Facts {
  text(node: SyntaxNodeRef): string;
  symbol(node: SyntaxNode | null, kind: string): void;
  dependency(node: SyntaxNode, specifier: string, member?: string): void;
}
/** What a language needs to relate declarations to each other after the walk. */
export interface Parsed {
  tree: Tree;
  source: string;
  line(offset: number): number;
  /** Position in the import list of each dependency, by the offset of its node. */
  slots: ReadonlyMap<number, number>;
}
type Rule = (node: SyntaxNode, facts: Facts) => void | boolean;

export function named(kind: string, child: string): Rule {
  return (node, facts) => facts.symbol(node.getChild(child), kind);
}

/** Parse once in the index worker. Materialize nodes only for relevant productions.
 * Lezer's iterative walk keeps deeply nested declarations off the JS call stack.
 * Returning false from a rule skips its subtree.
 */
export function syntax<Extra extends object = object>(
  parser: Parser,
  rules: Record<string, Rule>,
  finish?: (file: string, parsed: Parsed) => Extra | undefined,
) {
  const handlers = new Map(Object.entries(rules));
  return (file: string, source: string): Analysis & Partial<Extra> => {
    // Normalize bare CR too. The parser and the worker must agree on source lines.
    if (source.includes('\r')) source = source.replace(/\r\n?/g, '\n');
    const tree = parser.parse(source);
    const line = sourceLines(source);
    const results: Analysis = { symbols: [], imports: [] };
    const slots = new Map<number, number>();
    const text = (node: SyntaxNodeRef) => source.slice(node.from, node.to);
    // Grouped imports can repeat a prefix many times. Bound the expanded
    // material before it reaches SQLite or browser memory.
    let remaining = 4 * 1024 * 1024;
    const facts: Facts = {
      text,
      symbol(node, kind) {
        if (node && node.to > node.from)
          results.symbols.push({ name: text(node), kind, line: line(node.from) });
      },
      dependency(node, specifier, member) {
        if (!specifier || specifier.length > 2048 || node.to <= node.from) return;
        remaining -= specifier.length + (member?.length ?? 0);
        if (remaining < 0) throw new RangeError('Expanded imports exceed indexing budget');
        slots.set(node.from, results.imports.length);
        results.imports.push({ specifier, line: line(node.from), ...(member ? { member } : {}) });
      },
    };
    tree.iterate({
      enter(ref) {
        if (ref.type.isError) return false;
        return handlers.get(ref.name)?.(ref.node, facts);
      },
    });
    return Object.assign(results, finish?.(file, { tree, source, line, slots }));
  };
}
