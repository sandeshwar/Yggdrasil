import { sessionStore } from '../session';
import { useEffect, useMemo, useState, useRef } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Check,
  Download,
  Folder,
  GitCompareArrows,
  GitPullRequest,
  RefreshCw,
  GitCommitHorizontal,
  Files,
  FilePenLine,
  X,
} from 'lucide-react';
import type { Workspace } from '../../shared/platform';
import { looksLikeTest } from '../../shared/reports';
import { validRef, validReviewPath, type ReviewFile, type ReviewResult } from '../../shared/review';
import { download, number, Pending, useQuery, type Go } from '../ui';
import type { WorkingScope, WorkingResult } from '../../shared/working';
import { Contracts, ReviewFirst } from './ReviewHints';
import { ArchitectureDiff } from './ArchitectureProof';
import { lineCoverage, CoverageGaps, ReviewCoverage, type PinnedCoverage } from './Coverage';
import { Affected } from './Affected';
import './review.css';
import './proof.css';

type ReportData = ReviewResult | WorkingResult;
type Mode = WorkingScope | 'commits';
type Analyze = {
  onInspect?: (path: string, line: number) => void;
  onAnalyze?: (file: string, base: string, head: string) => void;
};
type Range = { base: string; head: string };
type Session = {
  mode: Mode;
  dir?: string;
  range: Range;
  key?: string;
  selected?: string;
  seen?: Set<string>;
  filters?: { path: string; folder: string; kind: string; limit: number };
  coverage?: PinnedCoverage;
};
// Keep progress while following links to Source. No review content or paths
// are written to storage. Refreshing the workspace creates a new session.
const sessions = sessionStore<Session>();
const labels = { A: 'Added', D: 'Deleted', M: 'Modified', R: 'Renamed', T: 'Type changed' };
const description = (file: ReviewFile) => (file.untracked ? 'Untracked' : labels[file.status]);
const folder = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf('/'))) || '.';

export function Review({
  workspace,
  go,
  onAnalyze,
  initialRange,
  onRangeChange,
  desktop,
  onInspect,
}: {
  workspace: Workspace;
  go: Go;
  initialRange?: Range;
  onRangeChange?: (range?: Range) => void;
  desktop?: boolean;
} & Analyze) {
  const local = desktop && workspace.id !== 'demo';
  const saved = local && !initialRange ? sessions.get(workspace) : undefined;
  const [mode, setMode] = useState<Mode>(saved?.mode ?? 'commits');
  const [folder, editFolder] = useState(saved?.dir ?? '');
  const [dir, scan] = useState(folder);
  const path = folder.replace(/\/+$/, '');
  const validFolder = !folder || validReviewPath(path);

  const [initial] = useState(
    () => initialRange || sessions.get(workspace)?.range || { base: 'HEAD~1', head: 'HEAD' },
  );
  const [inputs, edit] = useState(initial);
  const [range, compare] = useState(initial);
  const [revision, reload] = useState(0);
  const [refs, remember] = useState<string[]>([]);
  const valid = validRef(inputs.base) && validRef(inputs.head);
  function choose(next: Mode) {
    if (next !== mode) sessions.set(workspace, { mode: next, dir, range });
    setMode(next);
    // A handoff supplies the initial comparison. Back should restore the user's
    // applied range, or the working comparison remembered by this session.
    onRangeChange?.(next === 'commits' ? range : undefined);
  }
  return (
    <div className="pr-shell">
      <form
        className="pr-bar"
        onSubmit={(event) => {
          event.preventDefault();
          if (mode === 'commits') {
            if (!valid) return;
            compare(inputs);
            onRangeChange?.(inputs);
          } else {
            if (!validFolder) return;
            scan(path);
          }
          // Save the applied controls now. On a working reload, let Report
          // check the new snapshot before discarding progress.
          sessions.set(workspace, {
            ...(mode === 'commits' ? {} : sessions.get(workspace)),
            mode,
            dir: mode === 'commits' ? dir : path,
            range: mode === 'commits' ? inputs : range,
          });
          reload((n) => n + 1);
        }}
      >
        {local ? (
          <div className="pr-source" role="group" aria-label="Change source">
            <button type="button" aria-pressed={mode === 'commits'} onClick={() => choose('commits')}>
              <GitCommitHorizontal size={14} />
              Commits
            </button>
            <button type="button" aria-pressed={mode === 'staged'} onClick={() => choose('staged')}>
              <Files size={14} />
              Staged
            </button>
            <button type="button" aria-pressed={mode === 'unstaged'} onClick={() => choose('unstaged')}>
              <FilePenLine size={14} />
              Unstaged
            </button>
          </div>
        ) : (
          <h2>
            <GitPullRequest size={18} />
            Review
          </h2>
        )}
        {mode === 'commits' ? (
          <>
            {(['base', 'head'] as const).map((field) => (
              <label key={field}>
                {field === 'base' ? 'Base' : 'Head'}
                <input
                  value={inputs[field]}
                  spellCheck={false}
                  autoComplete="off"
                  list="review-refs"
                  maxLength={256}
                  aria-invalid={!validRef(inputs[field])}
                  onChange={(e) => edit({ ...inputs, [field]: e.target.value })}
                />
              </label>
            ))}
            <datalist id="review-refs">
              {['HEAD', 'HEAD~1', ...refs].map((name) => (
                <option value={name} key={name} />
              ))}
            </datalist>
            <button className="primary" disabled={!valid}>
              <GitCompareArrows size={15} />
              Compare
            </button>
            <small className={valid ? 'muted' : 'warning'}>
              {valid ? 'Local commits only' : 'Use a branch, tag, commit or HEAD~N'}
            </small>
          </>
        ) : (
          <>
            <label>
              Folder
              <input
                placeholder="Entire workspace"
                aria-label="Review folder"
                spellCheck={false}
                autoComplete="off"
                aria-invalid={!validFolder}
                value={folder}
                maxLength={4096}
                onChange={(e) => editFolder(e.target.value)}
              />
            </label>
            <button className="primary" disabled={!validFolder}>
              <RefreshCw size={14} />
              Reload changes
            </button>
            <small className={validFolder ? 'muted' : 'warning'}>
              {validFolder ? 'Reload after staging or unstaging.' : 'Use a relative folder such as src/lib.'}
            </small>
          </>
        )}
      </form>
      <Comparison
        key={mode + '/' + revision}
        mode={mode}
        dir={dir}
        onInspect={onInspect}
        range={range}
        workspace={workspace}
        go={go}
        onAnalyze={onAnalyze}
        remember={remember}
      />
    </div>
  );
}

