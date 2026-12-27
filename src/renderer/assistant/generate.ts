import { parser } from '@lezer/javascript';
import type { SyntaxNode } from '@lezer/common';
import { scopeKey, type Scope } from '../../shared/diagnosis';
import { probeLimit } from '../../shared/verification';

export type TestTarget = {
  module: string;
  name: string;
  parameters: string[];
  examples: string[];
};
export type TestCase = { args: string; expected: string };
const identifier = /^[a-zA-Z_$][\w$]{0,127}$/;
const implementation = /\.[cm]?[jt]sx?$/i;
const declaration = /\.d\.[cm]?ts$/i;
const ts = parser.configure({ dialect: 'ts' });
const tsx = parser.configure({ dialect: 'ts jsx' });

// Parse only explicitly selected excerpts. Never evaluate source or copy a
// default parameter expression into a test. The developer supplies the oracle.
export function targets(files: Scope[]): TestTarget[] {
  const result = new Map<string, TestTarget>();
  for (const file of files) {
    const { path, text } = file;
    if (!implementation.test(path) || declaration.test(path)) continue;
    const module = scopeKey(file);
    const read = (node: SyntaxNode) => text.slice(node.from, node.to);
    const register = (fn: SyntaxNode, name?: SyntaxNode | null) => {
      const params = fn.getChild('ParamList');
      if (
        !name ||
        !params ||
        fn.getChild('async') ||
        fn.getChild('Star') ||
        !identifier.test(read(name)) ||
        read(name).includes('__auri') ||
        params.getChild('ObjectPattern') ||
        params.getChild('ArrayPattern') ||
        params.getChild('Spread')
      )
        return;
      const variables = params.getChildren('VariableDefinition');
      if (variables.length > 12 || variables.some((n) => !identifier.test(read(n)))) return;
      const parameters = variables.map(read);
      const hints = variables.map((node) => {
        let next = node.nextSibling;
        if (next?.name === 'Optional') next = next.nextSibling;
        const type = next?.name === 'TypeAnnotation' ? read(next).slice(1).trim() : '';
        return type === 'boolean'
          ? [false, true]
          : type === 'string'
            ? ['', 'sample']
            : type.endsWith('[]')
              ? [[], [0]]
              : [0, 1, -1];
      });
      const examples = [0, 1, 2].map((i) => JSON.stringify(hints.map((h) => h[i % h.length])));
      result.set(module + '/' + read(name), {
        module,
        name: read(name),
        parameters,
        examples: [...new Set(examples)],
      });
    };
    const root = (/x$/i.test(path) ? tsx : ts).parse(text).topNode;
    for (const exp of root.getChildren('ExportDeclaration')) {
      if (exp.getChild('default') || exp.getChild('declare')) continue;
      const fn = exp.getChild('FunctionDeclaration');
      if (fn?.getChild('Block')) register(fn, fn.getChild('VariableDefinition'));
      const vars = exp.getChild('VariableDeclaration');
      for (const name of vars?.getChildren('VariableDefinition') ?? []) {
        let next = name.nextSibling;
        if (next?.name === 'TypeAnnotation') next = next.nextSibling;
        if (next?.name !== 'Equals') continue;
        const value = next.nextSibling;
        if (value?.name === 'ArrowFunction' || value?.name === 'FunctionExpression') register(value, name);
      }
      if (result.size >= 64) return [...result.values()].slice(0, 64);
    }
  }
  return [...result.values()];
}

function parse(input: string, index: number) {
  if (input.length > 1024 || !input.trim())
    throw new Error('Enter 1–1,024 characters for each value in case ' + index + '.');
  try {
    return JSON.parse(input, (key, value) => {
      if (
        key === '__proto__' ||
        (typeof value === 'number' &&
          (!Number.isFinite(value) || (Number.isInteger(value) && !Number.isSafeInteger(value))))
      )
        throw new Error();
      return value;
    }) as unknown;
  } catch {
    throw new Error('Check JSON syntax and number limits in case ' + index + '.');
  }
}

// Emit JSON literals only. The scope name is quoted independently and the
// exported symbol can never contain executable source.
export function generate(target: TestTarget, cases: TestCase[]) {
  const { module, name } = target;
  const [repo, ...parts] = module.split('/');
  if (
    !identifier.test(name) ||
    name.includes('__auri') ||
    !/^r\d{1,8}$/.test(repo) ||
    !implementation.test(module) ||
    declaration.test(module) ||
    /[\x00-\x1f\\:\x7f\u202a-\u202e\u2066-\u2069]/.test(module) ||
    parts.some((part) => !part || part === '..' || part === '.')
  )
    throw new Error('Choose a named JS or TS export.');
  if (!cases.length || cases.length > 8) throw new Error('Choose one to eight cases.');
  const statements = cases.map(({ args, expected }, i) => {
    const values = parse(args, i + 1);
    if (!Array.isArray(values) || values.length > 12)
      throw new Error('Use a JSON array of up to 12 arguments in case ' + (i + 1) + '.');
    const value = parse(expected, i + 1);
    if (value !== null && typeof value === 'object')
      throw new Error('Expected values must be numbers, strings, booleans or null.');
    return 'subject(' + values.map((v) => JSON.stringify(v)).join(', ') + ') === ' + JSON.stringify(value);
  });
  const binding = 'import { ' + name + ' as subject } from ';
  const probe = [binding + JSON.stringify(module) + ';', ...statements.map((s) => 'assert(' + s + ');')].join(
    '\n',
  );
  if (probe.length > probeLimit) throw new Error('Reduce the test to ' + probeLimit + ' characters.');
  // A portable test names paths relative to its own checkout, never host paths.
  const spec = [
    "import { test } from 'node:test';",
    "import { ok } from 'node:assert/strict';",
    binding + JSON.stringify('./' + parts.map(encodeURIComponent).join('/')) + ';',
    '',
    ...statements.map(
      (s, i) => 'test(' + JSON.stringify(name + ' case ' + (i + 1)) + ', () => {\n  ok(' + s + ');\n});\n',
    ),
  ].join('\n');
  return { probe, spec };
}
