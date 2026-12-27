import {
  validRepository,
  type GitHubBridge,
  type GitHubRequest,
  type GitHubResult,
  type GitHubPage,
  type GitHubCI,
  type PullSummary,
  type PullRequest,
  type GitHubAnnotation,
  type GitHubFile,
  type GitHubCheck,
} from '../shared/github.js';

const pageSize = 25;
const maxBytes = 4 * 1024 * 1024;
const maxPages = 120;
class OversizedResponse extends Error {
  constructor() {
    super('GitHub returned over 4 MiB. Review this change on GitHub.');
  }
}
const shaPattern = /^[a-f\d]{40}$/;
const positive = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n > 0;
const sha = (s: unknown): s is string => typeof s === 'string' && shaPattern.test(s);

function validate(req: GitHubRequest) {
  if (
    !req ||
    typeof req.workspace !== 'string' ||
    !req.workspace ||
    req.workspace.length > 128 ||
    !validRepository(req.repository)
  )
    throw new Error('Use a GitHub repository name such as owner/project.');
  if (typeof req.token !== 'string' || !/^[a-zA-Z0-9_\-.]{0,512}$/.test(req.token))
    throw new Error('Enter a GitHub token without spaces or an authorization prefix.');
  if (req.kind !== 'review' && (!positive(req.page) || req.page > maxPages))
    throw new Error('Invalid GitHub page.');
  switch (req.kind) {
    case 'pulls':
      if (['open', 'closed', 'all'].includes(req.state)) return;
      break;
    case 'review':
      if (positive(req.number)) return;
      break;
    case 'files':
      if (positive(req.number) && sha(req.head) && sha(req.base)) return;
      break;
    case 'checks':
      if (sha(req.head)) return;
      break;
    case 'annotations':
      if (positive(req.run) && sha(req.head)) return;
      break;
  }
  throw new Error('Invalid GitHub request.');
}

function invalid(): never {
  throw new Error('Unexpected GitHub response. Reload the pull request.');
}
function row(x: unknown): Record<string, unknown> {
  if (!x || typeof x !== 'object' || Array.isArray(x)) return invalid();
  return x as Record<string, unknown>;
}
function count(n: unknown) {
  if (n === 0 || positive(n)) return n;
  return invalid();
}
function text(v: unknown, max = 256) {
  if (typeof v !== 'string') return '';
  const clean = v.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, '�');
  return clean.length > max ? clean.slice(0, max) + '…' : clean;
}
function path(v: unknown) {
  if (typeof v !== 'string' || !v || v.length > 4096) return invalid();
  return v;
}
function summary(x: unknown): PullSummary {
  const pr = row(x);
  if (!positive(pr.number) || typeof pr.title !== 'string' || (pr.state !== 'open' && pr.state !== 'closed'))
    return invalid();
  return {
    number: pr.number,
    title: text(pr.title, 512),
    state: pr.merged === true || pr.merged_at ? 'merged' : pr.state,
    draft: pr.draft === true,
    author: pr.user ? text(row(pr.user).login, 100) : '',
    updated: text(pr.updated_at, 40),
  };
}
function detail(x: unknown, number: number): PullRequest {
  const pr = row(x),
    base = row(pr.base),
    head = row(pr.head);
  if (pr.number !== number || !sha(base.sha) || !sha(head.sha)) return invalid();
  return {
    ...summary(pr),
    base: base.sha,
    head: head.sha,
    baseRef: text(base.ref),
    headRef: text(head.ref),
    files: count(pr.changed_files),
    additions: count(pr.additions),
    deletions: count(pr.deletions),
    body: text(pr.body, 8000),
  };
}
function file(x: unknown): GitHubFile {
  const f = row(x);
  const patch = typeof f.patch === 'string' ? f.patch : undefined;
  return {
    path: path(f.filename),
    previous: f.previous_filename ? path(f.previous_filename) : undefined,
    status: text(f.status, 32),
    additions: count(f.additions),
    deletions: count(f.deletions),
    patch: patch === undefined ? undefined : text(patch, 128000),
    clipped: (patch?.length ?? 0) > 128000,
  };
}
function result(status: string): GitHubCheck['result'] {
  if (
    ['failure', 'error', 'timed_out', 'cancelled', 'action_required', 'startup_failure', 'stale'].includes(
      status,
    )
  )
    return 'failed';
  if (status === 'success') return 'passed';
  if (['pending', 'queued', 'in_progress', 'requested', 'waiting'].includes(status)) return 'waiting';
  if (status === 'neutral' || status === 'skipped') return 'neutral';
  return 'unknown';
}
function check(x: unknown, head: string): GitHubCheck {
  const run = row(x);
  if (!positive(run.id) || run.head_sha !== head) return invalid();
  const output = run.output ? row(run.output) : {};
  const status = text(run.conclusion ?? run.status, 64);
  return {
    run: run.id,
    name: text(run.name) || 'Unnamed check',
    status,
    result: result(status),
    description: [text(output.title, 512), text(output.summary, 4000)].filter(Boolean).join('\n'),
    annotations: count(output.annotations_count ?? 0),
  };
}
function status(x: unknown): GitHubCheck {
  const s = row(x);
  const state = text(s.state, 64);
  return {
    name: text(s.context) || 'Commit status',
    status: state,
    result: result(state),
    description: text(s.description, 1000),
    annotations: 0,
  };
}
function annotation(x: unknown): GitHubAnnotation {
  const a = row(x);
  if (!positive(a.start_line) || !positive(a.end_line) || a.end_line < a.start_line) return invalid();
  return {
    path: path(a.path),
    line: a.start_line,
    end: a.end_line,
    level: text(a.annotation_level, 32),
    title: text(a.title, 256),
    message: text(a.message, 4000),
  };
}

