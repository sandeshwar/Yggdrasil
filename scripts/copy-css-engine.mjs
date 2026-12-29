import { copyFileSync } from 'node:fs';

// Mirror the compiled shared modules in development and packaged Electron.
copyFileSync(
  new URL('../src/shared/cssParity/engine.wasm', import.meta.url),
  new URL('../dist-electron/main/shared/cssParity/engine.wasm', import.meta.url),
);
