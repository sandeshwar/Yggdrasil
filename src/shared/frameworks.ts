import type { Framework } from './platform.js';

export type Ecosystem = 'npm' | 'composer' | 'python' | 'gem' | 'cargo' | 'go' | 'jvm' | 'dotnet';
export interface FrameworkPlugin {
  name: string;
  detail: string;
  packages?: Partial<Record<Ecosystem, readonly string[]>>;
  configurations?: readonly string[];
}

function configs(stem: string) {
  return ['js', 'mjs', 'cjs', 'ts', 'mts', 'cts'].map((ext) => stem + '.config.' + ext);
}

export const frameworkPlugins: readonly FrameworkPlugin[] = [
  { name: 'React', detail: 'Component-based user interface', packages: { npm: ['react', 'react-dom'] } },
  {
    name: 'React Native',
    detail: 'Native mobile applications',
    packages: { npm: ['react-native'] },
    configurations: configs('react-native'),
  },
  {
    name: 'Next.js',
    detail: 'Full-stack React application',
    packages: { npm: ['next'] },
    configurations: configs('next'),
  },
  {
    name: 'Remix',
    detail: 'React routing and data loading',
    packages: { npm: ['@remix-run/react', '@remix-run/node'] },
    configurations: configs('remix'),
  },
  {
    name: 'Angular',
    detail: 'Angular application',
    packages: { npm: ['@angular/core'] },
    configurations: ['angular.json'],
  },
  {
    name: 'Vue',
    detail: 'Reactive user interface',
    packages: { npm: ['vue'] },
    configurations: configs('vue'),
  },
  {
    name: 'Nuxt',
    detail: 'Full-stack Vue application',
    packages: { npm: ['nuxt'] },
    configurations: configs('nuxt'),
  },
  {
    name: 'Svelte',
    detail: 'Compiled user interface',
    packages: { npm: ['svelte'] },
    configurations: configs('svelte'),
  },
  { name: 'SvelteKit', detail: 'Full-stack Svelte application', packages: { npm: ['@sveltejs/kit'] } },
  {
    name: 'Astro',
    detail: 'Content and web rendering',
    packages: { npm: ['astro'] },
    configurations: configs('astro'),
  },
  { name: 'Electron', detail: 'Desktop application', packages: { npm: ['electron'] } },
  { name: 'Express', detail: 'HTTP server and middleware', packages: { npm: ['express'] } },
  {
    name: 'NestJS',
    detail: 'Modular Node.js services',
    packages: { npm: ['@nestjs/core'] },
    configurations: ['nest-cli.json'],
  },
  { name: 'Fastify', detail: 'Node.js HTTP server', packages: { npm: ['fastify'] } },
  { name: 'Django', detail: 'Python web application', packages: { python: ['django'] } },
  { name: 'FastAPI', detail: 'Python API service', packages: { python: ['fastapi'] } },
  { name: 'Flask', detail: 'Python web application', packages: { python: ['flask'] } },
  {
    name: 'Spring Boot',
    detail: 'Spring application runtime',
    packages: { jvm: ['org.springframework.boot'] },
  },
  {
    name: 'Spring',
    detail: 'Java and Kotlin application framework',
    packages: { jvm: ['org.springframework'] },
  },
  { name: 'Ktor', detail: 'Kotlin networking framework', packages: { jvm: ['io.ktor'] } },
  {
    name: 'ASP.NET Core',
    detail: '.NET web application',
    packages: { dotnet: ['Microsoft.NET.Sdk.Web', 'Microsoft.AspNetCore.App'] },
  },
  { name: 'Rails', detail: 'Ruby web application', packages: { gem: ['rails'] } },
  { name: 'Sinatra', detail: 'Ruby HTTP routes', packages: { gem: ['sinatra'] } },
  { name: 'Laravel', detail: 'PHP web application', packages: { composer: ['laravel/framework'] } },
  {
    name: 'Symfony',
    detail: 'PHP application framework',
    packages: { composer: ['symfony/framework-bundle', 'symfony/symfony'] },
  },
  { name: 'Gin', detail: 'Go HTTP service', packages: { go: ['github.com/gin-gonic/gin'] } },
  {
    name: 'Echo',
    detail: 'Go HTTP service',
    packages: {
      go: ['github.com/labstack/echo', 'github.com/labstack/echo/v4', 'github.com/labstack/echo/v5'],
    },
  },
  { name: 'Axum', detail: 'Rust HTTP service', packages: { cargo: ['axum'] } },
  { name: 'Actix Web', detail: 'Rust HTTP service', packages: { cargo: ['actix-web'] } },
  { name: 'Rocket', detail: 'Rust web application', packages: { cargo: ['rocket'] } },
  {
    name: 'Tauri',
    detail: 'Rust desktop application',
    packages: { cargo: ['tauri'], npm: ['@tauri-apps/api'] },
    configurations: ['tauri.conf.json'],
  },
];

