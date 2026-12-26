import { spawn } from 'node:child_process';
import { createServer } from 'vite';
import electron from 'electron';

// Only launch the privileged app after this process has bound the development port.
const vite = await createServer();
let desktop;
try {
  await vite.listen();
  vite.printUrls();
  desktop = spawn(electron, ['.', '--dev'], { stdio: 'inherit' });
  for (const signal of ['SIGTERM', 'SIGINT']) {
    process.once(signal, () => desktop.kill(signal));
  }
  process.exitCode = await new Promise((resolve, reject) => {
    desktop.once('exit', (code) => resolve(code ?? 0));
    desktop.once('error', reject);
  });
} finally {
  await vite.close();
}
