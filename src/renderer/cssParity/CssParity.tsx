import {
  memo,
  useCallback,
  useDeferredValue,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  AudioLines,
  ChevronLeft,
  ChevronRight,
  Download,
  FileCode2,
  FolderOpen,
  Palette,
  RefreshCw,
  Search,
  X,
} from 'lucide-react';
import { absenceRules, rules, validCssFolder } from '../../shared/cssParity/rules';
import type { CssFinding, CssParityQuery, CssParityReport } from '../../shared/cssParity/types';
import type { ParityFilters } from '../navigation';
import { api, download, number, useIndexRead, type Go } from '../ui';
import './cssParity.css';

const severities = ['error', 'warning', 'info'] as const;
const defaults: ParityFilters = { dir: '', rule: '', severity: '', search: '', page: 0 };
const pageSize = 25;
const ruleIds = Object.keys(rules);

type Props = {
  go: Go;
  filters?: ParityFilters;
  change: (filters: ParityFilters) => void;
};

// A submission has its own identity even when a user returns to a folder
// before the previous request completes. Index revisions also invalidate it.
function useScan(query: CssParityQuery | null, attempt: number, delay = 0) {
  return useIndexRead(query && { query, attempt }, ({ query }) => api().query(query), delay);
}

function needsSelection(
  report: CssParityReport | undefined,
  { rule, severity }: Pick<ParityFilters, 'rule' | 'severity'>,
) {
  if (!report?.summary.truncated || (!severity && !rule)) return false;
  // Either complete set is sufficient to filter the intersection locally.
  if (severity && report.findings.filter((f) => f.severity === severity).length === report.summary[severity])
    return false;
  if (rule && report.findings.filter((f) => f.ruleId === rule).length === (report.summary.byRule[rule] ?? 0))
    return false;
  return true;
}

function searchable(item: CssFinding) {
  return [
    item.file + ':' + item.line + ':' + item.column,
    item.message,
    item.ruleId,
    item.category,
    item.selector,
    item.property,
    item.actual,
    item.expected,
    item.agentGuidance,
  ]
    .join('\n')
    .toLowerCase();
}