function Comparison({
  range,
  workspace,
  go,
  remember,
  mode,
  dir,
  onAnalyze,
  onInspect,
}: {
  mode: Mode;
  dir: string;
  range: Range;
  workspace: Workspace;
  go: Go;
  remember: (refs: string[]) => void;
} & Analyze) {
  const { data, error } = useQuery(
    mode === 'commits' ? { type: 'review', ...range } : { type: 'working', scope: mode, dir },
  );
  useEffect(() => {
    if (data && 'refs' in data) remember(data.refs);
  }, [data, remember]);
  if (!data) return <Pending error={error} />;
  return (
    <Report
      onInspect={onInspect}
      report={data}
      workspace={workspace}
      range={range}
      go={go}
      onAnalyze={onAnalyze}
    />
  );
}

function Report({
  report: initial,
  range,
  go,
  workspace,
  onAnalyze,
  onInspect,
}: { report: ReportData; range: Range; go: Go; workspace: Workspace } & Analyze) {
  const [corrected, updateReport] = useState<WorkingResult>();
  const report =
    corrected && 'snapshot' in initial && corrected.snapshot === initial.snapshot ? corrected : initial;
  const key = 'snapshot' in report ? report.snapshot : report.mergeBase + '..' + report.head;
  const last = sessions.get(workspace);
  const [selected, select] = useState(last?.key === key ? last.selected : undefined);
  const [seen, mark] = useState(() => (last?.key === key && last.seen ? last.seen : new Set<string>()));
  const filters = last?.key === key ? last.filters : undefined;
  const [filter, search] = useState(filters?.path ?? '');
  const [scope, narrow] = useState(filters?.folder ?? '');
  const [kind, change] = useState(filters?.kind ?? 'all');
  const [limit, show] = useState(filters?.limit ?? 75);
  const [coverage, load] = useState(last?.key === key ? last.coverage : undefined);
  const committed = workspace.id !== 'demo' && 'head' in report ? report : undefined;
  const pinned = coverage?.commit === committed?.head ? coverage : undefined;
  useEffect(() => {
    sessions.set(workspace, {
      range,
      key,
      selected,
      seen,
      filters: { path: filter, folder: scope, kind, limit },
      coverage: pinned,
      mode: 'scope' in report ? report.scope : 'commits',
      dir: 'dir' in report ? report.dir : undefined,
    });
  }, [workspace, range, key, selected, seen, filter, scope, kind, limit, pinned, report]);
  const files = report.files;
  const file = files.find((item) => item.path === selected);
  const needle = filter.trim().toLowerCase();
  const matches = files.filter(
    (item) =>
      (!scope || folder(item.path) === scope) &&
      (!needle || item.path.toLowerCase().includes(needle) || item.oldPath?.toLowerCase().includes(needle)) &&
      (kind === 'all' ||
        kind === item.status ||
        (kind === 'untracked' && item.untracked) ||
        (kind === 'tests' && looksLikeTest(item.path)) ||
        (kind === 'pending' && !seen.has(item.path))),
  );
  function toggle(path: string) {
    const next = new Set(seen);
    if (next.has(path)) next.delete(path);
    else next.add(path);
    mark(next);
  }
  function focus(dir: string, group = 'all') {
    search('');
    change(group);
    narrow(dir);
    show(75);
    select(undefined);
  }
  return (
    <>
      <div className="pr-caption">
        {'scope' in report ? (
          <>
            <span className="clip">
              {report.scope === 'staged'
                ? 'Staged · Last commit → Git index'
                : 'Unstaged · Git index → Indexed source, including untracked files'}
              {report.dir && ' · ' + report.dir}
            </span>
            {report.conflicts > 0 && (
              <strong className="warning">{number(report.conflicts)} conflicted paths omitted</strong>
            )}
          </>
        ) : (
          <span
            className="clip"
            title={
              range.base +
              ' (' +
              report.base +
              ') · merge base ' +
              report.mergeBase +
              ' → ' +
              range.head +
              ' (' +
              report.head +
              ')'
            }
          >
            {range.base} … {range.head} · Merge base <code>{report.mergeBase.slice(0, 8)}</code> →{' '}
            <code>{report.head.slice(0, 8)}</code>
          </span>
        )}
        {report.truncated && (
          <strong className="warning">
            {files.length ? 'Partial · first ' + number(files.length) + ' files' : 'Partial scan'}
          </strong>
        )}
        {report.skipped > 0 && <span>{number(report.skipped)} excluded</span>}
        <button
          title="Download comparison summary without source text"
          onClick={() =>
            download(
              'review.json',
              JSON.stringify({ ...report, refs: undefined, patch: undefined, reviewed: [...seen] }, null, 2),
            )
          }
        >
          <Download size={14} />
          Export JSON
        </button>
      </div>
      {!files.length ? (
        <div className="empty">
          <GitCompareArrows size={28} />
          <h3>{report.truncated ? 'No reviewable changes in the scanned files' : 'No reviewable changes'}</h3>
          <p>
            {report.truncated
              ? 'Some files were left unchecked. Try a smaller folder or revision range.'
              : 'scope' in report
                ? report.scope === 'staged'
                  ? 'Stage your changes in Git and choose Reload changes.'
                  : 'Save a file or try a different folder. Only readable indexed files and tracked deletions are eligible.'
                : 'Compare a feature branch against its base using locally available Git history. Uncommitted edits are excluded.'}
          </p>
        </div>
      ) : (
        <div className="pr-body" data-patch={!!file}>
          <section className="pr-list">
            <div className="pr-list-head">
              <h3>
                Changed files <span>{number(files.length)}</span>
              </h3>
              <span className="muted">{number(seen.size)} reviewed</span>
            </div>
            <div className="pr-filters">
              <input
                aria-label="Filter changed files"
                type="search"
                placeholder="Filter paths"
                value={filter}
                onChange={(e) => {
                  show(75);
                  search(e.target.value);
                }}
              />
              <select
                aria-label="Change type"
                value={kind}
                onChange={(e) => {
                  show(75);
                  change(e.target.value);
                }}
              >
                <option value="all">All files</option>
                <option value="pending">Unreviewed</option>
                {Object.entries(labels).map(([value, name]) => (
                  <option key={value} value={value}>
                    {name}
                  </option>
                ))}
                {'scope' in report && report.scope === 'unstaged' && (
                  <option value="untracked">Untracked</option>
                )}
                <option value="tests">Likely tests</option>
              </select>
            </div>
            {scope && (
              <button className="pr-scope" onClick={() => narrow('')} title="Remove folder filter">
                <Folder size={13} />
                <span className="clip">{scope}</span>
                <X size={13} />
              </button>
            )}
            <div className="scroll pr-paths">
              {!matches.length && (
                <div className="empty">
                  No matching changes.
                  <button className="small" onClick={() => focus('')}>
                    Clear filters
                  </button>
                </div>
              )}
              {matches.slice(0, limit).map((item) => (
                <button
                  key={item.path}
                  className="pr-item"
                  aria-pressed={selected === item.path}
                  onClick={() => select(item.path)}
                  title={description(item) + ' · ' + (item.oldPath ? item.oldPath + ' → ' : '') + item.path}
                >
                  <span className={'pr-indicator pr-' + item.status} aria-label={description(item)}>
                    {item.status}
                  </span>
                  <span className="pr-title">
                    <span className="clip">{item.path.split('/').pop()}</span>
                    <small className="clip">{folder(item.path) === '.' ? 'Root' : folder(item.path)}</small>
                  </span>
                  {seen.has(item.path) ? <Check size={16} aria-label="Reviewed" /> : <Counts file={item} />}
                </button>
              ))}
              {matches.length > limit && (
                <button className="small more" onClick={() => show(limit + 75)}>
                  Show more
                </button>
              )}
            </div>
          </section>
          {!file ? (
            <Overview files={files} focus={focus} select={select}>
              {workspace.id !== 'demo' && (
                <Affected
                  key={key}
                  base={committed ? committed.mergeBase : 'HEAD'}
                  head={committed?.head}
                  go={go}
                />
              )}
              {committed && (
                <>
                  <ArchitectureDiff report={committed} select={select} />
                  <ReviewCoverage report={committed} select={select} coverage={pinned} load={load} />
                </>
              )}
            </Overview>
          ) : (
            <section className="pr-detail">
              <div className="pr-controls">
                <button onClick={() => select(undefined)}>
                  <ArrowLeft size={14} />
                  Overview
                </button>
                <button
                  className="small"
                  aria-pressed={seen.has(file.path)}
                  onClick={() => toggle(file.path)}
                >
                  <Check size={15} />
                  {seen.has(file.path) ? 'Reviewed' : 'Mark reviewed'}
                </button>
                <button
                  disabled={!matches.some((item) => item.path !== file.path && !seen.has(item.path))}
                  onClick={() => {
                    const pos = matches.indexOf(file);
                    const ordered = [...matches.slice(pos + 1), ...matches.slice(0, pos)];
                    select(ordered.find((item) => !seen.has(item.path))?.path);
                  }}
                >
                  Next unreviewed
                  <ArrowRight size={14} />
                </button>
              </div>
              <div className="scroll pr-diff" key={file.path}>
                <div className="pr-filename">
                  <span className="wrap">
                    {description(file)} · {file.oldPath && file.oldPath + ' → '}
                    {file.path}
                    {file.modeChanged ? ' · permissions changed' : ''}
                  </span>
                  <Counts file={file} />
                </div>
                {file.binary ? (
                  <p className="pr-note">Binary change. No inline patch.</p>
                ) : (
                  <Patch
                    coverage={pinned}
                    updateReport={updateReport}
                    onInspect={onInspect}
                    report={report}
                    file={file}
                    go={go}
                    onAnalyze={onAnalyze}
                  />
                )}
              </div>
            </section>
          )}
        </div>
      )}
    </>
  );
}

