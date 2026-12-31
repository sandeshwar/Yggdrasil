import { useState } from 'react';
import { ArrowRight, Route } from 'lucide-react';
import { affectedMarkdown, untracedReasons, type AffectedResult } from '../../shared/affected';
import { MissingLinks } from '../Insights';
import { download, number, useQuery, type Go } from '../ui';

/** What the change reaches outside its own files, and which tests to run. */
export function Affected({ base, head, go }: { base: string; head?: string; go: Go }) {
  const [open, show] = useState(false);
  const { data, error } = useQuery(open ? { type: 'affected', base } : null);
  return (
    <section className="pr-proof" aria-label="Affected files and tests">
      <div className="pr-proof-controls">
        <button className="small" aria-expanded={open} onClick={() => show(!open)}>
          <Route size={15} />
          {open ? 'Hide affected files' : 'Find affected files and tests'}
        </button>
        {data && (
          <button className="small" onClick={() => download('affected.md', affectedMarkdown(data))}>
            Download summary
          </button>
        )}
      </div>
      {open &&
        (error ? (
          <p role="alert" className="warning">
            {error}
          </p>
        ) : !data ? (
          <p role="status" className="muted">
            Comparing declarations and following their users…
          </p>
        ) : head && data.head !== head ? (
          <p role="alert" className="warning">
            Links are read from the files on disk. Check out this head revision to see what it affects.
          </p>
        ) : (
          <Result data={data} go={go} />
        ))}
    </section>
  );
}

type Row = { path: string; line: number; note?: string };
function Rows({ title, items, go }: { title: string; items: Row[]; go: Go }) {
  const [limit, more] = useState(15);
  if (!items.length) return null;
  return (
    <div className="pr-priority">
      <h3>
        {title} ({number(items.length)})
      </h3>
      {items.slice(0, limit).map((item, i) => (
        <button key={i} title={item.path} onClick={() => go(item.path, 'Source', item.line)}>
          <span className="clip">{item.path}</span>
          <span className="clip">{item.note}</span>
          <ArrowRight size={14} />
        </button>
      ))}
      {items.length > limit && (
        <button className="small more" onClick={() => more(limit + 50)}>
          Show more
        </button>
      )}
    </div>
  );
}

function Result({ data, go }: { data: AffectedResult; go: Go }) {
  const tests = new Set(data.tests.map((item) => item.path));
  const users = data.affected.filter((item) => !tests.has(item.path));
  const list = data.tests.map((item) => item.path).join('\n');
  return (
    <>
      <p className="muted wrap">
        From {data.mergeBase.slice(0, 8)} to the files on disk, including uncommitted edits. Only users of
        changed declarations are listed.
      </p>
      {data.truncated && <p className="warning">The change is too large to follow completely.</p>}
      {!users.length && !tests.size && !data.broken.length && !data.untraced.length && (
        <p>Nothing outside the changed files uses what changed.</p>
      )}
      <Rows
        title="Broken imports"
        go={go}
        items={data.broken.map((item) => ({ ...item, note: item.specifier + ' no longer exists' }))}
      />
      <Rows
        title="Tests to run"
        go={go}
        items={data.tests.map((item) => ({
          ...item,
          note: item.uncertain ? 'May be a test helper' : item.depth ? 'Uses ' + item.from : 'Changed',
        }))}
      />
      {list && (
        <button className="small" onClick={() => download('tests.txt', list + '\n')}>
          Download test list
        </button>
      )}
      <Rows
        title="Used by"
        go={go}
        items={users.map((item) => ({
          ...item,
          note: item.symbols
            .slice(0, 4)
            .map((s) => s.name)
            .join(', '),
        }))}
      />
      {data.untraced.length > 0 && (
        <>
          <h3>Check by hand</h3>
          {data.untraced.slice(0, 15).map((item) => (
            <p key={item.path + item.reason} className="muted wrap">
              {item.path}
              {item.files ? ' (' + number(item.files) + ' changed)' : ''}: {untracedReasons[item.reason]}
            </p>
          ))}
          {data.untraced.length > 15 && <p className="muted">and {number(data.untraced.length - 15)} more</p>}
        </>
      )}
      {data.gaps && <MissingLinks gaps={data.gaps} go={go} />}
    </>
  );
}
