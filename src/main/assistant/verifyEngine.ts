import { isBuiltin } from 'node:module';
import { posix } from 'node:path';
import ts from 'typescript';
import variant from '@jitl/quickjs-wasmfile-release-sync';
import { newQuickJSWASMModuleFromVariant } from 'quickjs-emscripten-core';
import type { VerificationOutcome, VerificationResult } from '../../shared/verification.js';
import { resolveJavaScript } from '../languages/modules.js';
import { validateInput, type VerificationInput } from './verify.js';

function error(message: string, diagnostics: string[] = []): VerificationOutcome {
  return { status: 'error', message, diagnostics };
}

function transpile(name: string, source: string, diagnostics: string[]) {
  if (!/\.[cm]?[jt]sx?$/i.test(name) || /\.d\.[cm]?ts$/i.test(name)) {
    diagnostics.push(name.slice(0, 160) + ' requires a JavaScript or TypeScript implementation.');
    return '';
  }
  const result = ts.transpileModule(source, {
    fileName: name,
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      jsx: ts.JsxEmit.React,
      verbatimModuleSyntax: true,
    },
    reportDiagnostics: true,
  });
  for (const d of result.diagnostics ?? []) {
    if (diagnostics.length >= 10) break;
    if (d.category !== ts.DiagnosticCategory.Error) continue;
    const line = d.file?.getLineAndCharacterOfPosition(d.start ?? 0);
    const location = line ? ':' + (line.line + 1) + ':' + (line.character + 1) : '';
    diagnostics.push(
      name.slice(0, 160) +
        location +
        ' TS' +
        d.code +
        ' ' +
        ts.flattenDiagnosticMessageText(d.messageText, ' ').slice(0, 256),
    );
  }
  return result.outputText;
}

// Use the index's file-before-directory order on virtual paths only. Never
// read project configuration or fall back to Node resolution.
function selectedResolver(input: VerificationInput, modules: Map<string, string>) {
  const packages = new Map(Object.entries(input.packages));
  const paths = [...modules.keys()];
  const resolve = resolveJavaScript({ paths, files: new Set(paths), readConfig: () => undefined });
  return (from: string, spec: string) => {
    // A mapped bare import requires that exact entry, without substitutions.
    const entry = packages.get(spec);
    if (entry) return modules.has(entry) ? entry : undefined;
    if (spec.includes('?')) return;
    if (from === ':probe:') {
      // Virtual repository aliases belong to the developer's probe only.
      if (!/^r\d+\/.+/.test(spec) || spec.split('/').some((part) => part === '.' || part === '..')) return;
      return resolve(from, './' + spec);
    }
    if (!spec.startsWith('./') && !spec.startsWith('../')) return;
    const target = resolve(from, spec);
    if (!target || target.split('/')[0] !== from.split('/')[0]) return;
    // A new import can name an exact selected file. An inferred target must
    // agree with the full index, even if a higher-priority file was omitted.
    const indexed = input.files.find((file) => file.path === from)?.relativeImports;
    if (indexed && target !== (indexed.get(spec) ?? posix.join(posix.dirname(from), spec))) return null;
    return target;
  };
}

function globalObject(expression: ts.Expression) {
  while (ts.isParenthesizedExpression(expression)) expression = expression.expression;
  return ts.isIdentifier(expression) && expression.text === 'globalThis';
}

function unsupportedSyntax(source: ts.SourceFile, probe = false) {
  function visit(node: ts.Node, parent: ts.Node): boolean {
    if (
      ts.isAwaitExpression(node) ||
      node.kind === ts.SyntaxKind.AsyncKeyword ||
      node.kind === ts.SyntaxKind.ImportKeyword
    )
      return true;
    if (ts.isIdentifier(node)) {
      if (probe && node.text.startsWith('__auri')) return true;
      // A property name is data. A shorthand, computed identifier or value
      // still references Promise. The guest guard catches indirect globals.
      if (node.text === 'Promise') {
        if (ts.isPropertyAssignment(parent) && parent.name === node) return false;
        if (ts.isPropertyAccessExpression(parent) && parent.name === node)
          return globalObject(parent.expression);
        return true;
      }
    }
    if (
      ts.isElementAccessExpression(node) &&
      ts.isStringLiteralLike(node.argumentExpression) &&
      node.argumentExpression.text === 'Promise' &&
      globalObject(node.expression)
    )
      return true;
    return !!ts.forEachChild(node, (child) => visit(child, node));
  }
  return visit(source, source);
}