function Counts({ file }: { file: Pick<ReviewFile, 'additions' | 'deletions' | 'binary' | 'countPending'> }) {
  if (file.binary) return <small className="muted">Binary</small>;
  if (file.countPending) return <small className="muted">On open</small>;
  return (
    <span className="pr-counts">
      <span className="positive">+{number(file.additions)}</span>{' '}
      <span className="negative">−{number(file.deletions)}</span>
    </span>
  );
}

function Overview({
  children,
  files,
  focus,
  select,
}: {
  children: React.ReactNode;
  files: ReviewFile[];
  select: (path: string) => void;
  focus: (dir: string, group?: string) => void;
}) {
  const [limit, more] = useState(15);
  const summary = useMemo(() => {
    type Group = { name: string; additions: number; deletions: number; count: number };
    const groups = new Map<string, Group>();
    let additions = 0,
      deletions = 0,
      tests = 0,
      binary = 0;
    for (const file of files) {
      const name = folder(file.path);
      const group = groups.get(name) ?? { name, additions: 0, deletions: 0, count: 0 };
      group.additions += file.additions;
      group.deletions += file.deletions;
      group.count++;
      additions += file.additions;
      deletions += file.deletions;
      tests += Number(looksLikeTest(file.path));
      binary += Number(file.binary);
      groups.set(name, group);
    }
    const rows = [...groups.values()].sort(
      (a, b) =>
        b.additions + b.deletions - (a.additions + a.deletions) ||
        b.count - a.count ||
        a.name.localeCompare(b.name),
    );
    return {
      rows,
      additions,
      deletions,
      tests,
      binary,
      max: Math.max(1, rows[0].additions + rows[0].deletions),
    };
  }, [files]);
  return (
    <section className="scroll pr-overview">
      <h2>Change overview</h2>
      <div className="pr-totals">
        <span>
          <b>{number(summary.rows.length)}</b>Folders
        </span>
        <span>
          <b className="positive">+{number(summary.additions)}</b>Added lines
        </span>
        <span>
          <b className="negative">−{number(summary.deletions)}</b>Removed lines
        </span>
        <button disabled={!summary.tests} title="Show likely tests" onClick={() => focus('', 'tests')}>
          <b>{number(summary.tests)}</b>Likely tests
        </button>
      </div>
      {files.some((file) => !file.binary && file.countPending) && (
        <p className="warning">
          Partial line totals. Open files marked “On open” to request individual patches.
        </p>
      )}
      {children}
      <ReviewFirst files={files} select={select} />
      <h3>Changed lines by folder</h3>
      <p className="muted">
        Select a folder to filter the file list. Counts include files directly inside each folder.
      </p>
      <div className="pr-chart">
        {summary.rows.slice(0, limit).map((row) => (
          <button
            key={row.name}
            title={row.name + ' · ' + row.count + ' files'}
            onClick={() => focus(row.name)}
          >
            <span className="clip">{row.name === '.' ? 'Root files' : row.name}</span>
            <span className="pr-volume" aria-hidden="true">
              <i style={{ width: (100 * row.additions) / summary.max + '%' }} />
              <i style={{ width: (100 * row.deletions) / summary.max + '%' }} />
            </span>
            <Counts file={{ ...row, binary: false }} />
          </button>
        ))}
      </div>
      {summary.rows.length > limit && (
        <button className="small" onClick={() => more(limit + 30)}>
          More folders
        </button>
      )}
      <p className="muted">
        Line counts exclude binary content
        {summary.binary > 0 ? ' (' + summary.binary + ' binary files)' : ''}. Test names suggest what to
        inspect. No tests ran.
      </p>
    </section>
  );
}

