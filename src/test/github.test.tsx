import { continueWorkspace } from '../renderer/session';
import { act, render, screen, fireEvent, waitFor } from '@testing-library/react';
import { afterEach, it, expect, vi, describe } from 'vitest';
import { GitHub } from '../main/github.js';
import { validRepository, validGitHubPath, type GitHubRequest } from '../shared/github';
import { GitHubReview } from '../renderer/github/GitHubReview';
import type { Workspace, Query } from '../shared/platform';
import type { CheckoutProof } from '../shared/reviewProof';

const head = 'a'.repeat(40),
  base = 'b'.repeat(40);
const context = { repository: 'acme/app', workspace: 'sample', token: 'fixture_only' };
const pulls = { ...context, kind: 'pulls', page: 1, state: 'open' } as const;
const review = { ...context, kind: 'review', number: 5 } as const;
const pull = {
  number: 5,
  title: 'Harden checkout',
  state: 'open',
  head: { sha: head, ref: 'checkout' },
  base: { sha: base, ref: 'main' },
  user: { login: 'developer' },
  additions: 1,
  deletions: 1,
  changed_files: 1,
  updated_at: '2025-04-02T14:35:09Z',
  body: '<script>secret()</script>',
};
const file = {
  filename: 'cart.ts',
  status: 'modified',
  additions: 1,
  deletions: 1,
  patch: '@@ -2,2 +2,2 @@\n-value = 1\n+value = 2\n return value',
};
const job = {
  id: 777,
  name: 'checkout test',
  head_sha: head,
  status: 'completed',
  conclusion: 'failure',
  output: { summary: 'Unexpected unit price', annotations_count: 1 },
};
const status = { context: 'formatting', state: 'success', description: 'Looks good' };
const note = {
  path: 'cart.ts',
  title: 'Unexpected value',
  message: 'Expected 3, received 2',
  start_line: 3,
  end_line: 3,
  annotation_level: 'failure',
};
const fixture: Record<string, unknown> = {
  pulls: [pull],
  'pulls/5': pull,
  'pulls/5/files': [file],
  ['commits/' + head + '/check-runs']: { check_runs: [job] },
  ['commits/' + head + '/status']: { sha: head, statuses: [status] },
  'check-runs/777': job,
  'check-runs/777/annotations': [note],
};
function mocked(overrides: Record<string, unknown> = {}) {
  const routes = { ...fixture, ...overrides };
  const fetch = vi.fn(async (url: string | URL | Request, _options?: RequestInit) => {
    const route = new URL(String(url)).pathname.replace('/repos/acme/app/', '');
    const entry = routes[route];
    if (entry === undefined) throw new Error('Unexpected URL ' + route);
    return entry instanceof Response ? entry : Response.json(typeof entry === 'function' ? entry() : entry);
  });
  return { fetch, github: new GitHub(fetch) };
}
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('read-only GitHub transport', () => {
  it('limits routes, parameters, authentication and response fields', async () => {
    const response = Response.json([{ ...pull, unsafe: 'sensitive' }], {
      headers: { Link: '<https://attacker.invalid/>; rel="next"' },
    });
    const { github, fetch } = mocked({ pulls: response });
    const list = await github.request(pulls);
    expect(list).toMatchObject({
      kind: 'pulls',
      items: [{ title: pull.title, author: 'developer' }],
      next: true,
    });
    expect(JSON.stringify(list)).not.toContain('sensitive');
    expect(fetch).toHaveBeenCalledOnce();
    expect(fetch).toHaveBeenCalledWith(
      'https://api.github.com/repos/acme/app/pulls?state=open&sort=updated&direction=desc&per_page=25&page=1',
      expect.objectContaining({
        method: 'GET',
        redirect: 'manual',
        credentials: 'omit',
        cache: 'no-store',
        headers: expect.objectContaining({ Authorization: 'Bearer fixture_only' }),
      }),
    );
    const publicApi = mocked();
    await publicApi.github.request({ ...pulls, token: '', page: 2 });
    expect(publicApi.fetch.mock.calls[0][1]?.headers).not.toHaveProperty('Authorization');
  });
  it('blocks malformed routes before any network call', async () => {
    const { github, fetch } = mocked();
    for (const repository of [
      'user/..',
      'user/.',
      'user/x?',
      'user/x#',
      'user1/other/pr',
      'https://example.test/r',
      '../owner/repo',
      'u/x\n',
      'u/%2e',
      'u/a:b',
    ]) {
      expect(validRepository(repository)).toBe(false);
      await expect(github.request({ ...pulls, repository })).rejects.toThrow();
    }
    for (const item of [
      { page: 0 },
      { page: 121 },
      { page: 1.5 },
      { state: 'open/aaa' },
      { token: 'token\nInjected' },
      { kind: 'review', number: -1 },
      { kind: 'checks', head: '../pulls' },
      { kind: 'annotations', run: '7/..', head },
    ]) {
      await expect(github.request({ ...pulls, ...item } as GitHubRequest)).rejects.toThrow();
    }
    for (const path of ['.', '/root', 'a/../b', 'a\\b', 'u\u202ex', 'foo:bar', 'a//z'])
      expect(validGitHubPath(path)).toBe(false);
    expect(fetch).not.toHaveBeenCalled();
  });
  it('maps PR changed files, CI results and matching check annotations to one head', async () => {
    const { github, fetch } = mocked();
    const result = await github.request(review);
    expect(result).toMatchObject({
      kind: 'review',
      pull: { head, base, files: 1 },
      files: { items: [{ path: 'cart.ts', patch: file.patch }] },
      ci: {
        warnings: [],
        items: [
          { run: 777, result: 'failed', annotations: 1 },
          { result: 'passed', name: 'formatting' },
        ],
      },
    });
    expect(fetch).toHaveBeenCalledTimes(5);
    const notes = await github.request({ ...context, kind: 'annotations', head, run: 777, page: 1 });
    expect(notes).toMatchObject({ items: [{ path: 'cart.ts', line: 3, message: note.message }] });
    expect(JSON.stringify(notes)).not.toContain(context.token);
  });
  it('refuses a moving head and annotation requests for an unrelated check', async () => {
    let n = 0;
    const { github, fetch } = mocked({
      'pulls/5': () => (n++ ? { ...pull, head: { sha: 'f'.repeat(40) } } : pull),
    });
    await expect(github.request(review)).rejects.toThrow(/PR changed/);
    await expect(
      github.request({ ...context, kind: 'annotations', head: base, run: 777, page: 1 }),
    ).rejects.toThrow();
    expect(fetch.mock.calls.some(([url]) => String(url).includes('/annotations'))).toBe(false);
  });
  it('keeps accessible statuses while reporting unavailable check runs', async () => {
    const { github } = mocked({
      ['commits/' + head + '/check-runs']: new Response('private', { status: 403 }),
    });
    const result = await github.request(review);
    expect(result).toMatchObject({
      ci: { items: [{ result: 'passed' }], warnings: [expect.stringMatching(/denied access/)] },
    });
    expect(JSON.stringify(result)).not.toContain('private');
  });
  it('bounds pages, handles missing binary patches and clips large patches', async () => {
    const { github } = mocked({
      'pulls/5/files': [
        { ...file, patch: undefined },
        { ...file, filename: 'second', patch: 'a'.repeat(150000) },
      ],
    });
    const result = await github.request({ ...context, kind: 'files', head, base, page: 1, number: 5 });
    if (result.kind !== 'files') throw new Error('Missing files');
    expect(result.items[0].patch).toBeUndefined();
    expect(result.items[1].clipped).toBe(true);
    expect(result.items[1].patch?.length).toBeLessThanOrEqual(128001);
    await expect(mocked({ pulls: Array(26).fill(pull) }).github.request(pulls)).rejects.toThrow(/Unexpected/);
  });
  it.each([
    [301, /redirected/],
    [401, /rejected/],
    [404, /could not find/],
    [429, /Retry in 15 seconds/],
    [502, /HTTP 502/],
  ] as const)('reports HTTP %i without returning server text', async (code, expected) => {
    const { github, fetch } = mocked({
      pulls: new Response('some secret', {
        status: code,
        headers: { 'retry-after': '15', location: 'https://external.invalid/' },
      }),
    });
    const call = github.request(pulls);
    await expect(call).rejects.toThrow(expected);
    await expect(call).rejects.not.toThrow(/secret|fixture_only/);
    expect(fetch).toHaveBeenCalledOnce();
  });
  it('retains immutable CI evidence when the first page exceeds the byte limit', async () => {
    const { github } = mocked({
      'pulls/5/files': new Response('oversized', { headers: { 'content-length': '9999999' } }),
    });
    const result = await github.request(review);
    expect(result).toMatchObject({
      kind: 'review',
      fileWarning: expect.stringMatching(/4 MiB/),
      files: { items: [] },
      ci: { warnings: [], items: [{ result: 'failed' }, { result: 'passed' }] },
    });
  });
  it('bounds response bytes even without a Content-Length and hides underlying errors', async () => {
    await expect(mocked({ pulls: new Response('x'.repeat(4194305)) }).github.request(pulls)).rejects.toThrow(
      /4 MiB/,
    );
    await expect(mocked({ pulls: new Response('not json') }).github.request(pulls)).rejects.toThrow(
      /Unexpected/,
    );
    await expect(
      new GitHub(async () => {
        throw new Error('secret');
      }).request(pulls),
    ).rejects.toThrow(/Could not reach/);
  });
  it('cancels in-flight work, prevents overlap and enforces a deadline', async () => {
    vi.useFakeTimers();
    const github = new GitHub(
      (_url, options) =>
        new Promise<Response>((_resolve, reject) => {
          options?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
        }),
    );
    const first = github.request(pulls);
    await expect(github.request(pulls)).rejects.toThrow(/already running/);
    github.cancel();
    await expect(first).rejects.toThrow(/cancelled/);
    const second = github.request(pulls);
    vi.advanceTimersByTime(30000);
    await expect(second).rejects.toThrow(/timed out/);
  });
});

