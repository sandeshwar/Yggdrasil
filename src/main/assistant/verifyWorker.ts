import { workerData, parentPort } from 'node:worker_threads';
import { compareVersions } from './verifyEngine.js';
import type { VerificationInput } from './verify.js';

if (parentPort) {
  const result = await compareVersions(workerData as VerificationInput);
  parentPort.postMessage(result);
}
