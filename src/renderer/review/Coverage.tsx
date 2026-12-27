import { useEffect, useRef, useState } from 'react';
import { FileUp, X } from 'lucide-react';
import type { ReviewResult } from '../../shared/review';
import { fullRevision } from '../../shared/reviewProof';
import { coverageLimit, parseCoverage, type Coverage } from '../evolution/coverage';
import { message, number } from '../ui';

export type PinnedCoverage = Coverage & { commit: string; origin: 'report' | 'manual' };
export function pinCoverage(report: ReviewResult, text: string, revision: string): PinnedCoverage {
  const files = report.files.filter((file) => file.status !== 'D' && !file.binary);
  const parsed = parseCoverage(
    text,
    files.map((file) => file.path),
  );
  const typed = revision.trim().toLowerCase();
  if (parsed.commit === undefined && !typed)
    throw new Error(
      'This report has no commit. Enter the full revision from the coverage job before importing.',
    );
  if (
    !fullRevision(report.head) ||
    (parsed.commit !== undefined && parsed.commit !== report.head) ||
    (typed && typed !== report.head)
  )
    throw new Error(
      'The coverage revision does not match the full head commit. Check the report and selected comparison.',
    );
  return { ...parsed, commit: report.head, origin: parsed.commit === undefined ? 'manual' : 'report' };
}

export function ReviewCoverage({
  report,
  coverage,
  load,
  select,
}: {
  report: ReviewResult;
  coverage?: PinnedCoverage;
  load: (data?: PinnedCoverage) => void;
  select: (path: string) => void;
}) {
  const [revision, edit] = useState('');
  const [error, fail] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const serial = useRef(0);
  useEffect(
    () => () => {
      serial.current++;
    },
    [],
  );
  async function read(file: File) {
    const n = ++serial.current;
    fail('');
    load(undefined);
    try {
      if (file.size > coverageLimit) throw new Error('Choose a coverage report up to 2 MiB.');
      const text = await file.text();
      if (n === serial.current) load(pinCoverage(report, text, revision));
    } catch (e) {
      if (n === serial.current) fail(message(e));
    }
  }
  const eligible = report.files.filter((file) => file.status !== 'D' && !file.binary);
  const rows = coverage
    ? eligible
        .map(({ path }) => {
          const entry = coverage.files.get(path);
          return { path, missed: entry ? [...entry.lines.values()].filter((hit) => !hit).length : undefined };
        })
        .sort((a, b) => (b.missed ?? -1) - (a.missed ?? -1))
    : [];
  return (
    <details className="pr-proof">
      <summary>
        {coverage
          ? 'Coverage gaps · ' + number(coverage.files.size) + ' matched files'
          : 'Check test coverage'}
      </summary>
      <p className="muted">
        Use a Cobertura XML report for exactly this head. Enter the full commit from CI if the document has no
        commit attribute. Only relative filenames are matched.
      </p>
      <div className="pr-proof-controls">
        <label>
          CI commit
          <input
            placeholder="Full SHA if missing in XML"
            value={revision}
            maxLength={64}
            spellCheck={false}
            onChange={(e) => {
              serial.current++;
              edit(e.target.value);
              fail('');
              load(undefined);
            }}
          />
        </label>
        <input
          hidden
          type="file"
          ref={input}
          aria-label="Review coverage XML"
          accept=".xml,application/xml,text/xml"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = '';
            if (file) void read(file);
          }}
        />
        <button className="small" onClick={() => input.current?.click()}>
          <FileUp size={14} /> {coverage ? 'Replace report' : 'Import report'}
        </button>
        {coverage && (
          <button
            className="icon"
            aria-label="Clear review coverage"
            onClick={() => {
              serial.current++;
              load(undefined);
              edit('');
              fail('');
            }}
          >
            <X size={14} />
          </button>
        )}
      </div>
      {error && (
        <p role="alert" className="warning">
          {error}
        </p>
      )}
      {coverage && (
        <>
          <p role="status">
            {coverage.origin === 'report' ? 'Report commit' : 'Manually supplied commit'} matches{' '}
            <code title={report.head}>{report.head.slice(0, 10)}</code>.{' '}
            {number(rows.length - coverage.files.size)} changed text files missing. {number(coverage.skipped)}{' '}
            classes skipped.
          </p>
          <p className="muted">
            Counts include all reported lines in each changed file. Open a patch for added-line coverage.
            Confirm the report came from a trusted run.
          </p>
          <div className="scroll pr-proof-list pr-proof-files">
            {rows.map(({ missed, path }) => (
              <button key={path} onClick={() => select(path)}>
                <span className="wrap">{path}</span>
                <span className={missed ? 'warning' : 'muted'}>
                  {missed === undefined ? 'No report' : number(missed) + ' missed'}
                </span>
              </button>
            ))}
          </div>
        </>
      )}
    </details>
  );
}

export function lineCoverage(patch: NonNullable<ReviewResult['patch']>, coverage: PinnedCoverage) {
  const record = coverage.files.get(patch.path);
  const gaps = new Set<number>();
  let unknown = 0,
    hits = 0;
  for (const row of patch.rows) {
    if (row.type !== 'add' || !row.after) continue;
    const status = record?.lines.get(row.after);
    if (status === undefined) unknown++;
    else if (status) hits++;
    else gaps.add(row.after);
  }
  return { gaps, hits, unknown };
}

export function CoverageGaps({
  data,
  coverage,
  truncated,
  focus,
}: {
  data: ReturnType<typeof lineCoverage>;
  coverage: PinnedCoverage;
  truncated: boolean;
  focus: (line: number) => void;
}) {
  const { gaps, hits, unknown } = data;
  return (
    <section className="pr-uncovered" aria-label="Added line coverage">
      <h3>Added line coverage{truncated ? ' · displayed lines only' : ''}</h3>
      <p>
        {number(hits)} hit · {number(gaps.size)} missed · {number(unknown)} unreported
      </p>
      <p className="muted">
        {coverage.origin === 'report' ? 'Report' : 'Manual'} commit{' '}
        <code>{coverage.commit.slice(0, 10)}</code>. Unreported lines can include non-executable code.
      </p>
      {[...gaps].slice(0, 30).map((line) => (
        <button
          className="small"
          key={line}
          onClick={() => focus(line)}
          aria-label={'Jump to missed line ' + line}
        >
          L{line}
        </button>
      ))}
      {gaps.size > 30 && <small>First 30 missed lines shown.</small>}
    </section>
  );
}
