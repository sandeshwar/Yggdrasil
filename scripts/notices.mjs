import { readFile, readdir, realpath } from 'node:fs/promises';
import { join } from 'node:path';

export const noticeFile = 'THIRD_PARTY_NOTICES.txt';

// Generate entirely from the npm lockfile and installed packages. Include
// Electron and Vite because the desktop runtime and renderer contain their code.
export async function dependencyNotices() {
  const root = await realpath(process.cwd());
  const lock = JSON.parse(await readFile(join(root, 'package-lock.json'), 'utf8'));
  const entries = Object.entries(lock.packages).filter(
    ([dir, info]) => dir && (!info.dev || dir === 'node_modules/electron' || dir === 'node_modules/vite'),
  );
  const notices = [
    'Yggdrasil third-party notices',
    'Runtime dependency inventory including Electron and Vite. Some modules are bundled only in specific builds.',
    'Chromium notices accompany the Electron executable in the desktop distribution.',
  ];
  for (const [dir, info] of entries) {
    if (!dir.startsWith('node_modules/') || dir.includes('..') || dir.includes('\\')) {
      throw new Error('Unexpected dependency path: ' + dir);
    }
    const location = join(root, dir);
    if ((await realpath(location)) !== location) throw new Error('Unexpected package link: ' + dir);
    const metadata = JSON.parse(await readFile(join(location, 'package.json'), 'utf8'));
    if (metadata.version !== info.version) throw new Error('Run npm ci to match the lockfile: ' + dir);
    const names = (await readdir(location, { withFileTypes: true }))
      .filter((file) => file.isFile() && /^(licen[cs]e|copying|notice|thirdpartynotice)/i.test(file.name))
      .map((file) => file.name)
      .sort();
    if (!names.length) throw new Error('Review missing license text for ' + dir);
    notices.push('', '='.repeat(72), metadata.name + '@' + info.version, info.license || 'See license text');
    if (metadata.name === 'mini-semantic-search')
      notices.push(await readFile(join(location, 'models', 'README.md'), 'utf8'));
    for (const name of names) {
      notices.push('', name, await readFile(join(location, name), 'utf8'));
    }
  }
  return notices.join('\n') + '\n';
}
