import { parser } from '@lezer/go';
import type { SyntaxNode, SyntaxNodeRef } from '@lezer/common';
import type { Detail } from '../platform.js';
import type { KnowledgeResult } from '../knowledge.js';
import { sourceLines } from '../sourceLines.js';

type Bindings = Pick<KnowledgeResult, 'unresolved' | 'truncated' | 'edges' | 'nodes'>;
interface Module {
  name?: string;
  calls: Map<string, string | null>;
  aliases: Map<string, Module | null>;
}
interface Scope {
  id: string;
  module: Module;
  shadowed: Set<string>;
  receiver?: { name?: string; type: string; offset?: number };
}
interface Site {
  scope: Scope;
  path: string;
  line: number;
  base?: string;
  method?: string;
}
interface Import {
  module: Module;
  alias?: string;
  target?: string;
}

function bind<T>(table: Map<string, T | null>, key: string, value: T | null) {
  table.set(key, table.has(key) ? null : value);
}

function receiver(node: SyntaxNode, text: (node: SyntaxNodeRef) => string) {
  const param = node.getChild('Parameters')?.getChild('Parameter');
  const id = param?.getChild('DefName');
  if (!param) return;
  const base = param.getChild('PointerType') ?? param;
  const type = (base.getChild('ParameterizedType') ?? base).getChild('TypeName');
  if (type) return { name: id ? text(id) : undefined, type: text(type), offset: id?.from };
}

export function bindGo(
  files: Map<string, Detail>,
  sources: Map<string, string>,
  maxNodes: number,
  maxCalls: number,
): Bindings | undefined {
  try {
    const result: Bindings = { nodes: [], edges: [], unresolved: [], truncated: false };
    const modules = new Map<string, Module>();
    const imports: Import[] = [];
    const sites: Site[] = [];
    let budget = 120_000;
    for (const [path, source] of sources) {
      const module: Module = { calls: new Map(), aliases: new Map() };
      modules.set(path, module);
      const root: Scope = { module, id: 'f:' + path, shadowed: new Set() };
      let scope = root;
      const links = new Map(files.get(path)!.imports.map((d) => [d.line + ':' + d.specifier, d.target]));
      const line = sourceLines(source);
      const text = (n: SyntaxNodeRef) => {
        if (n.to - n.from > (n.name === 'String' ? 2050 : 512))
          throw new RangeError('Go identifier exceeds call analysis limits');
        return source.slice(n.from, n.to);
      };
      parser.parse(source.replace(/\r(?!\n)/g, '\n')).iterate({
        enter(n) {
          if (--budget < 0) throw new RangeError('Go call analysis exceeds node budget');
          if (n.type.isError) {
            result.truncated = true;
            return false;
          }
          switch (n.name) {
            case 'PackageClause': {
              const id = n.node.getChild('DefName');
              if (id) module.name = text(id);
              return false;
            }
            case 'ImportSpec': {
              const name = n.node.getChild('DefName');
              const literal = n.node.getChild('String');
              if (!literal || n.node.getChild('.') || (name && text(name) === '_')) return false;
              const key = line(literal.from) + ':' + text(literal).slice(1, -1);
              imports.push({ module, target: links.get(key), alias: name ? text(name) : undefined });
              return false;
            }
            case 'MethodDecl':
            case 'FunctionDecl': {
              const method = n.name === 'MethodDecl';
              const name = n.node.getChild(method ? 'FieldName' : 'DefName');
              if (!name || !n.node.getChild('Block')) return false;
              if (result.nodes.length >= maxNodes) {
                result.truncated = true;
                return false;
              }
              const label = text(name);
              const id = 'c:' + n.from + ':' + path;
              const self = method ? receiver(n.node, text) : undefined;
              scope = { id, module, receiver: self, shadowed: new Set() };
              if (self) bind(module.calls, self.type + '.' + label, id);
              else if (!method && label !== 'init' && label !== '_') bind(module.calls, label, id);
              result.nodes.push({
                id,
                path,
                kind: 'symbol',
                category: method ? 'method' : 'function',
                label,
                line: line(name.from),
                endLine: line(n.to - 1),
                callable: true,
              });
              break;
            }
            case 'FunctionLiteral':
              // A closure can run later and with different bindings.
              return false;
            case 'DefName':
              // Prefer missing a link to guessing if a parameter or a local
              // shadows a declaration anywhere in the enclosing function.
              if (
                scope !== root &&
                n.from !== scope.receiver?.offset &&
                n.node.parent?.name !== 'FunctionDecl'
              )
                scope.shadowed.add(text(n));
              break;
            case 'CallExpr': {
              if (sites.length >= maxCalls) {
                result.truncated = true;
                return false;
              }
              let ref = n.node.firstChild;
              if (ref?.name === 'ParameterizedExpr') ref = ref.firstChild;
              const direct = ref?.name === 'VariableName';
              const selector =
                ref?.name === 'SelectorExpr' &&
                ref.firstChild?.name === 'VariableName' &&
                ref.lastChild?.name === 'FieldName';
              sites.push({
                scope,
                path,
                line: line(n.from),
                base: direct ? text(ref!) : selector ? text(ref!.firstChild!) : undefined,
                method: selector ? text(ref!.lastChild!) : undefined,
              });
            }
          }
        },
        leave(n) {
          if (n.name === 'MethodDecl' || n.name === 'FunctionDecl') scope = root;
        },
      });
    }
    // Default aliases come from the target's package clause, not the
    // directory basename. Only the indexed representative is available.
    for (const { module, target, alias } of imports) {
      const imported = target ? modules.get(target) : undefined;
      const key = alias ?? imported?.name;
      if (key) bind(module.aliases, key, imported ?? null);
    }
    for (const { scope, path, line, base, method } of sites) {
      let to: string | null | undefined;
      if (base && !scope.shadowed.has(base)) {
        if (!method && scope.receiver?.name !== base) to = scope.module.calls.get(base);
        else if (method && scope.receiver?.name === base)
          to = scope.module.calls.get(scope.receiver.type + '.' + method);
        else if (method && /^\p{Lu}/u.test(method)) to = scope.module.aliases.get(base)?.calls.get(method);
      }
      const label = base ? (method ? base + '.' + method : base) : 'dynamic expression';
      const evidence = { from: scope.id, path, line, label };
      if (to) result.edges.push({ ...evidence, kind: 'calls', to });
      else result.unresolved.push(evidence);
    }
    return result;
  } catch {
    return;
  }
}
