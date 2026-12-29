import { configured } from '../../shared/model';
import { updateMemory } from './memory';
import { Protection } from '../Protection';
import { useState, useRef, useEffect, type ReactNode } from 'react';
import { ArrowLeft, ArrowUpRight, Route, NotebookPen, ChevronRight, FlaskConical } from 'lucide-react';
import type { Workspace } from '../../shared/platform';
import type { Connection, Reference, Attachment } from '../../shared/assistant';
import { inquiryPrompt, catalog, type InquiryAnswer } from '../../shared/inquiry';
import { memoryLimit, type MemoryEntry, type RecallQuery } from '../../shared/recall';
import { api, message, download, type Go } from '../ui';
import { record } from './recording';
import { brief, research, type ResearchResult } from './agent';
import { Casebook } from './Casebook';
import { FailureInput, FailureFindings } from './FailureView';
import { traceFailure, type FailureReport, type Incident } from './failure';
import './investigation.css';

// Deliberately exclude logs, trail and unselected source from the handoff.
export type RepairLead = Reference & { claim: string; challenge: string };
export type Handoff = { question: string; samples: Attachment[]; reproduce?: boolean; lead?: RepairLead };
type Props = {
  workspace: Workspace;
  pin: Reference;
  initialQuestion?: string;
  incident?: Incident;
  go: Go;
  back: () => void;
  settings: ReactNode;
  connection: Connection;
  diagnose?: (data: Handoff) => void;
};
export function Investigation({
  workspace,
  pin,
  go,
  back,
  settings,
  connection,
  diagnose,
  initialQuestion,
  incident,
}: Props) {
  const bridge = api().assistant;
  const id = workspace.id;
  const [question, ask] = useState(initialQuestion ?? '');
  const [pinned, setPinned] = useState(!!initialQuestion);
  const [findings, report] = useState<ResearchResult & { incident?: FailureReport['incident'] }>();
  const [draftQuestion, setDraftQuestion] = useState<string>();
  const results =
    findings?.incident && draftQuestion !== undefined ? { ...findings, question: draftQuestion } : findings;
  const [answer, respond] = useState<InquiryAnswer>();
  const [selected, select] = useState<string[]>([]);
  const [status, setStatus] = useState('');
  const [error, fail] = useState('');
  const running = useRef<AbortController>(undefined);
  const [memories, setMemories] = useState<MemoryEntry[]>([]);
  const [saving, save] = useState(false);
  const [title, name] = useState('');
  const [note, edit] = useState('');
  const [deleting, remove] = useState('');
  const [notice, inform] = useState('');
  const [query, filter] = useState('');
  const [useNotes, refer] = useState(true);
  const output = useRef<HTMLDivElement>(null);
  const editor = useRef<HTMLTextAreaElement>(null);
  const sources = useRef(new Map<string, HTMLDetailsElement>());
  const checkpoint = results?.evidence.length
    ? {
        title: results.incident?.runtime ? 'Investigation' : (results.incident?.label ?? 'Investigation'),
        refs: results.evidence.map(({ path, line }) => ({ path, line })),
      }
    : undefined;
  function inspect(path: string) {
    const excerpt = sources.current.get(path);
    if (excerpt) {
      excerpt.open = true;
      excerpt.querySelector('summary')?.focus();
      excerpt.scrollIntoView({ block: 'nearest' });
    }
  }
  const busy = !!status || saving;
  const excerpts =
    results?.evidence.filter((item) => selected.includes(item.path)).map((item) => item.sample) ?? [];
  const lead = results?.incident?.hypotheses.find(
    (h) => selected.includes(h.path) && /\.[cm]?[jt]sx?$/i.test(h.path) && !/\.d\.[cm]?ts$/i.test(h.path),
  );
  useEffect(() => {
    let alive = true;
    if (bridge && !incident)
      api()
        .query({ type: 'recall', workspace: id, action: 'list' })
        .then(
          (list) => {
            if (alive) {
              setMemories(list);
              markReady(true);
            }
          },
          (e) => {
            if (alive) {
              fail(message(e));
              markReady(true);
            }
          },
        );
    return () => {
      alive = false;
    };
  }, [id, workspace.summary?.updated]);
  useEffect(
    () => () => {
      running.current?.abort();
      bridge?.cancel();
    },
    [id],
  );
  useEffect(() => {
    select([]);
    respond(undefined);
  }, [connection.endpoint, connection.provider, connection.account, connection.model]);
  function stop() {
    running.current?.abort();
    running.current = undefined;
    bridge?.cancel();
    setStatus('');
  }
  async function run(task: (signal: AbortSignal) => Promise<void>) {
    if (busy) return;
    const controller = (running.current = new AbortController());
    fail('');
    inform('');
    try {
      await task(controller.signal);
    } catch (e) {
      if (!controller.signal.aborted) fail(message(e));
    } finally {
      if (running.current === controller) {
        running.current = undefined;
        setStatus('');
      }
    }
  }
  function clearEvidence({ keepQuestion = false } = {}) {
    // A saved case always starts fresh and never supplies a prompt to the active log.
    if (!keepQuestion || results?.incident?.resumed) setDraftQuestion(undefined);
    select([]);
    report(undefined);
    respond(undefined);
    fail('');
    inform('');
  }
  const generation = useRef(workspace.summary?.updated);
  useEffect(() => {
    if (generation.current === workspace.summary?.updated) return;
    generation.current = workspace.summary?.updated;
    if (running.current || results) {
      stop();
      clearEvidence({ keepQuestion: true });
      inform(
        incident
          ? 'The index changed. Trace again to review current source.'
          : 'The index changed. Run another investigation to review current source.',
      );
    }
  }, [workspace.summary?.updated]);
  function trace(
    log: string,
    history: boolean,
    compiler = false,
    resume?: { title: string; refs: Reference[] },
  ) {
    if (!incident && !resume) return;
    run(async (signal) => {
      clearEvidence({ keepQuestion: !resume });
      const result = await traceFailure(
        api(),
        {
          log,
          history,
          compiler,
          resume,
          runtime: !resume && incident?.runtime ? pin : undefined,
          ci: !resume && incident?.ci ? pin : undefined,
          changes: workspace.changes,
        },
        signal,
        setStatus,
      );
      signal.throwIfAborted();
      report(result);
      requestAnimationFrame(() => output.current?.scrollIntoView({ block: 'nearest' }));
    });
  }
  function start(goal: string, anchor: boolean) {
    if (!goal.trim()) return;
    run(async (signal) => {
      clearEvidence();
      setStatus('Starting');
      const data = await research(
        api(),
        goal,
        anchor ? pin : undefined,
        useNotes ? memories : [],
        signal,
        setStatus,
      );
      signal.throwIfAborted();
      report(data);
      requestAnimationFrame(() => output.current?.scrollIntoView({ block: 'nearest' }));
    });
  }
  // A change lead is an explicit request for a local investigation. Wait
  // for saved notes before starting so the same switches apply on retry.
  const [ready, markReady] = useState(!bridge);
  useEffect(() => {
    if (!ready || !initialQuestion) return;
    start(initialQuestion, true);
  }, [ready, initialQuestion]);
  function follow() {
    if (!bridge || !results || !excerpts.length) return;
    run(async (signal) => {
      respond(undefined);
      setStatus('Auri is reviewing the selected evidence');
      try {
        const result = await bridge.inquire({
          workspace: id,
          connection,
          question: results.question,
          excerpts,
        });
        signal.throwIfAborted();
        respond(result);
        record(workspace, 'answered', '');
        requestAnimationFrame(() => output.current?.scrollIntoView({ block: 'nearest' }));
      } catch (e) {
        record(workspace, 'interrupted', '');
        throw e;
      }
    });
  }
  const [anchors, anchor] = useState<{ refs: Reference[]; generation: number }>();
  const reference = anchors?.refs[0] ?? pin;
  const staleDraft = !!anchors && anchors.generation !== workspace.summary.updated;
  function pinnedEvidence() {
    return { refs: [pin], generation: workspace.summary.updated };
  }
  function editMemory(nextTitle: string, nextNote: string) {
    if (!nextTitle && !nextNote) anchor(undefined);
    else if (!anchors) anchor(pinnedEvidence());
    name(nextTitle);
    edit(nextNote);
  }
  async function update(request: RecallQuery) {
    if (busy) return;
    save(true);
    fail('');
    inform('');
    try {
      const list = await updateMemory(request);
      setMemories(list);
      if (request.action === 'save') {
        name('');
        edit('');
        anchor(undefined);
        inform('Saved to repository memory.');
      } else {
        remove('');
        inform('Repository memory updated.');
      }
    } catch (e) {
      fail(message(e));
    } finally {
      save(false);
    }
  }
  function source({ path, line }: Reference) {
    return (
      <button className="auri-link wrap" onClick={() => go(path, 'Source', line)}>
        {path} · L{line}
        <ArrowUpRight size={13} />
      </button>
    );
  }
  const related = memories.filter((entry) => results?.memories.includes(entry.id));
  const description = results
    ? [
        answer?.answer,
        brief(results),
        ...(results.incident?.hypotheses.flatMap((h) => [
          h.path + ' L' + h.line + ' · ' + h.claim,
          h.support.join(' · '),
          h.challenge,
        ]) ?? []),
        ...(results.incident?.values.map((h) => h.path + ' L' + h.line + ' · ' + h.text) ?? []),
        ...(results.incident?.checks.map((h) => h.path + ' L' + h.line + ' · ' + h.text) ?? []),
      ]
        .filter(Boolean)
        .join('\n\n')
    : '';
  function createDraft() {
    if (!results) return;
    name(results.question.slice(0, 140));
    edit(description.slice(0, 8000));
    anchor({
      refs: results.evidence.map(({ path, line }) => ({ path, line })),
      generation: workspace.summary.updated,
    });
    requestAnimationFrame(() => editor.current?.focus());
  }
  const listed = memories.filter((entry) =>
    [entry.title, entry.note, ...entry.refs.map((r) => r.path)].some((s) =>
      s.toLowerCase().includes(query.trim().toLowerCase()),
    ),
  );
  return (
    <div className="auri scroll inquiry">
      <div className="lab-bar">
        <button className="auri-link" disabled={busy} onClick={back}>
          <ArrowLeft size={15} />
          Back to Auri
        </button>
        {status && (
          <span role="status" className="wrap">
            {status}…{' '}
            <button className="small" onClick={stop}>
              Stop
            </button>
          </span>
        )}
        {error && (
          <span role="alert" className="wrap warning">
            {error}
          </span>
        )}
        {notice && <span role="status">{notice}</span>}
      </div>
      <div className="auri-layout">
        <section>
          {settings && <fieldset disabled={busy}>{settings}</fieldset>}
          {incident ? (
            <FailureInput
              incident={incident}
              pin={pin}
              desktop={!!bridge && id !== 'demo'}
              busy={busy}
              reset={(reason) => clearEvidence({ keepQuestion: reason === 'options' })}
              run={trace}
            />
          ) : (
            <>
              <h3>Autonomous investigation</h3>
              <p>
                Auri searches by meaning, follows callers and dependencies, and checks for tests and repeated
                code. The first pass runs locally and collects up to eight excerpts.
              </p>
              <fieldset disabled={busy || (!!initialQuestion && !ready)}>
                <label>
                  Investigation question
                  <textarea
                    value={question}
                    maxLength={256}
                    placeholder="Where do we handle expired sessions?"
                    onChange={(e) => {
                      clearEvidence();
                      ask(e.target.value.replace(/\s*[\r\n]+\s*/g, ' '));
                    }}
                  />
                </label>
                <div className="auri-options">
                  <label>
                    <input
                      type="checkbox"
                      checked={pinned}
                      onChange={(e) => {
                        clearEvidence();
                        setPinned(e.target.checked);
                      }}
                    />
                    {initialQuestion ? (
                      <span className="wrap">
                        Start at {pin.path} · L{pin.line}
                      </span>
                    ) : (
                      'Start at pinned line'
                    )}
                  </label>
                  {bridge && (
                    <label>
                      <input
                        type="checkbox"
                        checked={useNotes}
                        onChange={(e) => {
                          clearEvidence();
                          refer(e.target.checked);
                        }}
                      />
                      Use repository memory
                    </label>
                  )}
                </div>
                <button
                  className="primary"
                  disabled={!question.trim()}
                  onClick={() => start(question, pinned)}
                >
                  <Route size={16} />
                  Run investigation
                </button>
              </fieldset>
            </>
          )}
          {bridge && id !== 'demo' && (
            <Casebook
              key={id}
              workspace={id}
              generation={workspace.summary.updated}
              busy={busy}
              onBusy={save}
              checkpoint={checkpoint}
              onMemory={setMemories}
              onResume={(entry) => trace('', false, false, entry)}
            />
          )}
          {results && (
            <>
              <h3>Evidence · {results.evidence.length}</h3>
              {!incident && <p className="wrap">{results.question}</p>}
              {results.evidence.length > 0 && bridge && (
                <p>Select only the excerpts you want to share with the model or carry into diagnosis.</p>
              )}
              {results.evidence.map((item) => (
                <article key={item.path}>
                  <div className="spread">
                    {source(item)}
                    {bridge && (
                      <div className="auri-options">
                        <label>
                          <input
                            disabled={busy}
                            aria-label={'Select ' + item.path}
                            checked={selected.includes(item.path)}
                            type="checkbox"
                            onChange={(e) => {
                              select(
                                e.target.checked
                                  ? [...selected, item.path]
                                  : selected.filter((p) => p !== item.path),
                              );
                              respond(undefined);
                            }}
                          />
                          Select
                        </label>
                      </div>
                    )}
                  </div>
                  <details
                    ref={(element) => {
                      if (element) sources.current.set(item.path, element);
                      else sources.current.delete(item.path);
                    }}
                  >
                    <summary className="wrap">
                      {item.why}
                      {item.test ? ' · test candidate' : ''}
                    </summary>
                    <pre>
                      {item.sample.text
                        .split('\n')
                        .map((s, i) => String(i + item.sample.start).padStart(4) + '  ' + s)
                        .join('\n')}
                    </pre>
                  </details>
                </article>
              ))}
              {bridge && results.evidence.length > 0 && (
                <>
                  {diagnose && results.incident && (
                    <div className="reproduction">
                      <h3>Reproduce and verify</h3>
                      <p>
                        Select the implementation and its dependencies above. Open the regression builder in
                        diagnosis to test the original JS or TS behavior and check a proposed fix. The
                        excerpts start read-only.
                      </p>
                      <button
                        className="small"
                        disabled={busy || !results.question.trim() || !excerpts.length}
                        onClick={() =>
                          diagnose({
                            question: results.question,
                            samples: excerpts,
                            reproduce: true,
                            lead: lead && {
                              path: lead.path,
                              line: lead.line,
                              claim: lead.claim,
                              challenge: lead.challenge,
                            },
                          })
                        }
                      >
                        <FlaskConical size={15} /> Build regression test
                      </button>
                      {lead && (
                        <p className="wrap">
                          Regression focus · {lead.path} L{lead.line}
                        </p>
                      )}
                      <p>Opening the builder runs no code and sends no model request.</p>
                    </div>
                  )}
                  <h3>Model review · {excerpts.length} selected</h3>
                  <fieldset disabled={busy}>
                    {(incident || results.incident?.resumed) && (
                      <label>
                        Question for the model or diagnosis
                        <textarea
                          maxLength={2000}
                          value={results.question}
                          onChange={(event) => {
                            const value = event.target.value;
                            setDraftQuestion(value === findings?.question ? undefined : value);
                            respond(undefined);
                          }}
                        />
                      </label>
                    )}
                    <details>
                      <summary>Review sharing scope</summary>
                      <pre>
                        {JSON.stringify(
                          {
                            model: connection.model,
                            instructions: inquiryPrompt,
                            question: results.question,
                            catalog: catalog(excerpts),
                            approved: excerpts,
                          },
                          null,
                          2,
                        )}
                      </pre>
                    </details>
                    <p className="wrap">
                      Up to three requests to <b>{connection.endpoint}</b>. The model receives your question,
                      selected paths and line ranges, and the first excerpt. It can request more selected
                      excerpts by number.{' '}
                      {incident
                        ? 'The input log and Git history stay local. Check your question and selections for secrets.'
                        : 'Note bodies stay local. A reused title is part of your question.'}
                    </p>
                    <button
                      className="primary"
                      disabled={!results.question.trim() || !excerpts.length || !configured(connection)}
                      onClick={follow}
                    >
                      Investigate with model
                    </button>
                    {diagnose && (
                      <button
                        className="small"
                        disabled={!results.question.trim() || !excerpts.length}
                        onClick={() => diagnose({ question: results.question, samples: excerpts })}
                      >
                        Continue in diagnosis <ChevronRight size={15} />
                      </button>
                    )}
                  </fieldset>
                </>
              )}
            </>
          )}
        </section>
        <section>
          <div className="inquiry-report" ref={output} aria-live="polite">
            {answer && (
              <>
                <h3>Model findings</h3>
                <div className="auri-answer wrap">{answer.answer}</div>
                {answer.findings.map((item, i) => (
                  <article key={i}>
                    {source(item)}
                    <strong className="wrap">{item.title}</strong>
                    <p className="wrap">{item.detail}</p>
                  </article>
                ))}
                {answer.verification.map((step) => (
                  <p key={step} className="wrap">
                    {step}
                  </p>
                ))}
                <details>
                  <summary>Evidence requests · {answer.rounds.length}</summary>
                  {answer.rounds.map((ids, i) => (
                    <p key={i} className="wrap">
                      Round {i + 1} · {ids.map((index) => excerpts[index]?.path).join(', ')}
                    </p>
                  ))}
                </details>
              </>
            )}
            {results && (
              <>
                {results.incident ? (
                  <FailureFindings
                    report={results.incident}
                    summary={results.summary}
                    source={source}
                    inspect={inspect}
                  />
                ) : (
                  <>
                    <h3>Local findings</h3>
                    <div className="wrap">{results.summary}</div>
                  </>
                )}
                {results.trail.length > 0 && (
                  <details open>
                    <summary>Static evidence · {results.trail.length}</summary>
                    {results.trail.map((entry, i) => (
                      <article key={i}>
                        {source(entry)}
                        <div className="wrap">{entry.text}</div>
                      </article>
                    ))}
                  </details>
                )}
                {related.length > 0 && (
                  <details>
                    <summary>Related memories · {related.length}</summary>
                    {related.map((entry) => (
                      <article key={entry.id}>
                        <strong className="wrap">{entry.title}</strong>
                        {entry.refs.some((r) => r.state !== 'current') && (
                          <p>Recheck sources · changed or missing at last refresh</p>
                        )}
                        <p className="wrap">{entry.note}</p>
                      </article>
                    ))}
                  </details>
                )}
                <details>
                  <summary>Steps and limits · {results.steps.length}</summary>
                  <ol>
                    {results.steps.map((s, i) => (
                      <li key={i} className="wrap">
                        {s}
                      </li>
                    ))}
                  </ol>
                  {results.warnings.map((s) => (
                    <p key={s}>{s}</p>
                  ))}
                </details>
                <p>Static leads can be incomplete. Confirm the behavior with a test.</p>
                <div className="auri-options">
                  <button
                    className="small"
                    onClick={() =>
                      download('auri-investigation.txt', results.question + '\n\n' + description)
                    }
                  >
                    Save report
                  </button>
                  {bridge && !incident && (
                    <button
                      className="small"
                      disabled={busy || !results.evidence.length || !!title || !!note}
                      onClick={createDraft}
                    >
                      <NotebookPen size={14} />
                      Draft memory
                    </button>
                  )}
                </div>
              </>
            )}
          </div>
          {incident ? (
            !results && (
              <>
                <h3>How the trace works</h3>
                <p>
                  Auri checks up to eight reported locations against indexed files and line numbers. Ambiguous
                  paths stay unresolved.
                </p>
                <p>
                  Local symbol and semantic search add callers, dependencies and possible tests. Review up to
                  eight excerpts before sharing any source.
                </p>
                <p>The trace runs without a model and does not run tests or change files.</p>
              </>
            )
          ) : bridge ? (
            <>
              <h3>
                Repository memory · {memories.length}/{memoryLimit}
              </h3>
              <p>
                Save an architecture decision or investigation in this checkout’s desktop index. Notes persist
                between sessions. Links reflect the last index refresh. Remove any secrets before saving.{' '}
                <Protection label="Saved notes" />
              </p>
              <fieldset disabled={busy}>
                <label>
                  Memory title
                  <input
                    value={title}
                    maxLength={140}
                    placeholder="Why the cache lives here"
                    onChange={(e) => editMemory(e.target.value, note)}
                  />
                </label>
                <label>
                  Repository note
                  <textarea
                    ref={editor}
                    value={note}
                    maxLength={8000}
                    placeholder="Decision, evidence and follow-up"
                    onChange={(e) => editMemory(title, e.target.value)}
                  />
                </label>
                <small className="wrap">
                  {anchors && anchors.refs.length > 1
                    ? anchors.refs.length + ' evidence links'
                    : reference.path + ' · L' + reference.line}
                </small>
                {staleDraft && (
                  <p role="status" className="warning wrap">
                    The draft cites an older index. Review the text and replace the old links or discard this
                    draft.{' '}
                    <button className="small" onClick={() => anchor(pinnedEvidence())}>
                      Use pinned line instead · {pin.path} L{pin.line}
                    </button>
                  </p>
                )}
                <div className="auri-options">
                  <button
                    className="small"
                    disabled={!anchors || staleDraft || !title.trim() || !note.trim()}
                    onClick={() =>
                      anchors &&
                      update({
                        workspace: id,
                        type: 'recall',
                        action: 'save',
                        generation: anchors.generation,
                        draft: { title, note, refs: anchors.refs },
                      })
                    }
                  >
                    Save memory
                  </button>
                  {(title || note) && (
                    <button
                      className="small"
                      onClick={() => {
                        anchor(undefined);
                        name('');
                        edit('');
                      }}
                    >
                      Discard draft
                    </button>
                  )}
                </div>
              </fieldset>
              {memories.length > 0 && (
                <>
                  <label className="inquiry-filter">
                    Search memories
                    <input
                      type="search"
                      value={query}
                      onChange={(e) => filter(e.target.value)}
                      maxLength={256}
                    />
                  </label>
                  {!listed.length && <p>No matching notes.</p>}
                  {listed.map((entry) => (
                    <details key={entry.id}>
                      <summary className="wrap">
                        {entry.title}
                        {entry.refs.some((r) => r.state !== 'current') ? ' · Recheck sources' : ''}
                      </summary>
                      <small>{new Date(entry.time).toLocaleString()}</small>
                      <div className="auri-answer wrap">{entry.note}</div>
                      {entry.refs.map((r, i) => (
                        <div key={i}>
                          {r.state === 'current' ? (
                            source(r)
                          ) : (
                            <p className="wrap">
                              {r.path} ·{' '}
                              {r.state === 'missing' ? 'No longer indexed' : 'Changed since saving'}
                            </p>
                          )}
                        </div>
                      ))}
                      <div className="auri-options">
                        <button
                          className="small"
                          disabled={busy}
                          onClick={() => {
                            ask(entry.title);
                            setPinned(false);
                            start(entry.title, false);
                          }}
                        >
                          Investigate using title as question
                        </button>
                        {deleting === entry.id ? (
                          <>
                            <button
                              className="small"
                              disabled={busy}
                              onClick={() =>
                                update({ type: 'recall', workspace: id, action: 'delete', id: entry.id })
                              }
                            >
                              Confirm delete
                            </button>
                            <button className="small" onClick={() => remove('')}>
                              Cancel
                            </button>
                          </>
                        ) : (
                          <button className="small" disabled={busy} onClick={() => remove(entry.id)}>
                            Delete memory
                          </button>
                        )}
                      </div>
                    </details>
                  ))}
                </>
              )}
            </>
          ) : (
            !results && (
              <>
                <h3>Local analysis</h3>
                <p>
                  Run an investigation to see the source evidence. The desktop app also supports persistent
                  notes and optional model review.
                </p>
              </>
            )
          )}
        </section>
      </div>
    </div>
  );
}
