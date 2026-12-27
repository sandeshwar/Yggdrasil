import { useEffect, useRef, useState } from 'react';
import { ArrowUpRight, Paperclip, Search, X, Download } from 'lucide-react';
import {
  attachmentLines,
  attachmentSize,
  maxAttachments,
  type Attachment,
  type Reference,
} from '../../shared/assistant';
import { investigationBrief, type Lead } from '../../shared/investigate';
import type { Go } from '../ui';
import { download, useQuery } from '../ui';
import './research.css';

type Props = {
  selection: Reference;
  search?: { term: string };
  go: Go;
  model: boolean;
  locked: boolean;
  attachments: Attachment[];
  update: (items: Attachment[]) => void;
  draft: (question: string) => void;
};

export function Research({ selection, search, go, model, locked, attachments, update, draft }: Props) {
  const [term, setTerm] = useState('');
  const [submitted, submit] = useState('');
  const [preview, show] = useState<Reference>();
  const [start, setStart] = useState(1);
  const [count, setCount] = useState(attachmentLines);
  const [open, setOpen] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const { data, error } = useQuery(submitted ? { type: 'investigate', query: submitted } : null);
  const valid =
    Number.isInteger(start) &&
    start >= 1 &&
    start <= 2000000 &&
    Number.isInteger(count) &&
    count >= 1 &&
    count <= attachmentLines;
  const sample = useQuery(
    preview && valid ? { type: 'source', path: preview.path, start, count } : null,
    100,
  );
  const text = sample.data?.join('\n') ?? '';
  const duplicate = attachments.some((a) => a.path === preview?.path && a.start === start && a.text === text);
  const allowed =
    valid &&
    text.trim() &&
    text.length <= attachmentSize &&
    !duplicate &&
    attachments.length < maxAttachments;
  const previewArea = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!search) return;
    setOpen(true);
    setTerm(search.term);
    submit(search.term);
    show(undefined);
    requestAnimationFrame(() => input.current?.focus());
  }, [search]);
  useEffect(() => {
    if (preview) previewArea.current?.scrollIntoView({ block: 'nearest' });
  }, [preview, sample.data]);
  function inspect(ref: Reference) {
    show(ref);
    setStart(Math.max(1, ref.line - 5));
    setCount(attachmentLines);
  }
  function lead(item: Lead) {
    return (
      <div key={item.path} className="research-lead">
        <button
          className="research-jump"
          title={'Open ' + item.path + ' at line ' + item.line}
          onClick={() => go(item.path, 'Source', item.line)}
        >
          <span className="wrap">
            {item.path} · L{item.line}
          </span>
          <small className="wrap">
            {item.reason}
            {item.test ? ' · possible test' : ''}
          </small>
        </button>
        <button
          className="icon"
          aria-label={'Preview ' + item.path}
          title="Inspect lines"
          onClick={() => inspect(item)}
        >
          <ArrowUpRight size={15} />
        </button>
      </div>
    );
  }
  return (
    <div className="auri-research">
      <details open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
        <summary>
          Investigate a feature <em>Local index</em>
        </summary>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (term.trim()) {
              submit(term.trim());
              show(undefined);
            }
          }}
        >
          <input
            type="search"
            ref={input}
            placeholder="Feature, symbol or question"
            maxLength={256}
            value={term}
            aria-label="Feature or question"
            onChange={(e) => setTerm(e.target.value)}
          />
          <button className="small" disabled={!term.trim()}>
            <Search size={14} />
            Find
          </button>
        </form>
        <div className="research-current">
          <button
            disabled={locked}
            onClick={() => inspect(selection)}
            title={selection.path + ' · L' + selection.line}
          >
            <Paperclip size={14} />
            <span className="clip">
              Inspect {selection.path.split('/').pop()} · L{selection.line}
            </span>
          </button>
        </div>
        {preview && (
          <div className="research-preview" ref={previewArea}>
            <div className="spread">
              <strong className="wrap">{preview.path}</strong>
              <button title="Close lines" className="icon" onClick={() => show(undefined)}>
                <X size={14} />
              </button>
            </div>
            <div className="auri-lines">
              <label>
                Start
                <input
                  aria-label="Attachment first line"
                  type="number"
                  value={start || ''}
                  min={1}
                  max={2000000}
                  onChange={(e) => setStart(Number(e.target.value))}
                />
              </label>
              <label>
                Count
                <input
                  aria-label="Attachment lines"
                  type="number"
                  value={count || ''}
                  min={1}
                  max={attachmentLines}
                  onChange={(e) => setCount(Number(e.target.value))}
                />
              </label>
            </div>
            {!valid ? (
              <p className="warning">Choose a positive first line and 1–{attachmentLines} lines.</p>
            ) : sample.error ? (
              <p className="warning">{sample.error}</p>
            ) : !sample.data ? (
              <p>Reading lines…</p>
            ) : !text.trim() ? (
              <p>No code in this range.</p>
            ) : text.length > attachmentSize ? (
              <p className="warning">Shorten the range to {attachmentSize.toLocaleString()} characters.</p>
            ) : (
              <pre>{text}</pre>
            )}
            {model && (
              <button
                className="small"
                disabled={locked || !allowed}
                onClick={() => {
                  if (!allowed) return;
                  update([...attachments, { path: preview.path, start, text }]);
                  show(undefined);
                }}
              >
                <Paperclip size={14} />
                {duplicate
                  ? 'Already attached'
                  : attachments.length >= maxAttachments
                    ? 'Attachment limit reached'
                    : 'Attach to request'}
              </button>
            )}
            <button className="auri-link" onClick={() => go(preview.path, 'Source', preview.line)}>
              Open in source
            </button>
          </div>
        )}
        {error ? (
          <p className="warning" role="alert">
            {error}
          </p>
        ) : submitted && !data ? (
          <p role="status">Searching the local index…</p>
        ) : !data ? (
          <p>
            Find definitions, uses and nearby tests, or inspect a file while keeping your question pinned.
          </p>
        ) : !data.matches.length ? (
          <p>No matches for {data.terms.join(', ')}. Try a function or file name.</p>
        ) : (
          <>
            <div className="research-actions">
              <button
                className="small"
                onClick={() => download('feature-investigation.txt', investigationBrief(data))}
              >
                <Download size={14} />
                Save brief
              </button>
              {model && (
                <button
                  className="small"
                  disabled={locked}
                  onClick={() =>
                    draft(
                      'Trace “' +
                        submitted +
                        '” across the supplied evidence. Identify entry points, calls, gaps and the tests to check. Say which parts need more context.',
                    )
                  }
                >
                  Draft question
                </button>
              )}
            </div>
            <p className="wrap">
              Matches for {data.terms.join(', ')}. {data.partial && 'Showing a limited sample. '}Search
              results stay local.
            </p>
            <div className="research-results scroll">
              {data.matches.map(lead)}
              {!!data.related.length && (
                <>
                  <h4>Linked files</h4>
                  {data.related.map(lead)}
                </>
              )}
              {!!data.imports.length && (
                <>
                  <h4>Import evidence</h4>
                  {data.imports.map((link, i) => (
                    <button
                      className="auri-link"
                      key={i}
                      title={link.from + ' → ' + link.to}
                      onClick={() => go(link.from, 'Source', link.line)}
                    >
                      {link.from.split('/').pop()} L{link.line} → {link.to}
                      {link.typeOnly ? ' · type only' : ''}
                    </button>
                  ))}
                </>
              )}
              <h4>Repeated blocks</h4>
              <p>
                {data.scanned} files checked for matching six-line samples.{' '}
                {!data.duplicates.length && 'None found.'}
              </p>
              {data.duplicates.map((d, i) => (
                <div key={i}>
                  <button className="auri-link" onClick={() => go(d.path, 'Source', d.line)}>
                    {d.path} L{d.line}
                  </button>
                  <button className="auri-link" onClick={() => go(d.otherPath, 'Source', d.otherLine)}>
                    ↔ {d.otherPath} L{d.otherLine}
                  </button>
                </div>
              ))}
            </div>
          </>
        )}
      </details>
      {!!attachments.length && (
        <div className="research-attached">
          <div className="spread">
            <b>
              Read-only excerpts · {attachments.length}/{maxAttachments}
            </b>
            <button disabled={locked} onClick={() => update([])}>
              Clear all
            </button>
          </div>
          {attachments.map((a, i) => (
            <div className="research-lead" key={i}>
              <button className="research-jump" onClick={() => go(a.path, 'Source', a.start)}>
                {a.path} · L{a.start}–{a.start + a.text.split('\n').length - 1}
              </button>
              <button
                className="icon"
                aria-label={'Remove excerpt ' + (i + 1)}
                disabled={locked}
                onClick={() => update(attachments.filter((_, j) => i !== j))}
              >
                <X size={14} />
              </button>
            </div>
          ))}
          <p>Included on send. Review these lines in Preview request.</p>
        </div>
      )}
    </div>
  );
}
