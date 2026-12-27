import { ArrowRight } from 'lucide-react';
import { looksLikeTest } from '../../shared/reports';
import type { ReviewFile, ReviewResult } from '../../shared/review';
import { number, type Go } from '../ui';

import { reviewReasons } from '../../shared/reviewSignals';

export function ReviewFirst({ files, select }: { files: ReviewFile[]; select: (path: string) => void }) {
  const priority = files
    .map((file) => ({ file, reasons: reviewReasons(file) }))
    .filter((entry) => entry.reasons.length)
    .sort(
      (a, b) =>
        b.reasons.length - a.reasons.length ||
        (b.file.directImporters ?? 0) - (a.file.directImporters ?? 0) ||
        a.file.path.localeCompare(b.file.path),
    );
  const testGap =
    files.some((file) => !looksLikeTest(file.path)) &&
    !files.some((file) => file.status !== 'D' && looksLikeTest(file.path));
  if (!priority.length && !testGap) return null;
  return (
    <section className="pr-priority" aria-label="Review priorities">
      {priority.length > 0 && (
        <>
          <h3>Review first</h3>
          <p className="muted">
            {priority.length > 5 ? 'Five of ' + number(priority.length) + ' files shown. ' : ''}Ordered by
            signals found, then by direct importers in this checkout.
          </p>
          {priority.slice(0, 5).map(({ file, reasons }) => (
            <button key={file.path} title={file.path} onClick={() => select(file.path)}>
              <span className="clip">{file.path}</span>
              <span>{reasons.join(' · ')}</span>
              <ArrowRight size={14} />
            </button>
          ))}
        </>
      )}
      {testGap && (
        <p className="warning">
          No added or updated test files identified in this list. Check affected behavior before merging.
        </p>
      )}
    </section>
  );
}

export function Contracts({ patch, go }: { patch: NonNullable<ReviewResult['patch']>; go: Go }) {
  const changes = patch.contracts ?? [];
  if (!changes.length && !patch.contractsLimited) return null;
  const atRisk = changes.some((change) => change.change !== 'added');
  return (
    <section className="pr-contracts" aria-label="Contract changes">
      <h3>Contract changes</h3>
      {changes.length > 0 && (
        <p>
          {atRisk ? 'Check compatibility with existing consumers. ' : ''}Static hints for this file only.
          Confirm moves and renames in the other patches.
        </p>
      )}
      {patch.contractsLimited && (
        <p className="warning">Incomplete contract analysis. Check the patch directly.</p>
      )}
      {changes.map((item, i) => {
        const before = item.change === 'removed';
        const row = (
          <>
            <b className={before ? 'negative' : item.change === 'changed' ? 'warning' : 'positive'}>
              {item.change}
            </b>
            <span className="wrap">
              {item.kind} · {item.name}
              {item.detail && <small>{item.detail}</small>}
            </span>
            <code>
              {before ? 'Old' : 'New'} L{item.line}
            </code>
          </>
        );
        return before || !patch.matchesWorkspace ? (
          <div className="pr-fact" key={i}>
            {row}
          </div>
        ) : (
          <button key={i} className="pr-fact" onClick={() => go(patch.path, 'Source', item.line)}>
            {row}
          </button>
        );
      })}
    </section>
  );
}
