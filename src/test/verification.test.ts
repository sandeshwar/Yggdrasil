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
    probe + 'new ArrayBuffer(32 * 1024 * 1024);',
    probe + 'throw new Error("secret");',
  ])('does not certify %s', async (code) => {
    const { after } = await run(code);
    expect(after.status).toBe('error');
    expect(after.message).not.toContain('secret');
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
