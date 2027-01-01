import type { IncidentInput } from './failure';
import { Investigation, type Handoff } from './Investigation';
import type { ChangeReview, Lead } from './reviewChanges';
import { Changes } from './Changes';
import { Sentinel } from './Sentinel';
import type { SentinelResult } from '../../shared/sentinel';
import { DiagnosisPanel } from './Diagnosis';
import { record } from './recording';
import { workspaceSession } from '../session';
import { useState, useEffect, useRef } from 'react';
import { ArrowUpRight, ChevronRight, Undo2, AudioLines, ArrowUp, Square, FileCode2 } from 'lucide-react';
import {
  systemPrompt,
  type Answer,
  type Connection,
  type Attachment,
  type Reference,
} from '../../shared/assistant';
import type { Detail, Workspace } from '../../shared/platform';
import { keywords } from '../../shared/investigate';
import { configured, resolvedConnection } from '../../shared/model';
import { ModelSetup } from './ModelSetup';
import { Research, incompleteSearch } from './Research';
import { api, download, type Go, message, number, Pending, useQuery } from '../ui';
import { ChatTools } from './ChatTools';
import './assistant.css';
import { ChatMarkdown } from './ChatMarkdown';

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
function localPrompts(symbols: Detail['symbols']) {
  const prompts = new Set<string>();
  for (const { name } of symbols) {
    if (name.length > 256 || /[\x00-\x1f]/.test(name) || !keywords(name).length) continue;
    prompts.add(name);
    if (prompts.size === 3) break;
  }
  return [...prompts].map((name) => [name, name]);
}
type Workflow = 'investigate' | 'failure' | 'annotation' | 'diagnose';
type Reply = { path: string; line: number; question: string; answer: Answer };
type Props = {
  selection: Reference;
  linked?: Reference & { repo: string };
  incident?: true | IncidentInput;
  review?: ChangeReview;
  sentinel?: SentinelResult;
  mutedSentinel?: ReadonlySet<string>;
  onMuteSentinel?: (key: string) => void;
  onResetMutedSentinel?: () => void;
  task?: keyof typeof tasks;
  workspace: Workspace;
  detail: Detail;
  detailIssue?: string;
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
export default function Assistant(props: Props) {
  const [chat, start] = useState(0);
  return (
    <Conversation
      key={chat}
      {...props}
      {...(chat ? { linked: undefined, incident: undefined, task: undefined } : {})}
      fresh={chat > 0}
      reset={() => {
        replies.delete(workspaceSession(props.workspace));
        start((n) => n + 1);
      }}
    />
  );
}

const EMPTY_MUTED: ReadonlySet<string> = new Set();
const NOOP_MUTE = () => {};

function Conversation({
  fresh,
  reset,
  workspace,
  detail,
  detailIssue,
  line,
  go,
  stackText,
  expand,
  refresh,
  connection: draftConnection,
  configure,
  task,
  selection,
  comparison,
  review,
  sentinel,
  mutedSentinel,
  onMuteSentinel,
  onResetMutedSentinel,
  linked,
  incident,
}: Props & { fresh: boolean; reset: () => void }) {
  const bridge = api().assistant;
  const connection = resolvedConnection(draftConnection);
  const lab = api().lab;
  const [workflow, choose] = useState<Workflow | undefined>(
    linked ? 'diagnose' : incident === true ? 'annotation' : incident ? 'failure' : undefined,
  );
  const [handoff, transfer] = useState<Handoff>();
  const [change, setChange] = useState<Lead>();
  const [preview, setPreview] = useState(linked);
  const path = detail.path;
  const session = workspaceSession(workspace);
  const [history, setHistory] = useState(() => replies.get(session) ?? []);
  const [question, setQuestion] = useState(bridge && task ? tasks[task] : '');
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
  const [answerRevision, setAnswerRevision] = useState<number>();
  const expiredEdit = answerRevision !== workspace.summary.updated;
  const [generation, setGeneration] = useState(0);
  const [asked, setAsked] = useState('');
  const [undo, last] = useState<string>();
  const report = useQuery({ type: 'inspect', path });
  const graph = useQuery(bridge && shareGraph ? { type: 'knowledge', path, line, depth: 2 } : null);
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
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    if (fresh) composer.current?.focus();
    return () => {
      active.current = false;
    };
  }, [fresh]);
  const output = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (busy || answer) output.current?.scrollIntoView?.({ block: 'start' });
  }, [busy, answer]);
  const connected = configured(connection);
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
  const selected = diff ? patch.data?.patch : undefined;
  // A committed patch can outlive the indexed file it was compared with.
  // Keep a mismatched patch out of both the preview and the request.
  const changed = selected?.matchesWorkspace ? selected : undefined;
  const includeFacts = shareGraph && !detailIssue && !!links && !!facts;
  const graphPartial = !!(
    includeFacts &&
    (links.truncated ||
      facts.partial ||
      facts.truncated ||
      detail.truncated ||
      detail.symbols.length > 32 ||
      detail.imports.length > 25 ||
      detail.dependents.length > 20 ||
      links.steps.length > 25 ||
      facts.cycle.length > 12)
  );
  const diffPartial = !!(changed && (changed.truncated || changed.rows.length > 100));
  const evidence = JSON.stringify(
    {
      ...(includeFacts
        ? {
            analysis: 'Static imports and inferred calls. Samples only.',
            language: detail.language,
            definitions: detail.symbols.slice(0, 32),
            imports: detail.imports.slice(0, 25),
            callers: detail.dependents.slice(0, 20),
            mode: links.mode,
            graphPartial,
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
      ...(changed ? { comparison, changedLines: changed.rows.slice(0, 100), diffPartial } : {}),
      ...(includeFacts || changed ? { partial: graphPartial || diffPartial } : {}),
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
    detailIssue ||
    (shareCode && (source.error || !lines.length)
      ? source.error || 'Select a valid source range of up to 24,000 characters.'
      : shareGraph && (!facts || !links)
        ? report.error || graph.error || 'Preparing local evidence…'
        : diff && !selected
          ? patch.error || 'Preparing diff…'
          : selected && !changed
            ? 'The Git diff no longer matches the workspace. Remove it from context or reopen Review to select a matching comparison.'
            : evidence.length > 64000
              ? 'Reduce context to fit 64,000 characters.'
              : '');
  async function localSearch(): Promise<Answer> {
    const result = await api().query({ type: 'investigate', query: question.trim().replace(/\s+/g, ' ') });
    const count = result.matches.length;
    return {
      answer: count
        ? 'I found ' +
          count +
          (count === 1 ? ' matching file' : ' matching files') +
          ' for ' +
          result.terms.join(', ') +
          (count > 4 ? '. Here are the top four.' : '.') +
          (result.partial ? ' Results may be incomplete.' : '')
        : result.partial
          ? incompleteSearch
          : 'No matching files. Try a function name or a different keyword.',
      findings: result.matches.slice(0, 4).map(({ path, line, reason }) => ({
        path,
        line,
        title: 'Match',
        detail: reason,
      })),
    };
  }
  async function ask() {
    if (!question.trim() || busy || saving || (bridge && (issue || !connected))) return;
    fail('');
    composer.current?.focus({ preventScroll: true });
    setBusy(true);
    try {
      const result = bridge
        ? await bridge.ask({
            ...connection,
            workspace: workspace.id,
            path,
            pinnedLine: line,
            start: shareCode ? start : 1,
            prompt: question,
            evidence,
            excerpt,
            ...(attachments.length ? { attachments } : {}),
          })
        : await localSearch();
      if (!active.current) return;
      if (bridge) record(workspace, result.suggestion ? 'suggested' : 'answered', path, line);
      const updated = [
        { path, line, question, answer: { answer: result.answer, findings: result.findings } },
        ...history.slice(0, 11),
      ];
      replies.set(session, updated);
      setHistory(updated);
      setGeneration((n) => n + 1);
      // Keep the reply readable, but bind its edit to the revision at send,
      // even when the monitor event arrives before the IPC response.
      setAnswerRevision(workspace.summary.updated);
      show(result);
      setAsked(question);
      includePrevious(false);
      setQuestion('');
    } catch (e) {
      if (bridge) {
        record(workspace, 'interrupted', path, line);
        show(undefined);
      }
      fail(message(e));
    } finally {
      setBusy(false);
    }
  }
  async function save(revert: boolean) {
    if (!bridge || busy || saving || (!revert && expiredEdit)) return;
    const file = revert ? (undo ?? path) : path;
    setSaving(true);
    fail('');
    try {
      const applied = revert ? await bridge.undo(workspace.id) : await bridge.apply(answer!.suggestion!.id);
      record(workspace, !applied ? 'declined' : revert ? 'restored' : 'applied', file);
      if (applied) {
        replies.delete(session);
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
  const settings = bridge && (
    <ModelSetup connection={draftConnection} {...{ bridge, configure, changeEndpoint, locked }} />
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
    <div className="auri auri-chat">
      <div className="scroll auri-thread">
        <section>
          {settings}
          {!history.length && !busy && (
            <div className="auri-welcome">
              <AudioLines size={26} />
              <h3>{bridge ? 'What would you like to know?' : 'What are you looking for?'}</h3>
              <p>
                {bridge
                  ? 'Ask about the pinned file or start with a prompt.'
                  : 'Search this workspace by function, file or feature. Model chat is available in the desktop app.'}
              </p>
              <div className="auri-prompts">
                {(bridge ? Object.entries(tasks) : localPrompts(detail.symbols)).map(
                  ([name, prompt], index) => (
                    <button
                      key={index}
                      className="clip"
                      disabled={locked}
                      onClick={() => {
                        setQuestion(prompt);
                        composer.current?.focus();
                      }}
                    >
                      {name}
                    </button>
                  ),
                )}
              </div>
            </div>
          )}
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
          <Sentinel
            pinnedPath={path}
            autoResult={sentinel}
            hasChanges={!!workspace.changes?.total}
            muted={mutedSentinel ?? EMPTY_MUTED}
            onMute={onMuteSentinel ?? NOOP_MUTE}
            onResetMuted={onResetMutedSentinel ?? NOOP_MUTE}
            go={go}
            locked={locked}
            draft={(value) => {
              setQuestion(value);
              composer.current?.focus();
            }}
          />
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

          <details className="auri-evidence-panel">
            <summary className="auri-checks">
              Local evidence
              {facts && (
                <em>
                  {number(facts.direct)} direct · {number(flags)} flagged
                </em>
              )}
            </summary>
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
          </details>
          {history
            .slice(answer ? 1 : 0)
            .reverse()
            .map((entry, index) => (
              <article className="auri-history" key={index}>
                <div className="auri-question wrap">{entry.question}</div>
                <strong className="auri-speaker">
                  <AudioLines size={16} /> Auri
                </strong>
                <button className="auri-link" onClick={() => go(entry.path, 'Source', entry.line)}>
                  {entry.path} · L{entry.line}
                </button>
                {bridge ? (
                  <ChatMarkdown text={entry.answer.answer} />
                ) : (
                  <div className="wrap">{entry.answer.answer}</div>
                )}
                {entry.answer.findings.map((item, i) => (
                  <button className="auri-link" key={i} onClick={() => go(item.path, 'Source', item.line)}>
                    {item.title} · {item.path} L{item.line}
                  </button>
                ))}
              </article>
            ))}
          {answer && (
            <>
              <div className="auri-question wrap">{asked}</div>
              <div className="auri-answer" ref={busy ? null : output} aria-live="polite">
                <div className="spread">
                  <strong className="auri-speaker">
                    <AudioLines size={16} /> Auri
                  </strong>
                  {bridge && (
                    <button
                      className="small"
                      aria-pressed={previous}
                      disabled={locked}
                      onClick={() => {
                        includePrevious(true);
                        composer.current?.focus();
                      }}
                    >
                      Follow up
                    </button>
                  )}
                  <button
                    disabled={locked}
                    className="small"
                    onClick={() => {
                      bridge?.cancel();
                      replies.set(session, history.slice(1));
                      setHistory(history.slice(1));
                      show(undefined);
                      includePrevious(false);
                    }}
                  >
                    Clear response
                  </button>
                </div>

                {bridge ? <ChatMarkdown text={answer.answer} /> : <div className="wrap">{answer.answer}</div>}
                {answer.findings.map((f, i) => (
                  <div key={i}>
                    <button className="auri-link" onClick={() => go(f.path, 'Source', f.line)}>
                      <ArrowUpRight size={14} />
                      {f.title} · {f.path} L{f.line}
                    </button>
                    <p className="wrap">{f.detail}</p>
                    <div className="auri-tasks">
                      <button onClick={() => go(f.path, 'Flow', f.line)}>Follow calls</button>
                      <button onClick={() => go(f.path, 'Map', f.line)}>Map</button>
                      <button onClick={() => go(f.path, 'Impact', f.line)}>Check impact</button>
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
                        bridge ? 'Model output. Verify before sharing.' : 'Local search results.',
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
                      {expiredEdit ? (
                        'The index changed. Review the current source and ask again.'
                      ) : (
                        <>
                          Review the diff for {path}. Applying it changes your working copy. Tests have not
                          run.
                        </>
                      )}
                    </p>
                    <button className="primary" disabled={locked || expiredEdit} onClick={() => save(false)}>
                      Apply edit…
                    </button>
                  </div>
                )}
              </div>
            </>
          )}

          {busy && (
            <div ref={output} role="status">
              <div className="auri-question wrap">{question}</div>
              <strong className="auri-speaker">
                <AudioLines size={16} /> {bridge ? 'Auri is thinking…' : 'Searching the workspace…'}
              </strong>
            </div>
          )}
        </section>
      </div>
      <div className="auri-compose">
        <div>
          <ChatTools
            locked={locked}
            attachments={attachments}
            update={attach}
            go={go}
            reset={reset}
            options={
              bridge
                ? [
                    { label: 'Graph and checks', selected: shareGraph, select: includeGraph },
                    {
                      label: 'Source excerpt',
                      selected: shareCode,
                      select: includeCode,
                      detail: lines.length ? 'L' + start + '–' + (start + lines.length - 1) : undefined,
                    },
                    ...(stackText
                      ? [
                          {
                            label: 'Stack trace',
                            selected: logs,
                            select: (checked: boolean) => approveStack(checked ? stackText : ''),
                          },
                        ]
                      : []),
                    ...(comparison ? [{ label: 'Git diff', selected: diff, select: includeDiff }] : []),
                    ...(history.length
                      ? [
                          {
                            label: 'Previous answer',
                            selected: previous,
                            select: includePrevious,
                            detail: history[0].question,
                          },
                        ]
                      : []),
                  ]
                : []
            }
            lines={
              shareCode && (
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
              )
            }
            preview={() => (
              <>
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

                <pre>
                  {JSON.stringify(
                    {
                      model: connection.model,
                      systemPrompt,
                      question,
                      path,
                      pinnedLine: line,
                      startLine: shareCode ? start : 1,
                      excerpt,
                      ...(attachments.length ? { attachments } : {}),
                      evidence: JSON.parse(evidence),
                    },
                    null,
                    2,
                  )}
                </pre>
              </>
            )}
          />
          {bridge && connected && (
            <p className="wrap auri-destination">
              Your question, file path and selected context will go to <b>{connection.endpoint}</b>.
            </p>
          )}
          {bridge && issue && <p className="warning">{issue}</p>}
          {error && (
            <p className="warning wrap" role="alert">
              {error}
            </p>
          )}
          <div className="auri-input">
            <textarea
              ref={composer}
              aria-label="Ask Auri"
              rows={2}
              placeholder={bridge ? 'Ask Auri about this code…' : 'Search your code…'}
              maxLength={bridge ? 8000 : 256}
              readOnly={locked}
              value={busy ? '' : question}
              onChange={(e) => setQuestion(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  if (!e.repeat) void ask();
                }
              }}
            />
            {busy && bridge ? (
              <button className="primary" aria-label="Cancel" title="Cancel" onClick={() => bridge.cancel()}>
                <Square size={14} />
              </button>
            ) : (
              <button
                className="primary"
                aria-label={bridge ? 'Send to model' : 'Search with Auri'}
                title={bridge ? 'Send to model' : 'Search with Auri'}
                disabled={locked || (!!bridge && (!!issue || !connected)) || !question.trim()}
                onClick={ask}
              >
                <ArrowUp size={18} />
              </button>
            )}
          </div>
          <div className="auri-hint">
            {bridge && !connected
              ? 'Set up a model above to send.'
              : (bridge ? 'Enter to send' : 'Local search · Enter to search') +
                ' · Shift + Enter for a new line'}
          </div>
        </div>
      </div>
    </div>
  );
}
