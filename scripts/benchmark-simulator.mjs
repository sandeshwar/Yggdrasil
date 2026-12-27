// Dependency traversal stress test. Excludes disk IO, parsing and rendering.
import assert from 'node:assert/strict';
import { simulate } from '../dist-electron/main/shared/simulation.js';
const count = 100000;
const files = Array.from({ length: count }, (_, n) => ({
  path: 'pkg' + Math.floor(n / 100) + '/f' + n + '.ts',
}));
function* edges() {
  for (let i = 1; i < count; i++) {
    yield { from: files[i].path, to: files[i - 1].path, line: 1, relative: true, typeOnly: false };
    if (i > 1) yield { from: files[i].path, to: files[0].path, line: 2, relative: true, typeOnly: false };
  }
}
const start = performance.now();
const result = simulate(files, edges(), {
  type: 'simulation',
  excludeTypes: true,
  edits: [
    { kind: 'add', from: files[0].path, to: files[count - 1].path },
    { kind: 'moveFolder', from: 'pkg0', to: 'foundation' },
    { kind: 'forbid', from: 'pkg1', to: 'foundation' },
  ],
});
const ms = performance.now() - start;
assert.equal(result.partial, false);
assert.equal(result.cycles[0].count, count);
assert.equal(result.introduced, 1);
assert.equal(result.affected, count);
assert.equal(result.moved, 100);
assert.equal(result.after.violations, 101);
console.log({
  ms,
  peakRSSMiB: process.resourceUsage().maxRSS / 1024,
  before: result.before,
  after: result.after,
  affected: result.affected,
  findings: result.totalFindings,
  returned: result.findings.length,
});
