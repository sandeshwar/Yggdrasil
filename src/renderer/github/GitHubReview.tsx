import { useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, Check, CircleAlert, Github, RefreshCw, X } from 'lucide-react';
import type { Workspace } from '../../shared/platform';
import {
  validRepository,
  validGitHubPath,
  type GitHubAction,
  type GitHubAnnotation,
  type GitHubPage,
  type GitHubCheck,
  type GitHubReviewData,
  type PullSummary,
  type PullState,
  type GitHubFile,
} from '../../shared/github';
import { sessionStore, wasReindexed } from '../session';
import { api, IndexRevision, message, number, type Go } from '../ui';
import { PullSignals } from './PullSignals';
import './github.css';

type Props = {
  workspace: Workspace;
  go: Go;
  ask?: (path: string, line: number, incident?: true) => void;
  compare?: (base: string, head: string) => void;
  onAnalyze?: (path: string, base: string, head: string) => void;
};
type Local = (path: string, line: number, auri?: boolean | 'incident' | 'review') => void;
type Snapshot = {
  repository: string;
  state: PullState;
  pulls?: GitHubPage<PullSummary>;
  review?: GitHubReviewData;
  loadedAt?: number;
  file?: number;
  ci?: boolean;
  focus?: GitHubAnnotation;
  annotations?: GitHubPage<GitHubAnnotation> & { run: number };
};
// Preserve the selected PR during a jump to Source. The token lives only in
// local component state and dies when the tab closes.
const snapshots = sessionStore<Snapshot>();
// Never turn an escaped or shortened remote path into a local lookup key.
const displayPath = (value: string) =>
  value.replace(
    /[\x00-\x1f\x7f-\x9f\u2028-\u202e\u2066-\u2069]/g,
    (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'),
  );
const staleCheckout = 'The workspace changed. Check the local file again.';
const initial: Snapshot = { repository: '', state: 'open' };

function Pages({ data, load }: { data: GitHubPage<unknown>; load: (page: number) => void }) {
  return (
    <>
      {(data.page > 1 || data.next) && (
        <div className="gh-pages">
          <button className="small" disabled={data.page <= 1} onClick={() => load(data.page - 1)}>
            <ArrowLeft size={14} />
            Previous
          </button>
          Page {data.page}
          <button className="small" disabled={!data.next} onClick={() => load(data.page + 1)}>
            Next <ArrowRight size={14} />
          </button>
        </div>
      )}
      {data.limited && <p className="warning">Results exceed the 3,000 item limit.</p>}
    </>
  );
}
function stateOf(pr: PullSummary) {
  return pr.draft && pr.state === 'open' ? 'draft' : pr.state;
}

function LocalButtons({
  path,
  line,
  local,
  allowAsk,
}: {
  path: string;
  line: number;
  local: Local;
  allowAsk: boolean;
}) {
  if (!validGitHubPath(path) || line > 2000000) return <small>Unsupported local location</small>;
  return (
    <div className="gh-row">
      <button className="small" onClick={() => local(path, line)}>
        Open local file
      </button>
      {allowAsk && (
        <button className="small" onClick={() => local(path, line, true)}>
          Ask Auri about local code
        </button>
      )}
    </div>
  );
}

// Treat patches as plain text, never HTML. Line numbers refer to the two
// snapshots on GitHub and are intentionally separate from local navigation.
function Patch({ file, focus }: { file: GitHubFile; focus?: GitHubAnnotation }) {
  const panel = useRef<HTMLDivElement>(null);
  const [missing, report] = useState(false);
  useEffect(() => {
    if (!focus) return;
    const line = panel.current?.querySelector('[data-annotation]');
    report(!line);
    if (line) line.scrollIntoView?.({ block: 'center' });
    else panel.current?.scrollIntoView?.({ block: 'nearest' });
  }, [focus]);
  const patch = file.patch;
  if (!patch)
    return (
      <p className="gh-note">
        GitHub supplied no inline patch. This can happen for binary files, large changes or renames.
      </p>
    );
  const lines = patch.split('\n', 1501);
  let before = 0,
    after = 0;
  return (
    <>
      {(file.clipped || lines.length > 1500) && (
        <p className="warning gh-note">Patch clipped to 1,500 lines or 128,000 characters.</p>
      )}
      {focus && (
        <div className="gh-notice">
          <b>
            {focus.level} · L{focus.line}
          </b>
          <p className="gh-text wrap">{focus.message}</p>
          {missing && <span className="warning">The annotated lines fall outside this patch.</span>}
        </div>
      )}
      <div ref={panel} className="patch scroll" tabIndex={0} role="region" aria-label="GitHub patch">
        <div>
          {lines.slice(0, 1500).map((line, i) => {
            const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
            let left, right;
            if (hunk) {
              before = Number(hunk[1]);
              after = Number(hunk[2]);
            } else {
              if (before && [' ', '-'].includes(line[0])) left = before++;
              if (after && [' ', '+'].includes(line[0])) right = after++;
            }
            return (
              <div
                key={i}
                data-annotation={
                  focus && right && right >= focus.line && right <= focus.end ? 'true' : undefined
                }
                className={hunk ? 'gap' : line[0] === '+' ? 'add' : line[0] === '-' ? 'remove' : ''}
              >
                <span>{left}</span>
                <span>{right}</span>
                <code>{line}</code>
              </div>
            );
          })}
        </div>
      </div>
    </>
  );
}

function Checks({
  data,
  annotations,
  showNote,
  local,
  allowAsk,
  send,
}: {
  data: GitHubReviewData;
  annotations: Snapshot['annotations'];
  showNote: (note: GitHubAnnotation) => void;
  local: Local;
  allowAsk: boolean;
  send: (request: GitHubAction) => void;
}) {
  const { ci, pull } = data;
  const load = (page: number) => send({ kind: 'checks', page, head: pull.head });
  const order: Record<GitHubCheck['result'], number> = {
    failed: 0,
    waiting: 1,
    unknown: 2,
    neutral: 3,
    passed: 4,
  };
  const sorted = ci.items.slice().sort((a, b) => order[a.result] - order[b.result]);
  return (
    <div className="gh-checks">
      <div className="spread">
        <h3>Checks and commit statuses · {pull.head.slice(0, 10)}</h3>
        <button className="small" onClick={() => load(ci.page)}>
          <RefreshCw size={14} /> Refresh checks
        </button>
      </div>
      <p className="muted">
        Showing the PR head commit. Merge queue and test merge checks may run on other commits. Branch
        protection rules are not included.
      </p>
      {ci.warnings.map((warning) => (
        <p key={warning} className="warning">
          {warning}
        </p>
      ))}
      {!sorted.length && !ci.warnings.length && <p>No checks or statuses reported on this page.</p>}
      {sorted.map((check, i) => {
        const run = check.run;
        const loadNotes = (page: number) => {
          if (run) send({ kind: 'annotations', run, head: pull.head, page });
        };
        return (
          <div className="gh-check" key={(run ?? check.name) + '-' + i}>
            <div className="spread">
              <strong className="wrap">{check.name}</strong>
              <span className={'gh-result ' + check.result}>
                {check.result === 'failed' ? (
                  <CircleAlert size={15} />
                ) : check.result === 'passed' ? (
                  <Check size={15} />
                ) : null}
                {(check.status || 'unknown').replaceAll('_', ' ')}
              </span>
            </div>
            {check.description && (
              <details open={check.result === 'failed'}>
                <summary>{run ? 'Check output' : 'Status description'}</summary>
                <p className="gh-text wrap">{check.description}</p>
              </details>
            )}
            {run && check.annotations > 0 && (
              <button className="small" onClick={() => loadNotes(1)}>
                Load annotations ({number(check.annotations)})
              </button>
            )}
            {run && annotations?.run === run && (
              <div className="gh-notes">
                {!annotations.items.length && <p>No annotations on this page.</p>}
                {annotations.items.map((note, j) => (
                  <div key={j}>
                    <code className="wrap">
                      {note.level} · {displayPath(note.path)} L{note.line}
                      {note.end !== note.line ? '–' + note.end : ''}
                    </code>
                    {note.title && <h3 className="wrap">{note.title}</h3>}
                    <p className="gh-text wrap">{note.message}</p>
                    <div className="gh-row">
                      {data.files.items.some((file) => file.path === note.path && file.patch) && (
                        <button className="small" onClick={() => showNote(note)}>
                          View annotated patch
                        </button>
                      )}
                      <LocalButtons path={note.path} line={note.line} local={local} allowAsk={allowAsk} />
                      {allowAsk && validGitHubPath(note.path) && note.line <= 2000000 && (
                        <button className="small" onClick={() => local(note.path, note.line, 'incident')}>
                          Trace failure with Auri
                        </button>
                      )}
                    </div>
                  </div>
                ))}
                <Pages data={annotations} load={loadNotes} />
              </div>
            )}
          </div>
        );
      })}
      <Pages data={ci} load={load} />
    </div>
  );
}

export function GitHubReview({ workspace, go, ask, compare, onAnalyze }: Props) {
  const bridge = api().github;
  const [view, setView] = useState<Snapshot>(() => snapshots.get(workspace) ?? initial);
  const [token, authenticate] = useState('');
  const [pr, setPR] = useState('');
  const [error, fail] = useState('');
  const [busy, working] = useState('');
  const [settings, configure] = useState(!view.pulls && !view.review);
  const seq = useRef(0);
  const checking = useRef(false);
  const revision = useContext(IndexRevision);
  const panel = useRef<HTMLDivElement>(null);
  const { repository, state, pulls, review, ci, annotations } = view;
  const pull = review?.pull;
  const files = review?.files;
  const file = files?.items[view.file ?? 0];
  const valid = validRepository(repository);
  const validNumber = /^[1-9]\d{0,14}$/.test(pr);
  useEffect(() => {
    snapshots.set(workspace, view);
  }, [workspace, view]);
  // Hosted pages are independent of the local index. Invalidate only a
  // checkout handoff, including its second await for the pinned patch.
  useLayoutEffect(() => {
    if (!checking.current) return;
    checking.current = false;
    seq.current++;
    working('');
    fail(staleCheckout);
  }, [workspace, revision]);
  useLayoutEffect(
    () => () => {
      seq.current++;
      bridge?.cancel();
    },
    [bridge],
  );
  function cancel() {
    checking.current = false;
    seq.current++;
    bridge?.cancel();
    working('');
  }
  function update(next: Partial<Snapshot>) {
    setView((prev) => ({ ...prev, ...next }));
  }
  function reset(next = '') {
    if (busy) cancel();
    setView({ ...initial, repository: next });
    authenticate('');
    setPR('');
    fail('');
    configure(true);
  }
  async function send(action: GitHubAction) {
    if (!bridge || busy || !valid) return;
    const id = ++seq.current;
    working('Reading GitHub…');
    fail('');
    try {
      const data = await bridge.request({ ...action, workspace: workspace.id, repository, token });
      if (seq.current !== id) return;
      switch (data.kind) {
        case 'pulls':
          update({ pulls: data, review: undefined, annotations: undefined });
          break;
        case 'review':
          update({
            review: data,
            focus: undefined,
            loadedAt: Date.now(),
            file: 0,
            ci: false,
            annotations: undefined,
          });
          break;
        case 'files':
          if (review)
            update({ review: { ...review, files: data, fileWarning: undefined }, file: 0, focus: undefined });
          break;
        case 'checks':
          if (review) update({ review: { ...review, ci: data }, annotations: undefined, focus: undefined });
          break;
        case 'annotations':
          if (action.kind === 'annotations')
            update({ annotations: { ...data, run: action.run }, focus: undefined });
          break;
      }
      if (data.kind === 'review' || data.kind === 'pulls') {
        configure(false);
        if (panel.current) panel.current.scrollTop = 0;
      }
    } catch (e) {
      if (seq.current === id) fail(message(e));
    } finally {
      if (seq.current === id) working('');
    }
  }
  async function local(path: string, line: number, auri: boolean | 'incident' | 'review' = false) {
    if (busy || !pull || !validGitHubPath(path)) return;
    const id = ++seq.current;
    function current() {
      if (seq.current !== id) return false;
      if (!wasReindexed(workspace)) return true;
      fail(staleCheckout);
      return false;
    }
    checking.current = true;
    working('Checking PR head and local source…');
    fail('');
    try {
      const proof = await api().query({ type: 'reviewProof', kind: 'checkout', path, line, head: pull.head });
      if (!current()) return;
      if (proof.kind !== 'checkout' || proof.head !== pull.head) {
        fail('Cannot verify the loaded revision. Reload the pull request.');
        return;
      }
      if (!proof.match) {
        fail(proof.reason);
        return;
      }
      if (auri === 'review') {
        // GitHub's partial patch and prose are never passed to the model.
        // Offer only a local, re-openable comparison of the two pinned commits.
        const result = await api().query({
          type: 'review',
          path: proof.path,
          base: pull.base,
          head: pull.head,
        });
        if (!current()) return;
        if (
          result.base !== pull.base ||
          result.head !== pull.head ||
          !result.patch?.matchesWorkspace ||
          result.patch.path !== proof.path
        ) {
          fail('Reload the PR and refresh the index to review a matching patch.');
          return;
        }
        onAnalyze?.(proof.path, pull.base, pull.head);
      } else if (auri === 'incident') ask?.(proof.path, line, true);
      else if (auri) ask?.(proof.path, line);
      else go(proof.path, 'Source', line);
    } catch {
      if (seq.current === id)
        fail(
          auri === 'review'
            ? 'Cannot verify a local patch for this file. Check both commits are available locally and refresh the index.'
            : 'No file at this path could be verified. Check your local checkout and PR head.',
        );
    } finally {
      if (seq.current === id) {
        checking.current = false;
        working('');
      }
    }
  }
  const list = (page: number) => send({ kind: 'pulls', page, state });
  const open = (number: number) => send({ kind: 'review', number });
  const failures = review?.ci.items.filter((c) => c.result === 'failed').length ?? 0;
  return (
    <div className="gh-review scroll" ref={panel}>
      {!bridge ? (
        <p className="empty">GitHub review is available in the desktop app.</p>
      ) : (
        <>
          {(busy || error) && (
            <div className="gh-alert spread">
              {busy ? (
                <>
                  <span role="status">{busy}</span>
                  <button className="small" onClick={cancel}>
                    Cancel
                  </button>
                </>
              ) : (
                <>
                  <span className="warning wrap" role="alert">
                    {error}
                  </span>
                  <button aria-label="Dismiss GitHub error" onClick={() => fail('')}>
                    <X size={14} />
                  </button>
                </>
              )}
            </div>
          )}
          <fieldset disabled={!!busy}>
            <div className="gh-connect">
              <div className="spread">
                <h2 className="wrap">
                  <Github size={18} />
                  {settings ? 'GitHub review' : repository}
                </h2>
                <div className="gh-row">
                  {!settings && <small>{token ? 'Using token' : 'Public access'}</small>}
                  {(pulls || review) && (
                    <button className="small" aria-expanded={settings} onClick={() => configure(!settings)}>
                      {settings ? 'Hide settings' : 'Repository settings'}
                    </button>
                  )}
                  {(repository || token) && (
                    <button className="small" onClick={() => reset()}>
                      Clear session
                    </button>
                  )}
                </div>
              </div>
              {settings && (
                <>
                  <div className="gh-entry">
                    <label>
                      GitHub repository
                      <input
                        autoComplete="off"
                        placeholder="owner/repository"
                        maxLength={140}
                        spellCheck={false}
                        value={repository}
                        aria-invalid={!!repository && !valid}
                        onChange={(e) => reset(e.target.value)}
                      />
                    </label>
                    <label>
                      GitHub token
                      <input
                        type="password"
                        autoComplete="off"
                        spellCheck={false}
                        maxLength={512}
                        placeholder="Optional for public repositories"
                        value={token}
                        onChange={(e) => authenticate(e.target.value)}
                      />
                    </label>
                  </div>
                  <p className="muted">
                    Read-only requests go to api.github.com. No workspace files are uploaded. Changing the
                    repository or leaving this tab clears the token.
                  </p>
                  <div className="gh-entry">
                    <form
                      className="gh-row"
                      onSubmit={(e) => {
                        e.preventDefault();
                        list(1);
                      }}
                    >
                      <select
                        aria-label="Pull request state"
                        value={state}
                        onChange={(e) => update({ state: e.target.value as PullState, pulls: undefined })}
                      >
                        <option value="open">Open</option>
                        <option value="closed">Closed</option>
                        <option value="all">All</option>
                      </select>
                      <button className="primary" disabled={!valid}>
                        List pull requests
                      </button>
                    </form>
                    <form
                      className="gh-row"
                      onSubmit={(e) => {
                        e.preventDefault();
                        if (validNumber) open(Number(pr));
                      }}
                    >
                      <input
                        value={pr}
                        inputMode="numeric"
                        aria-label="Pull request number"
                        maxLength={15}
                        placeholder="PR number"
                        onChange={(e) => setPR(e.target.value)}
                      />
                      <button className="small" disabled={!valid || !validNumber}>
                        Open PR
                      </button>
                    </form>
                  </div>
                </>
              )}
            </div>
            {pulls && !review && (
              <div className="gh-pulls">
                <div className="spread">
                  <h2>{state === 'all' ? 'All' : state === 'open' ? 'Open' : 'Closed'} pull requests</h2>
                  <button className="small" onClick={() => list(pulls.page)}>
                    <RefreshCw size={14} />
                    Refresh list
                  </button>
                </div>
                {!pulls.items.length && <p>No pull requests on this page.</p>}
                {pulls.items.map((item) => (
                  <button className="gh-item" key={item.number} onClick={() => open(item.number)}>
                    <div>
                      <strong className="wrap">{item.title}</strong>
                      <small>
                        #{item.number} · {stateOf(item)} {item.author && ' · ' + item.author} · updated{' '}
                        {item.updated.slice(0, 10)}
                      </small>
                    </div>
                    <ArrowRight size={15} />
                  </button>
                ))}
                <Pages data={pulls} load={list} />
              </div>
            )}
            {review && pull && files && (
              <>
                <div className="gh-overview">
                  <div className="spread">
                    {pulls ? (
                      <button
                        onClick={() => {
                          update({ review: undefined, annotations: undefined });
                          fail('');
                        }}
                      >
                        <ArrowLeft size={16} />
                        Pull requests
                      </button>
                    ) : (
                      <button onClick={() => list(1)}>List {state} pull requests</button>
                    )}
                    <div className="gh-row">
                      {compare && (
                        <button
                          className="small"
                          title="Both commits must exist locally"
                          onClick={() => compare(pull.base, pull.head)}
                        >
                          Compare local commits
                        </button>
                      )}
                      <button className="small" onClick={() => open(pull.number)}>
                        <RefreshCw size={14} />
                        Reload PR
                      </button>
                    </div>
                  </div>
                  <h2 className="wrap">
                    {pull.title} <span className="muted">#{pull.number}</span>
                  </h2>
                  <div className="gh-row">
                    {stateOf(pull)} {pull.author && ' · ' + pull.author}
                    <code className="wrap" title={pull.head}>
                      {pull.headRef} · {pull.head.slice(0, 10)}
                    </code>
                    <ArrowRight size={14} />
                    <code className="wrap" title={pull.base}>
                      {pull.baseRef} · {pull.base.slice(0, 10)}
                    </code>
                    <b className="positive">+{number(pull.additions)}</b>
                    <b className="negative">−{number(pull.deletions)}</b>
                  </div>
                  {pull.body && (
                    <details>
                      <summary>PR description</summary>
                      <p className="gh-text wrap">{pull.body}</p>
                    </details>
                  )}
                  <p className="muted">
                    {view.loadedAt && 'PR loaded ' + new Date(view.loadedAt).toLocaleString() + '. '}Local
                    links require the loaded head commit and matching file contents.
                  </p>
                  <PullSignals
                    data={review}
                    annotations={annotations?.items}
                    displayPath={displayPath}
                    inspect={(file) => update({ ci: false, file, focus: undefined })}
                    showChecks={() => update({ ci: true })}
                  />
                  <div className="gh-tabs">
                    <button aria-pressed={!ci} onClick={() => update({ ci: false })}>
                      Changed files <small>{number(pull.files)}</small>
                    </button>
                    <button aria-pressed={!!ci} onClick={() => update({ ci: true })}>
                      CI checks
                    </button>
                    {failures > 0 && (
                      <span className="negative">
                        {failures} failed on page {review.ci.page}
                      </span>
                    )}
                    {(review.ci.limited ||
                      review.ci.next ||
                      review.ci.page > 1 ||
                      review.ci.warnings.length > 0) && <span className="warning">Partial CI results</span>}
                  </div>
                </div>
                {ci ? (
                  <Checks
                    data={review}
                    annotations={annotations}
                    showNote={(note) =>
                      update({
                        file: files.items.findIndex((item) => item.path === note.path),
                        ci: false,
                        focus: note,
                      })
                    }
                    allowAsk={!!ask}
                    local={local}
                    send={send}
                  />
                ) : (
                  <div className="gh-files">
                    <div className="gh-index">
                      <div className="scroll">
                        {files.items.map((item, index) => (
                          <button
                            key={item.path}
                            aria-pressed={file === item}
                            className="gh-item"
                            onClick={() => update({ file: index, focus: undefined })}
                          >
                            <div>
                              <strong className="wrap">{displayPath(item.path)}</strong>
                              <small>
                                {item.status} <span className="positive">+{number(item.additions)}</span>{' '}
                                <span className="negative">−{number(item.deletions)}</span>
                              </small>
                            </div>
                          </button>
                        ))}
                        {!files.items.length && (
                          <p className="gh-note">{review.fileWarning ?? 'No changed files on this page.'}</p>
                        )}
                      </div>
                      <Pages
                        data={files}
                        load={(page) =>
                          send({ kind: 'files', page, number: pull.number, base: pull.base, head: pull.head })
                        }
                      />
                    </div>
                    {file && (
                      <div key={file.path}>
                        <div className="gh-file spread">
                          <code className="wrap">
                            {file.previous && displayPath(file.previous) + ' → '}
                            {displayPath(file.path)}
                          </code>
                          {file.status !== 'removed' && (
                            <LocalButtons path={file.path} line={1} local={local} allowAsk={!!ask} />
                          )}
                        </div>
                        {onAnalyze && file.status !== 'removed' && validGitHubPath(file.path) && (
                          <div className="gh-row gh-note">
                            <button className="small" onClick={() => local(file.path, 1, 'review')}>
                              Review patch with Auri
                            </button>
                            <small>
                              Both commits must exist locally. Choose Git diff in Auri to include the patch.
                            </small>
                          </div>
                        )}
                        <Patch file={file} focus={view.focus} />
                      </div>
                    )}
                  </div>
                )}
              </>
            )}
          </fieldset>
        </>
      )}
    </div>
  );
}
