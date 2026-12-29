import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { z } from 'zod';
import { connect } from './mcp-client.mjs';

// Deliberately accepts observations only. The scoring process never evaluates
// model output or commands and cannot invoke a provider or a project test.
const id = z
  .string()
  .min(1)
  .max(256)
  .refine((s) => s.trim().length > 0);
const run = z
  .strictObject({
    arm: z.enum(['normal', 'cli', 'mcp']),
    outcome: z.enum(['pass', 'fail', 'timeout']),
    paths: z.array(id),
    tests: z.array(id),
    citations: z.int().nonnegative(),
    verified: z.int().nonnegative(),
    tokens: z.int().nonnegative().nullable(),
    calls: z.int().nonnegative(),
    elapsedMs: z.number().positive(),
    cost: z.number().nonnegative().nullable(),
  })
  .refine((x) => x.verified <= x.citations);
const task = z
  .strictObject({
    repository: id,
    revision: id,
    task: id,
    language: id,
    kind: id,
    model: id,
    budget: id,
    expectedPaths: z.array(id).nonempty(),
    expectedTests: z.array(id),
    runs: z.array(run).length(3),
  })
  .refine((t) => new Set(t.runs.map((r) => r.arm)).size === 3);
const mean = (values) => (values.length ? values.reduce((a, b) => a + b, 0) / values.length : null);
const ratio = (n, d) => (d ? n / d : null);
function metrics(tasks, arm) {
  const sample = tasks.map((t) => t.runs.find((r) => r.arm === arm));
  const hits = (field, key) =>
    ratio(
      sample.filter((s, i) => s[field].slice(0, 5).some((p) => tasks[i][key].includes(p))).length,
      tasks.filter((t) => t[key].length).length,
    );
  const sum = (k) => sample.reduce((n, r) => n + r[k], 0);
  const successes = sample.filter((s) => s.outcome === 'pass').length;
  return {
    tasks: sample.length,
    successes,
    successRate: successes / sample.length,
    timeouts: sample.filter((s) => s.outcome === 'timeout').length,
    fileHit5: hits('paths', 'expectedPaths'),
    testHit5: hits('tests', 'expectedTests'),
    citationAccuracy: ratio(sum('verified'), sum('citations')),
    meanMs: mean(sample.map((s) => s.elapsedMs)),
    // Missing metering must never be reported as zero usage or a cost saving.
    meanTokens: sample.some((s) => s.tokens === null) ? null : mean(sample.map((s) => s.tokens)),
    meanCalls: mean(sample.map((s) => s.calls)),
    costPerSuccess: sample.some((s) => s.cost === null) ? null : ratio(sum('cost'), successes),
  };
}
// Deterministic paired bootstrap, resampling tasks within a repository.
function differences(tasks, baseline) {
  let state = 458921;
  const diffs = tasks.map(({ runs }) => {
    const a = runs.find((r) => r.arm === 'mcp'),
      b = runs.find((r) => r.arm === baseline);
    return {
      success: Number(a.outcome === 'pass') - Number(b.outcome === 'pass'),
      ms: a.elapsedMs - b.elapsedMs,
      tokens: a.tokens === null || b.tokens === null ? null : a.tokens - b.tokens,
    };
  });
  return Object.fromEntries(
    ['success', 'ms', 'tokens'].map((k) => {
      const paired = diffs.map((x) => x[k]);
      if (paired.includes(null)) return [k, { estimate: null, interval95: null }];
      const estimate = mean(paired);
      if (tasks.length < 2) return [k, { estimate, interval95: null }];
      const trials = Array.from({ length: 1000 }, () =>
        mean(
          paired.map(() => {
            state = (Math.imul(1664525, state) + 1013904223) >>> 0;
            return paired[Math.floor((state / 4294967296) * paired.length)];
          }),
        ),
      ).sort((a, b) => a - b);
      return [k, { estimate, interval95: [trials[24], trials[974]] }];
    }),
  );
}
export function score(input) {
  const parsed = z.array(task).min(1).max(10000).safeParse(input);
  if (!parsed.success) throw new Error('Invalid trial. Each task needs three distinct, complete arms.');
  const tasks = parsed.data;
  const keys = new Set(
    tasks.map((t) => JSON.stringify([t.repository, t.revision, t.task, t.model, t.budget])),
  );
  if (keys.size !== tasks.length) throw new Error('Duplicate task.');
  // A model or budget change starts a different experiment, even when the
  // operator puts observations from several experiments in the same file.
  const groups = Object.groupBy(tasks, (t) => JSON.stringify([t.repository, t.model, t.budget]));
  return Object.values(groups).map((rows) => ({
    repository: rows[0].repository,
    model: rows[0].model,
    budget: rows[0].budget,
    arms: Object.fromEntries(['normal', 'cli', 'mcp'].map((k) => [k, metrics(rows, k)])),
    mcpMinusNormal: differences(rows, 'normal'),
    mcpMinusCli: differences(rows, 'cli'),
    strata: Object.entries(Object.groupBy(rows, (t) => JSON.stringify([t.language, t.kind]))).map(
      ([key, s]) => ({
        group: JSON.parse(key),
        arms: Object.fromEntries(['normal', 'cli', 'mcp'].map((k) => [k, metrics(s, k)])),
      }),
    ),
  }));
}

