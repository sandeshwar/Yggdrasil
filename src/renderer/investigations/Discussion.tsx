import { useState } from 'react';
import { CircleCheck, MessageSquare, MessageSquareText, RotateCcw } from 'lucide-react';
import { post, threads, type DiscussionEvent, type Thread } from './threads';
import type { Step } from './steps';

type Props = {
  step: Step;
  busy: boolean;
  author: string;
  setAuthor: (name: string) => void;
  add: (event: DiscussionEvent) => boolean;
  ask: () => void;
};
const clock = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

export function Discussion({ step, busy, author, setAuthor, add, ask }: Props) {
  const [expanded, toggle] = useState(false);
  const [target, reply] = useState('');
  const [draft, write] = useState('');
  const groups = threads(step.discussion);
  const open = groups.filter((t) => !t.resolved).length;
  const selected = groups.find((t) => t.id === target);
  const signed = !!author.trim();
  function submit(thread?: Thread) {
    if (busy || !signed || !draft.trim() || thread?.resolved) return;
    if (add(post(author, 'comment', draft, thread))) {
      reply('');
      write('');
    }
  }
  const editor = (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        submit(selected);
      }}
    >
      <textarea
        aria-label={selected ? 'Reply text' : 'Comment'}
        rows={2}
        maxLength={2000}
        value={draft}
        onChange={(e) => write(e.target.value)}
        placeholder={selected ? 'Reply to this thread' : 'What should the team investigate?'}
      />
      <div className="nb-actions">
        {selected && (
          <button type="button" onClick={() => reply('')}>
            New thread instead
          </button>
        )}
        <button className="small" disabled={busy || !signed || !draft.trim() || selected?.resolved}>
          {selected ? 'Post reply' : 'Start thread'}
        </button>
      </div>
    </form>
  );
  return (
    <>
      <div className="nb-collaboration">
        <button aria-expanded={expanded} onClick={() => toggle(!expanded)}>
          <MessageSquare size={13} />
          {groups.length ? open + ' open · ' + (groups.length - open) + ' resolved' : 'Discuss'}
        </button>
        <button
          disabled={busy}
          title={
            'Ask Auri about ' +
            step.location.path +
            ' at line ' +
            (step.location.zoom?.line ?? step.location.line)
          }
          onClick={ask}
        >
          <MessageSquareText size={13} />
          Ask Auri
        </button>
      </div>
      {expanded && (
        <div className="nb-discussion" role="group" aria-label={'Discussion for ' + step.name}>
          <label>
            Your name
            <input
              maxLength={60}
              placeholder="Display name"
              value={author}
              onChange={(e) => setAuthor(e.target.value)}
            />
          </label>
          <small>Names are unverified. Comments stay local until you export.</small>
          {groups.map((thread) => (
            <div className="nb-thread" key={thread.id}>
              <div className="nb-row">
                <strong className={thread.resolved ? 'nb-done' : ''}>
                  {thread.resolved ? 'Resolved' : 'Open'}
                </strong>
                {!thread.resolved && thread !== selected && (
                  <button disabled={busy} onClick={() => reply(thread.id)}>
                    Reply
                  </button>
                )}
                <button
                  title={!signed ? 'Enter your name first' : undefined}
                  disabled={busy || !signed}
                  onClick={() => {
                    if (
                      add(post(author, thread.resolved ? 'reopen' : 'resolve', '', thread)) &&
                      thread === selected
                    )
                      reply('');
                  }}
                >
                  {thread.resolved ? <RotateCcw size={13} /> : <CircleCheck size={13} />}
                  {thread.resolved ? 'Reopen' : 'Resolve'}
                </button>
              </div>
              {thread.events.map((event) => (
                <div key={event.id} className="nb-event">
                  <b>{event.author}</b>
                  {event.action !== 'comment' && (
                    <span>{event.action === 'resolve' ? ' resolved' : ' reopened'} the thread</span>
                  )}
                  <time dateTime={new Date(event.at).toISOString()}>{clock.format(event.at)}</time>
                  {event.action === 'comment' && <p>{event.text}</p>}
                </div>
              ))}
              {thread === selected && editor}
            </div>
          ))}
          {!selected && editor}
        </div>
      )}
    </>
  );
}