const workspace = (): Workspace => ({
  id: 'sample',
  name: 'sample',
  entry: 'cart.ts',
  location: 'sample',
  summary: { files: 1, skipped: 0, symbols: 0, languages: [], edges: 0, updated: 0 },
});
function setup(overrides?: Record<string, unknown>) {
  const { github, fetch } = mocked(overrides);
  const match: CheckoutProof = { kind: 'checkout', head, match: true, path: 'cart.ts' };
  const query = vi.fn(async (input: Query) =>
    input.type === 'review'
      ? { base, head, patch: { path: 'cart.ts', matchesWorkspace: true } }
      : (match as CheckoutProof),
  );
  vi.stubGlobal('yggdrasil', { github, query });
  const props = { workspace: workspace(), go: vi.fn(), ask: vi.fn(), compare: vi.fn(), onAnalyze: vi.fn() };
  const tab = render(<GitHubReview {...props} />);
  const repo = screen.getByLabelText('GitHub repository');
  fireEvent.change(repo, { target: { value: context.repository } });
  return { fetch, props, query, tab, repo };
}
describe('GitHub review', { timeout: 15000 }, () => {
  it('requires an explicit request and clears the token on repository changes', () => {
    const { repo, fetch } = setup();
    const token = screen.getByLabelText('GitHub token');
    fireEvent.change(token, { target: { value: 'example' } });
    expect(token).toHaveValue('example');
    fireEvent.change(repo, { target: { value: 'other/project' } });
    expect(token).toHaveValue('');
    expect(fetch).not.toHaveBeenCalled();
  });
  it('follows a PR to its patch and failing CI annotation, then opens the corresponding local source and Auri', async () => {
    const { props, query, tab } = setup();
    fireEvent.change(screen.getByLabelText('GitHub token'), { target: { value: 'fixture' } });
    fireEvent.click(screen.getByRole('button', { name: 'List pull requests' }));
    fireEvent.click(await screen.findByText(pull.title));
    expect(await screen.findByText('+value = 2')).toBeVisible();
    expect(screen.getByText('-value = 1')).toBeVisible();
    expect(screen.getByText(/1 failed on page/)).toBeVisible();
    expect(document.querySelector('script')).toBeNull();
    fireEvent.click(screen.getByText('Compare local commits'));
    expect(props.compare).toHaveBeenCalledWith(base, head);
    fireEvent.click(screen.getByText('CI checks'));
    expect(screen.getByText('failure')).toBeVisible();
    expect(screen.getByText('success')).toBeVisible();
    expect(screen.getByText('Unexpected unit price')).toBeVisible();
    fireEvent.click(screen.getByText('Load annotations (1)'));
    expect(await screen.findByText(note.message)).toBeVisible();
    fireEvent.click(screen.getByText('View annotated patch'));
    expect(document.querySelector('[data-annotation]')).toHaveTextContent('return value');
    expect(screen.getByText(note.message)).toBeVisible();
    fireEvent.click(screen.getByText('CI checks'));
    expect(query).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('Ask Auri about local code'));
    await waitFor(() => expect(props.ask).toHaveBeenCalledWith('cart.ts', 3));
    fireEvent.click(screen.getByText('Trace failure with Auri'));
    await waitFor(() => expect(props.ask).toHaveBeenLastCalledWith('cart.ts', 3, true));
    fireEvent.click(screen.getByText('Open local file'));
    await waitFor(() => expect(props.go).toHaveBeenCalledWith('cart.ts', 'Source', 3));
    tab.unmount();
    // A separately opened workspace with the same id has no saved PR or token.
    const reopened = render(<GitHubReview {...props} workspace={workspace()} />);
    expect(screen.getByLabelText('GitHub repository')).toHaveValue('');
    expect(screen.getByLabelText('GitHub token')).toHaveValue('');
    expect(screen.queryByText(note.message)).toBeNull();
    reopened.unmount();
    render(<GitHubReview {...props} />);
    expect(screen.getByText(note.message)).toBeVisible();
    fireEvent.click(screen.getByText('Repository settings'));
    expect(screen.getByLabelText('GitHub token')).toHaveValue('');
    fireEvent.click(screen.getByText('Clear session'));
    expect(screen.queryByText(note.message)).toBeNull();
    expect(screen.getByLabelText('GitHub repository')).toHaveValue('');
  });
  it('checks the exact PR head before a local jump and offers only the local comparison for Auri patch review', async () => {
    const { props, query } = setup();
    fireEvent.change(screen.getByLabelText('Pull request number'), { target: { value: '5' } });
    fireEvent.click(screen.getByText('Open PR'));
    const analyze = await screen.findByText('Review patch with Auri');
    query.mockResolvedValueOnce({ kind: 'checkout', head, match: false, reason: 'Local changes' });
    fireEvent.click(analyze);
    expect(await screen.findByRole('alert')).toHaveTextContent('Local changes');
    expect(query).toHaveBeenCalledWith({
      type: 'reviewProof',
      kind: 'checkout',
      head,
      path: 'cart.ts',
      line: 1,
    });
    expect(props.onAnalyze).not.toHaveBeenCalled();
    fireEvent.click(analyze);
    await waitFor(() => expect(props.onAnalyze).toHaveBeenCalledWith('cart.ts', base, head));
    expect(query).toHaveBeenLastCalledWith({ type: 'review', path: 'cart.ts', base, head });
    expect(props.ask).not.toHaveBeenCalled();
  });
  it.each(['Open local file', 'Ask Auri about local code', 'Review patch with Auri'])(
    'invalidates a pending %s handoff when the local index changes',
    async (action) => {
      const { props, query, tab } = setup();
      fireEvent.change(screen.getByLabelText('Pull request number'), { target: { value: '5' } });
      fireEvent.click(screen.getByText('Open PR'));
      const button = await screen.findByText(action);
      const patch = action === 'Review patch with Auri';
      if (patch) query.mockResolvedValueOnce({ kind: 'checkout', head, match: true, path: 'cart.ts' });
      let finish!: () => void;
      query.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = () =>
              resolve(
                patch
                  ? { base, head, patch: { path: 'cart.ts', matchesWorkspace: true } }
                  : { kind: 'checkout', head, match: true, path: 'cart.ts' },
              );
          }),
      );
      fireEvent.click(button);
      await waitFor(() => expect(query).toHaveBeenCalledTimes(patch ? 2 : 1));
      const next = { ...props.workspace, summary: { ...props.workspace.summary, updated: 1 } };
      continueWorkspace(props.workspace, next);
      // A bridge reply can also settle before the monitor render commits.
      const beforeRender = action === 'Ask Auri about local code';
      if (beforeRender) await act(async () => finish());
      tab.rerender(<GitHubReview {...props} workspace={next} />);
      expect(await screen.findByRole('alert')).toHaveTextContent('workspace changed');
      if (!beforeRender) await act(async () => finish());
      expect(props.go).not.toHaveBeenCalled();
      expect(props.ask).not.toHaveBeenCalled();
      expect(props.onAnalyze).not.toHaveBeenCalled();
      fireEvent.click(screen.getByText('Open local file'));
      await waitFor(() => expect(props.go).toHaveBeenCalledWith('cart.ts', 'Source', 1));
    },
  );
  it('does not open a workspace file when the loaded head cannot be confirmed', async () => {
    const { props, query } = setup();
    query.mockResolvedValueOnce({ kind: 'checkout', head: base, match: true, path: 'cart.ts' });
    fireEvent.change(screen.getByLabelText('Pull request number'), { target: { value: '5' } });
    fireEvent.click(screen.getByText('Open PR'));
    fireEvent.click(await screen.findByText('Open local file'));
    expect(await screen.findByRole('alert')).toHaveTextContent('Cannot verify');
    expect(props.go).not.toHaveBeenCalled();
  });
  it('rejects unavailable local destinations without navigating', async () => {
    const { props, query } = setup();
    query.mockRejectedValueOnce(new Error('missing'));
    fireEvent.change(screen.getByLabelText('Pull request number'), { target: { value: '5' } });
    fireEvent.click(screen.getByText('Open PR'));
    fireEvent.click(await screen.findByText('Open local file'));
    expect(await screen.findByRole('alert')).toHaveTextContent(/No file at this path/);
    expect(props.go).not.toHaveBeenCalled();
  });
});