async function measure(root, path, n, clients) {
  const start = performance.now();
  const opened = [];
  try {
    const launches = await Promise.allSettled(
      Array.from({ length: clients }, async () => {
        const host = await connect(root);
        opened.push(host);
        const status = await host.ready(1800000);
        return {
          host,
          snapshot: status.snapshot,
          ms: performance.now() - start,
          files: status.data.files,
          watches: status.data.watching,
        };
      }),
    );
    const workers = launches.map((x) => {
      if (x.status === 'rejected') throw x.reason;
      return x.value;
    });
    const measurements = {};
    for (const [name, args] of [
      ['ygg_impact', { path }],
      ['ygg_context', { task: 'Explain the selected file and callers', path }],
    ]) {
      const results = await Promise.all(
        workers.map(async ({ host, snapshot }) => {
          const read = () => host.call(name, { ...args, expectedSnapshot: snapshot });
          await read();
          let errors = 0,
            partial = 0,
            bytes = 0;
          const elapsed = [];
          for (let i = 0; i < n; i++) {
            const t = performance.now();
            try {
              const response = await read();
              elapsed.push(performance.now() - t);
              partial += Number(response.partial);
              bytes += Buffer.byteLength(JSON.stringify(response));
            } catch {
              errors++;
            }
          }
          return { errors, partial, bytes, elapsed };
        }),
      );
      const elapsed = results.flatMap((r) => r.elapsed).sort((a, b) => a - b);
      const sum = (k) => results.reduce((a, r) => a + r[k], 0);
      measurements[name] = {
        attempted: n * clients,
        errors: sum('errors'),
        partial: sum('partial'),
        meanBytes: ratio(sum('bytes'), elapsed.length),
        p50Ms: elapsed[Math.ceil(elapsed.length * 0.5) - 1] ?? null,
        p95Ms: elapsed[Math.ceil(elapsed.length * 0.95) - 1] ?? null,
      };
    }
    const hostMetrics = await Promise.all(
      workers.map(async ({ host }) => (await host.call('ygg_status')).data.metrics),
    );
    return {
      clients,
      cold: workers.map(({ ms, files, watches }) => ({ ms, files, watches })),
      measurements,
      hostMetrics,
    };
  } finally {
    await Promise.all(opened.map((h) => h.close()));
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [arg, file, n = '100', clients = '1'] = process.argv.slice(2);
  if (arg === '--score' && file) {
    console.log(JSON.stringify(score(JSON.parse(readFileSync(file, 'utf8'))), null, 2));
  } else if (arg && file && Number.isInteger(+n) && +n >= 1 && +n <= 1000 && ['1', '4'].includes(clients)) {
    const output = await measure(resolve(arg), file, +n, +clients);
    console.log(JSON.stringify(output, null, 2));
    if (Object.values(output.measurements).some((m) => m.errors)) process.exitCode = 1;
  } else {
    console.error(
      'Usage: node scripts/benchmark-agents.mjs <workspace> <file> [samples] [1|4] or --score <trials.json>',
    );
    process.exitCode = 1;
  }
}
