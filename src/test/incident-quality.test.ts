// @vitest-environment node
import { execFileSync } from 'node:child_process';
import { expect, it } from 'vitest';
import { MemoryIndex } from '../renderer/browser/memory';
import { traceFailure } from '../renderer/assistant/failure';
import type { Platform, Query } from '../shared/platform';

async function build(files: Map<string, Blob>) {
  const index = await MemoryIndex.build({ name: 'quality', files, skipped: 0 });
  await index.loadMeanings();
  return { query: async (q: Query) => index.execute(q) } as Pick<Platform, 'query'>;
}

async function evaluate(index: Pick<Platform, 'query'>, symptom: string, expected: string) {
  const lexical = await index.query({ type: 'investigate', query: symptom });
  const meaning = await index.query({ type: 'semantic', query: symptom });
  const report = await traceFailure(
    index,
    { log: symptom, history: false },
    new AbortController().signal,
    () => {},
  );
  // Compare distinct source files at the same cutoff. Every incident citation
  // must include the cited line and exactly reproduce the indexed text.
  function rank(hits: { path: string }[]) {
    const paths = [...new Set(hits.map((h) => h.path))].slice(0, 8);
    return paths.indexOf(expected) + 1;
  }
  for (const { path, line, sample } of report.evidence) {
    const count = sample.text.split('\n').length;
    expect(line).toBeGreaterThanOrEqual(sample.start);
    expect(line).toBeLessThan(sample.start + count);
    const lines = await index.query({ type: 'source', path, start: sample.start, count });
    expect(lines.join('\n')).toBe(sample.text);
  }
  return {
    lexical: rank(lexical.matches),
    semantic: rank(meaning.hits),
    incident: rank(report.evidence),
    lead: rank(report.incident.hypotheses),
    line: report.incident.hypotheses.find((h) => h.path === expected)?.line,
    citations: report.evidence.length,
  };
}

function metrics(rows: Awaited<ReturnType<typeof evaluate>>[]) {
  return Object.fromEntries(
    (['lexical', 'semantic', 'incident'] as const).map((method) => {
      const ranks = rows.map((row) => row[method]);
      return [
        method,
        {
          hitsAt1: ranks.filter((rank) => rank === 1).length,
          hitsAt8: ranks.filter(Boolean).length,
          meanReciprocalRankAt8: Number(
            (ranks.reduce((sum, rank) => sum + (rank ? 1 / rank : 0), 0) / rows.length).toFixed(3),
          ),
        },
      ];
    }),
  );
}

it('measures retrieval and excerpt fidelity on a mixed-language checkout', async () => {
  const index = await build(
    new Map(
      Object.entries({
        'billing/tax.ts': 'export function computeTax(cents:number) {return Math.round(cents * 0.1);}',
        'billing/invoice.ts':
          "import {computeTax} from './tax';\nexport const invoiceTotal = (amount:number) => amount + computeTax(amount);",
        'alerts/digest.py': 'def unsubscribe_emails(address):\n    mailing_list.remove(address)',
        'checkout/cart.ts':
          "import {invoiceTotal} from '../billing/invoice';\nexport const chargeCard = (cart) => invoiceTotal(cart.subtotal);",
        'tests/tax.test.ts': "import { computeTax } from '../billing/tax';\nexpect(computeTax(10)).toBe(1)",
        'sessions/auth.py': 'def refresh_access_token(credential):\n    return credential.refresh()',
        'accounts/users.ts': 'export function removeAccount(id:string){return records.delete(id)}',
        'queue/workers.ts': 'export const dequeueTask = () => items.shift();',
        'backups/cleanup.py': 'def remove_old_backups(files):\n    return files.clear()',
        'billing/currency.ts': 'export function formatPrice(value:number){return value.toFixed(2)}',
      }).map(([path, body]) => [path, new Blob([body])]),
    ),
  );
  const cases = [
    ['Expected tax rounding to match the invoice', 'billing/tax.ts'],
    ['Unable to stop receiving newsletters', 'alerts/digest.py'],
    ['Refresh access token failed after sign in', 'sessions/auth.py'],
    ['AssertionError: formatPrice returned too many decimals', 'billing/currency.ts'],
    ['Dequeue task returns undefined when the queue is empty', 'queue/workers.ts'],
    ['Remove account fails during deletion', 'accounts/users.ts'],
  ];
  const rows = [];
  for (const [symptom, expected] of cases) rows.push(await evaluate(index, symptom, expected));
  const scores = metrics(rows);
  console.log(
    'Mixed checkout',
    JSON.stringify({
      cases: rows.length,
      citations: rows.reduce((sum, row) => sum + row.citations, 0),
      scores,
    }),
  );
  expect(scores.incident.hitsAt8).toBeGreaterThanOrEqual(5);
  expect(scores.incident.hitsAt1).toBeGreaterThanOrEqual(3);
}, 30000);

