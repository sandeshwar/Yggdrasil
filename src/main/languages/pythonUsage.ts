import type { SyntaxNode } from '@lezer/common';
import type { Binding, Unit, Usage } from '../../shared/symbolImpact.js';

const mutators =
  /^(?:add|append|appendleft|clear|connect|discard|extend|insert|pop|popitem|register\w*|remove|setdefault|update)$/;
/** Decorators that change only the function they wrap. Any other may register it somewhere. */
const wrappers =
  /^(?:abstractmethod|asynccontextmanager|cache|cached_property|classmethod|contextmanager|coroutine|dataclass|deprecated|final|fixture|lru_cache|no_type_check|overload|override|property|runtime_checkable|setup_module|singledispatch|staticmethod|total_ordering|unique|wraps)$/;
const compound = new Set([
  'ForStatement',
  'IfStatement',
  'MatchClause',
  'MatchStatement',
  'TryStatement',
  'WhileStatement',
  'WithStatement',
]);
const comprehension = /Comprehension/;
const guard = /^\(?\s*(?:__name__\s*==\s*(['"])__main__\1|(['"])__main__\2\s*==\s*__name__)\s*\)?$/;
/** Stands for every name that a star import could have brought in. */
const STAR = '@*';

function* children(node: SyntaxNode) {
  for (let child = node.firstChild; child; child = child.nextSibling) yield child;
}

type Imported = { node: SyntaxNode; name: string; alias?: string };
/** Undefined if the statement is incomplete. prefix is empty for a plain import. */
export function importsOf(node: SyntaxNode, text: (node: SyntaxNode) => string) {
  const token = node.getChild('import');
  if (!token) return;
  let prefix = '';
  for (let part = node.firstChild; part && part.from < token.from; part = part.nextSibling) {
    if (part.type.isError) return;
    if (part.name === 'VariableName' || part.name === '.' || part.name === 'Ellipsis') prefix += text(part);
  }
  if (prefix.length > 2048) return;
  const items: Imported[] = [];
  let item: Imported | undefined;
  let alias = false;
  for (let part = token.nextSibling; part; part = part.nextSibling) {
    if (part.name === ',') {
      item = undefined;
      alias = false;
    } else if (part.name === 'as') alias = true;
    else if (alias) {
      if (item && part.name === 'VariableName') item.alias = text(part);
    } else if (part.name === 'VariableName' || part.name === '.' || part.name === '*') {
      if (!item) items.push((item = { node: part, name: '' }));
      item.name += text(part);
    }
  }
  return { prefix, items: items.filter(({ name }) => name && name.length <= 2048) };
}

/** Tokens and structure without comments, so formatting does not count as a change. */
function fingerprint(root: SyntaxNode, source: string) {
  const parts: string[] = [];
  function visit(node: SyntaxNode) {
    const { name } = node;
    if (name === 'Comment') return;
    const text = () => source.slice(node.from, node.to);
    // Formatters switch between equivalent quotes.
    if (name === 'String') parts.push(text().replace(/^(\w*)'([^'"\\]*)'$/, '$1"$2"'));
    else if (name === 'FormatString' || name === 'ContinuedString' || !node.firstChild) parts.push(text());
    else {
      parts.push(name + '(');
      let at = node.from;
      for (const child of children(node)) {
        gap(at, child.from);
        at = child.to;
        // A trailing comma only matters where it makes a tuple.
        if (child.name === ',' && !/^(?:Tuple|Parenthesized)Expression$|^Subscript$/.test(name)) {
          let next = child.nextSibling;
          while (next?.name === 'Comment') next = next.nextSibling;
          if (next && /^[)\]}]$/.test(next.name)) continue;
        }
        visit(child);
      }
      gap(at, node.to);
      parts.push(')');
    }
  }
  function gap(from: number, to: number) {
    const text = source.slice(from, to).replace(/[\s\\]+/g, '');
    if (text) parts.push(text);
  }
  visit(root);
  return parts.join('\0');
}

/** Names bound by an assignment target. Attributes and items change an object instead. */
function bound(target: SyntaxNode, source: string, add: (name: string) => void) {
  if (target.name === 'VariableName') add(source.slice(target.from, target.to));
  else if (/^(?:Tuple|Array|Parenthesized)Expression$/.test(target.name))
    for (const child of children(target)) bound(child, source, add);
}

/** The parts of a statement that it assigns to. */
function targets(node: SyntaxNode): SyntaxNode[] {
  const list = [...children(node)];
  if (node.name === 'AssignStatement') {
    const last = list.map((child) => child.name).lastIndexOf('AssignOp');
    // "x: int" declares a name without a value.
    return list
      .slice(0, last < 0 ? 1 : last)
      .filter((child) => !/^(?:AssignOp|TypeDef|,|\*)$/.test(child.name));
  }
  if (node.name === 'UpdateStatement' || node.name === 'NamedExpression') return list.slice(0, 1);
  if (node.name === 'DeleteStatement') return list.slice(1);
  if (node.name === 'CapturePattern') return list;
  if (node.name === 'ForStatement') {
    const start = list.findIndex((child) => child.name === 'for');
    return list.slice(
      start + 1,
      list.findIndex((child) => child.name === 'in'),
    );
  }
  if (/^(?:With|Try)Statement$|^AsPattern$/.test(node.name))
    return list.filter((_, i) => list[i - 1]?.name === 'as');
  return [];
}

/** Every name a scope binds, leaving out the scopes nested in it. */
function declared(nodes: Iterable<SyntaxNode>, source: string) {
  const names = new Set<string>();
  const globals = new Set<string>();
  const text = (node: SyntaxNode) => source.slice(node.from, node.to);
  const add = (name: string) => names.add(name);
  function visit(node: SyntaxNode, inner = false) {
    if (node.name === 'FunctionDefinition' || node.name === 'ClassDefinition') {
      const name = node.getChild('VariableName');
      if (name) add(text(name));
      return;
    }
    if (node.name === 'LambdaExpression') return;
    if (node.name === 'ImportStatement') {
      for (const { name, alias } of importsOf(node, text)?.items ?? [])
        if (name !== '*') add(alias ?? name.split('.')[0]);
      return;
    }
    if (node.name === 'TypeDefinition') {
      const name = node.getChild('VariableName');
      if (name) add(text(name));
      return;
    }
    if (node.name === 'ScopeStatement') {
      if (node.getChild('global'))
        for (const name of node.getChildren('VariableName')) globals.add(text(name));
      return;
    }
    // Loop variables of a comprehension stay inside it. ":=" binds outside.
    if (!inner || node.name === 'NamedExpression')
      for (const target of targets(node)) bound(target, source, add);
    for (const child of children(node)) visit(child, inner || comprehension.test(node.name));
  }
  for (const node of nodes) visit(node);
  return { names, globals };
}

/**
 * Relate the top-level names of a module to each other and to its imports.
 * slots holds the position in the import list of each imported name, by its
 * offset. Extra references are harmless. A missed one would hide an affected
 * file, so anything dynamic counts as a use of everything.
 */
export function pythonUsage(
  path: string,
  root: SyntaxNode,
  source: string,
  lineAt: (offset: number) => number,
  slots: ReadonlyMap<number, number>,
  /** Receives the fingerprint of each unit, in the same order. */
  printed?: (print: string) => void,
) {
  const text = (node: SyntaxNode) => source.slice(node.from, node.to);
  const units: Unit[] = [];
  const bindings: (Binding[] | undefined)[] = Array.from({ length: slots.size });
  const { names: top } = declared(children(root), source);
  top.add('__doc__');
  // A function can create a module variable that nothing declares at the top.
  if (/\bglobal\b/.test(source))
    root.cursor().iterate((ref) => {
      if (ref.name === 'ScopeStatement' && ref.node.getChild('global'))
        for (const name of ref.node.getChildren('VariableName')) top.add(text(name));
    });
  /** Names that can hold a module, so their attributes are tracked one by one. */
  const modules = new Set<string>();
  /** Modules of "import a.b", which binds only "a". */
  const dotted = new Map<string, string[][]>();
  /** Modules from a plain import. Calling into one does not change this file. */
  const external = new Set<string>();
  const mentioned = new Set<string>();
  const loaded: { node: SyntaxNode; item: Imported; slot: number; prefix: string; print: string }[] = [];
  /** Names that hold something created in this file, and not an alias of an outside object. */
  const owned = new Set<string>();
  const aliases = new Set<string>();
  const reflective = /\bsys\.modules\s*\[\s*__name__\s*\]/.test(source);
  let star = false;
  let open = reflective || top.has('__getattr__');

  type Scope = { kind: 'module' | 'class' | 'function'; hidden: ReadonlySet<string> };
  type Found = { refs: Set<string>; writes: Set<string> };
  const outside: Scope = { kind: 'module', hidden: new Set() };

  function scan(nodes: Iterable<SyntaxNode>, found: Found, scope = outside) {
    const { refs, writes } = found;
    const everything = () => top.forEach((name) => refs.add(name).add(name + '.*'));

    function use(chain: string[], { hidden, kind }: Scope) {
      const [name, member] = chain;
      if (hidden.has(name)) return;
      if (!top.has(name)) {
        if (star) refs.add(name).add(STAR);
        if (/^(?:globals|eval|exec)$/.test(name)) {
          everything();
          if (kind === 'module') open = true;
        }
        return;
      }
      mentioned.add(name);
      if (reflective && name === 'sys' && member === 'modules') everything();
      const paths = dotted.get(name);
      if (paths) {
        const exact = paths.filter((path) => path.every((part, i) => chain[i] === part));
        for (const path of exact.length ? exact : paths) {
          const next = exact.length ? chain[path.length] : undefined;
          refs.add(path.join('/') + (next ? '.' + next : ''));
        }
      }
      refs.add(member && modules.has(name) ? name + '.' + member : name);
    }
    function write(node: SyntaxNode | null, { hidden }: Scope) {
      while (node && /^(?:Member|Call|Parenthesized)Expression$/.test(node.name))
        node = node.name === 'ParenthesizedExpression' ? node.childAfter(node.from + 1) : node.firstChild;
      if (node?.name !== 'VariableName') return;
      const name = text(node);
      if (top.has(name) && !hidden.has(name) && !external.has(name)) writes.add(name);
    }
    function chainOf(node: SyntaxNode | null): string[] | undefined {
      const chain: string[] = [];
      while (node?.name === 'MemberExpression') {
        const last: SyntaxNode | null = node.lastChild;
        if (last?.name !== 'PropertyName') return;
        chain.push(text(last));
        node = node.firstChild;
      }
      if (node?.name === 'VariableName') return [...chain, text(node)].reverse();
    }
    function target(node: SyntaxNode, scope: Scope, type: boolean) {
      if (node.name === 'VariableName') {
        // Only "global" lets a function assign to a name of the module.
        if (scope.kind === 'function') write(node, scope);
      } else if (/^(?:Tuple|Array|Parenthesized)Expression$/.test(node.name))
        for (const child of children(node)) target(child, scope, type);
      else {
        write(node, scope);
        visit(node, scope, type);
      }
    }
    function visit(node: SyntaxNode, scope: Scope, type: boolean) {
      switch (node.name) {
        case 'Comment':
        case 'ScopeStatement':
          return;
        case 'VariableName':
          return use([text(node)], scope);
        case 'MemberExpression': {
          const chain = chainOf(node);
          if (chain) return use(chain, scope);
          break;
        }
        case 'String':
          // Annotations can quote a name that is defined later.
          if (type)
            for (const [name] of text(node).matchAll(/[\p{L}_][\p{L}\p{N}_]*(?:\.[\p{L}_][\p{L}\p{N}_]*)*/gu))
              use(name.split('.'), scope);
          return;
        case 'TypeDef':
          type = true;
          break;
        case 'ImportStatement':
          return load(node, refs);
        case 'FunctionDefinition':
          return callable(node, scope);
        case 'ClassDefinition':
          for (const child of children(node))
            if (child.name === 'Body') visit(child, { ...scope, kind: 'class' }, false);
            else if (child.name !== 'VariableName') visit(child, scope, false);
          return;
        case 'LambdaExpression':
          for (const child of children(node))
            if (child.name === 'ParamList') parameters(child, scope);
            else visit(child, scope, type);
          return;
        case 'Decorator':
          // The parser lists the parts of "@a.b(c)" side by side.
          use(node.getChildren('VariableName').map(text), scope);
          for (const child of children(node)) if (child.name !== 'VariableName') visit(child, scope, type);
          return;
        case 'ArgList':
          for (const child of children(node))
            if (child.name !== 'VariableName' || child.nextSibling?.name !== 'AssignOp')
              visit(child, scope, type);
          return;
        case 'KeywordPattern':
          for (const child of children(node)) if (child.name !== 'VariableName') visit(child, scope, type);
          return;
        case 'CallExpression': {
          const callee = node.firstChild;
          const method = callee?.name === 'MemberExpression' ? callee.getChild('PropertyName') : null;
          if (method && mutators.test(text(method))) write(callee!.firstChild, scope);
        }
      }
      const assigned = targets(node);
      const starts = new Set(assigned.map((item) => item.from));
      for (const child of children(node))
        if (!starts.has(child.from)) visit(child, scope, type);
        else {
          target(child, scope, type);
          // "x += 1" and "del x" also read the name.
          if (child.name === 'VariableName' && /^(?:Update|Delete)Statement$/.test(node.name))
            visit(child, scope, type);
        }
    }
    function parameters(list: SyntaxNode, scope: Scope, names?: Set<string>) {
      for (const child of children(list)) {
        if (child.name !== 'VariableName' || child.prevSibling?.name === 'AssignOp')
          visit(child, scope, false);
        else names?.add(text(child));
      }
    }
    function callable(node: SyntaxNode, scope: Scope) {
      const names = new Set<string>();
      let body: SyntaxNode | undefined;
      // Defaults and annotations belong to the scope around the function.
      for (const child of children(node)) {
        if (child.name === 'ParamList') parameters(child, scope, names);
        else if (child.name === 'Body') body = child;
        else if (child.name !== 'VariableName') visit(child, scope, false);
      }
      if (!body) return;
      const local = declared(children(body), source);
      const hidden = new Set([...scope.hidden, ...names, ...local.names]);
      for (const name of local.globals) hidden.delete(name);
      visit(body, { kind: 'function', hidden }, false);
    }
    for (const node of nodes) visit(node, scope, false);
  }

  function bindingOf(prefix: string, name: string): Binding {
    if (!prefix || name === '*') return { name: '*' };
    // "from a import b" takes an attribute of a or loads the module a/b.
    const parent = prefix.replace(/^\.+/, '').split('.').pop();
    return { name, module: parent ? parent + '/' + name : name };
  }
  /** An import inside a function or class counts as a use of what it names. */
  function load(node: SyntaxNode, refs: Set<string>) {
    const found = importsOf(node, text);
    for (const item of found?.items ?? []) {
      const slot = slots.get(item.node.from);
      if (slot === undefined) continue;
      const local = '@' + slot;
      refs.add(local);
      bindings[slot] = [{ ...bindingOf(found!.prefix, item.name), local }];
    }
  }

  /** An imported object can be read through its attributes, which are tracked apart. */
  function spread(writes: Set<string>) {
    return [...writes].flatMap((name) => (modules.has(name) ? [name, name + '.*'] : name));
  }
  function emit(node: SyntaxNode, names: string[], found: Found, print: string, statement = false) {
    for (const name of names) {
      found.refs.delete(name);
      found.writes.delete(name);
    }
    printed?.(print + fingerprint(node, source));
    units.push({
      names,
      refs: [...found.refs],
      ...(found.writes.size ? { writes: spread(found.writes) } : {}),
      ...(statement ? { statement: true as const } : {}),
      start: lineAt(node.from),
      end: lineAt(node.from + Math.max(0, text(node).trimEnd().length - 1)),
    });
  }

  /** Whether a decorator can make the function reachable without its name. */
  function registers(node: SyntaxNode) {
    return node.getChildren('Decorator').some((item) => {
      const parts = text(item)
        .match(/^@\s*([\w.]+)/)?.[1]
        .split('.');
      if (!parts) return true;
      if (wrappers.test(parts[parts.length - 1])) return false;
      return parts.length < 2 || !external.has(parts[0]);
    });
  }

  type Context = { refs: ReadonlySet<string>; print: string };
  const main = new Set<string>();
  function statements(parent: SyntaxNode, context: Context) {
    for (const node of children(parent)) {
      if (node.name === 'Comment' || node.name === ':' || node.name === ';') continue;
      if (node.name === 'StatementGroup') statements(node, context);
      else if (compound.has(node.name)) block(node, context);
      else if (node.name === 'ImportStatement') {
        const found = importsOf(node, text);
        for (const item of found?.items ?? []) {
          const slot = slots.get(item.node.from);
          if (slot !== undefined)
            loaded.push({ node, item, slot, prefix: found!.prefix, print: context.print });
        }
      } else simple(node, parent, context);
    }
  }
  function simple(node: SyntaxNode, parent: SyntaxNode, { refs, print }: Context) {
    const found: Found = { refs: new Set(refs), writes: new Set() };
    const names = new Set<string>();
    let statement = false;
    const definition =
      node.name === 'DecoratedStatement'
        ? (node.getChild('FunctionDefinition') ?? node.getChild('ClassDefinition'))
        : /^(?:Function|Class|Type)Definition$/.test(node.name)
          ? node
          : null;
    if (definition) {
      const name = definition.getChild('VariableName');
      if (name) names.add(text(name));
      statement = node !== definition && registers(node);
      scan(definition.name === 'TypeDefinition' ? children(definition) : [node], found);
    } else if (node.name === 'ExpressionStatement' && literal(node)) {
      // The module docstring can be read as __doc__. Other bare strings do nothing.
      if (node.prevSibling && !onlyComments(node.prevSibling)) return;
      if (parent.name !== 'Script') return;
      names.add('__doc__');
    } else {
      declared([node], source).names.forEach((name) => names.add(name));
      scan([node], found);
      const call = node.name === 'ExpressionStatement' ? node.firstChild : null;
      const changed = call ? [call] : targets(node).filter((item) => item.name !== 'VariableName');
      statement = !/^(?:Assign|Update|Delete)Statement$/.test(node.name) || changed.length > 0;
      const owners = changed.map((item) => ownerOf(item, !!call));
      if (owners.length && owners.every((name) => name && owned.has(name))) {
        // Filling in an object of this file is one more part of its definition.
        for (const name of owners) names.add(name!);
        statement = false;
      } else
        for (const name of owners) if (name && top.has(name) && !external.has(name)) found.writes.add(name);
      if (names.has('__all__'))
        for (const [, name] of text(node).matchAll(/['"]([\w]+)['"]/g)) mentioned.add(name);
    }
    emit(node, [...names], found, print, statement);
  }
  /** The object that "a.b = 1", "a['b'] = 1" or "a.append(1)" changes. */
  function ownerOf(node: SyntaxNode, call: boolean) {
    const target = call ? (node.name === 'CallExpression' ? node.firstChild : null) : node;
    if (target?.name !== 'MemberExpression') return;
    // Another method may do more than change the object it belongs to.
    if (call && !mutators.test(text(target.lastChild!)) && owned.has(rootOf(target) ?? '')) return;
    return rootOf(target);
  }
  function rootOf(node: SyntaxNode) {
    return text(node).match(/^[\p{L}_][\p{L}\p{N}_]*/u)?.[0];
  }
  function literal(node: SyntaxNode) {
    const [only, ...rest] = children(node);
    return !rest.length && /^(?:Continued)?String$/.test(only.name);
  }
  function onlyComments(node: SyntaxNode | null) {
    while (node?.name === 'Comment') node = node.prevSibling;
    return !node;
  }
  /** Give each statement in a block its own unit, tied to the condition around it. */
  function block(node: SyntaxNode, context: Context) {
    const parts = [...children(node)];
    const bodies = parts.filter((child) => child.name === 'Body');
    const header = parts.filter((child) => child.name !== 'Body' && child.name !== 'MatchBody');
    if (
      node.name === 'IfStatement' &&
      bodies.length === 1 &&
      header[1] &&
      guard.test(text(header[1])) &&
      context.print === ''
    ) {
      // Only running the file as a script gets here, so no importer is affected.
      const found: Found = { refs: new Set(), writes: new Set() };
      scan([node], found);
      const { names } = declared(children(bodies[0]), source);
      for (const name of names) main.add(name);
      emit(node, ['__main__', ...names], found, '');
      return;
    }
    const found: Found = { refs: new Set(context.refs), writes: new Set() };
    const names = new Set<string>();
    const starts = new Set(targets(node).map((item) => item.from));
    for (const item of targets(node)) bound(item, source, (name) => names.add(name));
    for (const item of header) {
      if (starts.has(item.from) && item.name === 'VariableName') continue;
      declared([item], source).names.forEach((name) => names.add(name));
      scan([item], found);
    }
    const print = context.print + header.map((item) => fingerprint(item, source)).join('\0') + '\x02';
    if (names.size || found.writes.size) {
      const writes = found.writes.size > 0;
      printed?.(print);
      units.push({
        names: [...names],
        refs: [...found.refs].filter((ref) => !names.has(ref)),
        ...(writes ? { writes: spread(found.writes), statement: true as const } : {}),
        start: lineAt(node.from),
        end: lineAt(node.from),
      });
    }
    bodies.forEach((body, i) => statements(body, { refs: found.refs, print: print + i + '\x02' }));
    for (const clauses of parts.filter((child) => child.name === 'MatchBody'))
      statements(clauses, { refs: found.refs, print });
  }

  // Bind imports first. A use can precede its import in the file.
  (function bind(parent: SyntaxNode) {
    for (const node of children(parent)) {
      if (node.name === 'ImportStatement') {
        const found = importsOf(node, text);
        for (const { name, alias } of found?.items ?? []) {
          if (name === '*') star = true;
          else if (!alias && !found!.prefix && name.includes('.')) {
            const parts = name.split('.');
            dotted.set(parts[0], [...(dotted.get(parts[0]) ?? []), parts]);
            external.add(parts[0]);
          } else {
            modules.add(alias ?? name);
            if (!found!.prefix) external.add(alias ?? name);
          }
        }
      } else if (compound.has(node.name) || /^(?:Body|MatchBody|StatementGroup)$/.test(node.name)) bind(node);
      const definition = node.name === 'DecoratedStatement' ? node.lastChild : node;
      if (definition && /^(?:Function|Class)Definition$/.test(definition.name)) {
        const name = definition.getChild('VariableName');
        if (name) owned.add(text(name));
      } else if (node.name === 'AssignStatement') {
        const created = /^(?:Array|Dictionary|Set)Expression$/.test(node.lastChild?.name ?? '');
        for (const item of targets(node))
          bound(item, source, (name) => (created ? owned : aliases).add(name));
      }
    }
  })(root);
  for (const name of [...aliases, ...modules, ...external]) owned.delete(name);
  statements(root, { refs: new Set(), print: '' });

  const initializer = /(?:^|\/)__init__\.pyi?$/.test(path);
  for (const { node, item, slot, prefix, print } of loaded) {
    const { name, alias } = item;
    const binding = bindingOf(prefix, name);
    const local =
      name === '*' ? '*' : (alias ?? (!prefix && name.includes('.') ? name.replaceAll('.', '/') : name));
    const names: Binding[] = [{ ...binding, local, ...(name === '*' ? { as: '*' } : {}) }];
    // An import that nothing uses is there to run the module, or to pass on a
    // name when it is in a package initializer.
    const unused = name === '*' || (prefix !== '__future__' && !mentioned.has(alias ?? name.split('.')[0]));
    if (unused && (!initializer || /^\.*$/.test(prefix))) {
      names.push({ name: '', local: '@' + slot });
      printed?.([print, prefix, name, alias ?? ''].join('\0'));
      units.push({
        names: [],
        refs: ['@' + slot],
        statement: true,
        start: lineAt(node.from),
        end: lineAt(node.from),
      });
    }
    bindings[slot] = names;
  }

  const exports: Usage['exports'] = [];
  for (const name of top) {
    if (!main.has(name) || units.some((unit) => unit.names.includes(name) && unit.names[0] !== '__main__'))
      exports.push([name, name]);
    for (const parts of dotted.get(name) ?? []) exports.push([name, parts.join('/')]);
  }
  return { usage: { units, exports, ...(open ? { open: true as const } : {}) } satisfies Usage, bindings };
}
