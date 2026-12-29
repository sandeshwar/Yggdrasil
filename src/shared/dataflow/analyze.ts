import ts from 'typescript';
import { createProgram, runtimeSymbol, scriptLocations, transparentExpression } from '../scriptCompiler.js';
import type { Detail } from '../platform.js';
import type { DataflowResult, Position, ValueEdge, ValueNode } from '../dataflow.js';

type Binding = { id: number; name?: string; restStart?: number; excluded?: Set<string> };
type Capture = { input?: number; output?: number };
type Signature = {
  name: string;
  parent?: Signature;
  parameters: Binding[][];
  rest: boolean;
  results: number[];
  sites: { id: number; at: ts.Node }[];
  captures: Map<number, Capture>;
};
type Callable = ts.FunctionLikeDeclaration;
const LIMIT = 2400;
const MAX_EDGES = 5000;
const limit = new Error('Data flow limit.');
const clean = (s: string) => s.slice(0, 96).replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, '');
const identifier = (name?: ts.Node) =>
  name && (ts.isIdentifier(name) || ts.isPrivateIdentifier(name)) ? name.text : undefined;

// Every fixed element (including an array hole) advances the minimum
// position. A spread may contribute zero or more elements.
function* positions(items: readonly ts.Expression[]) {
  let minimum = 0,
    spread = false;
  for (const [i, item] of items.entries()) {
    const variable = ts.isSpreadElement(item);
    spread ||= variable;
    yield { i, item, minimum, spread };
    if (!variable) minimum++;
  }
}