function Patch({
  coverage,
  updateReport,
  report,
  file,
  go,
  onAnalyze,
  onInspect,
}: {
  coverage?: PinnedCoverage;
  updateReport: (report: WorkingResult) => void;
  report: ReportData;
  file: ReviewFile;
  go: Go;
} & Analyze) {
  const patchRef = useRef<HTMLDivElement>(null);
  const { data, error } = useQuery(
    'scope' in report
      ? { type: 'working', scope: report.scope, dir: report.dir, snapshot: report.snapshot, path: file.path }
      : { type: 'review', base: report.base, head: report.head, path: file.path },
  );
  const patch = data?.patch;
  useEffect(() => {
    if (
      data &&
      'snapshot' in data &&
      !patch &&
      data.files.some((item) => item.path === file.path && item.binary)
    )
      updateReport(data);
  }, [data, patch, file.path, updateReport]);
  if (!patch) return <Pending error={error} />;
  const lines = coverage && file.status !== 'D' ? lineCoverage(patch, coverage) : undefined;
  function focus(line: number) {
    const target = patchRef.current?.querySelector<HTMLElement>('[data-gap="' + line + '"]');
    target?.focus({ preventScroll: true });
    target?.scrollIntoView?.({ block: 'center' });
  }
  return (
    <>
      {file.countPending && (
        <p className="pr-note">
          <Counts
            file={{ ...file, additions: patch.additions, deletions: patch.deletions, countPending: false }}
          />
        </p>
      )}
      {file.indexed && (
        <div className="pr-local">
          <button className="small" onClick={() => go(file.path, 'Impact')}>
            Workspace impact
          </button>
          <span>
            {number(patch.dependents)}
            {patch.dependentsTruncated ? '+' : ''} direct {patch.dependents === 1 ? 'importer' : 'importers'}{' '}
            in the current index
          </span>
          {patch.matchesWorkspace && (
            <button className="small" onClick={() => go(file.path, 'Source')}>
              Open source
            </button>
          )}
          {patch.matchesWorkspace && 'scope' in report && onInspect && (
            <button
              className="small"
              onClick={() => onInspect(file.path, patch.rows.find((r) => r.type === 'add')?.after ?? 1)}
              title="Open the current source in Auri"
            >
              Ask Auri
            </button>
          )}
          {patch.matchesWorkspace && 'base' in report && onAnalyze && (
            <button className="small" onClick={() => onAnalyze(file.path, report.base, report.head)}>
              Ask Auri
            </button>
          )}
        </div>
      )}
      {lines && coverage && (
        <CoverageGaps data={lines} coverage={coverage} truncated={patch.truncated} focus={focus} />
      )}
      <Contracts patch={patch} go={go} />
      {!!patch.tests.length && (
        <details className="pr-evidence">
          <summary>Likely tests in the workspace · {patch.tests.length} shown</summary>
          {patch.tests.map((path) => (
            <button key={path} className="file-link" onClick={() => go(path, 'Source')}>
              <span className="clip">{path}</span>
            </button>
          ))}
        </details>
      )}
      {patch.evidenceUnavailable ? (
        <p className="warning pr-note">Could not analyze one or both snapshots.</p>
      ) : (
        !!patch.evidence.length && (
          <details className="pr-evidence">
            <summary>
              Definition and import changes · {patch.evidence.length}
              {patch.evidenceTruncated ? '+' : ''}
            </summary>
            {patch.evidence.map((row, i) => (
              <button
                className="file-link"
                key={i}
                disabled={!patch.matchesWorkspace || row.change === 'removed'}
                onClick={() => go(file.path, 'Source', row.line)}
              >
                <b className={row.change === 'added' ? 'positive' : 'negative'}>
                  {row.change === 'added' ? '+' : '−'}
                </b>
                <span className="clip" title={row.name}>
                  {row.kind === 'import' ? 'import ' : ''}
                  {row.name}
                </span>
                <small>L{row.line}</small>
              </button>
            ))}
          </details>
        )
      )}
      {!!patch.rows.length && (
        <p className="pr-note">
          {patch.matchesWorkspace
            ? 'Select a line in the new revision to open its workspace source.'
            : 'Snapshot only. The indexed workspace has no matching copy of this revision.'}
        </p>
      )}
      {patch.truncated && (
        <p className="pr-note warning">Patch clipped to 1,500 rows and 4,096 characters per line.</p>
      )}
      {!patch.rows.length ? (
        <p className="pr-note">No inline text differences.</p>
      ) : (
        <div className="patch scroll" ref={patchRef}>
          <div>
            {patch.rows.map((row, i) => {
              const gap = row.after && lines?.gaps.has(row.after) ? row.after : undefined;
              const content = (
                <>
                  <span>{row.before}</span>
                  <span>
                    {row.after}
                    {gap && <em className="pr-gap-text">Missed line</em>}
                  </span>
                  <code>
                    {row.type === 'add' ? '+' : row.type === 'remove' ? '−' : ' '} {row.text}
                  </code>
                </>
              );
              return patch.matchesWorkspace && row.after ? (
                <button
                  key={i}
                  className={row.type}
                  data-gap={gap}
                  onClick={() => go(file.path, 'Source', row.after)}
                  title={'Go to line ' + row.after}
                >
                  {content}
                </button>
              ) : (
                <div key={i} className={row.type} data-gap={gap} tabIndex={gap ? -1 : undefined}>
                  {content}
                </div>
              );
            })}
          </div>
        </div>
      )}
    </>
  );
}