// Label direct assert calls by position in the fixed probe. Other assertions
// must not compensate for a skipped branch or a shortened loop.
function labelAssertions(source: ts.SourceFile) {
  let text = '';
  let start = 0;
  function visit(node: ts.Node) {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'assert') {
      const offset = node.expression.getStart(source);
      text += source.text.slice(start, offset) + '__auriAt(assert,' + (offset + 1) + ')';
      start = node.expression.end;
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  return text + source.text.slice(start);
}

type Failure = { site: number; visit: number };
type RunOutcome = VerificationOutcome & { failure?: Failure };

// Only the probe has access to assert. No host functions or objects are
// injected. Read only numeric counters from its module namespace, never guest objects,
// exception messages, stack traces or user-defined string conversions.
const harness = `
const __auriVisits = { __proto__: null };
let __auriCount=0, __auriFailure=0, __auriSite=0, __auriVisit=0;
function __auriCheck(site, condition) {
  ++__auriCount;
  const visit = __auriVisits[site] = (__auriVisits[site] || 0) + 1;
  if(condition !== true && !__auriFailure) {
    __auriFailure=__auriCount;
    __auriSite=site;
    __auriVisit=visit;
  }
}
function assert(condition) { __auriCheck(0, condition); }
function __auriAt(fn, site) {
  return fn === assert ? condition => __auriCheck(site, condition) : fn;
}
export { __auriCount, __auriFailure, __auriSite, __auriVisit };
`;

// QuickJS needs its own Promise intrinsic to evaluate ES modules. Hide the
// guest-facing constructor before any imports run. Also block dynamic code
// compilation, which would bypass the syntax checks on loaded modules.
// Keep this flag in a guest closure so catching a denial cannot turn it into
// a pass. No host callbacks, error details or guest objects cross the boundary.
const synchronousOnly = `
(() => {
  let blocked = 0;
  const deny = () => { blocked = 1; throw null; };
  Object.defineProperty(globalThis, 'Promise', { get: deny, configurable: false });
  globalThis.eval = deny;
  for (const proto of [Function.prototype, Object.getPrototypeOf(function*(){})]) {
    const guarded = new Proxy(proto.constructor, { apply: deny, construct: deny });
    Object.defineProperty(proto, 'constructor', { value: guarded });
    if (proto === Function.prototype) globalThis.Function = guarded;
  }
  return () => blocked;
})()
`;

async function execute(
  input: VerificationInput,
  modules: Map<string, string>,
  probe: string,
  target?: Failure,
): Promise<RunOutcome> {
  const lookup = selectedResolver(input, modules);
  const wasm = await newQuickJSWASMModuleFromVariant(Promise.resolve(variant));
  const vm = wasm.newContext();
  const rt = vm.runtime;
  try {
    rt.setMemoryLimit(16 * 1024 * 1024);
    rt.setMaxStackSize(256 * 1024);
    const deadline = performance.now() + 350;
    let timedOut = false;
    let importError: string | undefined;
    let loadedEditable = false;
    const unseen = new Set(input.files.filter((file) => file.before !== file.after).map((file) => file.path));
    rt.setInterruptHandler(() => (timedOut ||= performance.now() >= deadline));
    rt.setModuleLoader(
      (name) => {
        const code = modules.get(name);
        if (code === undefined) return { error: new Error('Missing import') };
        // A discarded, already rejected promise leaves neither a pending
        // job nor a rejected module namespace. Enforce the synchronous subset
        // for every loaded implementation, including transitive imports.
        if (
          unsupportedSyntax(ts.createSourceFile(name, code, ts.ScriptTarget.Latest, false, ts.ScriptKind.JS))
        ) {
          importError = 'Use synchronous modules without async functions, promises or dynamic imports.';
          return { error: new Error('Unsupported asynchronous module') };
        }
        unseen.delete(name);
        if (input.baselineTargets?.includes(name)) loadedEditable = true;
        return code || 'export {}';
      },
      (from, spec) => {
        if (spec.startsWith('node:') || isBuiltin(spec)) {
          importError = 'Node built-in modules are unavailable in isolated verification.';
          return { error: new Error('Unsupported built-in') };
        }
        const path = lookup(from, spec);
        if (!path) {
          importError =
            path === null
              ? 'A relative import did not match the workspace index. Select the indexed dependency or name an exact file.'
              : 'An import was unavailable. Include each dependency in the selected files.';
          return { error: new Error('Missing import') };
        }
        return path;
      },
    );
    const coverage = '\nexport const __auriReached = __auriVisits[' + (target?.site ?? 0) + '] || 0;';
    const guard = vm.evalCode(synchronousOnly, ':setup:', { type: 'global' });
    if (guard.error) {
      guard.dispose();
      return error('Could not initialize isolated verification.');
    }
    const result = vm.evalCode(harness + probe + coverage, ':probe:', { type: 'module' });
    try {
      if (timedOut || performance.now() >= deadline) return error('The isolated run exceeded 350 ms.');
      if (importError) return error(importError);
      const blocked = vm.callFunction(guard.value, vm.undefined);
      try {
        if (blocked.error || vm.getNumber(blocked.value) !== 0)
          return error('Use synchronous modules without promises or dynamic code generation.');
      } finally {
        blocked.dispose();
      }
      if (result.error)
        return error(
          'The module or probe threw an exception, used unsupported syntax or exceeded a runtime limit.',
        );
      // Top-level await can leave an unsettled module without queued jobs.
      // Never inspect anything but a synchronous module namespace.
      const state = vm.getPromiseState(result.value);
      if (state.type !== 'fulfilled' || !state.notAPromise) {
        if (state.type === 'fulfilled') state.value.dispose();
        if (state.type === 'rejected') state.error.dispose();
        return error('Use synchronous modules only.');
      }
      if (rt.hasPendingJob()) return error('Use synchronous code only.');
      const read = (name: string) => {
        const value = vm.getProp(result.value, name);
        try {
          return vm.typeof(value) === 'number' ? vm.getNumber(value) : undefined;
        } finally {
          value.dispose();
        }
      };
      const count = read('__auriCount'),
        failure = read('__auriFailure');
      if (input.baselineTargets && !loadedEditable)
        return error('Import at least one editable file directly or through its caller.');
      if (unseen.size)
        return error(
          'Import every changed file directly or through its caller.',
          [...unseen].map((path) => 'Not loaded: ' + path.slice(0, 160)),
        );
      if (target && !failure && (read('__auriReached') ?? 0) < target.visit)
        return {
          ...error(
            'The proposal skipped the failing assertion. Review the probe and check the missing case explicitly.',
          ),
          coverageLost: true,
        };
      if (!count || failure === undefined) return error('Run at least one synchronous assert(condition).');
      if (failure) {
        const site = read('__auriSite');
        const visit = read('__auriVisit');
        // Aliases, callbacks and .call() all use site zero. A second indirect
        // call cannot establish that the original failure was exercised.
        if (!site || !Number.isSafeInteger(site) || !visit)
          return error('Call assert(condition) directly so Auri can track the failing assertion.');
        return {
          status: 'failed',
          message: 'Assertion ' + failure + ' failed.',
          diagnostics: [],
          failure: { site, visit },
        };
      }
      return {
        status: 'passed',
        message: count + (count === 1 ? ' assertion passed.' : ' assertions passed.'),
        diagnostics: [],
      };
    } finally {
      result.dispose();
      guard.dispose();
    }
  } finally {
    vm.dispose();
  }
}

async function run(
  input: VerificationInput,
  side: 'before' | 'after',
  target?: Failure,
): Promise<RunOutcome> {
  try {
    const diagnostics: string[] = [];
    const modules = new Map(input.files.map((f) => [f.path, transpile(f.path, f[side], diagnostics)]));
    const probe = input.probe.trim() ? transpile('probe.ts', input.probe, diagnostics) : '';
    if (diagnostics.length)
      return error('Source or probe could not be transpiled.', diagnostics.slice(0, 10));
    if (!input.probe.trim())
      return {
        status: 'syntax-only',
        message: 'No transpilation errors. No assertions ran.',
        diagnostics: [],
      };
    const source = ts.createSourceFile('probe.js', probe, ts.ScriptTarget.Latest);
    if (unsupportedSyntax(source, true))
      return error(
        'Use a synchronous probe without promises, dynamic imports or reserved __auri identifiers.',
      );
    return await execute(input, modules, labelAssertions(source), target);
  } catch {
    return error('The isolated runtime could not process this version.');
  }
}

export async function compareVersions(input: VerificationInput): Promise<VerificationResult> {
  validateInput(input);
  const { failure, ...before } = await run(input, 'before');
  const { failure: _unused, ...after }: RunOutcome = input.baselineTargets
    ? error('No proposal yet.')
    : await run(input, 'after', failure);
  return { before, after };
}
