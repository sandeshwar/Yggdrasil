import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';

// Keep demo contents identical across the renderer bundle and packaged app.
// Add new examples explicitly. Never walk the working directory to discover them.
const files = [
  'components/Button.tsx',
  'components/Card.tsx',
  'components/Header.tsx',
  'components/Input.tsx',
  'components/LoginForm.tsx',
  'components/TodoList.tsx',
  'services/orders.ts',
  'services/metrics.ts',
  'services/schema.sql',
  'src/orders.ts',
  'src/App.tsx',
  'src/Counter.tsx',
  'src/api.ts',
  'src/constants.ts',
  'src/format.test.ts',
  'src/format.ts',
  'src/helpers.ts',
  'src/hooks.ts',
  'src/types.ts',
  'src/utils.ts',
  'styles/components.css',
  'styles/global.css',
];

export function readDemo(root = process.cwd()) {
  const demo = join(realpathSync.native(root), 'demo-project');
  return files.map((name) => {
    const file = join(demo, name);
    const stat = lstatSync(file);
    if (!stat.isFile() || stat.size > 1024 * 1024 || realpathSync.native(file) !== file) {
      throw new Error('Unexpected demo file: ' + name);
    }
    const source = new TextDecoder('utf-8', { fatal: true }).decode(readFileSync(file));
    return [name, source];
  });
}