// Optional historical replay. Read raw Git blobs directly into the in-memory
// index. No working-tree changes, repository scripts, filters or network.
const development = [
  [
    '4f8d8078221ee52deed266677a227ad2a6d8dd22',
    'SSR select fails to select initial option when v-model and v-for are combined',
    'compiler-ssr/src/transforms/ssrVModel.ts',
  ],
  [
    '983eb50a17eac76f1bba4394ad0316c62b72191d',
    'Template ref missing when KeepAlive restores a cached async component',
    'runtime-core/src/rendererTemplateRef.ts',
  ],
  [
    'da7ad5e3d24f3e108401188d909d27a4910da095',
    'SSR updates the subtree of a resolved async component unexpectedly',
    'runtime-core/src/hydration.ts',
  ],
  [
    '1f75d4e6dfe18121ebe443cd3e8105d54f727893',
    'SSR v-text output ignores custom directives on an element',
    'compiler-ssr/src/transforms/ssrTransformElement.ts',
  ],
  [
    '4b479db61d233b054561402ae94ef08550073ea1',
    'Transition class leave-active is applied before reflow',
    'runtime-dom/src/components/Transition.ts',
  ],
  [
    'a20a4cb36a3e717d1f8f259d0d59f133f508ff0a',
    'Hydration mismatch leaves the component vnode pointing at a stale element',
    'runtime-core/src/hydration.ts',
  ],
  [
    '352bc88c1bd2fda09c61ab17ea1a5967ffcd7bc0',
    'Custom element triggers mutationObserver when reflecting props',
    'runtime-dom/src/apiCustomElement.ts',
  ],
  [
    '2d78539da35322aea5f821b3cf9b02d006abac72',
    'Compiler fails to stringify template string style',
    'shared/src/normalizeProp.ts',
  ],
];
// Independent of the development cases above. No stack coordinates or
// filenames are embedded in these hand-written prompts. Keep misses visible.
const vueHeldOut = [
  [
    '1022eabaa1aaf8436876f5ec5573cb1e4b3959a6',
    'defineEmits fails type checking with a declared interface',
    'runtime-core/src/apiSetupHelpers.ts',
  ],
  [
    '660132df6c6a8c14bf75e593dc47d2fdada30322',
    'Repeated transitions retain detached elements in memory',
    'runtime-core/src/components/BaseTransition.ts',
  ],
  [
    '8bff142f99b646e9dd15897ec75368fbf34f1534',
    'Updating a deferred Teleport before the component mounts fails',
    'runtime-core/src/components/Teleport.ts',
  ],
  [
    'c4312f9c715c131a09e552ba46e9beb4b36d55e6',
    'CSS variables are missing when a child triggers a reflow during mount',
    'runtime-dom/src/helpers/useCssVars.ts',
  ],
];
const flaskHeldOut = [
  [
    '4995a775df21a206b529403bc30d71795a994fd4',
    'SERVER_NAME unexpectedly restricts incoming hosts with subdomain matching disabled',
    'app.py',
  ],
  [
    '1af8f95785b85d0937153ee63d504c0b51934d80',
    'A separated path option in a CLI command fails during conversion on Python 3.11',
    'cli.py',
  ],
  [
    '700fc7d928b7a625b04e6865b3eb282043e90f7d',
    'Session decoding fails with a JSON provider that cannot accept object_hook',
    'json/tag.py',
  ],
  [
    '438edcdf01c392619449a6bdbb18f6cf72ef7bb9',
    'Passing self as a parameter to url_for raises a TypeError',
    'app.py',
  ],
  [
    '8705dd39c4fa563ea0fe0bf84c85da8fcc98b88d',
    'The Vary header omits Cookie when a session is modified',
    'sessions.py',
  ],
  ['0ec9192cf25f5187d6521f2539489fa8d55336bb', 'Importing Markup directly from flask fails', '__init__.py'],
  [
    'd7b6c1f6703df405c69da45e7e0ba3d1aed512ce',
    'Nested blueprint routes do not inherit a parent subdomain',
    'blueprints.py',
  ],
];
// Independent replay. Titles can disclose a solution, so report this separately
// from hand-authored symptom-only inputs. Keep all eligible misses in the sample.
type Git = (args: string[], input?: string) => Buffer;
const corpora = {
  Requests: {
    tag: '0e322af87745eff34caffe4df68456ebc20d9068', // v2.32.3
    roots: ['requests', 'src/requests', 'tests'],
    file: /^(?:src\/)?requests\/\w+\.py$/,
    test: /^tests\/.*\.py$/,
  },
  Express: {
    tag: 'cd7d4397c398a3f3ecadeaf9ef6ac1377bd414c4', // v5.1.0
    roots: ['lib', 'test'],
    file: /^lib\/[\w.-]+\.js$/,
    test: /^test\/.*\.js$/,
  },
};
function titles(git: Git, project: keyof typeof corpora) {
  const { tag, roots, file, test } = corpora[project];
  const revisions = git([
    'log',
    '--no-merges',
    '--no-ext-diff',
    '--no-textconv',
    '--no-color',
    '--format=@@%H %s',
    '--name-only',
    tag,
    '--',
    ...roots,
  ]).toString();
  const cases: string[][] = [];
  for (const revision of revisions.split(/^@@/m)) {
    const [header, ...paths] = revision.split('\n');
    const match = /^([0-9a-f]{40}) (.+)$/.exec(header);
    if (!match || !paths.some((p) => test.test(p))) continue;
    const title = match[2].replace(/\s*\(#\d+\)$/, '').trim();
    if (title.split(/\s+/).length < 4 || title.length > 180) continue;
    const files = paths.filter((p) => file.test(p));
    if (files.length !== 1) continue;
    if (!git(['ls-tree', match[1] + '^', '--', files[0]]).length) continue;
    // File-mode-only changes have no source range to localize.
    const patch = git([
      'diff',
      '--no-textconv',
      '--no-ext-diff',
      '--no-color',
      '-U0',
      match[1] + '^',
      match[1],
      '--',
      files[0],
    ]);
    if (!/^@@ -\d+/m.test(patch.toString())) continue;
    cases.push([match[1], title, files[0]]);
    if (cases.length === 100) break;
  }
  expect(cases).toHaveLength(100);
  return cases;
}
function history(
  project: 'Vue' | 'Flask' | keyof typeof corpora,
  clone: string | undefined,
  cases: string[][] | ((git: Git) => string[][]),
  sample: string,
) {
  if (!clone) return;
  const root = project === 'Flask' ? 'src/flask' : 'packages';
  const include =
    project === 'Requests' || project === 'Express'
      ? corpora[project].file
      : project === 'Flask'
        ? /^src\/flask\/[\w./-]+\.py$/
        : /^packages\/[\w-]+\/src\/[\w./-]+\.ts$/;
  it(
    'ranks pre-fix ' + project + ' source on ' + sample + ' samples',
    async () => {
      const git = (args: string[], input?: string) =>
        execFileSync('git', ['--no-replace-objects', '-C', clone, ...args], {
          input,
          maxBuffer: 12 * 1024 * 1024,
          env: { ...process.env, GIT_NO_LAZY_FETCH: '1' },
        });
      const rows = [];
      for (const [fix, symptom, expected] of typeof cases === 'function' ? cases(git) : cases) {
        const parent = fix + '^';
        const dir = typeof cases === 'function' ? expected.split('/').slice(0, -1).join('/') : root;
        const label = typeof cases === 'function' ? expected : dir + '/' + expected;
        const patch = git([
          'diff',
          '--no-ext-diff',
          '--no-textconv',
          '--no-color',
          '-U0',
          parent,
          fix,
          '--',
          label,
        ]).toString();
        const regions = [...patch.matchAll(/^@@ -(\d+)(?:,(\d+))? \+/gm)];
        expect(regions.length).toBeGreaterThan(0);
        const files = git(['ls-tree', '-r', parent, '--', dir])
          .toString()
          .split('\n')
          .flatMap((row) => {
            const match = /^100(?:644|755) blob ([a-f0-9]{40})\t(.+)$/.exec(row);
            if (!match || !include.test(match[2])) return [];
            return match ? [{ hash: match[1], path: match[2] }] : [];
          });
        expect(files.some((f) => f.path === label)).toBe(true);
        const data = git(['cat-file', '--batch'], files.map((f) => f.hash + '\n').join(''));
        let cursor = 0;
        const snapshot = new Map<string, Blob>();
        for (const file of files) {
          const end = data.indexOf(10, cursor);
          const [hash, type, bytes] = data.subarray(cursor, end).toString().split(' ');
          if (hash !== file.hash || type !== 'blob') throw new Error('Expected source blob missing.');
          snapshot.set(file.path, new Blob([data.subarray(end + 1, end + 1 + Number(bytes))]));
          cursor = end + 2 + Number(bytes);
        }
        const row = await evaluate(await build(snapshot), symptom, label);
        const nearFix =
          !!row.line &&
          regions.some(
            ([, start, count]) =>
              row.line! >= Number(start) - 3 &&
              row.line! <= Number(start) + Math.max(1, Number(count ?? 1)) - 1 + 3,
          );
        console.log(project, fix.slice(0, 7), files.length, 'files', { ...row, nearFix });
        rows.push({ ...row, nearFix });
      }
      console.log(
        project + ' ' + sample + ' pre-fix retrieval',
        JSON.stringify({
          cases: rows.length,
          citations: rows.reduce((sum, row) => sum + row.citations, 0),
          scores: metrics(rows),
          hypotheses: {
            hitsAt1: rows.filter((r) => r.lead === 1).length,
            hitsAt3: rows.filter((r) => r.lead).length,
            nearFix: rows.filter((r) => r.nearFix).length,
          },
        }),
      );
    },
    900000,
  );
}
history('Vue', process.env.YGGDRASIL_VUE, development, 'development');
history('Vue', process.env.YGGDRASIL_VUE_HOLDOUT, vueHeldOut, 'held-out');
history('Flask', process.env.YGGDRASIL_FLASK_HOLDOUT, flaskHeldOut, 'held-out');

history('Requests', process.env.YGGDRASIL_REQUESTS_HOLDOUT, (git) => titles(git, 'Requests'), 'commit title');
history('Express', process.env.YGGDRASIL_EXPRESS_HOLDOUT, (git) => titles(git, 'Express'), 'commit title');
