import { pinRepositories } from './snapshot.js';
import { linkedImpact } from './linkedImpact.js';
import { packageExport } from '../../shared/packageExports.js';
import { EXCLUDED_DIRS } from '../../shared/exclusions.js';
import { validIndexedPath } from '../../shared/indexValidation.js';
import { validPackage, type ReachResult } from '../../shared/reach.js';
import { lstatSync } from 'node:fs';
import { checkedPath, signature } from '../core/files.js';
import { realpath } from 'node:fs/promises';
import { isBuiltin } from 'node:module';
import { basename, isAbsolute, join, relative, sep } from 'node:path';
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
import type { SourceCheck } from '../../shared/telemetry.js';
import type { FleetRequest, FleetResponse } from '../../shared/fleet.js';
import { linkedCache } from './linkedCache.js';
import { savedLinks } from './savedLinks.js';
import { Session } from '../session.js';

type Cache = ReturnType<typeof linkedCache>;
type Description = RepoInfo & { manifestStamp?: string; missingEntries?: string[] };
type Repository = {
  cache?: Cache;
  info: Description;
  session: Session;
  revision?: number;
  // The worker revision whose package description finished successfully.
  describedAt: number | null;
  cacheCheck?: 'writing' | 'draining' | 'waiting' | 'scanning';
};
type Operation = { candidate?: Session; staged?: Map<string, Repository>; exiting?: Promise<number> };
const maxLinked = 3;
const maxLinks = 64;
const consumerLimit = 10;
const manifest = 'package.json';

function invalidate(record: Repository) {
  record.describedAt = null;
  return (record.revision = (record.revision ?? 0) + 1);
}

async function cacheUsage(cache: Cache) {
  try {
    return { cachedBytes: await cache.bytes() };
  } catch {
    // Cache inspection is optional for listing and reopening in memory.
    // Keep the stricter file() and clear() checks for actual cache access.
    return { warning: 'Could not measure linked indexes. Check the private cache directory.' };
  }
}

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

// An index miss alone cannot distinguish an absent legacy entry from an
// ignored or unreadable one. Inspect metadata only, without following links
// or descending into excluded directories. A directory is not a file match.
function missingEntry(root: string, target: string) {
  if (!validIndexedPath(target)) return false;
  let path = root;
  try {
    const parts = target.split('/');
    for (const [i, part] of parts.entries()) {
      path = join(path, part);
      const stat = lstatSync(path, { throwIfNoEntry: false });
      if (!stat) return true;
      if (!stat.isDirectory() || (i < parts.length - 1 && EXCLUDED_DIRS.has(part))) return false;
    }
    return true;
  } catch {
    return false;
  }
}

function currentManifest(session: Session, info: Description) {
  if (!info.manifestStamp) return true;
  try {
    return (
      signature(lstatSync(checkedPath(session.root, manifest))) === info.manifestStamp &&
      (!info.missingEntries || info.missingEntries.every((path) => missingEntry(session.root, path)))
    );
  } catch {
    return false;
  }
}

