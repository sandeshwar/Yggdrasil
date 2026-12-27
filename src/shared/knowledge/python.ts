import type { SyntaxNode } from '@lezer/common';
import { parser } from '@lezer/python';
import type { KnowledgeResult } from '../knowledge.js';
import type { Detail } from '../platform.js';

type Bindings = Pick<KnowledgeResult, 'unresolved' | 'truncated' | 'edges' | 'nodes'>;
type Name =
  | { kind: 'function'; id: string }
  | { kind: 'class' | 'instance'; scope: Scope }
  | { kind: 'import'; path: string; member?: string };
interface Scope {
  id: string;
  parent?: Scope;
  names: Map<string, Name | null>;
  isClass?: boolean;
}
type Site = { scope: Scope; path: string; line: number; base?: string; attribute?: string };

// Duplicate bindings and names rebound by a parameter or assignment stay opaque.
// A best-effort call graph should not pick the first same-named function.
function bind(scope: Scope, name: string, value: Name | null) {
  scope.names.set(name, scope.names.has(name) ? null : value);
}
function lookup(scope: Scope | undefined, name: string) {
  while (scope) {
    if (scope.names.has(name)) return scope.names.get(name);
    scope = scope.parent;
  }
}
function lines(source: string) {
  const offsets = [0];
  for (const newline of source.matchAll(/\r\n?|\n/g)) offsets.push(newline.index! + newline[0].length);
  return (offset: number) => {
    let lo = 0,
      hi = offsets.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (offsets[mid] <= offset) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };
}