function httpError(response: Response) {
  const { headers, status } = response;
  if (
    status === 429 ||
    (status === 403 && (headers.get('x-ratelimit-remaining') === '0' || headers.has('retry-after')))
  ) {
    const retry = Number(headers.get('retry-after'));
    const reset = Number(headers.get('x-ratelimit-reset'));
    const seconds = retry > 0 ? retry : reset - Math.floor(Date.now() / 1000);
    return seconds > 0 && seconds < 86400
      ? 'GitHub rate limit reached. Retry in ' + Math.ceil(seconds) + ' seconds.'
      : 'GitHub rate limit reached. Wait before retrying.';
  }
  if (status === 401) return 'GitHub rejected the token. Check its validity and expiration.';
  if (status === 403)
    return 'GitHub denied access. Check repository permissions, organization policies or rate limits.';
  if (status === 404)
    return 'GitHub could not find this resource. Verify the repository, PR and token permissions.';
  if (status >= 300 && status < 400)
    return 'GitHub redirected this request. Enter the current repository name.';
  return 'GitHub request failed (HTTP ' + status + '). Try again later.';
}
type PageResponse = { data: unknown; next: boolean };

// Do not follow pagination URLs, patch links, or check details URLs from
// responses. All requests use the same origin and the same validated repo.
class Client {
  constructor(
    private readonly repository: string,
    private readonly token: string,
    private readonly signal: AbortSignal,
    private readonly transport: typeof fetch,
  ) {}
  async get(route: string): Promise<PageResponse> {
    let response: Response;
    try {
      response = await this.transport('https://api.github.com/repos/' + this.repository + '/' + route, {
        method: 'GET',
        signal: this.signal,
        redirect: 'manual',
        credentials: 'omit',
        cache: 'no-store',
        headers: {
          Accept: 'application/vnd.github+json',
          'X-GitHub-Api-Version': '2022-11-28',
          'User-Agent': 'Yggdrasil',
          ...(this.token ? { Authorization: 'Bearer ' + this.token } : {}),
        },
      });
    } catch {
      throw new Error('Could not reach GitHub. Check the connection and try again.');
    }
    if (!response.ok || !response.body || Number(response.headers.get('content-length')) > maxBytes) {
      await response.body?.cancel().catch(() => {});
      if (!response.ok) throw new Error(httpError(response));
      if (!response.body) throw new Error('Missing GitHub response.');
      throw new OversizedResponse();
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let size = 0,
      body = '';
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > maxBytes) break;
        body += decoder.decode(value, { stream: true });
      }
      body += decoder.decode();
    } catch {
      throw new Error('GitHub response interrupted. Try again.');
    } finally {
      await reader.cancel().catch(() => {});
    }
    if (size > maxBytes) throw new OversizedResponse();
    this.signal.throwIfAborted();
    try {
      return { data: JSON.parse(body), next: /;\s*rel="next"/.test(response.headers.get('link') ?? '') };
    } catch {
      return invalid();
    }
  }
  async pull(number: number) {
    return detail((await this.get('pulls/' + number)).data, number);
  }
  async files(number: number, base: string, head: string, page: number) {
    const response = await this.get('pulls/' + number + '/files?' + pagination(page));
    // GitHub's files endpoint is scoped to a PR, not a commit. Discard the
    // batch if either tip changed while loading or between pages.
    const current = await this.pull(number);
    if (current.head !== head || current.base !== base)
      throw new Error('The PR changed on GitHub. Reload before continuing.');
    const files = items(response, page, file);
    if (current.files > 3000) files.limited = true;
    return files;
  }
  async checks(head: string, page: number): Promise<GitHubCI> {
    const path = 'commits/' + head;
    const parts = await Promise.allSettled([
      this.get(path + '/check-runs?filter=latest&' + pagination(page)).then((response) =>
        items({ ...response, data: row(response.data).check_runs }, page, (x) => check(x, head)),
      ),
      this.get(path + '/status?' + pagination(page)).then((response) => {
        const data = row(response.data);
        if (data.sha !== head) return invalid();
        return items({ ...response, data: data.statuses }, page, status);
      }),
    ]);
    this.signal.throwIfAborted();
    const ci: GitHubCI = { items: [], next: false, limited: false, page, warnings: [] };
    parts.forEach((part, i) => {
      if (part.status === 'rejected') {
        ci.warnings.push(
          (i ? 'Commit statuses unavailable. ' : 'Check runs unavailable. ') + part.reason.message,
        );
      } else {
        ci.items.push(...part.value.items);
        ci.next ||= part.value.next;
        ci.limited ||= part.value.limited;
      }
    });
    return ci;
  }
  async load(req: GitHubRequest): Promise<GitHubResult> {
    switch (req.kind) {
      case 'pulls':
        return {
          kind: 'pulls',
          ...items(
            await this.get(
              'pulls?state=' + req.state + '&sort=updated&direction=desc&' + pagination(req.page),
            ),
            req.page,
            summary,
          ),
        };
      case 'review': {
        const pull = await this.pull(req.number);
        const [page, ci] = await Promise.all([
          this.files(req.number, pull.base, pull.head, 1).catch((error) => {
            if (error instanceof OversizedResponse) return error;
            throw error;
          }),
          this.checks(pull.head, 1),
        ]);
        // Keep the immutable commit's CI evidence usable even when GitHub
        // sends a patch too large for the client to display.
        if (page instanceof OversizedResponse)
          return {
            kind: 'review',
            pull,
            ci,
            fileWarning: page.message,
            files: { items: [], page: 1, next: false, limited: false },
          };
        return { kind: 'review', pull, files: page, ci };
      }
      case 'files':
        return { kind: 'files', ...(await this.files(req.number, req.base, req.head, req.page)) };
      case 'checks':
        return { kind: 'checks', ...(await this.checks(req.head, req.page)) };
      case 'annotations': {
        const path = 'check-runs/' + req.run;
        const run = row((await this.get(path)).data);
        if (run.head_sha !== req.head || run.id !== req.run) return invalid();
        return {
          kind: 'annotations',
          ...items(await this.get(path + '/annotations?' + pagination(req.page)), req.page, annotation),
        };
      }
    }
  }
}
const pagination = (page: number) => 'per_page=' + pageSize + '&page=' + page;
function items<T>(response: PageResponse, page: number, parse: (value: unknown) => T): GitHubPage<T> {
  if (!Array.isArray(response.data) || response.data.length > pageSize) return invalid();
  return {
    items: response.data.map(parse),
    page,
    next: response.next && page < maxPages,
    limited: response.next && page >= maxPages,
  };
}

export class GitHub implements GitHubBridge {
  private pending?: AbortController;
  constructor(private readonly transport?: typeof fetch) {}
  cancel() {
    this.pending?.abort();
    this.pending = undefined;
  }
  async request(req: GitHubRequest): Promise<GitHubResult> {
    validate(req);
    if (this.pending) throw new Error('A GitHub request is already running.');
    const controller = (this.pending = new AbortController());
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, 30000);
    try {
      const data = await new Client(
        req.repository,
        req.token,
        controller.signal,
        this.transport ?? fetch,
      ).load(req);
      controller.signal.throwIfAborted();
      return data;
    } catch (error) {
      if (controller.signal.aborted)
        throw new Error(timedOut ? 'GitHub request timed out. Try again.' : 'GitHub request cancelled.');
      throw error;
    } finally {
      clearTimeout(timer);
      controller.abort();
      if (this.pending === controller) this.pending = undefined;
    }
  }
}
