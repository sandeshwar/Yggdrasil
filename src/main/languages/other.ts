import { posix as path } from 'node:path';
import { scan } from './scan.js';
import type { LanguagePlugin, Workspace } from './registry.js';

const ruby = scan('hash', ({ symbol, dependency }) => (text, line) => {
  const decl = /^(class|module|def)\s+(?:self\.)?([\w!?]+)/.exec(text);
  if (decl) symbol(decl[2], decl[1] === 'def' ? 'method' : decl[1], line);
  const include = /^(require(?:_relative)?|load)\s*(?:\(\s*)?["']([^"']+)/.exec(text);
  if (include) {
    const relative = include[1] === 'require_relative' && !include[2].startsWith('.');
    dependency((relative ? './' : '') + include[2], line);
  }
});

const style = scan('slash', ({ symbol, dependency }) => (text, line) => {
  const cls = /^\.([\w-]+)/.exec(text);
  if (cls) symbol(cls[1], 'class', line);
  const dep = /^@(?:import|use|forward)\s+(?:url\()?['"]([^'"]+)/.exec(text);
  if (dep) dependency(dep[1], line);
});

const php = scan('slash', ({ symbol, dependency }) => (text, line) => {
  const decl =
    /^(?:(?:final|abstract|public|protected|private|static)\s+)*(class|function|interface|trait|enum)\s+(\w+)/.exec(
      text,
    );
  if (decl) symbol(decl[2], decl[1], line);
  const include = /^(?:include|require)(?:_once)?\s*(?:\(\s*)?['"]([^'"]+)/.exec(text);
  if (include) dependency(include[1], line);
});

function relativeFiles({ files }: Workspace) {
  return (from: string, specifier: string) => {
    const relative = path.join(path.dirname(from), specifier);
    const ext = path.extname(from);
    if (files.has(relative)) return relative;
    if (files.has(relative + ext)) return relative + ext;
    if (ext === '.rb' && files.has('lib/' + specifier + '.rb')) return 'lib/' + specifier + '.rb';
    const partial = path.join(path.dirname(relative), '_' + path.basename(relative) + ext);
    if (ext.startsWith('.s') && files.has(partial)) return partial;
  };
}

export const otherPlugins: LanguagePlugin[] = [
  {
    name: 'Ruby',
    extensions: ['.rb', '.rake'],
    filenames: ['Gemfile', 'Rakefile'],
    analyze: ruby,
    createResolver: relativeFiles,
  },
  { name: 'PHP', extensions: ['.php'], analyze: php, createResolver: relativeFiles },
  { name: 'CSS', extensions: ['.css'], analyze: style, createResolver: relativeFiles },
  { name: 'SCSS', extensions: ['.scss'], analyze: style, createResolver: relativeFiles },
  { name: 'Sass', extensions: ['.sass'], analyze: style, createResolver: relativeFiles },
  { name: 'Less', extensions: ['.less'], analyze: style, createResolver: relativeFiles },
  { name: 'HTML', extensions: ['.html', '.htm'] },
  { name: 'JSON', extensions: ['.json', '.jsonc', '.jsonl'] },
  { name: 'TOML', extensions: ['.toml'], filenames: ['Cargo.lock'] },
  { name: 'YAML', extensions: ['.yaml', '.yml'] },
  { name: 'Markdown', extensions: ['.md', '.mdx', '.markdown'] },
  { name: 'XML', extensions: ['.xml', '.csproj', '.svg', '.xaml', '.props'] },
  { name: 'Shell', extensions: ['.sh', '.bash', '.zsh', '.fish'] },
  { name: 'PowerShell', extensions: ['.ps1', '.psm1'] },
  { name: 'SQL', extensions: ['.sql'] },
  { name: 'GraphQL', extensions: ['.gql', '.graphql'] },
  { name: 'Protocol Buffers', extensions: ['.proto'] },
  { name: 'Dockerfile', extensions: ['.dockerfile'], filenames: ['Dockerfile', 'Containerfile'] },
  { name: 'Makefile', extensions: ['.mk'], filenames: ['Makefile', 'GNUmakefile'] },
  { name: 'Terraform', extensions: ['.tf', '.tfvars'] },
  { name: 'Dart', extensions: ['.dart'] },
  { name: 'Lua', extensions: ['.lua'] },
  { name: 'Elixir', extensions: ['.ex', '.exs'] },
  { name: 'R', extensions: ['.r'] },
  { name: 'Zig', extensions: ['.zig'] },
  { name: 'Haskell', extensions: ['.hs'] },
];