export default function CssParity({ filters = defaults, change, go }: Props) {
  const { dir, search, rule, severity } = filters;
  const [attempt, retry] = useState(0);
  const scan = useScan({ type: 'cssParity', dir }, attempt);
  const report = scan.data;
  const summary = report?.summary;
  const withheld = (id: string) => report?.partial && absenceRules.includes(id);
  const select = useMemo(() => needsSelection(report, { rule, severity }), [report, rule, severity]);
  const selection = useScan(
    select
      ? {
          type: 'cssParity',
          dir,
          ...(rule && { ruleId: rule }),
          ...(severity && { severity }),
        }
      : null,
    attempt,
    140,
  );
  const { data, error } = select ? selection : scan;
  const busy = !data && !error;
  const panel = useRef<HTMLElement>(null);
  const tools = useRef<HTMLDivElement>(null);
  const range = useRef<HTMLSpanElement>(null);
  const index = useMemo(() => data?.findings.map((item) => ({ item, text: searchable(item) })) ?? [], [data]);
  const query = useDeferredValue(search.trim().toLowerCase());
  const filtered = useMemo(() => {
    return index.filter(
      ({ item, text }) =>
        (!severity || item.severity === severity) && (!rule || item.ruleId === rule) && text.includes(query),
    );
  }, [index, query, rule, severity]);
  const pages = Math.ceil(filtered.length / pageSize);
  const page = Math.min(filters.page, Math.max(0, pages - 1));
  const start = page * pageSize;
  const end = Math.min(start + pageSize, filtered.length);
  const narrowed = !!(search || severity || rule);

  // Keep row actions stable while typing. Navigation must still remember
  // the filters from the latest committed render when a row is opened.
  const navigation = useRef({ filters, page, go, change });
  useLayoutEffect(() => {
    navigation.current = { filters, page, go, change };
  });
  const open = useCallback<OpenFinding>((item, view, preview = false) => {
    const { filters, page, go, change } = navigation.current;
    if (view === 'Source') change({ ...filters, page, anchor: { fingerprint: item.fingerprint, preview } });
    go(item.file, view, item.line);
  }, []);

  function filter(update: Partial<ParityFilters>) {
    change({ ...filters, anchor: undefined, page: 0, ...update });
    if (panel.current && tools.current) {
      panel.current.scrollTop = Math.min(panel.current.scrollTop, tools.current.offsetTop);
    }
    if (update.page !== undefined) range.current?.focus({ preventScroll: true });
  }

  function submit(next: string) {
    if (next === dir && busy) return;
    if (next !== dir) change({ ...defaults, dir: next });
    retry((n) => n + 1);
    if (panel.current) panel.current.scrollTop = 0;
  }

  return (
    <section ref={panel} className="css-parity scroll" aria-label="CSS parity">
      <ScanForm key={dir} dir={dir} busy={busy} submit={submit} />
      {dir && (
        <p className="cp-note">
          Scope · <b>{dir}</b>. Definitions and uses outside this folder are excluded.
        </p>
      )}
      {report && <Summary report={report} dir={dir} />}
      <div ref={tools} className="cp-anchor" />
      <div className="cp-tools">
        <div className="cp-bar cp-filter" role="group" aria-label="Filter findings">
          <div className="cp-levels">
            <button aria-pressed={!severity} onClick={() => filter({ severity: '' })}>
              All severities
            </button>
            {severities.map((level) => (
              <button
                key={level}
                aria-pressed={severity === level}
                onClick={() => filter({ severity: level })}
              >
                <span className={'cp-' + level}>{level}</span> {summary && number(summary[level])}
              </button>
            ))}
          </div>
          <select aria-label="Rule" value={rule} onChange={(e) => filter({ rule: e.target.value })}>
            <option value="">All {ruleIds.length} rules</option>
            {ruleIds.map((id) => (
              <option key={id} value={id}>
                {id}
                {withheld(id) ? ' (not checked)' : summary && ' (' + number(summary.byRule[id] ?? 0) + ')'}
              </option>
            ))}
          </select>
          <div className="cp-search">
            <Search size={15} aria-hidden="true" />
            <input
              type="search"
              aria-label="Filter by file or text"
              placeholder="File, selector or text"
              value={search}
              onChange={(event) => filter({ search: event.target.value })}
            />
          </div>
        </div>
        {rule && <p className="cp-note">{rules[rule]}</p>}
        <div className="cp-bar cp-count">
          <span ref={range} tabIndex={-1} role="status" aria-atomic="true">
            {busy
              ? select
                ? 'Finding matches…'
                : 'Checking CSS parity…'
              : withheld(rule)
                ? 'This rule requires a complete scan.'
                : data && resultCount(data, filtered.length, start, end)}
          </span>
          {narrowed && (
            <button onClick={() => filter({ search: '', rule: '', severity: '' })}>
              <X size={14} />
              Clear filters
            </button>
          )}
          {pages > 1 && (
            <div className="cp-pager">
              <button
                className="icon"
                title="Previous page"
                aria-label="Previous page"
                disabled={!page}
                onClick={() => filter({ page: page - 1 })}
              >
                <ChevronLeft size={16} />
              </button>
              Page {page + 1} of {pages}
              <button
                className="icon"
                title="Next page"
                aria-label="Next page"
                disabled={page + 1 >= pages}
                onClick={() => filter({ page: page + 1 })}
              >
                <ChevronRight size={16} />
              </button>
            </div>
          )}
        </div>
      </div>
      {error && (
        <p className="warning" role="alert">
          CSS parity scan failed. {error}
        </p>
      )}
      <div aria-busy={busy}>
        {filtered.slice(start, end).map(({ item }) => (
          <Finding
            key={item.fingerprint}
            item={item}
            open={open}
            restore={filters.anchor?.fingerprint === item.fingerprint ? filters.anchor : undefined}
          />
        ))}
      </div>
    </section>
  );
}

function resultCount(data: CssParityReport, count: number, start: number, end: number) {
  const { findings, partial, summary } = data;
  if (!findings.length) {
    if (summary.matchedFindings !== undefined) return 'No findings match these filters.';
    if (partial || summary.truncated) return 'No findings in the available results.';
    if (!summary.filesScanned) return 'No indexed stylesheets or markup files in this scope.';
    return 'No CSS parity issues found.';
  }
  if (!count)
    return summary.truncated ? 'No matches in the loaded findings.' : 'No findings match these filters.';
  const label = number(count) + (count === 1 ? ' finding' : ' findings');
  const range = count > pageSize ? number(start + 1) + '–' + number(end) + ' of ' : '';
  const limit = summary.truncated
    ? ' · ' +
      number(findings.length) +
      ' of ' +
      number(summary.matchedFindings ?? summary.totalFindings) +
      ' loaded'
    : '';
  return range + label + limit;
}

function ScanForm({ dir, busy, submit }: { dir: string; busy: boolean; submit: (dir: string) => void }) {
  const [folder, edit] = useState(dir);
  const next = folder.trim().replace(/\/+$/, '');
  const valid = !folder.trim() || (!!next && validCssFolder(next));
  const same = next === dir;
  const invalid = useId();
  return (
    <>
      <form
        className="cp-bar cp-form"
        onSubmit={(event) => {
          event.preventDefault();
          if (!valid || (busy && same)) return;
          edit(next);
          submit(next);
        }}
      >
        <h2>
          <Palette size={19} /> CSS parity
        </h2>
        <label>
          <FolderOpen size={15} aria-hidden="true" />
          Folder
          <input
            placeholder="Entire workspace"
            value={folder}
            maxLength={4096}
            aria-invalid={!valid}
            aria-describedby={!valid ? invalid : undefined}
            onChange={(event) => edit(event.target.value)}
          />
        </label>
        <button type="submit" className="small" disabled={!valid || (busy && same)}>
          {same && valid && <RefreshCw size={14} className={busy ? 'spin' : ''} />}
          {valid && same ? 'Rescan' : next || !valid ? 'Scan folder' : 'Scan workspace'}
        </button>
        {dir && (
          <button type="button" className="small" onClick={() => submit('')}>
            All folders
          </button>
        )}
      </form>
      {!valid && (
        <p id={invalid} role="alert" className="warning">
          Use an indexed relative folder such as src/ui. Excluded folders cannot be scanned.
        </p>
      )}
    </>
  );
}

