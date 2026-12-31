// Search accuracy on questions with known answers. See docs/intelligence.md.
// Usage: node scripts/benchmark-search.mjs [folder with the Python 3.12 standard library]
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { WorkspaceIndex } from '../dist-electron/main/main/core/index.js';

const questions = JSON.parse(readFileSync(new URL('search-questions.json', import.meta.url), 'utf8'));
const verbose = process.argv.includes('--verbose');
const python = process.argv.slice(2).find((arg) => !arg.startsWith('--'));
const corpora = [['src', fileURLToPath(new URL('../src', import.meta.url))]];
if (python) corpora.push(['python', python]);

function score(ranks) {
  const top = (limit) => ranks.filter((rank) => rank > 0 && rank <= limit).length;
  const reciprocal = ranks.reduce((sum, rank) => sum + (rank > 0 && rank <= 10 ? 1 / rank : 0), 0);
  return {
    questions: ranks.length,
    first: top(1),
    top5: top(5),
    top10: top(10),
    mrr10: Number((reciprocal / ranks.length).toFixed(3)),
  };
}

for (const [name, root] of corpora) {
  const index = new WorkspaceIndex(root, ':memory:');
  try {
    index.refresh();
    const start = performance.now();
    const { files, passages, partial } = index.find('warm up', 1, '', true, 120000);
    const embedMs = Math.round(performance.now() - start);
    index.find('warm up', 1, '', false, 120000);
    const times = [];
    const table = {};
    const methods = {
      words: (query) => index.rank(query, 10),
      names: (query) => index.find(query, 10, '', false).hits,
      blended: (query) => {
        const start = performance.now();
        const { hits } = index.find(query, 10);
        times.push(performance.now() - start);
        return hits;
      },
    };
    for (const [set, list] of Object.entries(questions[name])) {
      const known = list.filter((item) => item.files.some((file) => index.contains(file)));
      const rows = known.map(({ ask, kind, files }) => {
        const ranks = {};
        for (const [method, run] of Object.entries(methods))
          ranks[method] = run(ask).findIndex((hit) => files.includes(hit.path)) + 1;
        return { ask, kind, ...ranks };
      });
      if (verbose) console.table(rows);
      for (const kind of ['shared', 'paraphrase', 'all'])
        for (const method of Object.keys(methods))
          table[`${set} ${kind} ${method}`] = score(
            rows.filter((row) => kind === 'all' || row.kind === kind).map((row) => row[method]),
          );
    }
    // Exact names must stay first. Use names declared once, spread over the project.
    const owners = new Map();
    for (const { name, path } of index.catalogDefinitions())
      owners.set(name, owners.has(name) || name.length < 6 ? undefined : path);
    const unique = [...owners].filter(([, path]) => path && !/test/i.test(path));
    const step = Math.max(1, Math.floor(unique.length / 150));
    const sample = unique.filter((_, i) => i % step === 0);
    for (const method of ['words', 'names', 'blended'])
      table[`identifiers ${method}`] = score(
        sample.map(([query, path]) => methods[method](query).findIndex((hit) => hit.path === path) + 1),
      );
    times.sort((a, b) => a - b);
    console.log(
      JSON.stringify({
        corpus: name,
        files,
        passages,
        partial,
        embedMs,
        medianMs: Math.round(times[times.length >> 1]),
      }),
    );
    console.table(table);
  } finally {
    index.close();
  }
}
