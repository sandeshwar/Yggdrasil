import { realpath } from 'node:fs/promises';
import { isBuiltin } from 'node:module';
import { basename, isAbsolute, relative, sep } from 'node:path';
import {
  RESULT_LIMIT,
  type Detail,
  type Hit,
  type Entry,
  type IndexStatus,
  type Workspace,
} from '../../shared/platform.js';
import type { Investigation } from '../../shared/investigate.js';
import type { RepoInfo, RepoLink, RepoSearch } from '../../shared/repositories.js';
import type { FleetRequest, FleetResponse } from '../../shared/fleet.js';
import { savedLinks } from './savedLinks.js';
import { Session } from '../session.js';

type Repository = { info: RepoInfo; session: Session; revision?: number };
type Operation = { candidate?: Session; staged?: Map<string, Repository> };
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
  private managing = false;

  constructor(
    private readonly active: () => Session | undefined,
    private readonly protectedRoots: string[] = [],
    private readonly notify?: (state: IndexStatus) => void,
  ) {}

  // Aggregate health without transferring a linked worker's workspace,
  // absolute root, or individual changed paths through the renderer bridge.
  status(primary: IndexStatus): IndexStatus {
    if (this.primary?.session !== this.active() || this.primary?.session.project.id !== primary.id)
      return primary;
    const result = { ...primary, repositories: 1 + this.linked.size };
    for (const { session } of this.linked.values()) {
      const child = session.status();
      result.watching += child.watching;
      result.limited ||= child.limited;
      result.updating ||= child.updating;
      if (child.error)
        result.error ??= 'Linked index ' + child.id + ' unavailable. Refresh the workspace or unlink it.';
    }
    return result;
  }
  monitor(enabled: boolean) {
    this.pending?.candidate?.status(enabled);
    if (this.pending?.staged) for (const { session } of this.pending.staged.values()) session.status(enabled);
    for (const { session } of this.linked.values()) session.status(enabled);
  }
  private publish(linked?: IndexStatus['linked']) {
    if (!this.notify || !this.primary || this.primary.session !== this.active()) return;
    const state = this.status(this.primary.session.status());
    this.notify(linked ? { ...state, linked } : state);
  }
  private async onIndex(record: Repository, state: IndexStatus) {
    // A saved set can take several scans to stage. Keep metadata fresh during
    // that time, but notify the UI only once this exact worker is published.
    const workspace = state.workspace;
    if (workspace) {
      const revision = (record.revision = (record.revision ?? 0) + 1);
      const fallback = { alias: state.id, name: workspace.name, files: workspace.summary.files };
      const info = await describe(record.session, state.id, workspace).catch(() => fallback);
      if (record.revision !== revision) return;
      record.info = info;
    }
    if (this.linked.get(state.id) !== record) return;
    this.publish(workspace ? { alias: state.id, total: workspace.changes?.total ?? 0 } : undefined);
  }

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

  async updatePrimary(workspace: Workspace) {
    const primary = this.check();
    if (workspace.id !== primary.session.project.id) throw new Error('Workspace changed.');
    const revision = (primary.revision = (primary.revision ?? 0) + 1);
    const info = await describe(primary.session, 'r0', workspace);
    if (this.check() === primary && primary.revision === revision) primary.info = info;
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
    this.publish({ alias, total: 0 });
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

  private async prepare(
    root: string,
    version: number,
    op: Operation,
    staged: Map<string, Repository>,
    replace?: string,
    exact = false,
  ): Promise<Repository> {
    const primary = this.check(version);
    const location = await canonical(root);
    if ((replace || exact) && root !== location)
      throw new Error('Repository moved. Choose the folder again.');
    // Compare short Windows temp paths and long picker paths in the same namespace.
    const roots = await Promise.all([primary.session.root, ...this.protectedRoots].map(canonical));
    for (const [alias, { session }] of staged) if (alias !== replace) roots.push(session.root);
    if (roots.some((other) => contains(other, location) || contains(location, other)))
      throw new Error('Choose a separate repository. Workspace folders cannot overlap.');
    this.check(version);
    const alias = replace ?? 'r' + this.next++;
    const project = { id: alias, name: basename(location), location };
    const initial = { alias, name: project.name, files: 0 };
    const record: Repository = {
      info: initial,
      session: new Session(
        project,
        location,
        ':memory:',
        () => {},
        this.notify
          ? (state) => {
              void this.onIndex(record, state);
            }
          : undefined,
      ),
    };
    const candidate = (op.candidate = record.session);
    if (this.notify && !primary.session.status().enabled) candidate.status(false);
    const workspace = await candidate.load();
    this.check(version);
    const info = await describe(candidate, alias, workspace);
    if ((await canonical(location)) !== location)
      throw new Error('Repository moved. Choose the folder again.');
    this.check(version);
    if (record.info === initial) record.info = info;
    return record;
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
      const candidate = await this.prepare(root, version, op, this.linked, replace);
      this.check(version);
      const alias = candidate.info.alias;
      const previous = this.linked.get(alias);
      this.linked.set(alias, candidate);
      op.candidate = undefined;
      previous?.session.close();
      this.version++;
      this.publish({ alias, total: 0 });
      return this.list();
    } finally {
      op.candidate?.close();
      if (this.pending === op) this.pending = undefined;
    }
  }

  // Do not expose a partially reopened set, or silently replace a repository
  // already referenced by an Auri draft. Publish only after every worker loads.
  private async restore(roots: string[], version: number) {
    this.check(version);
    if (this.pending || this.linked.size)
      throw new Error('Unlink current repositories before reopening a saved list.');
    const op: Operation = {};
    this.pending = op;
    const staged = new Map<string, Repository>();
    op.staged = staged;
    try {
      for (const root of roots) {
        const candidate = await this.prepare(root, version, op, staged, undefined, true);
        this.check(version);
        staged.set(candidate.info.alias, candidate);
        op.candidate = undefined;
      }
      this.linked = staged;
      this.version++;
      this.publish({ alias: '', total: 0 });
    } finally {
      op.candidate?.close();
      if (this.linked !== staged) for (const item of staged.values()) item.session.close();
      if (this.pending === op) this.pending = undefined;
    }
  }

  async fleet(
    req: FleetRequest,
    profile: string,
    confirm: (title: string, detail: string) => Promise<boolean>,
  ): Promise<FleetResponse> {
    const primary = this.check();
    const version = this.version;
    const invalid = new Error('Invalid repository request.');
    if (!req || req.workspace !== primary.session.project.id || req.workspace === 'demo') throw invalid;
    if (req.kind === 'find') {
      const { query, mode } = req;
      if (
        typeof query !== 'string' ||
        !query.trim() ||
        query.length > 256 ||
        /[\x00-\x1f]/.test(query) ||
        !['files', 'symbols', 'text'].includes(mode) ||
        (mode === 'text' && [...query].length < 3)
      )
        throw invalid;
      const groups = await Promise.all(
        this.list().map(async ({ alias }) => {
          const hits = (await this.resolve(alias).query({ type: 'search', query, mode })) as Hit[];
          return { alias, hits };
        }),
      );
      this.check(version);
      return {
        kind: 'matches',
        hits: groups.flatMap(({ alias, hits }) => hits.map((hit) => ({ ...hit, repo: alias }))),
        partial: groups.filter((group) => group.hits.length >= RESULT_LIMIT).map((group) => group.alias),
      };
    }
    if (req.kind === 'browse') {
      const entries = (await this.resolve(req.alias).query({
        type: 'list',
        dir: req.dir,
        offset: req.offset,
      })) as Entry[];
      this.check(version);
      return { kind: 'entries', entries };
    }
    if (!['saved', 'save', 'restore', 'forget'].includes(req.kind)) throw invalid;
    const store = savedLinks(profile, primary.session.root, maxLinked);
    const current = () => this.check(version);
    if (req.kind === 'saved') {
      const saved = (await store.load()).length;
      current();
      return { kind: 'links', saved, repos: this.list() };
    }
    if (this.managing || this.pending) throw new Error('Wait for the current repository operation.');
    this.managing = true;
    try {
      const roots =
        req.kind === 'save'
          ? [...this.linked.values()].map((item) => item.session.root)
          : req.kind === 'restore'
            ? await store.load()
            : [];
      current();
      if (req.kind !== 'forget') store.check(roots);
      if (req.kind === 'restore' && this.linked.size)
        throw new Error('Unlink current repositories before reopening a saved list.');
      const title =
        req.kind === 'save'
          ? 'Remember linked repositories?'
          : req.kind === 'restore'
            ? 'Open saved repositories?'
            : 'Forget saved repositories?';
      const explanation =
        req.kind === 'save'
          ? 'Save these folder paths in your private profile for this workspace. This replaces its previous list. Opening these folders again requires confirmation.'
          : req.kind === 'restore'
            ? 'Verify each path before allowing Yggdrasil and Auri to index these folders locally.'
            : 'Remove the list for this workspace. Current links and repository files will stay in place.';
      const approved = await confirm(title, [explanation, ...roots].join('\n\n'));
      current();
      if (!approved) return { kind: 'links', saved: 0, repos: this.list(), cancelled: true };
      if (req.kind === 'save') await store.save(roots, current);
      else if (req.kind === 'forget') await store.forget(current);
      else await this.restore(roots, version);
      this.check(req.kind === 'restore' ? version + 1 : version);
      return { kind: 'links', saved: roots.length, repos: this.list() };
    } finally {
      this.managing = false;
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
