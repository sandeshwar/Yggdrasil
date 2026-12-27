import { realpath } from 'node:fs/promises';
import { isBuiltin } from 'node:module';
import { basename, isAbsolute, relative, sep } from 'node:path';
import { RESULT_LIMIT, type Detail, type Hit, type Workspace } from '../../shared/platform.js';
import type { Investigation } from '../../shared/investigate.js';
import type { RepoInfo, RepoLink, RepoSearch } from '../../shared/repositories.js';
import { Session } from '../session.js';

type Repository = { info: RepoInfo; session: Session };
type Operation = { candidate?: Session };
const maxLinked = 3;
const maxLinks = 64;
const consumerLimit = 10;
const manifest = 'package.json';

function contains(parent: string, child: string) {
  const path = relative(parent, child);
  return path !== '..' && !path.startsWith('..' + sep) && !isAbsolute(path);
}

async function canonical(root: string) {
  try {
    return await realpath(root);
  } catch {
    throw new Error('Repository unavailable. Choose the folder again.');
  }
}

async function indexed(session: Session, path: string) {
  try {
    return (await session.query({ type: 'detail', path })) as Detail;
  } catch (error) {
    if (error instanceof Error && error.message === 'File is not in the active workspace index.') return;
    throw error;
  }
}

// Use only indexed files. A manifest isn't required and never controls a disk
// read, a module resolution call, or a command. Conditional exports are hints.
async function describe(session: Session, alias: string, workspace: Workspace): Promise<RepoInfo> {
  const info: RepoInfo = { alias, name: workspace.name, files: workspace.summary.files };
  const detail = await indexed(session, manifest);
  if (!detail || detail.bytes > 131072 || detail.lines > 500) return info;
  let pkg;
  try {
    const lines = (await session.query({ type: 'source', path: manifest, start: 1, count: 500 })) as string[];
    pkg = JSON.parse(lines.join('\n'));
  } catch {
    return info;
  }
  if (
    typeof pkg?.name !== 'string' ||
    pkg.name.length > 214 ||
    !/^(?:@[a-zA-Z0-9][\w.-]*\/)?[a-zA-Z0-9][\w.-]*$/.test(pkg.name)
  )
    return info;
  info.packageName = pkg.name;
  const entry = pkg.exports?.['.'] ?? pkg.exports;
  const declared = [pkg.source, entry, entry?.import, entry?.default, entry?.require, pkg.module, pkg.main];
  const candidates = new Set<string>();
  for (const item of declared) {
    if (typeof item !== 'string' || item.length > 512) continue;
    const path = item.replace(/^\.\//, '');
    if (path.split('/').every((part) => /^[\w@-][\w.@-]*$/.test(part))) candidates.add(path);
  }
  for (const path of ['index.js', 'index.ts', 'src/index.ts', 'src/index.js']) candidates.add(path);
  for (const path of candidates) {
    const file = await indexed(session, path);
    if (file) {
      info.entry = path;
      break;
    }
  }
  return info;
}

function packageName(specifier: string) {
  const segments = specifier.split('/');
  if (segments.some((s) => !s || s === '.' || s === '..' || s.includes('\\'))) return;
  return segments.slice(0, specifier.startsWith('@') ? 2 : 1).join('/');
}

export class Repositories {
  private primary?: Repository;
  private linked = new Map<string, Repository>();
  private next = 1;
  private pending?: Operation;
  private version = 0;

  constructor(
    private readonly active: () => Session | undefined,
    private readonly protectedRoots: string[] = [],
  ) {}

  cancel() {
    this.version++;
    this.pending?.candidate?.close('Repository operation cancelled.');
    if (this.pending) this.pending.candidate = undefined;
    this.pending = undefined;
  }

  reset() {
    this.cancel();
    this.primary = undefined;
    for (const { session } of this.linked.values()) session.close();
    this.linked.clear();
  }

  async bind(workspace: Workspace) {
    const session = this.active();
    if (!session || session.project.id !== workspace.id) throw new Error('Workspace changed.');
    if (this.primary?.session.project.id !== workspace.id || this.primary.session.root !== session.root)
      this.reset();
    else this.cancel();
    const version = this.version;
    const info = await describe(session, 'r0', workspace);
    if (version !== this.version || this.active() !== session) throw new Error('Workspace changed.');
    this.primary = { session, info };
  }

  private check(version = this.version) {
    if (version !== this.version || !this.primary || this.primary.session !== this.active())
      throw new Error('Workspace changed or repository operation cancelled.');
    return this.primary;
  }

  list(): RepoInfo[] {
    const primary = this.check();
    return [primary, ...this.linked.values()].map(({ info }) => ({ ...info }));
  }

  resolve(alias: string): Session {
    const primary = this.check();
    if (alias === 'r0') return primary.session;
    const record = this.linked.get(alias);
    if (!record) throw new Error('Repository is no longer linked.');
    return record.session;
  }

  unlink(alias: string) {
    if (alias === 'r0') throw new Error('Cannot unlink the active workspace.');
    const session = this.resolve(alias);
    this.cancel();
    this.linked.delete(alias);
    session.close();
    return this.list();
  }

  async link(root: string) {
    if (this.linked.size >= maxLinked) throw new Error('Link up to three additional repositories.');
    return this.index(root);
  }

  async refresh(alias: string) {
    if (alias === 'r0') throw new Error('Refresh the active workspace directly.');
    return this.index(this.resolve(alias).root, alias);
  }

  async refreshAll() {
    const failed: string[] = [];
    // One replacement worker at a time keeps the memory spike bounded.
    for (const alias of [...this.linked.keys()]) {
      const version = this.version;
      try {
        await this.refresh(alias);
      } catch {
        this.check(version);
        failed.push(alias);
      }
    }
    if (failed.length)
      throw new Error('Could not refresh linked repositories ' + failed.join(', ') + '. Unlink or retry.');
  }

  private async index(root: string, replace?: string) {
    const primary = this.check();
    if (primary.session.project.id === 'demo')
      throw new Error('Open a local workspace to link repositories.');
    if (this.pending) throw new Error('A repository is already being indexed.');
    const op: Operation = {};
    const version = this.version;
    this.pending = op;
    try {
      const location = await canonical(root);
      if (replace && root !== location) throw new Error('Repository moved. Choose the folder again.');
      // Compare every root in the same namespace. Windows can give the
      // active session a short (8.3) temp path and the picker its long form.
      const roots = await Promise.all([primary.session.root, ...this.protectedRoots].map(canonical));
      for (const [alias, { session }] of this.linked) if (alias !== replace) roots.push(session.root);
      if (roots.some((other) => contains(other, location) || contains(location, other)))
        throw new Error('Choose a separate repository. Workspace folders cannot overlap.');
      this.check(version);
      const alias = replace ?? 'r' + this.next++;
      const project = { id: alias, name: basename(location), location };
      const candidate = new Session(project, location, ':memory:', () => {});
      op.candidate = candidate;
      const workspace = await candidate.load();
      this.check(version);
      const info = await describe(candidate, alias, workspace);
      if ((await canonical(location)) !== location)
        throw new Error('Repository moved. Choose the folder again.');
      this.check(version);
      const previous = this.linked.get(alias);
      this.linked.set(alias, { session: candidate, info });
      op.candidate = undefined;
      previous?.session.close();
      this.version++;
      return this.list();
    } finally {
      op.candidate?.close();
      if (this.pending === op) this.pending = undefined;
    }
  }

  async detail(alias: string, path: string) {
    const version = this.version;
    const file = (await this.resolve(alias).query({ type: 'detail', path })) as Detail;
    this.check(version);
    return file;
  }

  async source(alias: string, path: string, start: number, count: number) {
    const version = this.version;
    const lines = (await this.resolve(alias).query({ type: 'source', path, start, count })) as string[];
    this.check(version);
    return lines;
  }

  async search(query: string): Promise<RepoSearch> {
    const version = this.version;
    const repos = this.list();
    const results = await Promise.all(
      repos.map(async (repo) => ({
        repo,
        data: (await this.resolve(repo.alias).query({ type: 'investigate', query })) as Investigation,
      })),
    );
    this.check(version);
    // Folder basenames and ambiguous package names are never evidence.
    const unique = new Map<string, RepoInfo | null>();
    for (const repo of repos)
      if (repo.packageName) unique.set(repo.packageName, unique.has(repo.packageName) ? null : repo);
    let partial = results.some(({ data }) => data.partial);
    const links: RepoLink[] = [];
    for (const { repo, data } of results) {
      if (![...unique.values()].some((target) => target && target !== repo)) continue;
      const leads = new Set([...data.matches, ...data.related].map((lead) => lead.path));
      const paths = new Set(leads);
      const matched = new Set<RepoInfo>();
      // A feature can match only in its implementation. Look up importers by
      // literal package name, then confirm each via the indexed syntax facts.
      for (const target of results) {
        const name = target.repo.packageName;
        if (!name || target.repo === repo || !unique.get(name) || !target.data.matches.length) continue;
        matched.add(target.repo);
        const files = new Set<string>();
        // Text search uses a trigram index. Include quotes for short names like ws.
        const terms = name.length < 3 ? ["'" + name + "'", '"' + name + '"'] : [name];
        for (const term of terms) {
          const hits = (await this.resolve(repo.alias).query({
            type: 'search',
            mode: 'text',
            query: term,
          })) as Hit[];
          this.check(version);
          if (hits.length === RESULT_LIMIT) partial = true;
          for (const hit of hits) files.add(hit.path);
        }
        if (files.size > consumerLimit) partial = true;
        for (const path of [...files].slice(0, consumerLimit)) paths.add(path);
      }
      for (const path of paths) {
        const file = await this.detail(repo.alias, path);
        this.check(version);
        if (file.language !== 'TypeScript' && file.language !== 'JavaScript') continue;
        if (file.truncated) partial = true;
        for (const { line, specifier, target } of file.imports) {
          if (target || isBuiltin(specifier)) continue;
          const name = packageName(specifier);
          const other = name && unique.get(name);
          if (!other || other === repo || (!leads.has(path) && !matched.has(other))) continue;
          if (links.length === maxLinks) return { results, links, partial: true };
          links.push({
            from: repo.alias,
            path,
            line,
            specifier,
            to: other.alias,
            ...(other.entry && specifier === name ? { target: other.entry } : {}),
          });
        }
      }
    }
    return { results, links, partial };
  }
}
