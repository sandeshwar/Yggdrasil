import type { IncidentInput } from './failure';
import { Investigation, type Handoff } from './Investigation';
import type { ChangeReview, Lead } from './reviewChanges';
import { Changes } from './Changes';
import { DiagnosisPanel } from './Diagnosis';
import { record } from './recording';
import { useState, useEffect, useRef } from 'react';
import { ArrowUpRight, ChevronRight, Undo2, Send, Square, FileCode2 } from 'lucide-react';
import {
  systemPrompt,
  type Answer,
  type Connection,
  type Attachment,
  type Reference,
} from '../../shared/assistant';
import type { Detail, Workspace } from '../../shared/platform';
import { Research } from './Research';
import { api, download, type Go, message, number, Pending, useQuery } from '../ui';
import './assistant.css';

const tasks = {
  Explain:
    'Explain the selected code and follow its dependencies. Cite concrete entry points and distinguish inferred links from runtime behavior.',
  Debug:
    'Diagnose the likely failure. Rank possible causes, identify missing evidence and give a minimal reproducible check and a targeted fix.',
  Improve:
    'Look for duplicate logic, redundant code, missed edge cases and test gaps. Propose one small, behavior-preserving improvement.',
  Architecture:
    'Review coupling, responsibilities, layering and architecture risks. Compare two alternatives and explain their tradeoffs.',
  Review:
    'Review the proposed changes for regressions and missing tests. Prioritize specific findings and propose a minimal fix only if justified.',
};
type Workflow = 'investigate' | 'failure' | 'annotation' | 'diagnose';
type Reply = { path: string; line: number; question: string; answer: Answer };
type Props = {
  selection: Reference;
  linked?: Reference & { repo: string };
  incident?: true | IncidentInput;
  review?: ChangeReview;
  task?: keyof typeof tasks;
  workspace: Workspace;
  detail: Detail;
  line: number;
  go: Go;
  stackText: string;
  expand: () => void;
  refresh: () => void;
  connection: Connection;
  configure: (value: Connection) => void;
  comparison?: { base: string; head: string };
};
// Keep session answers without edit tokens when switching the pinned target.
const replies = new WeakMap<Workspace, Reply[]>();
const initial = { endpoint: 'http://127.0.0.1:11434/v1/chat/completions', model: '', key: '' };
export default function Assistant({
  workspace,
  detail,
  line,
  go,
  stackText,
  expand,
  refresh,
  connection,
  configure,
  task,
  selection,
  comparison,
  review,
  linked,
  incident,
}: Props) {
  const bridge = api().assistant;
  const lab = api().lab;
  const [workflow, choose] = useState<Workflow | undefined>(
    linked ? 'diagnose' : incident === true ? 'annotation' : incident ? 'failure' : undefined,
  );
  const [handoff, transfer] = useState<Handoff>();
  const [change, setChange] = useState<Lead>();
  const [preview, setPreview] = useState(linked);
  const path = detail.path;
  const [history, setHistory] = useState(() => replies.get(workspace) ?? []);
  const [question, setQuestion] = useState(tasks[task ?? 'Explain']);
  const [attachments, attach] = useState<Attachment[]>([]);
  const [search, runSearch] = useState<{ term: string }>();
  const composer = useRef<HTMLTextAreaElement>(null);
  const [count, setCount] = useState(80);
  const [start, setStart] = useState(Math.max(1, Math.min(line, detail.lines) - 20));
  const [shareCode, includeCode] = useState(false);
  useEffect(() => {
    // A previously approved range may now include different lines.
    includeCode(false);
  }, [workspace]);
  const [shareGraph, includeGraph] = useState(true);
  const [approvedStack, approveStack] = useState('');
  const logs = !!stackText && approvedStack === stackText;
  useEffect(() => approveStack(''), [stackText]);
  const [diff, includeDiff] = useState(false);
  const [previous, includePrevious] = useState(false);
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, fail] = useState('');
  const [answer, show] = useState<Answer>();
  const [generation, setGeneration] = useState(0);
  const [asked, setAsked] = useState('');
  const [undo, last] = useState<string>();
  const report = useQuery({ type: 'inspect', path });
  const graph = useQuery(shareGraph ? { type: 'knowledge', path, line, depth: 2 } : null);
  const patch = useQuery(
    comparison && diff ? { type: 'review', base: comparison.base, head: comparison.head, path } : null,
  );
  const source = useQuery(
    shareCode &&
      Number.isInteger(start) &&
      start >= 1 &&
      start <= detail.lines &&
      Number.isInteger(count) &&
      count >= 1 &&
      count <= 120
      ? { type: 'source', path, start, count }
      : null,
    100,
  );
  const output = useRef<HTMLDivElement>(null);
  const evidencePane = useRef<HTMLElement>(null);
  const connected = !!connection.model.trim() && !!connection.endpoint.trim();
  useEffect(() => {
    if (!bridge) return;
    bridge.lastEdit(workspace.id).then(last, (e) => fail(message(e)));
    return () => bridge.cancel();
  }, [workspace.id]);
  const lines: string[] = [];
  let chars = 0;
  for (const text of source.data ?? []) {
    if (chars + text.length + 1 > 24000) break;
    chars += text.length + 1;
    lines.push(text);
  }
  const excerpt = shareCode ? lines.join('\n') : '';
  const facts = report.data;
  const flags = facts ? facts.issues.length + facts.duplicates.length + Number(!!facts.cycle.length) : 0;
  const links = graph.data;
  const nodes = new Map(links?.nodes.map((n) => [n.id, n]));
  const selected = patch.data?.patch;
  const evidence = JSON.stringify(
    {
      ...(shareGraph && links && facts
        ? {
            analysis: 'Static imports and inferred calls. Samples only.',
            focus: line,
            language: detail.language,
            definitions: detail.symbols.slice(0, 32),
            imports: detail.imports.slice(0, 25),
            callers: detail.dependents.slice(0, 20),
            mode: links.mode,
            partial: links.truncated,
            flow: links.steps.slice(0, 25).map((step) => {
              const edge = links.edges[step.edge];
              const target = nodes.get(edge.to);
              return {
                path: edge.path,
                line: edge.line,
                kind: edge.kind,
                from: nodes.get(edge.from)?.label,
                to: target?.label,
                target: target?.path,
              };
            }),
            inspection: { ...facts, cycle: facts.cycle.slice(0, 12) },
          }
        : {}),
      ...(logs ? { stackTrace: stackText.slice(0, 8000) } : {}),
      ...(diff && selected
        ? {
            comparison,
            changedLines: selected.rows.slice(0, 100),
            partial: selected.truncated || selected.rows.length > 100,
          }
        : {}),
      ...(previous && history[0]
        ? {
            previousPath: history[0].path,
            previousQuestion: history[0].question,
            previousAnswer: history[0].answer.answer.slice(0, 6000),
          }
        : {}),
    },
    null,
    2,
  );
  const issue =
    shareCode && (source.error || !lines.length)
      ? source.error || 'Select a valid source range of up to 24,000 characters.'
      : shareGraph && (!facts || !links)
        ? report.error || graph.error || 'Preparing local evidence…'
        : diff && !selected
          ? patch.error || 'Preparing diff…'
          : evidence.length > 64000
            ? 'Reduce context to fit 64,000 characters.'
            : '';
  async function ask() {
    if (!bridge || busy || saving || issue || !connected) return;
    fail('');
    setBusy(true);
    try {
      const result = await bridge.ask({
        ...connection,
        workspace: workspace.id,
        path,
        start: shareCode ? start : 1,
        prompt: question,
        evidence,
        excerpt,
        ...(attachments.length ? { attachments } : {}),
      });
      record(workspace, result.suggestion ? 'suggested' : 'answered', path, line);
      const updated = [
        { path, line, question, answer: { answer: result.answer, findings: result.findings } },
        ...history.slice(0, 11),
      ];
      replies.set(workspace, updated);
      setHistory(updated);
      setGeneration((n) => n + 1);
      show(result);
      setAsked(question);
      includePrevious(false);
      requestAnimationFrame(() => output.current?.scrollIntoView({ block: 'nearest' }));
    } catch (e) {
      record(workspace, 'interrupted', path, line);
      fail(message(e));
      show(undefined);
      includePrevious(false);
    } finally {
      setBusy(false);
    }
  }
  async function save(revert: boolean) {
    if (!bridge || busy || saving) return;
    const file = revert ? (undo ?? path) : path;
    setSaving(true);
    fail('');
    try {
      const applied = revert ? await bridge.undo(workspace.id) : await bridge.apply(answer!.suggestion!.id);
      record(workspace, !applied ? 'declined' : revert ? 'restored' : 'applied', file);
      if (applied) {
        replies.delete(workspace);
        show(undefined);
        includePrevious(false);
        last(revert ? undefined : path);
        refresh();
      }
    } catch (e) {
      record(workspace, 'blocked', file);
      fail(message(e));
    } finally {
      setSaving(false);
    }
  }
  function changeEndpoint(next: Connection) {
    configure(next);
    attach([]);
    includeCode(false);
    includePrevious(false);
    approveStack('');
    includeDiff(false);
  }
  const locked = busy || saving;
  const settings = (
    <details className="auri-connect">
      <summary>
        Model connection <em className="clip">{connection.model || 'Optional'}</em>
      </summary>
      <fieldset disabled={locked}>
        <label>
          Chat Completions endpoint
          <input
            aria-label="Chat Completions endpoint"
            autoComplete="off"
            value={connection.endpoint}
            maxLength={2048}
            onChange={(e) => changeEndpoint({ ...connection, endpoint: e.target.value, key: '' })}
          />
        </label>
        <label>
          Model
          <input
            placeholder="Model identifier"
            autoComplete="off"
            maxLength={256}
            value={connection.model}
            onChange={(e) => configure({ ...connection, model: e.target.value })}
          />
        </label>
        <label>
          API key · optional
          <input
            type="password"
            autoComplete="off"
            maxLength={8192}
            value={connection.key}
            onChange={(e) => configure({ ...connection, key: e.target.value })}
          />
        </label>
        <p>
          Use a local server or trusted HTTPS endpoint. Settings are in memory until manual refresh or
          workspace change. Review → Activity keeps request outcomes and relative paths in memory.
        </p>
        <button className="small" onClick={() => changeEndpoint(initial)}>
          Clear settings
        </button>
      </fieldset>
    </details>
  );
  function startWorkflow(mode: Workflow, item?: Lead) {
    bridge?.cancel();
    if (answer?.suggestion) show({ ...answer, suggestion: undefined });
    expand();
    setChange(item);
    if (item && mode === 'diagnose') {
      setPreview({ repo: 'r0', path: item.path, line: item.line });
      transfer({ question: item.question, samples: [] });
    }
    choose(mode);
  }
  if (workflow && workflow !== 'diagnose')
    return (
      <Investigation
        {...{ workspace, go, settings, connection }}
        pin={change ?? { path, line }}
        initialQuestion={change?.question}
        incident={
          workflow === 'investigate'
            ? undefined
            : {
                ci: workflow === 'annotation',
                stackText,
                debuggerStack: typeof incident === 'object' ? incident.stackText : undefined,
                runtime: typeof incident === 'object' ? incident.runtime : undefined,
              }
        }
        back={() => {
          setChange(undefined);
          choose(undefined);
        }}
        diagnose={
          lab && bridge && workspace.id !== 'demo'
            ? (data) => {
                transfer(data);
                choose('diagnose');
              }
            : undefined
        }
      />
    );
  if (workflow === 'diagnose' && lab && bridge)
    return (
      <DiagnosisPanel
        initial={handoff}
        previewTarget={preview}
        {...{ workspace, lab, bridge, path, line, settings, connection, refresh }}
        back={() => {
          choose(undefined);
          setChange(undefined);
          setPreview(undefined);
          transfer(undefined);
          bridge.lastEdit(workspace.id).then(last, (e) => fail(message(e)));
        }}
      />
    );

  return (
    <div className="auri scroll">
      <div className="auri-layout">
        <section>
          <div className="spread">
            <button className="auri-checks" onClick={() => evidencePane.current?.focus()}>
              {facts
                ? number(facts.direct) +
                  ' direct · ' +
                  number(flags) +
                  (flags === 1 ? ' check flagged' : ' checks flagged')
                : 'Local evidence'}{' '}
              <ChevronRight size={14} />
            </button>
            <span className="auri-mode">
              {busy ? 'Request in progress' : answer ? 'Model response available' : 'Local analysis'}
            </span>
          </div>
          <div className="auri-options auri-workflows">
            <button className="small" disabled={locked} onClick={() => startWorkflow('investigate')}>
              Investigate with Auri <ArrowUpRight size={14} />
            </button>
            <button className="small" disabled={locked} onClick={() => startWorkflow('failure')}>
              Trace a failure <ArrowUpRight size={14} />
            </button>
            {lab && bridge && workspace.id !== 'demo' && (
              <button className="small" disabled={locked} onClick={() => startWorkflow('diagnose')}>
                Diagnose a bug <ArrowUpRight size={14} />
              </button>
            )}
          </div>
          {!!workspace.changes?.total && (
            <Changes
              changes={workspace.changes}
              review={review}
              go={go}
              locked={locked}
              investigate={(item) => startWorkflow('investigate', item)}
              diagnose={
                lab && bridge && workspace.id !== 'demo'
                  ? (item) => startWorkflow('diagnose', item)
                  : undefined
              }
            />
          )}
          {history.length > (answer ? 1 : 0) && (
            <details className="auri-history">
              <summary>
                Earlier answers <em>{history.length - (answer ? 1 : 0)}</em>
              </summary>
              {history.slice(answer ? 1 : 0).map((entry, index) => (
                <details key={index}>
                  <summary className="wrap">{entry.question}</summary>
                  <button className="auri-link" onClick={() => go(entry.path, 'Source', entry.line)}>
                    {entry.path} · L{entry.line}
                  </button>
                  <div className="wrap">{entry.answer.answer}</div>
                  {entry.answer.findings.map((item, i) => (
                    <button className="auri-link" key={i} onClick={() => go(item.path, 'Source', item.line)}>
                      {item.title} · {item.path} L{item.line}
                    </button>
                  ))}
                </details>
              ))}
              <button
                className="small"
                disabled={locked}
                onClick={() => {
                  bridge?.cancel();
                  replies.delete(workspace);
                  setHistory([]);
                  show(undefined);
                  includePrevious(false);
                }}
              >
                Clear all answers
              </button>
            </details>
          )}
          {undo && (
            <button className="small" disabled={locked} title={undo} onClick={() => save(true)}>
              <Undo2 size={14} /> Undo last edit
            </button>
          )}
          <Research
            selection={selection}
            go={go}
            model={!!bridge}
            locked={locked}
            search={search}
            attachments={attachments}
            update={attach}
            draft={(value) => {
              setQuestion(value);
              composer.current?.focus();
            }}
          />
          {!bridge ? (
            <p>
              Model connections and reviewed edits are available in the desktop app. Local checks run in this
              browser.
            </p>
          ) : (
            <>
              {settings}
              <fieldset disabled={locked}>
                <div className="auri-tasks">
                  {Object.entries(tasks).map(([name, prompt]) => (
                    <button key={name} aria-pressed={question === prompt} onClick={() => setQuestion(prompt)}>
                      {name}
                    </button>
                  ))}
                </div>
                <textarea
                  ref={composer}
                  aria-label="Ask Auri"
                  rows={4}
                  maxLength={8000}
                  value={question}
                  onChange={(e) => setQuestion(e.target.value)}
                />
                <div className="auri-options">
                  <label>
                    <input
                      type="checkbox"
                      checked={shareGraph}
                      onChange={(e) => includeGraph(e.target.checked)}
                    />
                    Graph and checks
                  </label>
                  <label>
                    <input
                      type="checkbox"
                      checked={shareCode}
                      onChange={(e) => includeCode(e.target.checked)}
                    />
                    Source excerpt
                  </label>
                  {stackText && (
                    <label>
                      <input
                        type="checkbox"
                        checked={logs}
                        onChange={(e) => approveStack(e.target.checked ? stackText : '')}
                      />
                      Stack trace
                    </label>
                  )}
                  {comparison && (
                    <label>
                      <input type="checkbox" checked={diff} onChange={(e) => includeDiff(e.target.checked)} />
                      Git diff
                    </label>
                  )}
                  {history.length > 0 && (
                    <label title={history[0].path}>
                      <input
                        type="checkbox"
                        checked={previous}
                        onChange={(e) => includePrevious(e.target.checked)}
                      />
                      Previous answer
                    </label>
                  )}
                </div>
                {shareCode && (
                  <div className="auri-lines">
                    <label>
                      First line{' '}
                      <input
                        type="number"
                        min={1}
                        max={detail.lines}
                        value={start || ''}
                        onChange={(e) => setStart(Number(e.target.value))}
                      />
                    </label>
                    <label>
                      Lines{' '}
                      <input
                        type="number"
                        min={1}
                        max={120}
                        value={count || ''}
                        onChange={(e) => setCount(Number(e.target.value))}
                      />
                    </label>
                    {lines.length > 0 && <span>through {start + lines.length - 1}</span>}
                  </div>
                )}
                <details className="auri-preview">
                  <summary>
                    Preview request{' '}
                    <em>
                      {number(
                        evidence.length +
                          excerpt.length +
                          question.length +
                          systemPrompt.length +
                          attachments.reduce((n, a) => n + a.text.length, 0),
                      )}{' '}
                      chars
                    </em>
                  </summary>
                  <pre>
                    {JSON.stringify(
                      {
                        model: connection.model,
                        systemPrompt,
                        question,
                        path,
                        startLine: shareCode ? start : 1,
                        excerpt,
                        ...(attachments.length ? { attachments } : {}),
                        evidence: JSON.parse(evidence),
                      },
                      null,
                      2,
                    )}
                  </pre>
                </details>
                <p className="wrap">
                  Your question, file path and selected context will go to{' '}
                  <b>{connection.endpoint || 'the configured endpoint'}</b>. Check for confidential data
                  before sending.
                </p>
                {issue && <p className="warning">{issue}</p>}
              </fieldset>
              <div className="spread">
                {busy ? (
                  <button className="small" onClick={() => bridge.cancel()}>
                    <Square size={13} />
                    Cancel
                  </button>
                ) : (
                  <button
                    className="primary"
                    disabled={locked || !!issue || !connected || !question.trim()}
                    onClick={ask}
                  >
                    <Send size={14} />
                    Send to model
                  </button>
                )}
                {!connected && <small>Set up a model above to send.</small>}
              </div>
            </>
          )}
          {error && (
            <p className="warning wrap" role="alert">
              {error}
            </p>
          )}
          {answer && (
            <div className="auri-answer" ref={output} aria-live="polite">
              <div className="spread">
                <h3>Model response</h3>
                <button
                  className="small"
                  disabled={locked}
                  onClick={() => {
                    setQuestion('');
                    includePrevious(true);
                    composer.current?.focus();
                  }}
                >
                  Follow up
                </button>
                <button
                  disabled={locked}
                  className="small"
                  onClick={() => {
                    bridge?.cancel();
                    replies.set(workspace, history.slice(1));
                    setHistory(history.slice(1));
                    show(undefined);
                    includePrevious(false);
                  }}
                >
                  Clear response
                </button>
              </div>
              <p className="wrap">{asked}</p>
              <div className="wrap">{answer.answer}</div>
              {answer.findings.map((f, i) => (
                <div key={i}>
                  <button className="auri-link" onClick={() => go(f.path, 'Source', f.line)}>
                    <ArrowUpRight size={14} />
                    {f.title} · {f.path} L{f.line}
                  </button>
                  <p className="wrap">{f.detail}</p>
                  <div className="auri-tasks">
                    <button onClick={() => go(f.path, 'Flow', f.line)}>Follow calls</button>
                    <button onClick={() => go(f.path, 'Map')}>Map</button>
                    <button onClick={() => go(f.path, 'Impact')}>Check impact</button>
                  </div>
                </div>
              ))}
              {!!answer.verification?.length && (
                <div className="auri-verify" key={generation}>
                  <h3>Verification plan</h3>
                  {answer.verification.map((step, i) => (
                    <label key={i} className="wrap">
                      <input type="checkbox" />
                      {step}
                    </label>
                  ))}
                  <p>Suggested checks. Mark them as you verify the change.</p>
                </div>
              )}
              {!!answer.searches?.length && (
                <div className="auri-searches">
                  <h3>Search for more evidence</h3>
                  <p>These suggestions run locally. You choose any additional lines to share.</p>
                  {answer.searches.map((term) => (
                    <button
                      key={term}
                      className="auri-link"
                      disabled={locked}
                      onClick={() => runSearch({ term })}
                    >
                      Search for {term}
                    </button>
                  ))}
                </div>
              )}
              <button
                className="small"
                onClick={() =>
                  download(
                    'auri-findings.txt',
                    [
                      'Auri · ' + path + ' L' + line,
                      'Model output. Verify before sharing.',
                      '',
                      answer.answer,
                      ...answer.findings.map(
                        (f) => '\n' + f.path + ':' + f.line + ' · ' + f.title + '\n' + f.detail,
                      ),
                      ...(answer.verification?.length
                        ? ['', 'Suggested checks', ...answer.verification.map((item) => '- ' + item)]
                        : []),
                    ].join('\n'),
                  )
                }
              >
                Save findings
              </button>
              {answer.note && <p className="warning wrap">{answer.note}</p>}
              {answer.suggestion && (
                <div className="auri-change">
                  <h3>Proposed edit</h3>
                  <p className="wrap">{answer.suggestion.reason}</p>
                  <pre>
                    {answer.suggestion.diff.rows.map((row, i) => (
                      <span key={i} className={row.type}>
                        {row.type === 'add' ? '+' : row.type === 'remove' ? '-' : ' '}
                        {row.text}
                        {'\n'}
                      </span>
                    ))}
                  </pre>
                  <p className="wrap">
                    Review the diff for {path}. Applying it changes your working copy. Tests have not run.
                  </p>
                  <button className="primary" disabled={locked} onClick={() => save(false)}>
                    Apply edit…
                  </button>
                </div>
              )}
            </div>
          )}
        </section>
        <section ref={evidencePane} tabIndex={-1}>
          <h3>Local evidence</h3>
          <button className="auri-link" onClick={() => go(path, 'Source', line)}>
            <FileCode2 size={15} />
            <span className="wrap">
              {path} · L{line}
            </span>
          </button>
          {!facts ? (
            <Pending error={report.error} />
          ) : (
            <>
              <button className="auri-metric" onClick={() => go(path, 'Impact')}>
                <span>
                  {number(facts.direct)} direct · {number(facts.reachable)} total{' '}
                  {facts.reachable === 1 ? 'dependent' : 'dependents'}
                </span>
                <ChevronRight size={15} />
              </button>
              <button className="auri-metric" onClick={() => go(path, 'Flow', line)}>
                Trace static flow
                <ChevronRight size={15} />
              </button>
              {facts.truncated && (
                <p className="warning">Traversal limit reached. Counts may be incomplete.</p>
              )}
              {facts.cycle.length > 0 && (
                <button className="auri-link warning" onClick={() => go(path, 'Impact')}>
                  Import cycle · {facts.cycle.length - 1} links
                </button>
              )}
              {facts.issues.map((f, i) => (
                <button key={i} className="auri-link" onClick={() => go(path, 'Source', f.line)}>
                  {f.title} · L{f.line} · {f.detail}
                </button>
              ))}
              <h3>Repeated blocks</h3>
              <p>
                {facts.duplicates.length
                  ? 'Matching six-line samples after trimming whitespace.'
                  : 'No matching six-line sample found.'}{' '}
                Checked {facts.filesChecked} nearby {facts.filesChecked === 1 ? 'file' : 'files'}.
                {facts.partial ? ' Sample limited.' : ''}
              </p>
              {facts.duplicates.map((d) => (
                <div key={d.path}>
                  <button className="auri-link" onClick={() => go(path, 'Source', d.line)}>
                    L{d.line}
                  </button>{' '}
                  ↔{' '}
                  <button className="auri-link" onClick={() => go(d.path, 'Source', d.otherLine)}>
                    {d.path} · L{d.otherLine}
                  </button>
                </div>
              ))}
              <h3>Tests to inspect</h3>
              {!facts.tests.length ? (
                <p>No linked files matched the test naming rules. Confirm coverage separately.</p>
              ) : (
                facts.tests.map((file) => (
                  <button className="auri-link" key={file} onClick={() => go(file, 'Source')}>
                    <ArrowUpRight size={13} />
                    {file}
                  </button>
                ))
              )}
              <p>Local checks use indexed code. No tests run and no model is contacted automatically.</p>
            </>
          )}
        </section>
      </div>
    </div>
  );
}
