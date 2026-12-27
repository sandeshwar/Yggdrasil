import { useState } from 'react';
import { Network, ArrowRight } from 'lucide-react';
import type { ArchitectureProof, ImpactSite } from '../../shared/reviewProof';
import { validReviewPath, type ReviewResult } from '../../shared/review';
import { number, useQuery } from '../ui';

type Props = { report: ReviewResult; select: (path: string) => void };
export function ArchitectureDiff({ report, select }: Props) {
  const [open, show] = useState(false);
  const [folder, edit] = useState('');
  const dir = folder.trim().replace(/\/+$/, '') || undefined;
  const valid = folder.trim() === '' || validReviewPath(dir);
  const { head, mergeBase } = report;
  const { data, error } = useQuery(
    open ? { type: 'reviewProof', kind: 'architecture', head, mergeBase, dir } : null,
  );
  return (
    <section className="pr-proof" aria-label="Architecture comparison">
      <div className="pr-proof-controls">
        <button className="small" disabled={!valid} aria-expanded={open} onClick={() => show(!open)}>
          <Network size={15} />
          {open ? 'Hide architecture' : 'Compare architecture'}
        </button>
        <label>
          Scope
          <input
            aria-label="Architecture scope"
            aria-invalid={!valid}
            placeholder="Entire workspace"
            maxLength={4096}
            value={folder}
            onChange={(event) => {
              show(false);
              edit(event.target.value);
            }}
          />
        </label>
      </div>
      {!valid && <p className="warning">Use a relative folder such as packages/checkout.</p>}
      {open && dir && (
        <p className="muted wrap">
          Only files inside {dir} are included. External manifests and links are outside this scope.
        </p>
      )}
      {open &&
        (error ? (
          <p role="alert" className="warning">
            {error}
          </p>
        ) : !data ? (
          <p role="status" className="muted">
            Resolving imports in both committed trees…
          </p>
        ) : data.kind === 'architecture' &&
          data.head === head &&
          data.mergeBase === mergeBase &&
          data.dir === dir ? (
          <Comparison data={data} report={report} select={select} />
        ) : (
          <p role="alert" className="warning">
            This comparison changed. Reload the revisions.
          </p>
        ))}
    </section>
  );
}

const countLabels = [
  ['files', 'Eligible files'],
  ['analyzed', 'Analyzed sources'],
  ['links', 'Local links'],
  ['unresolved', 'Unresolved imports'],
  ['affected', 'Unchanged dependents'],
  ['tests', 'Likely tests among them'],
] as const;

function Comparison({ data, report, select }: Props & { data: ArchitectureProof }) {
  const { before, after } = data;
  const byPath = new Map<string, string>();
  for (const file of report.files) {
    if (file.oldPath) byPath.set(file.oldPath, file.path);
    byPath.set(file.path, file.path);
  }
  const [tests, onlyTests] = useState(false);
  const sites = tests ? data.impact.filter((site) => site.test) : data.impact;
  return (
    <>
      <table>
        <caption>Merge base and head</caption>
        <thead>
          <tr>
            <th scope="col">Measure</th>
            <th scope="col" title={data.mergeBase}>
              Before
              <br />
              <code>{data.mergeBase.slice(0, 8)}</code>
            </th>
            <th scope="col" title={data.head}>
              After
              <br />
              <code>{data.head.slice(0, 8)}</code>
            </th>
          </tr>
        </thead>
        <tbody>
          {countLabels.map(([key, label]) => (
            <tr key={key}>
              <th scope="row">{label}</th>
              <td>{number(before[key])}</td>
              <td>{number(after[key])}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {data.partial && (
        <p className="warning">
          Partial comparison. Size, syntax or display limits can omit links and dependents.
        </p>
      )}
      <p className="muted">
        Links use each revision’s paths and manifests. Unresolved imports can include external packages.
        Type-only links count separately.
      </p>
      <details open={!!data.changes.length}>
        <summary>
          Local link changes · <span className="positive">+{number(data.added)}</span>{' '}
          <span className="negative">−{number(data.removed)}</span>
        </summary>
        {!data.changes.length && <p className="muted">No changed local links found in the analyzed files.</p>}
        <div className="scroll pr-proof-list">
          {data.changes.map(({ source, target, line, typeOnly, change }, index) => {
            const path = byPath.get(source) ?? byPath.get(target);
            const row = (
              <>
                <b className={change === 'added' ? 'positive' : 'negative'}>{change}</b>
                <span className="wrap">
                  {source} · L{line} {typeOnly && '· type only'}
                  <br />
                  <ArrowRight size={12} aria-hidden /> {target}
                </span>
                {path && <small>Patch</small>}
              </>
            );
            return path ? (
              <button key={index} onClick={() => select(path)} title={'Inspect ' + path}>
                {row}
              </button>
            ) : (
              <div key={index}>{row}</div>
            );
          })}
        </div>
      </details>
      {!!data.impact.length && (
        <details>
          <summary>Unchanged files that depend on changed paths</summary>
          <p className="muted">Includes indirect imports. Choose a changed file to inspect its patch.</p>
          <label>
            <input type="checkbox" checked={tests} onChange={(e) => onlyTests(e.target.checked)} /> Likely
            tests only
          </label>
          {!sites.length && <p>No test names found among the displayed dependents.</p>}
          <div className="scroll pr-proof-list">
            {sites.map((site) => (
              <Dependent key={site.path} site={site} select={select} paths={byPath} />
            ))}
          </div>
        </details>
      )}
    </>
  );
}

function Dependent({
  site,
  select,
  paths,
}: {
  site: ImpactSite;
  select: Props['select'];
  paths: Map<string, string>;
}) {
  return (
    <article className="pr-dependent">
      <strong className="wrap">
        {site.path} {site.test && ' · likely test'}
      </strong>
      {(['before', 'after'] as const).map((phase) => {
        const proof = site[phase];
        if (!proof) return null;
        const path = paths.get(proof.origin);
        return (
          <div className="wrap" key={phase}>
            {phase === 'before' ? 'Before' : 'After'} · L{proof.line} ·{' '}
            {proof.depth === 1 ? 'imports ' : 'via ' + proof.via + ' · ' + proof.depth + ' hops to '}
            {path ? <button onClick={() => select(path)}>{proof.origin}</button> : proof.origin}
          </div>
        );
      })}
    </article>
  );
}
