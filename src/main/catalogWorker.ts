import { parentPort, workerData } from 'node:worker_threads';
import { readCatalog } from './catalogFiles.js';
try {
  parentPort!.postMessage({ shards: readCatalog(workerData) });
} catch (e) {
  const message =
    e instanceof Error && !('code' in e) && !(e instanceof SyntaxError)
      ? e.message
      : 'Could not load catalog files. Check the folder permissions and JSON format.';
  parentPort!.postMessage({ error: message });
}
