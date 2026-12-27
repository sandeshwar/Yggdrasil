// Run after build:main with the three local checkouts from docs/field-test.md.
// Each target is one useful implementation path. Other hits may also be useful.
import { posix } from 'node:path';
import { WorkspaceIndex } from '../dist-electron/main/main/core/index.js';

const checkouts = process.argv.slice(2);
if (checkouts.length !== 3)
  throw new Error('Run node scripts/semantic-oss.mjs ../vue-core ../flask ../django');
const samples = [
  [
    ['reactive effect scheduler', 'packages/runtime-core/src/scheduler.ts'],
    ['convert template to render function', 'packages/compiler-core/src/compile.ts'],
    ['track reactive references', 'packages/reactivity/src/ref.ts'],
  ],
  [
    ['signed session cookies', 'src/flask/sessions.py'],
    ['map request to route', 'src/flask/app.py'],
    ['render an HTML template', 'src/flask/templating.py'],
  ],
  [
    ['password reset email', 'django/contrib/auth/forms.py'],
    ['hash user credentials', 'django/contrib/auth/hashers.py'],
    ['upload a file', 'django/core/files/uploadhandler.py'],
  ],
];
for (const [i, queries] of samples.entries()) {
  const index = new WorkspaceIndex(checkouts[i], ':memory:');
  try {
    const { files } = index.refresh();
    const report = [];
    for (const scoped of [false, true]) {
      for (const [question, target] of queries) {
        index.detail(target); // Reject a checkout missing the reference implementation.
        const dir = scoped ? posix.dirname(target) : '';
        const results = index.semantic(question, false, dir);
        const rank = results.hits.findIndex((item) => item.path === target) + 1;
        report.push({
          question,
          target,
          dir,
          rank: rank || null,
          first: results.hits[0]?.path,
          partial: results.partial,
        });
      }
    }
    console.log(JSON.stringify({ files, report }, null, 2));
  } finally {
    index.close();
  }
}