function Summary({ report, dir }: { report: CssParityReport; dir: string }) {
  const { summary, partial, warnings, findings } = report;
  const themes = summary.themesDetected;
  const filename = dir
    ? 'css-parity-' + dir.replace(/[^a-zA-Z0-9._-]/g, '-').slice(-80) + '.json'
    : 'css-parity.json';
  return (
    <div className="cp-summary">
      <div className="cp-bar">
        {!partial && !summary.truncated && summary.filesScanned > 0 && (
          <strong className="cp-score">Parity score {summary.parityScore}/100</strong>
        )}
        <b>{number(summary.totalFindings)} findings</b>
        <span>{number(summary.filesScanned)} files scanned</span>
        <span>{number(summary.tokensDefined)} tokens</span>
        <span title={themes.join(', ')}>{number(themes.length)} themes</span>
        <button
          className="small"
          title="Export the unfiltered report with all loaded locations"
          onClick={() => download(filename, JSON.stringify(report, null, 2))}
        >
          <Download size={14} /> Export JSON
        </button>
      </div>
      <p className="cp-note">
        {number(summary.stylesheetsScanned)} stylesheets · {number(summary.markupFilesScanned)} markup and
        script files · {number(summary.autoFixable)} proposed fixes
      </p>
      {(partial || summary.truncated || warnings.length > 0) && (
        <div className="warning" role="status">
          {partial && (
            <p>
              Partial scan. Replacement previews and checks for undefined variables, unused tokens and missing
              theme values require complete inputs.
            </p>
          )}
          {summary.truncated && (
            <p>
              Results truncated. {number(findings.length)} of {number(summary.totalFindings)} locations
              loaded. Choose a rule or severity to find more. Text search covers loaded results.
            </p>
          )}
          {warnings.length > 1 ? (
            <details>
              <summary>{warnings.length} scan warnings</summary>
              {warnings.map((warning, i) => (
                <p key={i}>{warning}</p>
              ))}
            </details>
          ) : (
            warnings.map((warning) => <p key={warning}>{warning}</p>)
          )}
        </div>
      )}
    </div>
  );
}

type Anchor = NonNullable<ParityFilters['anchor']>;

type OpenFinding = (item: CssFinding, view: 'Source' | 'Assist', preview?: boolean) => void;

const Finding = memo(function Finding({
  item,
  open,
  restore,
}: {
  item: CssFinding;
  open: OpenFinding;
  restore?: Anchor;
}) {
  const { file, line, column, patch } = item;
  const heading = useId();
  const source = useRef<HTMLButtonElement>(null);
  const details = useRef<HTMLDetailsElement>(null);
  const location = file + ':' + line + ':' + column;
  useLayoutEffect(() => {
    if (!restore) return;
    if (details.current) details.current.open = restore.preview;
    source.current?.focus({ preventScroll: true });
    source.current?.scrollIntoView({ block: 'center', inline: 'nearest' });
  }, [restore]);
  return (
    <article aria-labelledby={heading}>
      <div className="cp-bar cp-meta">
        <strong className={'cp-' + item.severity}>{item.severity}</strong>
        <code>{item.ruleId}</code>
        <span>{item.confidence} confidence</span>
        <button
          ref={source}
          className="cp-file"
          title="Open in Source"
          onClick={() => open(item, 'Source', !!details.current?.open)}
        >
          <FileCode2 size={14} />
          {location}
        </button>
        <button
          className="small"
          aria-label={'Ask Auri about ' + item.ruleId + ' at ' + location}
          onClick={() => open(item, 'Assist')}
        >
          <AudioLines size={14} /> Ask Auri
        </button>
      </div>
      <h3 id={heading}>{item.message}</h3>
      <div className="cp-bar cp-values">
        {item.selector && <code>{item.selector}</code>}
        {item.property && <code>{item.property}</code>}
        {item.actual && (
          <span>
            Found <code>{item.actual}</code>
          </span>
        )}
        {item.expected && (
          <span>
            Expected <code>{item.expected}</code>
          </span>
        )}
      </div>
      <p>{item.agentGuidance}</p>
      {patch && (
        <details ref={details}>
          <summary aria-label={'Preview replacement at ' + location}>Preview replacement</summary>
          <p className="cp-note">Read only · {patch.file}</p>
          <pre aria-label="Original">
            <span aria-hidden="true">− </span>
            <code>{patch.oldText}</code>
          </pre>
          <pre aria-label="Proposed">
            <span aria-hidden="true">+ </span>
            <code>{patch.newText}</code>
          </pre>
        </details>
      )}
    </article>
  );
});
