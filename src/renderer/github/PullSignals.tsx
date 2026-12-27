import { useMemo, useRef } from 'react';
import { ArrowRight } from 'lucide-react';
import type { GitHubAnnotation, GitHubReviewData } from '../../shared/github';
import { reviewReasons } from '../../shared/reviewSignals';
import { looksLikeTest } from '../../shared/reports';
import { number } from '../ui';
import './pull-signals.css';

type Props = {
  data: GitHubReviewData;
  annotations?: GitHubAnnotation[];
  displayPath: (path: string) => string;
  inspect: (index: number) => void;
  showChecks: () => void;
};

// The remote repository may be unrelated to the local workspace. Only
// inspect the pages already in memory and never transfer local evidence.
export function pullSignals(
  { pull, files, ci, fileWarning }: GitHubReviewData,
  annotations: GitHubAnnotation[] = [],
) {
  const partial =
    !!fileWarning || files.page > 1 || files.next || files.limited || files.items.length !== pull.files;
  const testGap =
    !partial &&
    files.items.some((f) => !looksLikeTest(f.path)) &&
    !files.items.some((f) => f.status !== 'removed' && looksLikeTest(f.path));
  const annotated = new Set(annotations.filter((note) => note.level === 'failure').map((note) => note.path));
  const priority = files.items
    .map((file, index) => {
      const reasons = reviewReasons(file);
      if (annotated.has(file.path)) reasons.unshift('CI failure annotation');
      // Hunk fragments lack the syntax and import context of complete files.
      // Describe only removed lines, including possible rewrites or moves.
      if (file.patch && /\.[cm]?[jt]sx?$/i.test(file.path)) {
        if (/^-[ \t]*export[ \t]+/m.test(file.patch)) reasons.push('Removed export line');
        if (/^-[ \t]*(?:app|router|server|api)\.(?:get|post|delete|patch|put)[ \t]*\(/im.test(file.patch))
          reasons.push('Removed route line');
      }
      return { index, path: file.path, reasons };
    })
    .filter((item) => item.reasons.length)
    .sort((a, b) => b.reasons.length - a.reasons.length || a.index - b.index);
  const missing = files.items.filter((file) => !file.patch || file.clipped).length;
  const failures = ci.items.filter((check) => check.result === 'failed').length;
  return { partial, testGap, priority, missing, failures };
}

export function PullSignals({ data, annotations, displayPath, inspect, showChecks }: Props) {
  const details = useRef<HTMLDetailsElement>(null);
  const { partial, testGap, priority, missing, failures } = useMemo(
    () => pullSignals(data, annotations),
    [data, annotations],
  );
  if (!priority.length && !failures && !testGap && !partial && !missing) return null;
  function follow(action: () => void) {
    if (details.current) details.current.open = false;
    action();
  }
  return (
    <details ref={details} className="gh-signals">
      <summary>
        Review signals · File page {data.files.page}
        {!!priority.length &&
          ' · ' +
            number(priority.length) +
            (priority.length === 1 ? ' file to inspect' : ' files to inspect')}
        {testGap && ' · No test updates identified'}
      </summary>
      <p className="muted">
        {partial ? 'Only the loaded file page is assessed. Test changes on other pages are unknown. ' : ''}
        {missing > 0 &&
          number(missing) +
            (missing === 1 ? ' patch unavailable or clipped. ' : ' patches unavailable or clipped. ')}
        Removed lines may be rewrites or moves. Verify compatibility in the full revisions.
      </p>
      {!!failures && (
        <button className="small" onClick={() => follow(showChecks)}>
          Inspect {number(failures)} failing {failures === 1 ? 'check' : 'checks'} on CI page {data.ci.page}{' '}
          <ArrowRight size={14} />
        </button>
      )}
      {priority.map(({ index, path, reasons }) => (
        <button
          key={index}
          className="gh-signal"
          title={displayPath(path)}
          onClick={() => follow(() => inspect(index))}
        >
          <code className="clip">{displayPath(path)}</code>
          <span>{reasons.join(' · ')}</span>
          <ArrowRight size={14} />
        </button>
      ))}
    </details>
  );
}
