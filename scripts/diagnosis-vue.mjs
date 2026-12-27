// Use the pinned, clean Vue checkout from docs/field-test.md after npm run build.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { join } from 'node:path';
import { Session } from '../dist-electron/main/main/session.js';
import { Repositories } from '../dist-electron/main/main/assistant/repositories.js';
import { verify } from '../dist-electron/main/main/assistant/verify.js';
assert(process.argv[2], 'Supply the Vue checkout directory.');
const cwd = realpathSync.native(process.argv[2]);
const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
assert.equal(git('rev-parse', 'HEAD'), '6eb29d345aa73746207f80c89ee8b37ff7b949c9');
assert.equal(git('status', '--porcelain'), '');
const location = join(cwd, 'packages/reactivity');
const main = new Session({ id: 'vue', name: 'reactivity', location }, location, ':memory:', () => {});
const repos = new Repositories(() => main);
try {
  await repos.bind(await main.load());
  await repos.link(join(cwd, 'packages/shared'));
  const { links, results, partial } = await repos.search('hasChanged');
  const link = links.find((x) => x.path === 'src/ref.ts' && x.to === 'r1');
  assert.equal(link?.line, 7);
  assert.equal(link.specifier, '@vue/shared');
  const declaration = results[1].data.matches.find((x) => x.path === 'src/general.ts');
  assert.equal(declaration?.line, 143);
  const [line] = await repos.source('r1', declaration.path, declaration.line, 1);
  assert.match(line, /export const hasChanged/);
  // Seed a delimiter bug in memory and use the unmodified module as the fix.
  const after = (await repos.source('r1', 'src/makeMap.ts', 1, 120)).join('\n');
  const before = after.replace("str.split(',')", "str.split('|')");
  const result = await verify(
    [{ path: 'r1/src/makeMap.ts', before, after }],
    "import {makeMap} from 'r1/src/makeMap'; const has=makeMap('a,b'); assert(has('a')); assert(has('b')); assert(!has('toString'));",
  );
  assert.equal(result.before.status, 'failed');
  assert.equal(result.after.status, 'passed');
  assert.equal(git('status', '--porcelain'), '');
  console.log('Vue package trace and isolated regression passed.', {
    links: links.length,
    partial,
    link,
    declaration,
    result,
  });
} finally {
  repos.reset();
  main.close();
}
