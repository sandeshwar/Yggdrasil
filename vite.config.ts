import { builtinModules } from 'node:module';
import { randomBytes } from 'node:crypto';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { readDemo } from './scripts/demo.mjs';
import { dependencyNotices, noticeFile } from './scripts/notices.mjs';

// Only the development server needs React Refresh's inline preamble and HMR.
const nonce = randomBytes(24).toString('base64');

export default defineConfig({
  plugins: [
    react(),
    {
      name: 'yggdrasil-dev-csp',
      apply: 'serve',
      config: () => ({ html: { cspNonce: nonce } }),
      transformIndexHtml(html) {
        return html
          .replace("script-src 'self'", "script-src 'self' 'nonce-" + nonce + "'")
          .replace("connect-src 'self'", "connect-src 'self' ws://127.0.0.1:5173");
      },
    },
    {
      name: 'yggdrasil-notices',
      apply: 'build',
      async generateBundle() {
        this.emitFile({ type: 'asset', fileName: noticeFile, source: await dependencyNotices() });
      },
    },
  ],
  base: './',
  publicDir: false,
  define: {
    __YGGDRASIL_NODE_BUILTINS__: JSON.stringify(builtinModules),
    __YGGDRASIL_DEMO__: JSON.stringify(readDemo()),
  },
  resolve: { alias: { 'node:path': 'path-browserify' } },
  build: { outDir: 'dist', target: 'es2022' },
  optimizeDeps: { exclude: ['mini-semantic-search'], include: ['typescript', 'path-browserify', 'ignore'] },
  worker: { format: 'es' },
  server: { port: 5173, strictPort: true, host: '127.0.0.1' },
});