const manifests = new Map<string, Ecosystem>([
  ['package.json', 'npm'],
  ['composer.json', 'composer'],
  ['requirements.txt', 'python'],
  ['pyproject.toml', 'python'],
  ['Pipfile', 'python'],
  ['Gemfile', 'gem'],
  ['Cargo.toml', 'cargo'],
  ['go.mod', 'go'],
  ['pom.xml', 'jvm'],
  ['build.gradle', 'jvm'],
  ['build.gradle.kts', 'jvm'],
]);
const basename = (file: string) => file.slice(file.lastIndexOf('/') + 1);
function ecosystem(name: string) {
  return name.endsWith('.csproj') ? 'dotnet' : manifests.get(name);
}

export function isFrameworkManifest(path: string) {
  return ecosystem(basename(path)) !== undefined;
}

const normalize = (type: Ecosystem, id: string) =>
  type === 'python' ? id.toLowerCase().replace(/[-_.]+/g, '-') : id;

/** Strip comments outside of simple quoted values. Never evaluate build scripts. */
function strip(text: string, marker: string) {
  let quote = '';
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      if (c === '\\') i++;
      else if (c === quote) quote = '';
    } else if (text.startsWith(marker, i)) return text.slice(0, i).trim();
    else if (c === "'" || c === '"') quote = c;
  }
  return text.trim();
}

function xml(content: string, type: Ecosystem, match: (key: string) => void) {
  // Read only simple elements or attributes. No external entity expansion.
  let cursor = 0;
  while (cursor < content.length) {
    const start = content.indexOf('<', cursor);
    if (start < 0) break;
    if (content.startsWith('<!--', start)) {
      const end = content.indexOf('-->', start + 4);
      if (end < 0) break;
      cursor = end + 3;
      continue;
    }
    const end = content.indexOf('>', start);
    if (end < 0) break;
    cursor = end + 1;
    const tag = content.slice(start + 1, end).trim();
    if (type === 'dotnet' && /^(Project|PackageReference|FrameworkReference)\s/.test(tag)) {
      const value = /\s(?:Sdk|Include)\s*=\s*["']([^"']+)["']/.exec(tag)?.[1];
      if (value) match(value);
    } else if (type === 'jvm' && tag === 'groupId') {
      const next = content.indexOf('<', cursor);
      if (next > cursor) match(content.slice(cursor, next).trim());
    }
  }
}