// Only indexed files can supply contents or become verification entries.
async function describe(session: Session, alias: string, workspace: Workspace): Promise<Description> {
  const info: Description = { alias, name: workspace.name, files: workspace.summary.files };
  const detail = await indexed(session, manifest);
  if (!detail || detail.bytes > 131072 || detail.lines > 500) return info;
  // Capture before the stamp-checked worker read so a later redirect cannot
  // be mistaken for the manifest that supplied the mapping.
  info.manifestStamp = signature(lstatSync(checkedPath(session.root, manifest)));
  const lines = (await session.query({ type: 'source', path: manifest, start: 1, count: 500 })) as string[];
  let pkg;
  try {
    pkg = JSON.parse(lines.join('\n'));
  } catch {
    return info;
  }
  if (!validPackage(pkg?.name)) return info;
  info.packageName = pkg.name;
  const exported = packageExport(pkg.exports, 'import');
  const entry = pkg.exports?.['.'] ?? pkg.exports;
  const declared = [
    pkg.source,
    exported,
    entry,
    entry?.import,
    entry?.default,
    entry?.require,
    pkg.module,
    pkg.main,
  ];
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
  // Navigation may suggest source even when an exports map forbids importing
  // the package root. Verification must follow the selected import condition.
  if (pkg.exports != null) {
    const target = exported?.slice(2);
    if (validIndexedPath(target) && (target === info.entry || (await indexed(session, target))))
      info.verificationEntry = target;
  } else {
    // Prefer the legacy package entry over bundler hints. Stop at the first
    // indexed target even if the isolated runner cannot execute its format.
    const main =
      typeof pkg.main === 'string' && pkg.main ? pkg.main.replace(/^\.\//, '').replace(/\/$/, '') : undefined;
    const targets = ['index.js', 'index.json', 'index.node'];
    if (main && main !== '.') {
      if (!validIndexedPath(main)) return info;
      targets.unshift(
        main,
        main + '.js',
        main + '.json',
        main + '.node',
        ...targets.map((name) => main + '/' + name),
      );
    }
    const missing: string[] = [];
    for (const target of targets) {
      if (validIndexedPath(target) && (target === info.entry || (await indexed(session, target)))) {
        info.verificationEntry = target;
        break;
      }
      if (!missingEntry(session.root, target)) return info;
      missing.push(target);
    }
    // Source-only packages without a main or built index retain their local mapping.
    if (!main) info.verificationEntry ??= info.entry;
    // A previously absent entry can appear without changing the manifest or index.
    if (info.verificationEntry && missing.length) info.missingEntries = missing;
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
  private retiring = new Set<Promise<number>>();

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
    // Only a scan begun after the cache writer exited can certify a no-op.
    // Health notifications and enabling the monitor alone prove nothing.
    if (record.cacheCheck === 'draining') {
      if (!state.updating) record.cacheCheck = 'waiting';
    } else if (record.cacheCheck === 'waiting' || record.cacheCheck === 'scanning') {
      if (!state.enabled || state.error) record.cacheCheck = 'waiting';
      else if (state.updating) record.cacheCheck = 'scanning';
      else if (record.cacheCheck === 'scanning' || workspace) record.cacheCheck = undefined;
    }
    if (workspace) {
      const revision = invalidate(record);
      const indexRevision = record.session.indexRevision;
      const info = await describe(record.session, state.id, workspace).catch(() => undefined);
      if (record.revision !== revision) return;
      const next = info ?? { alias: state.id, name: workspace.name, files: workspace.summary.files };
      record.info = record.cache ? { ...next, reused: record.info.reused } : next;
      if (info) record.describedAt = indexRevision;
    }
    if (this.linked.get(state.id) !== record) return;
    this.publish(workspace ? { alias: state.id, total: workspace.changes?.total ?? 0 } : undefined);
  }

  private retire(session?: Session, message?: string) {
    const wait = session?.close(message);
    if (!wait) return;
    this.retiring.add(wait);
    const done = () => this.retiring.delete(wait);
    void wait.then(done, done);
    return wait;
  }

  cancel() {
    this.version++;
    if (this.pending) {
      this.pending.exiting = this.retire(this.pending.candidate, 'Repository operation cancelled.');
      this.pending.candidate = undefined;
    }
    this.pending = undefined;
  }

  reset() {
    this.cancel();
    this.primary = undefined;
    for (const { session } of this.linked.values()) this.retire(session);
    this.linked.clear();
  }

  async bind(workspace: Workspace) {
    const session = this.active();
    if (!session || session.project.id !== workspace.id) throw new Error('Workspace changed.');
    if (this.primary?.session.project.id !== workspace.id || this.primary.session.root !== session.root)
      this.reset();
    else this.cancel();
    const version = this.version;
    const indexRevision = session.indexRevision;
    const info = await describe(session, 'r0', workspace);
    if (version !== this.version || this.active() !== session) throw new Error('Workspace changed.');
    this.primary = { session, info, describedAt: indexRevision };
  }

  async updatePrimary(workspace: Workspace) {
    const primary = this.check();
    if (workspace.id !== primary.session.project.id) throw new Error('Workspace changed.');
    const revision = invalidate(primary);
    const indexRevision = primary.session.indexRevision;
    const info = await describe(primary.session, 'r0', workspace);
    if (this.check() === primary && primary.revision === revision) {
      primary.info = info;
      primary.describedAt = indexRevision;
    }
  }

  private check(version = this.version) {
    if (version !== this.version || !this.primary || this.primary.session !== this.active())
      throw new Error('Workspace changed or repository operation cancelled.');
    return this.primary;
  }

  list(options?: { forVerification: boolean }): RepoInfo[] {
    const records = [this.check(), ...this.linked.values()];
    // Browsing can display the last published metadata. A repair must not
    // trust it during an index commit or the asynchronous manifest queries.
    if (
      options?.forVerification &&
      records.some(
        ({ session, info, describedAt, cacheCheck }) =>
          cacheCheck ||
          describedAt === null ||
          describedAt !== session.indexRevision ||
          session.status().updating ||
          !currentManifest(session, info),
      )
    )
      throw new Error('Package resolution is out of date. Wait for indexing or refresh the workspace.');
    return records.map(({ info: { manifestStamp: _stamp, missingEntries: _missing, ...info } }) => info);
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
    this.retire(session);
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

  async refreshAll(cancelled = () => false) {
    const failed: string[] = [];
    // One replacement worker at a time keeps the memory spike bounded.
    for (const alias of [...this.linked.keys()]) {
      if (cancelled()) throw new Error('Linked refresh cancelled.');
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
    cache?: Cache,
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
    const database = cache ? await cache.file(location) : ':memory:';
    this.check(version);
    const record: Repository = {
      cache,
      info: initial,
      describedAt: null,
      session: new Session(
        project,
        location,
        database,
        () => {},
        this.notify
          ? (state) => {
              void this.onIndex(record, state);
            }
          : undefined,
      ),
    };
    const candidate = (op.candidate = record.session);
    // The candidate can commit to the retained worker's database even if
    // cancelled before promotion. Fence the prior mapping before load().
    if (cache && replace) {
      const prior = staged.get(replace);
      if (prior) prior.cacheCheck = 'writing';
    }
    if (this.notify && !primary.session.status().enabled) candidate.status(false);
    const workspace = await candidate.load();
    this.check(version);
    const indexRevision = candidate.indexRevision;
    const info = await describe(candidate, alias, workspace);
    if ((await canonical(location)) !== location)
      throw new Error('Repository moved. Choose the folder again.');
    this.check(version);
    if (record.revision === undefined) {
      record.info = info;
      record.describedAt = indexRevision;
    }
    if (cache) record.info.reused = workspace.summary.reused ?? 0;
    return record;
  }

  private async finishReplacement(prior: Repository, exiting?: Promise<number>) {
    if (prior.cacheCheck !== 'writing') return;
    // A successful no-op keeps the same revision. A foreign commit publishes
    // a workspace and must finish a fresh description before verification.
    if (exiting) await exiting;
    prior.cacheCheck = prior.session.status().updating ? 'draining' : 'waiting';
  }

  private async index(root: string, replace?: string) {
    const primary = this.check();
    if (primary.session.project.id === 'demo')
      throw new Error('Open a local workspace to link repositories.');
    if (this.pending || this.managing) throw new Error('A repository is already being indexed.');
    const prior = replace ? this.linked.get(replace) : undefined;
    if (prior?.cacheCheck === 'writing') throw new Error('Wait for the previous refresh to stop.');
    const op: Operation = {};
    const version = this.version;
    this.pending = op;
    const pause = prior?.cache && this.notify && prior.session.status().enabled ? prior : undefined;
    pause?.session.status(false);
    try {
      const candidate = await this.prepare(root, version, op, this.linked, replace, false, prior?.cache);
      this.check(version);
      const alias = candidate.info.alias;
      const previous = this.linked.get(alias);
      this.linked.set(alias, candidate);
      op.candidate = undefined;
      this.retire(previous?.session);
      this.version++;
      this.publish({ alias, total: 0 });
      return this.list();
    } finally {
      const exiting = op.exiting ?? this.retire(op.candidate);
      try {
        if (prior?.cache && this.linked.get(prior.info.alias) === prior)
          await this.finishReplacement(prior, exiting);
      } finally {
        if (pause && this.linked.get(pause.info.alias) === pause && primary.session.status().enabled)
          pause.session.status(true);
        if (this.pending === op) this.pending = undefined;
      }
    }
  }

  // Do not expose a partially reopened set, or silently replace a repository
  // already referenced by an Auri draft. Publish only after every worker loads.
  private async restore(roots: string[], version: number, cache: Cache, useCache: boolean) {
    this.check(version);
    if (this.pending || this.linked.size)
      throw new Error('Unlink current repositories before reopening a saved list.');
    const op: Operation = {};
    this.pending = op;
    const staged = new Map<string, Repository>();
    op.staged = staged;
    try {
      for (const root of roots) {
        const candidate = await this.prepare(
          root,
          version,
          op,
          staged,
          undefined,
          true,
          useCache ? cache : undefined,
        );
        this.check(version);
        staged.set(candidate.info.alias, candidate);
        op.candidate = undefined;
      }
      // Finish optional accounting before publication. No async work may
      // turn an already published set into a reported restoration failure.
      const usage = await cacheUsage(cache);
      this.check(version);
      this.linked = staged;
      this.version++;
      this.publish({ alias: '', total: 0 });
      return { kind: 'links' as const, saved: roots.length, ...usage, repos: this.list() };
    } finally {
      this.retire(op.candidate);
      if (this.linked !== staged) for (const item of staged.values()) this.retire(item.session);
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
    if (req.kind === 'deployment') {
      const session = this.resolve(req.alias);
      const result = (await session.query({
        type: 'traceSource',
        revision: req.revision,
        path: req.path,
        line: req.line,
      })) as SourceCheck;
      this.check(version);
      return result;
    }
    if (req.kind === 'impact') {
      const revisions = [primary, ...this.linked.values()].map((item) => [item, item.revision] as const);
      return linkedImpact(this.list(), req.alias, req.path, async (alias, q) => {
        const data = (await this.resolve(alias).query(q)) as ReachResult;
        this.check(version);
        if (revisions.some(([item, rev]) => rev !== item.revision))
          throw new Error('Repository changed during impact analysis. Try again.');
        return data;
      });
    }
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
    if (!['saved', 'save', 'restore', 'restoreCached', 'clearCache', 'forget'].includes(req.kind))
      throw invalid;
    const cache = linkedCache(profile, primary.session.root);
    const restoring = req.kind === 'restore' || req.kind === 'restoreCached';
    const store = savedLinks(profile, primary.session.root, maxLinked);
    const current = () => this.check(version);
    if (req.kind === 'saved') {
      const saved = (await store.load()).length;
      const usage = await cacheUsage(cache);
      current();
      return { kind: 'links', saved, ...usage, repos: this.list() };
    }
    if (this.managing || this.pending) throw new Error('Wait for the current repository operation.');
    this.managing = true;
    try {
      // Wait for unlinked workers to release their SQLite handles before
      // reopening the same database or removing its files.
      if (req.kind === 'clearCache' || req.kind === 'restoreCached') {
        await Promise.all(this.retiring);
        current();
      }
      if (req.kind === 'clearCache') {
        if ([...this.linked.values()].some((item) => item.cache))
          throw new Error('Unlink cached repositories before removing their indexes.');
        const approved = await confirm(
          'Clear linked indexes?',
          'Delete all cached linked indexes for this workspace. Saved folder paths and source files will stay in place.',
        );
        current();
        if (approved) await cache.clear(current);
        return {
          kind: 'links',
          saved: (await store.load()).length,
          repos: this.list(),
          ...(approved ? { cachedBytes: 0 } : await cacheUsage(cache)),
          cancelled: !approved,
        };
      }
      const roots =
        req.kind === 'save'
          ? [...this.linked.values()].map((item) => item.session.root)
          : restoring
            ? await store.load()
            : [];
      current();
      if (req.kind !== 'forget') store.check(roots);
      if (restoring && this.linked.size)
        throw new Error('Unlink current repositories before reopening a saved list.');
      const title =
        req.kind === 'save'
          ? 'Remember linked repositories?'
          : req.kind === 'restoreCached'
            ? 'Open and cache linked repositories?'
            : restoring
              ? 'Open saved repositories?'
              : 'Forget saved repositories?';
      const explanation =
        req.kind === 'save'
          ? 'Save these folder paths in your private profile for this workspace. This replaces its previous list. Opening these folders again requires confirmation.'
          : req.kind === 'restoreCached'
            ? 'Store paths, symbols, import records and search data derived from source in this private profile until you clear linked indexes. Indexes can contain sensitive information. Verify every folder before continuing.'
            : restoring
              ? 'Verify each path before allowing Yggdrasil and Auri to index these folders locally.'
              : 'Remove the list for this workspace. Current links and repository files will stay in place.';
      const approved = await confirm(title, [explanation, ...roots].join('\n\n'));
      current();
      if (!approved) return { kind: 'links', saved: 0, repos: this.list(), cancelled: true };
      if (restoring) return await this.restore(roots, version, cache, req.kind === 'restoreCached');
      const usage = await cacheUsage(cache);
      current();
      if (req.kind === 'save') await store.save(roots, current);
      else await store.forget(current);
      current();
      return { kind: 'links', saved: roots.length, ...usage, repos: this.list() };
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
    const { listed: repos, checkRevision } = pinRepositories(this);
    const checkTrace = () => {
      this.check(version);
      checkRevision();
    };
    const results = await Promise.all(
      repos.map(async (repo) => ({
        repo,
        data: (await this.resolve(repo.alias).query({ type: 'investigate', query })) as Investigation,
      })),
    );
    checkTrace();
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
        const terms =
          name.length < 3
            ? ["'", '"', '`'].flatMap((quote) => [quote + name + quote, quote + name + '/'])
            : [name];
        for (const term of terms) {
          const hits = (await this.resolve(repo.alias).query({
            type: 'search',
            mode: 'text',
            query: term,
          })) as Hit[];
          checkTrace();
          if (hits.length === RESULT_LIMIT) partial = true;
          for (const hit of hits) files.add(hit.path);
        }
        if (files.size > consumerLimit) partial = true;
        for (const path of [...files].slice(0, consumerLimit)) paths.add(path);
      }
      for (const path of paths) {
        const file = await this.detail(repo.alias, path);
        checkTrace();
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
