import { test } from 'node:test';
import assert from 'node:assert/strict';
import { verify } from '../dist-electron/main/main/assistant/verify.js';

const files = [
  {
    path: 'r1/src/price.ts',
    before: 'export const price = (n:number) => n+n;',
    after: 'export const price = (n:number) => n*n;',
  },
];
const probe = "import {price} from '@acme/lib'; assert(price(4) === 16);";

test('the compiled worker can run a regression without exposing Node APIs', async () => {
  const result = await verify(
    files,
    probe + "assert(typeof process==='undefined' && typeof require==='undefined');",
    undefined,
    { '@acme/lib': files[0].path },
  );
  assert.equal(result.before.status, 'failed');
  assert.equal(result.after.status, 'passed');
});

test('the controller can terminate an in-flight verification', async () => {
  const controller = new AbortController();
  const result = verify(files, "import 'r1/src/price'; while(true){}", controller.signal);
  controller.abort();
  await assert.rejects(result, /cancelled/);
});