function packages(file: string, type: Ecosystem, text: string, match: (key: string) => void) {
  if (type === 'npm' || type === 'composer') {
    let data: Record<string, unknown>;
    try {
      data = JSON.parse(text);
    } catch {
      return;
    }
    if (!data || typeof data !== 'object') return;
    const fields =
      type === 'npm'
        ? ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']
        : ['require', 'require-dev'];
    for (const field of fields) {
      const deps = data[field];
      if (deps && typeof deps === 'object' && !Array.isArray(deps)) {
        for (const [name, version] of Object.entries(deps)) if (typeof version === 'string') match(name);
      }
    }
    return;
  }
  if (type === 'dotnet' || file === 'pom.xml') {
    xml(text, type, match);
    return;
  }
  let section = '';
  let multiline = false;
  for (const raw of text.split(/\r\n?|\n/)) {
    if (raw.length > 4096) continue;
    const line = strip(raw, type === 'go' || type === 'jvm' ? '//' : '#');
    if (!line) continue;
    if (type === 'go') {
      if (/^require\s*\($/.test(line)) multiline = true;
      else if (line === ')') multiline = false;
      else {
        const dep = (multiline ? /^(\S+)\s+v\d/ : /^require\s+(\S+)\s+v\d/).exec(line);
        if (dep) match(dep[1]);
      }
    } else if (type === 'gem') {
      const dep = /^gem\b\s*(?:\(\s*)?['"]([^'"]+)['"]/.exec(line);
      if (dep) match(dep[1]);
    } else if (type === 'jvm') {
      const dep = /^(?:id|api|implementation|classpath|runtimeOnly|compileOnly)\b\s*(?:\(\s*)?["']([^:'"]+)/.exec(
        line,
      );
      if (dep) match(dep[1]);
    } else if (file === 'requirements.txt') {
      const dep = /^([\w.-]+)(?=[\[<=>~!@;\s]|$)/.exec(line);
      if (dep) match(dep[1]);
    } else {
      const heading = /^\[([^\]]+)\]$/.exec(line);
      if (heading) {
        section = heading[1];
        multiline = false;
        if (type === 'cargo' && section.startsWith('dependencies.')) match(section.slice(13));
        continue;
      }
      const key = /^["']?([\w.-]+)["']?\s*=\s*/.exec(line);
      if (
        key &&
        ((type === 'cargo' && /(?:^|\.)(?:dev-|build-)?dependencies$/.test(section)) ||
          (type === 'python' &&
            /^(?:packages|dev-packages|tool\.poetry(?:\.group\.[\w-]+)?\.dependencies)$/.test(section)))
      ) {
        match(key[1]);
      } else if (
        type === 'python' &&
        (multiline ||
          (key &&
            (section === 'project.optional-dependencies' ||
              (section === 'project' && key[1] === 'dependencies'))))
      ) {
        const values = key ? line.slice(key[0].length) : line;
        if (!multiline && !values.startsWith('[')) continue;
        for (const value of values.matchAll(/["']([^'"]*)["']/g)) {
          const id = /^[\w.-]+/.exec(value[1]);
          if (id) match(id[0]);
        }
        multiline = !values.endsWith(']');
      }
    }
  }
}

const LIMIT = 512;
const compare = (a: string, b: string) => a.length - b.length || (a === b ? 0 : a < b ? -1 : 1);

export function createFrameworkDetector(plugins: readonly FrameworkPlugin[]) {
  const byFile = new Map<string, FrameworkPlugin[]>();
  const byDependency = new Map<string, FrameworkPlugin[]>();
  const names = new Set<string>();
  function add(map: Map<string, FrameworkPlugin[]>, key: string, plugin: FrameworkPlugin) {
    const group = map.get(key) ?? [];
    group.push(plugin);
    map.set(key, group);
  }
  for (const plugin of plugins) {
    if (!plugin.name.trim() || !plugin.detail.trim() || names.has(plugin.name))
      throw new Error('Invalid or duplicate framework plugin: ' + plugin.name);
    names.add(plugin.name);
    for (const file of plugin.configurations ?? []) add(byFile, file, plugin);
    for (const [type, ids] of Object.entries(plugin.packages ?? {})) {
      for (const id of ids) add(byDependency, type + '/' + normalize(type as Ecosystem, id), plugin);
    }
  }

  return (paths: readonly string[], readConfig: (path: string) => string | undefined): Framework[] => {
    const evidence = new Map<FrameworkPlugin, string[]>();
    const candidates: string[] = [];
    function record(file: string, matches?: FrameworkPlugin[]) {
      for (const plugin of matches ?? []) {
        const list = evidence.get(plugin) ?? [];
        if (list.includes(file)) continue;
        list.push(file);
        list.sort(compare);
        if (list.length > 5) list.pop();
        evidence.set(plugin, list);
      }
    }
    for (const file of paths) {
      const name = basename(file);
      record(file, byFile.get(name));
      if (!ecosystem(name)) continue;
      candidates.push(file);
      if (candidates.length === 2 * LIMIT) candidates.sort(compare).length = LIMIT;
    }

    let budget = 8 * 1024 * 1024;
    for (const file of candidates.sort(compare).slice(0, LIMIT)) {
      if (budget <= 0) break;
      const data = readConfig(file);
      if (!data) continue;
      budget -= data.length;
      if (budget < 0 || data.length > 512 * 1024) continue;
      const name = basename(file);
      const type = ecosystem(name)!;
      packages(name, type, data, (key) => record(file, byDependency.get(type + '/' + normalize(type, key))));
    }

    return plugins.flatMap((plugin) => {
      const files = evidence.get(plugin);
      return files ? [{ name: plugin.name, detail: plugin.detail, evidence: files }] : [];
    });
  };
}

export const detectFrameworks = createFrameworkDetector(frameworkPlugins);