export function bindPython(
  files: Map<string, Detail>,
  sources: Map<string, string>,
  maxNodes: number,
  maxCalls: number,
): Bindings | undefined {
  try {
    const result: Bindings = { nodes: [], edges: [], unresolved: [], truncated: false };
    const modules = new Map<string, Scope>();
    const sites: Site[] = [];
    let budget = 120_000;
    for (const [path, source] of sources) {
      const lineAt = lines(source);
      const text = (node: SyntaxNode) => source.slice(node.from, Math.min(node.to, node.from + 256));
      const module: Scope = { id: 'f:' + path, names: new Map() };
      modules.set(path, module);
      const imports = new Map<number, Detail['imports']>();
      for (const item of files.get(path)!.imports) {
        const list = imports.get(item.line) ?? [];
        list.push(item);
        imports.set(item.line, list);
      }

      function importNames(node: SyntaxNode, scope: Scope) {
        const from = node.firstChild?.name === 'from';
        const token = node.getChild('import');
        if (!token) return;
        const prefix = from
          ? source
              .slice(node.firstChild!.to, token.from)
              .replace(/\s/g, '')
              .replace(/^\.+/, '')
              .replaceAll('.', '/')
          : '';
        let first: SyntaxNode | undefined;
        let alias: string | undefined;
        let dotted = false;
        function commit() {
          if (!first) return;
          const name = text(first);
          const options = imports.get(lineAt(first.from)) ?? [];
          const targets = new Set(options.map((item) => item.target));
          // An identically named export from foo.py (from foo import foo)
          // differs from a package child such as foo/bar.py.
          const wanted = prefix ? prefix + '/' + name : name;
          const child = options.find((item) => {
            const module = item.target?.replace(/\/__init__\.pyi?$/, '').replace(/\.pyi?$/, '');
            return module === wanted || module?.endsWith('/' + wanted);
          })?.target;
          const target = targets.size === 1 ? options[0]?.target : child;
          if (!dotted || alias)
            bind(
              scope,
              alias ?? name,
              target ? { kind: 'import', path: target, ...(from && !child ? { member: name } : {}) } : null,
            );
          first = alias = undefined;
          dotted = false;
        }
        for (let n = token.nextSibling; n; n = n.nextSibling) {
          if (n.name === ',') commit();
          else if (n.name === 'VariableName') {
            if (n.prevSibling?.name === 'as') alias = text(n);
            else if (!first) first = n;
            else dotted = true;
          }
        }
        commit();
      }

      function walk(node: SyntaxNode, scope: Scope) {
        if (--budget < 0) {
          result.truncated = true;
          return;
        }
        if (node.type.isError) {
          result.truncated = true;
          return;
        }
        if (node.name === 'ImportStatement') {
          importNames(node, scope);
          return;
        }
        if (node.name === 'FunctionDefinition' || node.name === 'ClassDefinition') {
          const name = node.getChild('VariableName');
          const body = node.getChild('Body');
          if (!name || !body || result.nodes.length >= maxNodes) {
            result.truncated = true;
            return;
          }
          const label = text(name);
          const isClass = node.name === 'ClassDefinition';
          const id = 'c:' + node.from + ':' + path;
          const inner: Scope = {
            id,
            parent: scope.isClass ? scope.parent : scope,
            names: new Map(),
            isClass,
          };
          bind(scope, label, isClass ? { kind: 'class', scope: inner } : { kind: 'function', id });
          const params = node.getChild('ParamList');
          if (params) {
            let parameter = true;
            for (let n = params.firstChild; n; n = n.nextSibling) {
              if (n.name === ',') parameter = true;
              else if (n.name === 'VariableName' && parameter) {
                const key = text(n);
                bind(
                  inner,
                  key,
                  scope.isClass && (key === 'self' || key === 'cls') ? { kind: 'instance', scope } : null,
                );
                parameter = false;
              }
            }
          }
          result.nodes.push({
            id,
            kind: 'symbol',
            category: isClass ? 'class' : scope.isClass ? 'method' : 'function',
            label,
            path,
            line: lineAt(name.from),
            endLine: lineAt(node.to - 1),
            callable: !isClass,
          });
          walk(body, inner);
          return;
        }
        if (node.name === 'LambdaExpression' || node.name.endsWith('ComprehensionExpression')) {
          // Deferred scopes require their own binding model.
          return;
        }
        if (
          node.name === 'AssignStatement' ||
          node.name === 'UpdateStatement' ||
          node.name === 'ForStatement'
        ) {
          for (let n = node.firstChild; n; n = n.nextSibling) {
            if (n.name === 'AssignOp' || n.name === 'UpdateOp' || n.name === 'in') break;
            if (n.name === 'VariableName') bind(scope, text(n), null);
          }
        }
        if (node.name === 'CallExpression') {
          const ref = node.firstChild;
          const simple = ref?.name === 'VariableName';
          const property =
            ref?.name === 'MemberExpression' &&
            ref.firstChild?.name === 'VariableName' &&
            ref.lastChild?.name === 'PropertyName';
          const base = simple ? text(ref!) : property ? text(ref!.firstChild!) : undefined;
          const attribute = property ? text(ref!.lastChild!) : undefined;
          if (sites.length >= maxCalls) result.truncated = true;
          else sites.push({ scope, path, line: lineAt(node.from), base, attribute });
        }
        for (let child = node.firstChild; child; child = child.nextSibling) walk(child, scope);
      }
      walk(parser.parse(source).topNode, module);
      if (budget < 0) break;
    }

    for (const { scope, path, line, base, attribute } of sites) {
      let name = base ? lookup(scope, base) : null;
      if (name?.kind === 'import') {
        const mod = modules.get(name.path);
        if (name.member) name = mod?.names.get(name.member);
        else name = mod ? { kind: 'instance', scope: mod } : null;
      }
      if (attribute) {
        name = name?.kind === 'class' || name?.kind === 'instance' ? name.scope.names.get(attribute) : null;
      }
      const kind = name?.kind === 'class' ? 'constructs' : 'calls';
      if (name?.kind === 'class') name = name.scope.names.get('__init__');
      const site = {
        from: scope.id,
        path,
        line,
        label: base ? base + (attribute ? '.' + attribute : '') : 'dynamic expression',
      };
      if (name?.kind === 'function') result.edges.push({ ...site, kind, to: name.id });
      else result.unresolved.push(site);
    }
    return result;
  } catch {
    return;
  }
}
