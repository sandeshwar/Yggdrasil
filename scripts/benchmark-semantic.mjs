import { SemanticIndex } from '../dist-electron/main/shared/meaning.js';
import { StaticModel } from 'mini-semantic-search';
const model = await StaticModel.load();
// Synthetic retrieval throughput on repeated generated names. Excludes disk,
// parsing, SQLite, model load and UI. See docs/intelligence.md for details.
function* docs() {
  for (let i = 0; i < 100000; i++)
    yield {
      path: 'service' + Math.floor(i / 100) + '/order' + i + '.ts',
      symbols: [
        { line: 1, name: 'Order' + i },
        { line: 4, name: 'loadOrder' + i },
      ],
    };
}
const begin = performance.now();
const index = new SemanticIndex(model, docs());
const end = performance.now();
const q = index.search('loading a customer purchase');
const s = performance.now();
console.log({
  files: q.files,
  passages: q.passages,
  partial: q.partial,
  first: q.hits[0],
  msToIndex: end - begin,
  msToSearch: s - end,
  rssMiB: process.memoryUsage().rss / 1024 / 1024,
});
