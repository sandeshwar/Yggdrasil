import { describe, expect, it } from 'vitest';
import { compareVersions } from '../main/assistant/verifyEngine.js';
import { validateInput, verify } from '../main/assistant/verify.js';

const file = {
  path: 'r1/src/price.ts',
  before: 'export const price = (n:number) => n+n;',
  after: 'export const price = (n:number) => n*n;',
};
const run = (probe: string) => compareVersions({ files: [file], probe, packages: {} });
const probe = "import {price} from 'r1/src/price'; assert(price(4) === 16);";

describe('Auri isolated verification', () => {
  it.each([
    'if (n === 8) assert(n === 16); else assert(n > 0);',
    'for (const value of n === 8 ? [0, n] : [0]) assert(value === 0); assert(n > 0);',
    'const ok = assert; if (n === 8) assert(false); else ok(true);',
  ])('flags a skipped failing assertion even if other checks pass: %s', async (checks) => {
    const result = await run("import {price} from 'r1/src/price'; const n = price(4); " + checks);
    expect(result.before.status).toBe('failed');
    expect(result.after).toMatchObject({ status: 'error', coverageLost: true });
    expect(result.after.message).toMatch(/skipped the failing assertion/);
  });
  it.each(['const ok = assert; ok(false)', '[false].forEach(assert)', 'assert.call(null, false)'])(
    'cannot match a failing indirect call to another indirect assertion: %s',
    async (indirect) => {
      const result = await run(
        "import {price} from 'r1/src/price'; if(price(4)===8) {" +
          indirect +
          '} else {assert.call(null, true)}',
      );
      expect(result.before.status).toBe('error');
      expect(result.before.message).toMatch(/directly/);
    },
  );
  it('keeps internal assertion locations out of both verdicts', async () => {
    const result = await run("import {price} from 'r1/src/price'; assert(price(4)===0);");
    const failed = { status: 'failed', message: 'Assertion 1 failed.', diagnostics: [] };
    expect(result).toEqual({ before: failed, after: failed });
  });
  it('allows fewer unrelated checks when the failing assertion still runs', async () => {
    const result = await run(
      "import {price} from 'r1/src/price'; const n=price(4); if(n===8) assert(n>0); assert(n===16);",
    );
    expect(result.before.message).toBe('Assertion 2 failed.');
    expect(result.after).toMatchObject({ status: 'passed', message: '1 assertion passed.' });
  });
  it.each(['path', 'events', 'node:path', 'node:events'])(
    'does not substitute a linked module for the built-in %s',
    async (specifier) => {
      const caller = "import {price} from '" + specifier + "'; export const total = price(4)";
      const result = await compareVersions({
        files: [file, { path: 'r0/order.ts', before: caller, after: caller }],
        probe: "import {total} from 'r0/order'; assert(total === 16);",
        packages: { [specifier.replace(/^node:/, '')]: file.path },
      });
      for (const outcome of [result.before, result.after]) {
        expect(outcome.status).toBe('error');
        expect(outcome.message).toMatch(/built-in/);
      }
    },
  );
  it.each(['r1', 'r1/index', 'r1/index.js'])(
    'never treats source import %s as a virtual repository path',
    async (specifier) => {
      const caller = "import {price} from '" + specifier + "'; export const total = price(4)";
      const result = await compareVersions({
        files: [
          { ...file, path: 'r1/index.ts' },
          { path: 'r0/order.ts', before: caller, after: caller },
        ],
        probe: "import {total} from 'r0/order'; assert(total === 16);",
        packages: {},
      });
      expect(result.before.status).toBe('error');
      expect(result.after.status).toBe('error');
    },
  );
  it('requires an explicit path for virtual probe imports and honors mapped packages named like aliases', async () => {
    const files = [{ path: 'r1/index.js', before: 'export const n=1', after: 'export const n=2' }];
    const bare = "import {n} from 'r1'; assert(n===2)";
    expect((await compareVersions({ files, probe: bare, packages: {} })).after.status).toBe('error');
    for (const result of [
      await compareVersions({ files, probe: bare, packages: { r1: 'r1/index.js' } }),
      await compareVersions({ files, probe: "import {n} from 'r1/index'; assert(n===2)", packages: {} }),
    ]) {
      expect(result).toMatchObject({ before: { status: 'failed' }, after: { status: 'passed' } });
    }
  });
  it('does not substitute a selected TypeScript sibling for an unselected package export', async () => {
    const result = await compareVersions({
      files: [file],
      probe: "import {price} from 'my-lib'; assert(price(4) === 16);",
      packages: { 'my-lib': 'r1/src/price.js' },
    });
    expect(result.before.status).toBe('error');
    expect(result.after.status).toBe('error');
  });
  it.each(['fee.tsx', 'fee.js', 'fee.jsx', 'fee.mts', 'fee.mjs'])(
    'loads %s before fee/index.ts and requires the actual dependency to change',
    async (name) => {
      const caller = "import {fee} from './fee'; export const total = fee(4);";
      const check = (edit: string) =>
        compareVersions({
          files: [
            { path: 'r0/cart.ts', before: caller, after: caller },
            ...[name, 'fee/index.ts'].map((path) => ({
              path: 'r0/' + path,
              before: 'export const fee = n => n+n;',
              after: path === edit ? 'export const fee = n => n*n;' : 'export const fee = n => n+n;',
            })),
          ],
          probe: "import {total} from 'r0/cart'; assert(total === 16);",
          packages: {},
        });
      const wrong = await check('fee/index.ts');
      for (const outcome of [wrong.before, wrong.after])
        expect(outcome).toMatchObject({ status: 'error', diagnostics: ['Not loaded: r0/fee/index.ts'] });
      expect(await check(name)).toMatchObject({ before: { status: 'failed' }, after: { status: 'passed' } });
    },
  );
  it('keeps relative imports within the importing repository', async () => {
    const caller = "export {price} from '../r1/src/price';";
    const result = await compareVersions({
      files: [file, { path: 'r0/order.ts', before: caller, after: caller }],
      probe: "import {price} from 'r0/order'; assert(price(4) === 16);",
      packages: {},
    });
    expect(result).toMatchObject({ before: { status: 'error' }, after: { status: 'error' } });
  });
  it('reproduces the failure through a caller and two unchanged modules', async () => {
    const caller = "import {price} from '@acme/lib'; export function total(qty:number){return price(qty)+1}";
    const entry = "export {price} from './price.js';";
    const result = await compareVersions({
      files: [
        file,
        { path: 'r1/src/index.ts', before: entry, after: entry },
        { path: 'r0/order.ts', before: caller, after: caller },
      ],
      probe:
        "import {total} from 'r0/order'; const n:number=4; assert(total(1) > 0); assert(total(n) === 17,'wrong total');",
      packages: { '@acme/lib': 'r1/src/index.ts' },
    });
    expect(result.before).toMatchObject({ status: 'failed', message: 'Assertion 2 failed.' });
    expect(result.after).toMatchObject({ status: 'passed', message: '2 assertions passed.' });
  });
  it('requires each revision to load every changed module', async () => {
    const dependency = { path: 'r1/src/tax.ts', before: 'export const tax=0;', after: 'export const tax=2;' };
    const price = { ...file, after: "import {tax} from './tax'; export const price=(n:number)=>n*3+tax*2;" };
    const result = await compareVersions({ files: [price, dependency], probe, packages: {} });
    expect(result.before).toMatchObject({ status: 'error', diagnostics: ['Not loaded: r1/src/tax.ts'] });
    expect(result.after.status).toBe('passed');
    const both = await compareVersions({
      files: [price, dependency],
      probe: "import 'r1/src/tax';" + probe,
      packages: {},
    });
    expect(both.before.status).toBe('failed');
    expect(both.after.status).toBe('passed');
  });
  it('compares parser diagnostics without executing code', async () => {
    const result = await compareVersions({
      files: [{ ...file, before: 'while(true){}', after: 'const x = ;' }],
      probe: '',
      packages: {},
    });
    expect(result.before.status).toBe('syntax-only');
    expect(result.after.status).toBe('error');
    expect(result.after.diagnostics[0]).toMatch(/r1\/src\/price.ts:1:\d+ TS/);
  });
  it('isolates the guest from Node, network and prior runs', async () => {
    const result = await run(`import 'r1/src/price';
      assert(typeof process==='undefined'&&typeof require==='undefined'&&typeof fetch==='undefined');
      assert(typeof Buffer==='undefined'&&typeof window==='undefined'&&typeof WebAssembly==='undefined');
      assert(typeof globalThis.prior==='undefined');globalThis.prior=true;`);
    expect(result.before.status).toBe('passed');
    expect(result.after.status).toBe('passed');
  });
  it.each([
    ['({Promise:8}).Promise', '16'],
    ['({"Promise":8})["Promise"]', '16'],
    ['8', '({Promise:16}).Promise'],
    ["'__auri8'", "'__auri16'"],
  ])('allows synchronous data %s compared with %s', async (value, expected) => {
    const before = 'export const lookup = () => ' + value;
    const result = await compareVersions({
      files: [{ path: 'r0/config.ts', before, after: before.replace('8', '16') }],
      probe: "import {lookup} from 'r0/config'; assert(lookup() === " + expected + ');',
      packages: {},
    });
    expect(result).toMatchObject({ before: { status: 'failed' }, after: { status: 'passed' } });
  });
  it.each(['node:fs', '/etc/passwd', 'https://example.org/file', './r1/src/price'])(
    'denies %s',
    async (name) => {
      expect((await run(`import '${name}';` + probe)).after.status).toBe('error');
    },
  );
  it.each([
    "import 'r1/src/price'; if(false)assert(true);",
    'assert(true);',
    probe + 'await 1;',
    probe + 'Promise.resolve(1);',
    probe + '__auriFailure = 0;',
    probe + '\\u005f_auriFailure = 0;',
    probe + 'new ArrayBuffer(32 * 1024 * 1024);',
    probe + 'throw new Error("secret");',
  ])('does not certify %s', async (code) => {
    const { after } = await run(code);
    expect(after.status, after.message).toBe('error');
    expect(after.message).not.toContain('secret');
  });
  it.each([
    'Promise.reject("private error");',
    'function unused() { Promise.resolve(8); }',
    'function unused() { return {Promise: Promise.resolve(8)}; }',
    'function unused() { globalThis.Promise.resolve(8); }',
    'function unused() { globalThis["Promise"].resolve(8); }',
    'function unused() { import("./missing"); }',
    'const host = globalThis; try { host.Promise.resolve(8); } catch {}',
    'async function initialize(){throw Error("private error")} initialize();',
    'globalThis["Promise"].reject("private error");',
    'const {"Promise": Task} = globalThis; Task.reject("private error");',
    'Reflect.get(globalThis, "Prom"+"ise").reject("private error");',
    'try { globalThis["Prom"+"ise"].reject("private error"); } catch {}',
    'Function("return (async () => {throw 1})()")();',
    'eval("(async () => {throw 1})()");',
  ])('refuses rejected initialization with a synchronous passing probe: %s', async (initializer) => {
    const { before, after } = await compareVersions({
      files: [{ ...file, after: file.after + initializer }],
      probe,
      packages: {},
    });
    expect(before.status, before.message).toBe('failed');
    expect(after.status, after.message).toBe('error');
    expect(after.message).toMatch(/synchronous modules/);
    expect(after.message).not.toContain('private error');
  });
  it('checks async syntax only in loaded modules and permits synchronous initialization', async () => {
    const unused = 'Promise.reject("unused");';
    const { before, after } = await compareVersions({
      files: [
        { ...file, after: file.after + 'function initialize(){} initialize();' },
        { path: 'r1/unused.js', before: unused, after: unused },
      ],
      probe,
      packages: {},
    });
    expect(before.status, before.message).toBe('failed');
    expect(after.status, after.message).toBe('passed');
  });
  it('rejects a pending module even when no promise jobs are queued', async () => {
    const result = await compareVersions({
      files: [{ ...file, after: file.after + 'await new Promise(()=>{});' }],
      probe,
      packages: {},
    });
    expect(result.before.status).toBe('failed');
    expect(result.after.status).toBe('error');
  });
  it('interrupts a runaway baseline and still tests the proposal', async () => {
    const result = await compareVersions({
      files: [{ ...file, before: file.before + 'while(true){}' }],
      probe,
      packages: {},
    });
    expect(result.before.message).toMatch(/exceeded/);
    expect(result.after.status).toBe('passed');
  });
  it('rejects invalid snapshots and pre-cancelled requests before worker launch', async () => {
    const input = { files: [file], probe, packages: {} };
    expect(() => validateInput({ ...input, files: [file, file] })).toThrow(/duplicate/);
    expect(() => validateInput({ ...input, files: [{ ...file, path: '../evil.ts' }] })).toThrow(/Invalid/);
    expect(() => validateInput({ ...input, files: [{ ...file, before: 'x'.repeat(1048577) }] })).toThrow(
      /1 MiB/,
    );
    expect(() => validateInput({ ...input, probe: 'x'.repeat(8001) })).toThrow(/8,000/);
    await expect(verify([file], probe, AbortSignal.abort())).rejects.toThrow(/cancelled/);
  });
});