function targetLabel(n: ts.Node): string {
  if (ts.isPropertyAccessExpression(n))
    return (
      (n.expression.kind === ts.SyntaxKind.ThisKeyword ? 'this' : (identifier(n.expression) ?? '…')) +
      '.' +
      (identifier(n.name) ?? 'property')
    );
  return identifier(n) ?? 'dynamic';
}
function callable(n: ts.Node): n is Callable {
  return (
    ts.isArrowFunction(n) ||
    ts.isConstructorDeclaration(n) ||
    ts.isGetAccessorDeclaration(n) ||
    ts.isSetAccessorDeclaration(n) ||
    ts.isFunctionExpression(n) ||
    ts.isFunctionDeclaration(n) ||
    ts.isMethodDeclaration(n)
  );
}
function literalLabel(n: ts.Expression) {
  if (ts.isNumericLiteral(n) || ts.isBigIntLiteral(n)) return 'Number';
  if (n.kind === ts.SyntaxKind.TrueKeyword || n.kind === ts.SyntaxKind.FalseKeyword) return 'Boolean';
  if (n.kind === ts.SyntaxKind.NullKeyword) return 'null';
  if (ts.isStringLiteralLike(n)) return 'String';
  if (ts.isRegularExpressionLiteral(n)) return 'Pattern';
}
// Two passes keep lexical identity and exact call sites. Node IDs are indexes
// into one immutable response. Source snippets and literal values stay local.
export function analyze(files: Map<string, Detail>, sources: Map<string, string>, result: DataflowResult) {
  const program = createProgram(files, sources);
  const checker = program.getTypeChecker();
  const declarations = new Map<ts.Node, number>();
  const functions = new Map<ts.Node, Signature>();
  const owners = new Map<ts.Node, Signature>();
  const scopes: (Signature | undefined)[] = [];
  const expressions = new Map<ts.Expression, number>();
  const jobs: (() => void)[] = [];
  const captureJobs: (() => void)[] = [];
  const capturedWrites = new Map<number, ts.ExpressionStatement>();
  let work = 50_000;
  let capacity = LIMIT / 2;
  const tick = () => {
    if (--work < 0) throw limit;
  };
  function position(n: ts.Node): Position {
    const file = n.getSourceFile();
    return { path: file.fileName.slice(1), ...scriptLocations(file).positionAt(n.getStart(file)) };
  }
  function scope(n: ts.Node) {
    for (let p = n.parent; p; p = p.parent) {
      tick();
      const fn = owners.get(p);
      if (fn) return fn;
    }
  }
  function node(n: ts.Node, kind: ValueNode['kind'], label: string, owner = scope(n)) {
    const id = result.nodes.length;
    if (id >= capacity) throw limit;
    scopes[id] = owner;
    result.nodes.push({
      id,
      kind,
      label: clean(label),
      owner: clean(owner?.name ?? 'module'),
      ...position(n),
    });
    return id;
  }
  function field(action: 'put' | 'take', key: string | undefined): ValueEdge['field'] {
    // Keys are identifiers or constant array positions, never string literal contents.
    return key && key.length <= 96 ? { action, key } : undefined;
  }
  function without(keys: Set<string>): ValueEdge['field'] {
    if (!keys.size) return;
    // Keep the projection bounded and expose only static identifier keys.
    if (keys.size > 96 || [...keys].some((key) => key.length > 96)) {
      result.truncated = true;
      return;
    }
    return { action: 'exclude', keys: [...keys] };
  }
  function bindingField(binding: Binding): ValueEdge['field'] {
    if (binding.excluded) return without(binding.excluded);
    return binding.restStart === undefined
      ? field('take', binding.name)
      : { action: 'slice', start: binding.restStart };
  }
  function positionField(offset: number, spread: boolean): ValueEdge['field'] {
    return spread ? { action: 'putFrom', minimum: Math.max(0, offset) } : field('put', String(offset));
  }
  function link(
    from: number,
    to: number,
    kind: ValueEdge['kind'],
    at: ts.Node,
    site?: number,
    field?: ValueEdge['field'],
  ) {
    if (result.edges.length >= MAX_EDGES) throw limit;
    result.edges.push({
      from,
      to,
      kind,
      ...position(at),
      ...(site === undefined ? {} : { site }),
      ...(field ? { field } : {}),
    });
  }
  function resolve<T>(n: ts.Expression, lookup: Map<ts.Node, T>): T | undefined {
    const local = lookup.get(n);
    if (local !== undefined) return local;
    if (!ts.isIdentifier(n) && !ts.isPropertyAccessExpression(n)) return;
    const bound = runtimeSymbol(n, checker);
    if (!bound) return;
    let found: T | undefined;
    for (const decl of bound.declarations ?? []) {
      tick();
      const item = lookup.get(decl);
      if (item === undefined) continue;
      if (found !== undefined && found !== item) return;
      found = item;
    }
    return found;
  }
  // Captured reads are implicit arguments and writes are implicit results.
  // Use the exact call site so both walks preserve the outer invocation.
  function capture(
    binding: number,
    at: ts.Node,
    fn: Signature | undefined,
    kind: keyof Capture,
  ): number | undefined {
    const owner = scopes[binding];
    if (fn === owner) return binding;
    // An escaped closure has no known enclosing invocation here.
    let parent = fn?.parent;
    while (parent && parent !== owner) {
      tick();
      parent = parent.parent;
    }
    if (!fn || !parent) {
      result.truncated = true;
      return;
    }
    const slots: Capture = fn.captures.get(binding) ?? {};
    if (slots[kind] !== undefined) return slots[kind];
    const local = node(at, kind, 'capture · ' + result.nodes[binding].label, fn);
    slots[kind] = local;
    fn.captures.set(binding, slots);
    // Calls can occur after the captured use. Propagate through intermediate
    // callers only once per binding, including recursive closures.
    captureJobs.push(() => {
      // An incoming value may be a previous invocation's write. Keep
      // possible inputs, but don't claim to know the order of those calls.
      if (fn.sites.length > 1 && slots.input !== undefined && slots.output !== undefined)
        result.truncated = true;
      if (!fn.sites.length) {
        if (kind === 'input') link(binding, local, 'initialize', at);
        else link(local, binding, 'write', at);
      }
      for (const site of fn.sites) {
        tick();
        const outer = capture(binding, site.at, scopes[site.id], kind);
        if (outer === undefined) continue;
        if (kind === 'input') link(outer, local, 'argument', site.at, site.id);
        else link(local, outer, 'result', site.at, site.id);
      }
    });
    return local;
  }
  function bindingFor(ref: ts.Expression, assignment?: ts.Expression) {
    const id = resolve(ref, declarations);
    if (id === undefined || !scopes[id]) return id;
    const fn = scope(ref);
    if (fn === scopes[id]) return id;
    if (assignment) {
      const output = capture(id, ref, fn, 'output');
      let statement = assignment.parent;
      while (ts.isParenthesizedExpression(statement)) {
        tick();
        statement = statement.parent;
      }
      if (output !== undefined && ts.isExpressionStatement(statement) && ts.isBlock(statement.parent))
        capturedWrites.set(output, statement);
      return output;
    }
    // A standalone assignment in an enclosing block has already run on
    // reaching this read. Stay in the current invocation: routing through
    // the outer binding would let the value re-enter at another call site.
    const output = fn?.captures.get(id)?.output;
    if (output !== undefined) {
      const write = capturedWrites.get(output);
      if (write && write.end <= ref.pos) {
        for (let parent = ref.parent; parent; parent = parent.parent) {
          tick();
          if (parent === write.parent) return output;
          if (callable(parent)) break;
        }
      }
    }
    return capture(id, ref, fn, 'input');
  }
  function declare(
    d: ts.VariableDeclaration | ts.BindingElement | ts.ParameterDeclaration,
    kind: 'binding' | 'parameter',
    name?: string,
  ): Binding[] {
    const { initializer, name: pattern } = d;
    const entries: Binding[] = [];
    if (ts.isIdentifier(pattern)) {
      const id = node(pattern, kind, pattern.text);
      declarations.set(d, id);
      entries.push({ id, name });
    } else {
      for (const [index, item] of pattern.elements.entries()) {
        tick();
        if (!ts.isBindingElement(item)) continue;
        const prop =
          name ??
          (item.dotDotDotToken
            ? undefined
            : ts.isObjectBindingPattern(pattern)
              ? identifier(item.propertyName ?? item.name)
              : String(index));
        const bindings = declare(item, kind, prop);
        if (item.dotDotDotToken && ts.isIdentifier(item.name) && name === undefined) {
          // Rest creates a new array starting at zero or a new object
          // without the keys already consumed by the preceding bindings.
          if (ts.isArrayBindingPattern(pattern)) bindings[0].restStart = index;
          else bindings[0].excluded = new Set(entries.flatMap((entry) => entry.name ?? []));
        }
        entries.push(...bindings);
      }
    }
    if (initializer) {
      jobs.push(() => {
        const source = value(initializer);
        for (const e of entries)
          link(
            source,
            e.id,
            ts.isVariableDeclaration(d) ? 'initialize' : 'default',
            initializer,
            undefined,
            ts.isBindingElement(d) ? undefined : bindingField(e),
          );
      });
    }
    return entries;
  }
  function register(n: Callable, outer?: Signature): Signature {
    const parent = n.parent;
    const container =
      ts.isVariableDeclaration(parent) || ts.isPropertyAssignment(parent) || ts.isPropertyDeclaration(parent)
        ? parent
        : undefined;
    const name = ts.isConstructorDeclaration(n)
      ? 'constructor'
      : ts.isGetAccessorDeclaration(n)
        ? 'get ' + (identifier(n.name) ?? 'property')
        : ts.isSetAccessorDeclaration(n)
          ? 'set ' + (identifier(n.name) ?? 'property')
          : (identifier(n.name) ??
            identifier(container?.name) ??
            (ts.isFunctionDeclaration(n) ? 'default' : 'callback'));
    const fn: Signature = {
      name,
      parent: outer,
      parameters: [],
      rest: false,
      results: [],
      sites: [],
      captures: new Map(),
    };
    owners.set(n, fn);
    // Scope parameters and writes in accessors and constructors without
    // treating their implicit invocations as ordinary function calls.
    if (!ts.isConstructorDeclaration(n) && !ts.isGetAccessorDeclaration(n) && !ts.isSetAccessorDeclaration(n))
      functions.set(n, fn);
    if (container && container.initializer === n) functions.set(container, fn);
    if (ts.isExportAssignment(parent)) functions.set(parent, fn);
    for (const p of n.parameters) {
      if (identifier(p.name) === 'this') continue;
      fn.parameters.push(declare(p, 'parameter'));
      fn.rest ||= !!p.dotDotDotToken;
    }
    return fn;
  }
  function returned(expr: ts.Expression, fn: Signature, at: ts.Node) {
    const id = node(at, 'return', 'return · ' + fn.name);
    fn.results.push(id);
    jobs.push(() => link(value(expr), id, 'return', expr));
  }
  function collect(n: ts.Node, owner?: Signature) {
    tick();
    if (ts.isTypeNode(n) || ts.isImportDeclaration(n)) return;
    if (callable(n)) {
      if (!n.body) return;
      owner = register(n, owner);
      if (ts.isArrowFunction(n) && !ts.isBlock(n.body)) returned(n.body, owner, n.body);
    } else if (ts.isFunctionLike(n)) {
      // Ignore signatures without a concrete implementation.
      owner = undefined;
    }
    if (ts.isVariableDeclaration(n)) {
      const bindings = declare(n, 'binding');
      const statement = n.parent.parent;
      if (ts.isForOfStatement(statement) || ts.isForInStatement(statement))
        jobs.push(() => {
          for (const item of bindings)
            link(value(statement.expression), item.id, 'read', statement.expression);
        });
    } else if (ts.isReturnStatement(n) && owner && n.expression) {
      returned(n.expression, owner, n);
    } else if (
      ts.isCallExpression(n) ||
      ts.isNewExpression(n) ||
      ts.isExpressionStatement(n) ||
      ts.isJsxElement(n) ||
      ts.isJsxSelfClosingElement(n)
    ) {
      jobs.push(() => {
        value(ts.isExpressionStatement(n) ? n.expression : n);
      });
    } else if (ts.isThrowStatement(n) || ts.isExportAssignment(n)) {
      jobs.push(() =>
        link(
          value(n.expression),
          node(n, 'output', ts.isThrowStatement(n) ? 'throw' : 'export'),
          ts.isThrowStatement(n) ? 'throw' : 'write',
          n,
        ),
      );
    } else if (
      ts.isIfStatement(n) ||
      ts.isWhileStatement(n) ||
      ts.isDoStatement(n) ||
      ts.isSwitchStatement(n)
    ) {
      jobs.push(() =>
        link(
          value(n.expression),
          node(n, 'branch', ts.isIfStatement(n) ? 'if' : ts.isSwitchStatement(n) ? 'switch' : 'loop'),
          'test',
          n.expression,
        ),
      );
    } else if (ts.isForStatement(n)) {
      for (const test of [n.initializer, n.condition, n.incrementor])
        if (test && ts.isExpression(test))
          jobs.push(() => {
            value(test);
          });
    }
    ts.forEachChild(n, (child) => collect(child, owner));
  }
  function call(expr: ts.CallExpression | ts.NewExpression) {
    const callee = expr.expression;
    const fn = ts.isCallExpression(expr) ? resolve(callee, functions) : undefined;
    const id = node(expr, fn ? 'call' : 'external', targetLabel(callee) + '()');
    fn?.sites.push({ id, at: expr });
    expressions.set(expr, id);
    if (!fn && ts.isPropertyAccessExpression(callee))
      link(value(callee.expression), id, 'external', callee.expression);
    if (!fn && ts.isIdentifier(callee)) {
      const receiver = bindingFor(callee);
      if (receiver !== undefined) link(receiver, id, 'external', callee);
    }
    for (const { i, item: arg, minimum, spread } of positions(expr.arguments ?? [])) {
      const source = value(arg);
      if (!fn) link(source, id, 'external', arg);
      else {
        const slot = fn.rest ? Math.min(i, fn.parameters.length - 1) : i;
        if (spread && !fn.rest) {
          result.truncated = true;
          continue;
        }
        if (spread && i < fn.parameters.length - 1) {
          result.truncated = true;
          continue;
        }
        const rest = fn.rest && slot === fn.parameters.length - 1;
        for (const param of fn.parameters[slot] ?? []) {
          if (!rest) link(source, param.id, 'argument', arg, id, bindingField(param));
          else {
            // A spread can be empty, but cannot replace a fixed argument
            // before it. Rebase that lower bound for a destructured tail.
            const offset = minimum - slot - (param.restStart ?? 0);
            if (!spread && offset < 0) continue;
            if (param.name !== undefined) {
              if (spread ? Number(param.name) < offset : param.name !== String(offset)) continue;
              link(source, param.id, 'argument', arg, id);
            } else {
              link(source, param.id, 'argument', arg, id, positionField(offset, spread));
            }
          }
        }
      }
    }
    for (const ret of fn?.results ?? []) link(ret, id, 'result', expr, id);
    return id;
  }
  function jsx(expr: ts.JsxElement | ts.JsxSelfClosingElement | ts.JsxFragment) {
    const tag = ts.isJsxElement(expr)
      ? expr.openingElement
      : ts.isJsxSelfClosingElement(expr)
        ? expr
        : undefined;
    const id = node(expr, 'render', tag ? '<' + targetLabel(tag.tagName) + '>' : 'Fragment');
    expressions.set(expr, id);
    const fn =
      tag &&
      !ts.isJsxNamespacedName(tag.tagName) &&
      (!ts.isIdentifier(tag.tagName) || !/^[a-z]/.test(tag.tagName.text))
        ? resolve(tag.tagName, functions)
        : undefined;
    fn?.sites.push({ id, at: expr });
    function prop(at: ts.Node, source: number, name?: string) {
      if (!fn) {
        link(source, id, 'display', at);
        return;
      }
      for (const binding of fn.parameters[0] ?? []) {
        tick();
        if (name && (binding.excluded?.has(name) || (binding.name && name !== binding.name))) continue;
        const projection = !name ? bindingField(binding) : binding.name ? undefined : field('put', name);
        link(source, binding.id, 'argument', at, id, projection);
      }
    }
    for (const attr of tag?.attributes.properties ?? []) {
      if (ts.isJsxSpreadAttribute(attr)) prop(attr, value(attr.expression));
      else {
        const init = attr.initializer;
        if (init && ts.isJsxExpression(init) && !init.expression) continue;
        const content = init && ts.isJsxExpression(init) ? init.expression : init;
        prop(attr, content ? value(content) : node(attr, 'literal', 'Boolean'), identifier(attr.name));
      }
    }
    if (!ts.isJsxSelfClosingElement(expr))
      for (const child of expr.children) {
        if (ts.isJsxExpression(child)) {
          if (child.expression) prop(child, value(child.expression), 'children');
        } else if (ts.isJsxText(child)) {
          if (child.text.trim()) prop(child, node(child, 'literal', 'Text'), 'children');
        } else prop(child, value(child), 'children');
      }
    for (const ret of fn?.results ?? []) link(ret, id, 'result', expr, id);
    return id;
  }
  function compute(
    expr: ts.Expression,
    label: string,
    inputs: readonly ts.Expression[],
    kind: ValueEdge['kind'] = 'compute',
  ) {
    const id = node(expr, 'operation', label);
    for (const input of inputs) link(value(input), id, kind, input);
    return id;
  }
  // In assignment position the parser represents patterns as literals.
  // Project each write separately and route captured targets through the
  // same output bindings as plain assignments. The expression returns its RHS.
  function unpack(
    pattern: ts.ObjectLiteralExpression | ts.ArrayLiteralExpression,
    source: number,
    assignment: ts.Expression,
  ) {
    function write(target: ts.Expression, projection: ValueEdge['field'], fallback?: ts.Expression) {
      tick();
      while (transparentExpression(target)) target = target.expression;
      if (ts.isBinaryExpression(target) && target.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
        fallback = target.right;
        target = target.left;
      }
      const nested =
        ts.isObjectLiteralExpression(target) || ts.isArrayLiteralExpression(target) ? target : undefined;
      const id = node(target, 'write', nested ? 'Unpack' : targetLabel(target) + ' ←');
      link(source, id, 'write', target, undefined, projection);
      if (fallback) link(value(fallback), id, 'default', fallback);
      if (nested) return unpack(nested, id, assignment);
      const binding = bindingFor(target, assignment);
      if (binding === undefined) result.truncated = true;
      else link(id, binding, 'write', target);
    }
    if (ts.isArrayLiteralExpression(pattern)) {
      for (const [index, item] of pattern.elements.entries()) {
        if (ts.isOmittedExpression(item)) continue;
        if (ts.isSpreadElement(item)) write(item.expression, { action: 'slice', start: index });
        else write(item, field('take', String(index)));
      }
      return;
    }
    const consumed = new Set<string>();
    for (const item of pattern.properties) {
      if (ts.isSpreadAssignment(item)) {
        write(item.expression, without(consumed));
      } else if (ts.isPropertyAssignment(item) || ts.isShorthandPropertyAssignment(item)) {
        const key = identifier(item.name);
        if (key) consumed.add(key);
        const projection = field('take', key);
        if (!projection) result.truncated = true;
        if (ts.isShorthandPropertyAssignment(item))
          write(item.name, projection, item.objectAssignmentInitializer);
        else write(item.initializer, projection);
      }
    }
  }
  function assign(expr: ts.Expression, ref: ts.Expression, rhs?: ts.Expression, compound = true) {
    if (!compound && rhs && (ts.isObjectLiteralExpression(ref) || ts.isArrayLiteralExpression(ref))) {
      const source = value(rhs);
      unpack(ref, source, expr);
      return source;
    }
    const id = node(expr, 'write', targetLabel(ref) + ' ←');
    const binding = bindingFor(ref, expr);
    if (rhs) link(value(rhs), id, 'write', rhs);
    if (compound) link(value(ref), id, 'compute', ref);
    if (binding !== undefined) link(id, binding, 'write', ref);
    return id;
  }
  function expression(expr: ts.Expression): number {
    if (ts.isIdentifier(expr)) return bindingFor(expr) ?? node(expr, 'input', expr.text);
    const label = literalLabel(expr);
    if (label) return node(expr, 'literal', label);
    if (ts.isCallExpression(expr) || ts.isNewExpression(expr)) return call(expr);
    if (ts.isJsxElement(expr) || ts.isJsxSelfClosingElement(expr) || ts.isJsxFragment(expr)) return jsx(expr);
    if (transparentExpression(expr)) return value(expr.expression);
    if (ts.isPropertyAccessExpression(expr) || ts.isElementAccessExpression(expr)) {
      const named = ts.isPropertyAccessExpression(expr);
      const bound = named ? bindingFor(expr) : undefined;
      if (bound !== undefined) return bound;
      const id = node(expr, 'operation', named ? targetLabel(expr) : 'Read item');
      const key = named
        ? identifier(expr.name)
        : ts.isNumericLiteral(expr.argumentExpression)
          ? expr.argumentExpression.text
          : undefined;
      link(value(expr.expression), id, 'read', expr, undefined, field('take', key));
      if (!named && key === undefined)
        link(value(expr.argumentExpression), id, 'read', expr.argumentExpression);
      return id;
    }
    if (ts.isBinaryExpression(expr)) {
      const op = expr.operatorToken.kind;
      if (op >= ts.SyntaxKind.FirstAssignment && op <= ts.SyntaxKind.LastAssignment)
        return assign(expr, expr.left, expr.right, op !== ts.SyntaxKind.EqualsToken);
      if (op === ts.SyntaxKind.CommaToken) {
        value(expr.left);
        return value(expr.right);
      }
      return compute(expr, ts.tokenToString(op) ?? 'Binary operation', [expr.left, expr.right]);
    }
    if (ts.isPrefixUnaryExpression(expr) || ts.isPostfixUnaryExpression(expr)) {
      if (expr.operator === ts.SyntaxKind.PlusPlusToken || expr.operator === ts.SyntaxKind.MinusMinusToken)
        return assign(expr, expr.operand);
      return compute(expr, ts.tokenToString(expr.operator) ?? 'Unary operation', [expr.operand]);
    }
    if (ts.isConditionalExpression(expr))
      return compute(expr, 'Conditional', [expr.condition, expr.whenTrue, expr.whenFalse]);
    if (ts.isTemplateExpression(expr))
      return compute(
        expr,
        'Interpolate text',
        expr.templateSpans.map((s) => s.expression),
      );
    if (ts.isArrayLiteralExpression(expr)) {
      const id = node(expr, 'operation', 'Build array');
      for (const { item, minimum, spread } of positions(expr.elements)) {
        if (!ts.isOmittedExpression(item))
          link(value(item), id, 'compute', item, undefined, positionField(minimum, spread));
      }
      return id;
    }
    if (ts.isObjectLiteralExpression(expr)) {
      const id = node(expr, 'operation', 'Build object');
      for (const p of expr.properties) {
        if (ts.isShorthandPropertyAssignment(p) || ts.isPropertyAssignment(p)) {
          const input = ts.isPropertyAssignment(p) ? p.initializer : p.name;
          link(value(input), id, 'compute', input, undefined, field('put', identifier(p.name)));
        } else if (ts.isSpreadAssignment(p))
          link(value(p.expression), id, 'compute', p, undefined, { action: 'spread' });
      }
      return id;
    }
    if (ts.isAwaitExpression(expr) || ts.isSpreadElement(expr) || ts.isTypeOfExpression(expr))
      return compute(
        expr,
        ts.isAwaitExpression(expr) ? 'await' : ts.isTypeOfExpression(expr) ? 'typeof' : 'Spread',
        [expr.expression],
      );
    if (ts.isFunctionExpression(expr) || ts.isArrowFunction(expr)) return node(expr, 'input', 'Function');
    if (expr.kind === ts.SyntaxKind.ThisKeyword) return node(expr, 'input', 'this');
    return node(expr, 'input', 'Other expression');
  }
  function value(expr: ts.Expression): number {
    tick();
    const cached = expressions.get(expr);
    if (cached !== undefined) return cached;
    const id = expression(expr);
    expressions.set(expr, id);
    return id;
  }
  const trees = [...sources.keys()].map((path) => program.getSourceFile('/' + path));
  // Skip broken trees to avoid presenting parser recovery as lexical evidence.
  // Processing declaration and edge work separately keeps the root file useful
  // even when a large dependency would otherwise exhaust the node allowance.
  try {
    for (const tree of trees) {
      if (!tree || program.getSyntacticDiagnostics(tree).length) {
        result.truncated = true;
        result.notice = 'Some source files contain syntax errors and were skipped.';
        continue;
      }
      collect(tree);
    }
  } catch (error) {
    if (error !== limit) throw error;
    result.truncated = true;
  }
  work = 50_000;
  capacity = LIMIT;
  try {
    for (const job of jobs) job();
    for (const connect of captureJobs) connect();
  } catch (error) {
    if (error !== limit) throw error;
    result.truncated = true;
  }
}
