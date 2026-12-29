import { configured, completionBody } from '../../shared/model';
import type { Handoff } from './Investigation';
import { useState, useEffect, useRef, type ReactNode } from 'react';
import { ArrowLeft, ArrowRight, FolderPlus, Play, X } from 'lucide-react';
import type { AssistantBridge, Connection } from '../../shared/assistant';
import {
  instructions,
  diagnosisBody,
  scopeKey,
  scopeLength,
  scopeLimit,
  type Scope,
  type LabBridge,
  type Diagnosis,
} from '../../shared/diagnosis';
import type { Workspace } from '../../shared/platform';
import type { RepoInfo, RepoSearch } from '../../shared/repositories';
import { probeLimit, type VerificationOutcome, type VerificationResult } from '../../shared/verification';
import { api, message, download, number } from '../ui';
import { record } from './recording';
import type { ProjectChecks } from '../../shared/projectChecks';
import { RepairForm, RepairHistory, ProjectCheckPanel } from './Repair';
import './diagnosis.css';

type Props = {
  initial?: Handoff;
  previewTarget?: { repo: string; path: string; line: number };
  workspace: Workspace;
  lab: LabBridge;
  bridge: AssistantBridge;
  settings: ReactNode;
  path: string;
  line: number;
  connection: Connection;
  refresh: () => void;
  back: () => void;
};
type Draft = Scope & { revision?: string; index?: number };
type Preview = Scope & { index: number; unavailable?: boolean; refreshed?: boolean };
function numbered(text: string, start: number) {
  return text
    .split('\n')
    .map((line, i) => String(start + i).padStart(4) + '  ' + line)
    .join('\n');
}
function Review({ result, files }: { result: Diagnosis; files: Scope[] }) {
  return (
    <>
      <h3>Diagnosis</h3>
      <div className="auri-answer wrap">{result.summary}</div>
      {result.notice && <p className="warning wrap">{result.notice}</p>}
      {result.evidence.map((item, i) => {
        const scope = files.find((f) => scopeKey(f) === item.path);
        return (
          <details key={i}>
            <summary className="wrap">
              {item.title} · {item.path} L{item.line}
            </summary>
            <p className="wrap">{item.detail}</p>
            {scope && <pre>{numbered(scope.text, scope.start)}</pre>}
          </details>
        );
      })}
      {result.checks.length > 0 && (
        <>
          <h3>Suggested checks</h3>
          {result.checks.map((item) => (
            <p className="wrap" key={item}>
              {item}
            </p>
          ))}
        </>
      )}
      {result.plan?.changes.map(({ path, reason, diff }) => (
        <div className="auri-change" key={path}>
          <h3 className="wrap">{path}</h3>
          <p className="wrap">{reason}</p>
          <pre>
            {diff.rows.map((row, i) => (
              <span key={i} className={row.type}>
                {row.type === 'add' ? '+' : row.type === 'remove' ? '-' : ' '}
                {row.text}
                {'\n'}
              </span>
            ))}
          </pre>
        </div>
      ))}
    </>
  );
}
function Outcomes({ results }: { results: VerificationResult }) {
  return (
    <div aria-live="polite">
      {(['before', 'after'] as const).map((key) => {
        const outcome = results[key];
        return (
          <div className="lab-outcome" key={key}>
            <strong>{key === 'before' ? 'Original' : 'Proposal'}</strong>
            <span className={outcome.status}>{outcome.status}</span>
            <p>{outcome.message}</p>
            {outcome.diagnostics.length > 0 && <pre>{outcome.diagnostics.join('\n')}</pre>}
          </div>
        );
      })}
      {results.before.status === 'passed' && (
        <p>The check already passes on the original. Write an assertion that reproduces the bug.</p>
      )}
    </div>
  );
}
export function DiagnosisPanel({
  initial,
  previewTarget,
  workspace,
  lab,
  bridge,
  settings,
  path,
  line,
  connection,
  refresh,
  back,
}: Props) {
  const id = workspace.id;
  const [repos, list] = useState<RepoInfo[]>([]);
  const [report, describe] = useState(initial?.question ?? '');
  const [query, search] = useState('');
  const [trace, found] = useState<RepoSearch>();
  const [preview, show] = useState<Preview>();
  // Index stamps stay in the panel. Only the reviewed Scope crosses the
  // diagnosis bridge, never replacement text from a background refresh.
  const [indexes, stamp] = useState<Record<string, number>>({});
  const events = useRef(0);
  const metadata = useRef(0);
  function currentIndex(repo: string) {
    return repo === 'r0' ? 0 : (indexes[repo] ?? indexes[''] ?? 0);
  }
  const [first, startAt] = useState(1);
  const [length, count] = useState(60);
  const [loadedLength, markLoaded] = useState(60);
  const [drafts, select] = useState<Draft[]>(
    () => initial?.samples.map((sample) => ({ ...sample, repo: 'r0', editable: false })) ?? [],
  );
  const [result, review] = useState<Diagnosis>();
  const [probe, setProbe] = useState('');
  const [repairProbe, setRepairProbe] = useState('');
  const [guard, setGuard] = useState('');
  const [original, setOriginal] = useState<VerificationOutcome>();
  useEffect(() => {
    setOriginal(undefined);
  }, [workspace, drafts, repairProbe]);
  const [project, showProject] = useState<ProjectChecks | 'interrupted'>();
  const [results, outcomes] = useState<VerificationResult>();
  const [error, fail] = useState('');
  const [busy, setBusy] = useState('');
  const scroll = useRef<HTMLDivElement>(null);
  const previewPane = useRef<HTMLDivElement>(null);
  const generation = useRef(0);
  const destination = JSON.stringify([connection.provider, connection.endpoint, connection.account]);
  const previousDestination = useRef(destination);
  useEffect(() => {
    if (previousDestination.current !== destination) {
      previousDestination.current = destination;
      setRepairProbe('');
      setGuard('');
      setProbe('');
      select([]);
      show(undefined);
    }
  }, [destination]);
  function refreshMetadata() {
    const request = ++metadata.current;
    lab.list(id).then(
      (data) => {
        if (request === metadata.current) list(data);
      },
      (e) => {
        if (request === metadata.current) fail((current) => current || message(e));
      },
    );
  }
  useEffect(() => {
    refreshMetadata();
    const unsubscribe = api()?.monitor?.subscribe(({ id: owner, linked }) => {
      if (owner !== id || !linked) return;
      const revision = ++events.current;
      // An empty alias represents restoring a set of linked checkouts.
      stamp((prev) => (linked.alias ? { ...prev, [linked.alias]: revision } : { '': revision }));
      refreshMetadata();
    });
    return () => {
      unsubscribe?.();
      metadata.current++;
      generation.current++;
      lab.cancel();
    };
  }, [id, lab]);

  const previewIndex = preview ? currentIndex(preview.repo) : 0;
  const reloading = preview && preview.index < previewIndex;
  useEffect(() => {
    if (!preview || !reloading || result) return;
    let active = true;
    const { repo, path, start, index } = preview;
    function complete(lines: string[]) {
      if (!active) return;
      show((current) => {
        if (
          !current ||
          current.index !== index ||
          current.repo !== repo ||
          current.path !== path ||
          current.start !== start
        )
          return current;
        if (!lines.length) return { ...current, index: previewIndex, unavailable: true, editable: false };
        const text = lines.join('\n');
        if (text === current.text && !current.unavailable) return { ...current, index: previewIndex };
        return { repo, path, start, text, index: previewIndex, editable: false, refreshed: true };
      });
    }
    // Refresh only the range that was already on screen. Keep any pending
    // line-range edits, and never cancel an in-flight foreground diagnosis.
    lab.source(id, repo, path, start, loadedLength).then(complete, () => complete([]));
    return () => {
      active = false;
    };
  }, [
    id,
    lab,
    previewIndex,
    preview?.repo,
    preview?.path,
    preview?.start,
    preview?.index,
    loadedLength,
    result,
  ]);
  const stale = drafts.filter((file) => (file.index ?? 0) < currentIndex(file.repo));
  const files = drafts.map(({ repo, path, start, text, editable }) => ({
    repo,
    path,
    start,
    text,
    editable,
  }));
  const revisions = drafts.flatMap(({ editable, text, revision }, index) =>
    editable && revision !== undefined && revision !== text ? [{ index, text: revision }] : [],
  );
  const ready = !!report.trim() && files.length > 0;
  const plan = result?.plan;
  const projectFailed = project === 'interrupted' || project?.after.status === 'failed';
  const verified = results?.before.status === 'failed' && results.after.status === 'passed';
  const term = query.trim() || report.trim().replace(/\s+/g, ' ').slice(0, 256);
  function top() {
    scroll.current?.scrollTo(0, 0);
  }
  async function run<T>(label: string, task: () => Promise<T>, done: (data: T) => void) {
    if (busy) return;
    const seq = ++generation.current;
    fail('');
    setBusy(label);
    try {
      const data = await task();
      if (seq === generation.current) done(data);
    } catch (error) {
      if (seq === generation.current) {
        if (label === 'Saving') record(workspace, 'blocked', '');
        if (label === 'Diagnosing' || label === 'Checking repair attempts')
          record(workspace, 'interrupted', '');
        fail(message(error));
      }
    } finally {
      if (seq === generation.current) setBusy('');
    }
  }
  function inspect(
    repo: string,
    path: string,
    line: number,
    start = Math.max(1, line - 8),
    linesToRead = length,
  ) {
    run(
      'Reading',
      () => lab.source(id, repo, path, start, linesToRead),
      (lines) => {
        if (!lines.length) throw new Error('No lines here. Try an earlier line.');
        startAt(start);
        count(linesToRead);
        markLoaded(linesToRead);
        show({ repo, path, start, text: lines.join('\n'), editable: false, index: currentIndex(repo) });
        requestAnimationFrame(() => previewPane.current?.scrollIntoView({ block: 'nearest' }));
      },
    );
  }
  useEffect(() => {
    if (previewTarget) inspect(previewTarget.repo, previewTarget.path, previewTarget.line);
  }, [previewTarget]);
  function manage(alias?: string) {
    const request = metadata.current;
    run(
      alias ? 'Unlinking' : 'Linking',
      () => (alias ? lab.unlink(id, alias) : lab.link(id)),
      (items) => {
        if (request === metadata.current) {
          metadata.current++;
          list(items);
        }
        found(undefined);
        show(undefined);
        if (alias) select(drafts.filter((f) => f.repo !== alias));
      },
    );
  }
  function submit(local: boolean, attempts?: number) {
    run(
      local ? 'Preparing' : attempts ? 'Checking repair attempts' : 'Diagnosing',
      () =>
        lab.diagnose({
          workspace: id,
          report,
          files,
          ...(local ? { replacements: revisions } : { connection }),
          ...(attempts
            ? { repair: { attempts, probe: repairProbe, ...(guard.trim() ? { guard } : {}) } }
            : {}),
        }),
      (data) => {
        record(workspace, data.plan ? 'suggested' : 'answered', '');
        review(data);
        if (data.repair || repairProbe) setProbe(repairProbe);
        outcomes(data.repair?.verified);
        showProject(undefined);
        top();
      },
    );
  }
  function revise() {
    bridge.cancel();
    review(undefined);
    showProject(undefined);
    outcomes(undefined);
    fail('');
    top();
  }
  function add({ repo, path, start, text, editable, index }: Preview) {
    const file = { repo, path, start, text, editable, index };
    const keep = drafts.filter((f) => scopeKey(f) !== scopeKey(file));
    select([...keep, { ...file, revision: keepRevision ? already?.revision : undefined }]);
    show(undefined);
  }
  const already = preview && drafts.find((f) => scopeKey(f) === scopeKey(preview));
  // Never transplant a user-written replacement onto a different range.
  const keepRevision =
    preview &&
    already &&
    stale.includes(already) &&
    preview.start === already.start &&
    preview.text.split('\n').length === already.text.split('\n').length;
  return (
    <div className="auri scroll lab" ref={scroll}>
      <div className="lab-bar">
        <button className="auri-link" disabled={!!busy} onClick={result ? revise : back}>
          <ArrowLeft size={14} />
          {result ? 'Revise investigation' : 'Back to Auri'}
        </button>
        {busy && (
          <span role="status">
            {busy}…{' '}
            {busy !== 'Saving' && busy !== 'Unlinking' && (
              <button
                className="small"
                onClick={() => {
                  generation.current++;
                  lab.cancel();
                  if (result) revise();
                  setBusy('');
                  refreshMetadata();
                }}
              >
                Cancel
              </button>
            )}
          </span>
        )}
        {!!stale.length && (
          <span role="status" className="warning wrap">
            Linked source may have changed for {stale.map(scopeKey).join(', ')}. Selected excerpts and drafts
            are unchanged.{' '}
            {result
              ? 'Revise the investigation to compare current lines.'
              : 'Compare current lines before continuing.'}
          </span>
        )}
        {error && (
          <span role="alert" className="wrap warning">
            {error}
          </span>
        )}
      </div>
      {result ? (
        <div className="auri-layout">
          <section>
            {result.repair && <RepairHistory log={result.repair} />}
            <Review result={result} files={files} />
            {plan && (
              <button
                className="small"
                disabled={!!busy}
                onClick={() => {
                  select(
                    drafts.map((file) => {
                      const edit = plan.changes.find((change) => change.path === scopeKey(file));
                      return { ...file, revision: edit?.revision };
                    }),
                  );
                  revise();
                }}
              >
                Edit proposal locally
              </button>
            )}
            <button
              className="small"
              onClick={() =>
                download(
                  'auri-diagnosis.json',
                  JSON.stringify(
                    {
                      ...result,
                      plan: undefined,
                      changes: plan?.changes.map(({ path, diff, reason }) => ({ path, diff, reason })),
                      results,
                    },
                    null,
                    2,
                  ),
                )
              }
            >
              Save findings and diffs
            </button>
          </section>
          <section>
            <h3>{plan ? 'Regression check' : 'Bug report'}</h3>
            <p className="wrap">{report}</p>
            {plan && (
              <>
                <p>
                  Import every changed module directly or through a caller. Test the expected behavior with a
                  synchronous assertion. Both runs use only selected JS or TS files in an isolated runtime.
                </p>
                <label>
                  Local check
                  <textarea
                    className="lab-code"
                    spellCheck={false}
                    disabled={!!busy}
                    rows={6}
                    readOnly={!!result.repair}
                    maxLength={probeLimit}
                    placeholder={"import { total } from 'r0/cart';\nassert(total(4) === 16);"}
                    value={probe}
                    onChange={(e) => {
                      setProbe(e.target.value);
                      outcomes(undefined);
                    }}
                  />
                </label>
                <p>
                  No network, shell or disk access.{' '}
                  {result.repair
                    ? result.repair.guard
                      ? 'Both the fixed probe and private check run again. Revise the investigation to change either.'
                      : 'Revise the investigation to change this fixed probe.'
                    : 'Leave blank to check syntax only.'}
                </p>
                <button
                  className="small"
                  disabled={!!busy}
                  onClick={() => {
                    outcomes(undefined);
                    run('Verifying', () => lab.verify(plan.id, probe), outcomes);
                  }}
                >
                  <Play size={13} />
                  Run isolated check
                </button>
                {results && <Outcomes results={results} />}
                <p>
                  {verified
                    ? 'The check reproduced the bug and passed on the proposal. Review every diff before saving. Run your full project tests separately.'
                    : 'To enable saving, an assertion must fail on the original and pass on the proposal.'}
                </p>
                {verified && files.every((f) => f.repo === 'r0') && (
                  <ProjectCheckPanel
                    results={project === 'interrupted' ? undefined : project}
                    disabled={!!busy}
                    run={(image, suite) =>
                      run(
                        'Checking project',
                        () => lab.checkProject(plan.id, image, suite),
                        (data) => {
                          if (!data) return;
                          if ('interrupted' in data) {
                            showProject('interrupted');
                            fail(data.interrupted);
                          } else showProject(data);
                        },
                      )
                    }
                  />
                )}
                {projectFailed && (
                  <p className="warning">
                    {project === 'interrupted'
                      ? 'The project check did not finish.'
                      : 'The proposed version failed the project check.'}{' '}
                    Rerun it or revise the proposal before saving.
                  </p>
                )}
                <button
                  className="primary"
                  disabled={!!busy || !verified || projectFailed}
                  onClick={() =>
                    run(
                      'Saving',
                      () => bridge.apply(plan.id),
                      (saved) => {
                        record(workspace, saved ? 'applied' : 'declined', '');
                        if (saved) {
                          revise();
                          back();
                          refresh();
                        }
                      },
                    )
                  }
                >
                  Apply verified changes…
                </button>
              </>
            )}
            <h3>Selected files</h3>
            {files.map((f) => (
              <details key={scopeKey(f)}>
                <summary className="wrap">
                  {scopeKey(f)} · L{f.start}
                </summary>
                <pre>{numbered(f.text, f.start)}</pre>
              </details>
            ))}
          </section>
        </div>
      ) : (
        <div className="auri-layout">
          <section>
            <fieldset disabled={!!busy}>{settings}</fieldset>
            <h3>Diagnose a bug</h3>
            <fieldset disabled={!!busy}>
              <label>
                Bug report
                <textarea
                  rows={3}
                  placeholder="What happened? What did you expect instead?"
                  value={report}
                  maxLength={8000}
                  onChange={(e) => describe(e.target.value)}
                />
              </label>
              <div className="spread">
                <h3>Local repositories</h3>
                <button className="small" disabled={repos.length >= 4} onClick={() => manage()}>
                  <FolderPlus size={15} /> Link repository
                </button>
              </div>
              {repos.map((r) => (
                <div className="lab-repo" key={r.alias}>
                  <code>{r.alias}</code>
                  <strong className="clip" title={r.name}>
                    {r.name}
                  </strong>
                  <span className="clip">{r.packageName}</span>
                  <small>
                    {number(r.files)} {r.files === 1 ? 'file' : 'files'}
                  </small>
                  {r.alias !== 'r0' && (
                    <button
                      title={'Unlink ' + r.name + ' and discard its undo history'}
                      aria-label={'Unlink ' + r.alias}
                      onClick={() => manage(r.alias)}
                    >
                      <X size={15} />
                    </button>
                  )}
                </div>
              ))}
              <label>
                Trace a symbol or phrase
                <input
                  maxLength={256}
                  value={query}
                  placeholder="Use the bug report"
                  onChange={(e) => search(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && term) run('Tracing', () => lab.search(id, term), found);
                  }}
                />
              </label>
              <div className="spread">
                <button
                  className="small"
                  disabled={!term}
                  onClick={() => run('Tracing', () => lab.search(id, term), found)}
                >
                  Trace locally <ArrowRight size={14} />
                </button>
                <button className="auri-link" onClick={() => inspect('r0', path, line)}>
                  Inspect pinned file
                </button>
              </div>
              {trace && (
                <div>
                  {trace.partial && <p>Showing a limited sample. Narrow the search to focus the trace.</p>}
                  {trace.links.length > 0 && <h3>Package imports</h3>}
                  {trace.links.map((link, i) => (
                    <div key={i} className="lab-chain">
                      <button className="auri-link" onClick={() => inspect(link.from, link.path, link.line)}>
                        {link.from}/{link.path} L{link.line}
                      </button>
                      <ArrowRight size={14} />
                      {link.target ? (
                        <button className="auri-link" onClick={() => inspect(link.to, link.target!, 1)}>
                          {link.to}/{link.target}
                        </button>
                      ) : (
                        <span>{link.to}</span>
                      )}
                      <small className="wrap">{link.specifier}</small>
                    </div>
                  ))}
                  {trace.results.map(({ repo, data }) => (
                    <details key={repo.alias} open>
                      <summary>
                        {repo.alias} · {repo.name}{' '}
                        <em>
                          {data.matches.length + data.related.length}{' '}
                          {data.matches.length + data.related.length === 1 ? 'lead' : 'leads'}
                        </em>
                      </summary>
                      {[...data.matches, ...data.related].map((hit, i) => (
                        <button
                          key={i}
                          className="auri-metric"
                          aria-label={'Inspect ' + repo.alias + '/' + hit.path + ' line ' + hit.line}
                          onClick={() => inspect(repo.alias, hit.path, hit.line)}
                        >
                          <span>
                            {hit.path} · L{hit.line}
                          </span>
                          <small>{hit.reason}</small>
                        </button>
                      ))}
                    </details>
                  ))}
                </div>
              )}
              {preview && (
                <div ref={previewPane} className="lab-preview">
                  <h3 className="wrap">{scopeKey(preview)}</h3>
                  <div className="auri-lines">
                    <label>
                      Start
                      <input
                        type="number"
                        min={1}
                        value={first}
                        onChange={(e) => startAt(Number(e.target.value))}
                      />
                    </label>
                    <label>
                      Lines
                      <input
                        type="number"
                        min={1}
                        max={120}
                        value={length}
                        onChange={(e) => count(Number(e.target.value))}
                      />
                    </label>
                    <button
                      className="small"
                      disabled={length < 1 || length > 120 || first < 1}
                      onClick={() => inspect(preview.repo, preview.path, first, first)}
                    >
                      Reload
                    </button>
                  </div>
                  {(first !== preview.start || loadedLength !== length) && (
                    <p role="status">Reload to preview this range.</p>
                  )}
                  {reloading ? (
                    <p role="status">Checking the linked preview…</p>
                  ) : preview.unavailable ? (
                    <p className="warning" role="status">
                      Linked preview unavailable. These are the last loaded lines. Reload or choose another
                      file.
                    </p>
                  ) : (
                    preview.refreshed && (
                      <p role="status">
                        The linked preview changed. Review the new lines before allowing edits.
                      </p>
                    )
                  )}
                  {already && stale.includes(already) && !reloading && !preview.unavailable && (
                    <strong>Current source</strong>
                  )}
                  <pre>{numbered(preview.text, preview.start)}</pre>
                  {already && stale.includes(already) && !reloading && !preview.unavailable && (
                    <p role="status">
                      {already.start === preview.start && already.text === preview.text
                        ? 'The current lines match the selected excerpt.'
                        : 'The current range differs from the selected excerpt.'}
                      {already.revision !== undefined &&
                        (keepRevision
                          ? ' Replacing the excerpt keeps your local revision. Check it against the new lines.'
                          : ' Replacing with a different range discards the local revision. Copy it first.')}
                    </p>
                  )}
                  {preview.text.length > scopeLength && (
                    <p className="warning">Reduce the excerpt to 8,000 characters and reload.</p>
                  )}
                  <div className="spread">
                    <div className="auri-options">
                      <label>
                        <input
                          type="checkbox"
                          disabled={reloading || preview.unavailable}
                          checked={preview.editable}
                          onChange={(e) => show({ ...preview, editable: e.target.checked })}
                        />
                        Allow edits
                      </label>
                    </div>
                    <button
                      className="small"
                      disabled={
                        reloading ||
                        preview.unavailable ||
                        first !== preview.start ||
                        loadedLength !== length ||
                        !preview.text.trim() ||
                        preview.text.length > scopeLength ||
                        (!already && files.length >= scopeLimit)
                      }
                      onClick={() => add(preview)}
                    >
                      {already ? 'Replace excerpt' : 'Add excerpt'}
                    </button>
                  </div>
                </div>
              )}
            </fieldset>
          </section>
          <section>
            <h3>
              Evidence · {files.length} of {scopeLimit}
            </h3>
            <p>
              Inspect a file, then add the lines Auri can read. Files are read-only unless you allow edits.
              Review up to five changes together. Saving requires a local JS or TS regression check.
            </p>
            <fieldset disabled={!!busy}>
              {drafts.map((file, i) => {
                const key = scopeKey(file);
                const comparing = !!preview && scopeKey(preview) === key && stale.includes(file);
                const update = (changes: Partial<Draft>) =>
                  select(drafts.map((f, index) => (i === index ? { ...file, ...changes } : f)));
                return (
                  <div key={key}>
                    <div className="spread">
                      <strong className="wrap">{key}</strong>
                      <button
                        aria-label={'Remove ' + key}
                        onClick={() => select(drafts.filter((f) => f !== file))}
                      >
                        <X size={15} />
                      </button>
                    </div>
                    {stale.includes(file) && (
                      <button
                        aria-label={'Compare current lines for ' + key}
                        className="auri-link"
                        onClick={() =>
                          inspect(file.repo, file.path, file.start, file.start, file.text.split('\n').length)
                        }
                      >
                        Compare current lines
                      </button>
                    )}
                    <details open={file.revision !== undefined || comparing}>
                      <summary>
                        {comparing && 'Selected excerpt · '}L{file.start}–
                        {file.start + file.text.split('\n').length - 1} ·{' '}
                        {file.editable ? 'Editable' : 'Read-only'}
                      </summary>
                      <pre>{numbered(file.text, file.start)}</pre>
                      <div className="auri-options">
                        <label>
                          <input
                            type="checkbox"
                            checked={file.editable}
                            onChange={(e) => update({ editable: e.target.checked })}
                          />
                          Allow edits in {key}
                        </label>
                      </div>
                      {file.editable && (
                        <label>
                          Local revision for {key}
                          <textarea
                            spellCheck={false}
                            className="lab-code"
                            maxLength={24000}
                            value={file.revision ?? file.text}
                            onChange={(e) => update({ revision: e.target.value })}
                          />
                        </label>
                      )}
                    </details>
                  </div>
                );
              })}
              <details>
                <summary>Preview model request</summary>
                <pre>
                  {JSON.stringify(
                    completionBody(connection, [
                      { role: 'system', content: instructions },
                      { role: 'user', content: JSON.stringify(diagnosisBody(report, files)) },
                    ]),
                    null,
                    2,
                  )}
                </pre>
              </details>
              <p className="wrap">
                Send the report and selected excerpts to{' '}
                <b>{connection.endpoint || 'the configured endpoint'}</b>. Remove secrets before sending.
                Changing the endpoint clears selections.
              </p>
              <button
                className="primary"
                disabled={!ready || !configured(connection)}
                onClick={() => submit(false)}
              >
                Ask for diagnosis
              </button>
              <RepairForm
                reproduce={initial?.reproduce}
                lead={
                  initial?.lead &&
                  drafts.some(
                    (f) =>
                      f.repo === 'r0' &&
                      f.path === initial.lead!.path &&
                      initial.samples.some(
                        (sample) =>
                          sample.path === f.path && sample.start === f.start && sample.text === f.text,
                      ),
                  )
                    ? initial.lead
                    : undefined
                }
                files={files}
                report={report}
                probe={repairProbe}
                guard={guard}
                setGuard={setGuard}
                change={(value) => {
                  setRepairProbe(value);
                  setProbe(value);
                }}
                original={original}
                test={() => {
                  setOriginal(undefined);
                  run(
                    'Testing original',
                    () =>
                      lab.diagnose({
                        workspace: id,
                        files,
                        report: report.trim() || 'Check the original behavior locally.',
                        baselineProbe: repairProbe,
                      }),
                    (data) => setOriginal(data.baseline),
                  );
                }}
                connection={connection}
                submit={(attempts) => submit(false, attempts)}
              />
              <h3>Work offline</h3>
              <p>Open an editable excerpt above and revise it locally. Your revisions stay on this device.</p>
              <button
                className="small"
                disabled={!ready || !revisions.length || revisions.length > 5}
                onClick={() => submit(true)}
              >
                Review local changes{revisions.length ? ' (' + revisions.length + ')' : ''}
              </button>
            </fieldset>
          </section>
        </div>
      )}
    </div>
  );
}
