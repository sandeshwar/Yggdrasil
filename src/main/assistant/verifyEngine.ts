import { posix } from 'node:path';
import ts from 'typescript';
import variant from '@jitl/quickjs-wasmfile-release-sync';
import { newQuickJSWASMModuleFromVariant } from 'quickjs-emscripten-core';
import type { VerificationOutcome, VerificationResult } from '../../shared/verification.js';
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

// This resolver is a map lookup only. Never fall back to Node resolution.
function lookup(modules: Map<string, string>, packages: Map<string, string>, from: string, spec: string) {
  let path = packages.get(spec) ?? spec;
  if (spec.startsWith('./') || spec.startsWith('../')) {
    path = posix.join(posix.dirname(from), spec);
    if (path.split('/')[0] !== from.split('/')[0]) return;
  }
  if (modules.has(path)) return path;
  const substitute = path.replace(/\.([cm]?)js(x?)$/, '.$1ts$2');
  if (modules.has(substitute)) return substitute;
  for (const suffix of ['.ts', '.tsx', '.js', '.jsx', '.mts', '.mjs']) {
    if (modules.has(path + suffix)) return path + suffix;
    if (modules.has(path + '/index' + suffix)) return path + '/index' + suffix;
  }
}

function hasAsync(node: ts.Node): boolean {
  return (
    ts.isAwaitExpression(node) ||
    node.kind === ts.SyntaxKind.AsyncKeyword ||
    node.kind === ts.SyntaxKind.ImportKeyword ||
    (ts.isIdentifier(node) && node.text === 'Promise') ||
    !!ts.forEachChild(node, hasAsync)
  );
}

// Only the probe has access to assert. No host functions or objects are
// injected. Read two numbers from its module namespace, never guest objects,
// exception messages, stack traces or user-defined string conversions.
const harness = `
let __auriCount=0, __auriFailure=0;
function assert(condition) {
  ++__auriCount;
  if(condition !== true && !__auriFailure) __auriFailure=__auriCount;
}
export { __auriCount, __auriFailure };
`;

async function execute(
  input: VerificationInput,
  modules: Map<string, string>,
  probe: string,
): Promise<VerificationOutcome> {
  const packages = new Map(Object.entries(input.packages));
  const wasm = await newQuickJSWASMModuleFromVariant(Promise.resolve(variant));
  const vm = wasm.newContext();
  const rt = vm.runtime;
  try {
    rt.setMemoryLimit(16 * 1024 * 1024);
    rt.setMaxStackSize(256 * 1024);
    const deadline = performance.now() + 350;
    let timedOut = false;
    let missing = false;
    let loadedEditable = false;
    const unseen = new Set(input.files.filter((file) => file.before !== file.after).map((file) => file.path));
    rt.setInterruptHandler(() => (timedOut ||= performance.now() >= deadline));
    rt.setModuleLoader(
      (name) => {
        const code = modules.get(name);
        if (code === undefined) return { error: new Error('Missing import') };
        unseen.delete(name);
        if (input.baselineTargets?.includes(name)) loadedEditable = true;
        return code || 'export {}';
      },
      (from, spec) => {
        const path = lookup(modules, packages, from, spec);
        if (!path) {
          missing = true;
          return { error: new Error('Missing import') };
        }
        return path;
      },
    );
    const result = vm.evalCode(harness + probe, ':probe:', { type: 'module' });
    try {
      if (timedOut || performance.now() >= deadline) return error('The isolated run exceeded 350 ms.');
      if (missing) return error('An import was unavailable. Include each dependency in the selected files.');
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
      if (!count || failure === undefined) return error('Run at least one synchronous assert(condition).');
      if (failure) return { status: 'failed', message: 'Assertion ' + failure + ' failed.', diagnostics: [] };
      return {
        status: 'passed',
        message: count + (count === 1 ? ' assertion passed.' : ' assertions passed.'),
        diagnostics: [],
      };
    } finally {
      result.dispose();
    }
  } finally {
    vm.dispose();
  }
}

async function run(input: VerificationInput, side: 'before' | 'after'): Promise<VerificationOutcome> {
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
    if (probe.includes('__auri') || hasAsync(ts.createSourceFile('probe.js', probe, ts.ScriptTarget.Latest)))
      return error(
        'Use a synchronous probe without promises, dynamic imports or reserved __auri identifiers.',
      );
    return await execute(input, modules, probe);
  } catch {
    return error('The isolated runtime could not process this version.');
  }
}

export async function compareVersions(input: VerificationInput): Promise<VerificationResult> {
  validateInput(input);
  const before = await run(input, 'before');
  const after = input.baselineTargets ? error('No proposal yet.') : await run(input, 'after');
  return { before, after };
}
