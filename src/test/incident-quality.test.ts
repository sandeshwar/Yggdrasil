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
const vue = process.env.YGGDRASIL_VUE;
if (vue)
  it('ranks pre-fix Vue source using symptoms from resolved issues', async () => {
    const git = (args: string[], input?: string) =>
      execFileSync('git', ['--no-replace-objects', '-C', vue, ...args], {
        input,
        maxBuffer: 12 * 1024 * 1024,
      });
    const cases = [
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
    const rows = [];
    for (const [fix, symptom, expected] of cases) {
      const parent = fix + '^';
      const label = 'packages/' + expected;
      expect(git(['diff-tree', '--no-commit-id', '--name-only', '-r', fix]).toString().split('\n')).toContain(
        label,
      );
      const files = git(['ls-tree', '-r', parent, '--', 'packages'])
        .toString()
        .split('\n')
        .flatMap((row) => {
          const match = /^100(?:644|755) blob ([a-f0-9]{40})\t(packages\/[\w-]+\/src\/[\w./-]+\.ts)$/.exec(
            row,
          );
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
      console.log('Vue', fix.slice(0, 7), files.length, 'files', row);
      rows.push(row);
    }
    console.log(
      'Vue pre-fix retrieval',
      JSON.stringify({
        cases: rows.length,
        citations: rows.reduce((sum, row) => sum + row.citations, 0),
        scores: metrics(rows),
      }),
    );
  }, 180000);
