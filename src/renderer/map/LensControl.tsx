import { useId, useRef, useState } from 'react';
import { Blend, ChevronRight, X } from 'lucide-react';
import { lenses, type Lens, type Overlay } from './lenses';
import type { Network } from './layout';

type Props = {
  lens: Lens;
  overlay?: Overlay;
  network: Network;
  truncated: boolean;
  change: (lens: Lens) => void;
  choose: (index: number) => void;
};

export function LensControl({ lens, overlay, network, truncated, change, choose }: Props) {
  const [open, setOpen] = useState(false);
  const control = useRef<HTMLButtonElement>(null);
  const panel = useId();
  function close() {
    setOpen(false);
    control.current?.focus();
  }
  return (
    <div
      className="ym-lens"
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
      }}
      onKeyDown={(event) => {
        if (open && event.key === 'Escape') {
          event.stopPropagation();
          close();
        }
      }}
    >
      <div className="ym-panel">
        <button
          ref={control}
          type="button"
          aria-label="Map lenses"
          aria-description={lenses[lens] + ' colors'}
          title={'Map lenses · ' + lenses[lens]}
          aria-expanded={open}
          aria-controls={open ? panel : undefined}
          data-active={!!overlay}
          onClick={() => setOpen(!open)}
        >
          <Blend />
          <span>{overlay?.title ?? 'Lenses'}</span>
        </button>
      </div>
      {open && (
        <section id={panel} tabIndex={-1} className="ym-lens-panel scroll" aria-label="Analyze visible nodes">
          <header>
            <strong>Map lenses</strong>
            <span>
              {truncated ? 'Partial · ' : ''}
              {network.nodes.length} in view
            </span>
            <button className="icon" title="Close lenses" onClick={close}>
              <X size={16} />
            </button>
          </header>
          <div className="ym-lens-types" role="group" aria-label="Color nodes by">
            {(Object.keys(lenses) as Lens[]).map((key) => (
              <button key={key} aria-pressed={lens === key} onClick={() => change(key)}>
                {lenses[key]}
              </button>
            ))}
          </div>
          {overlay ? (
            <>
              <div role="status">
                <strong>{overlay.summary}</strong>
                <p>{overlay.description} Counts use this view only.</p>
                <div className="ym-lens-key">
                  {overlay.legend.map(({ label, color }) => (
                    <span key={label}>
                      <i style={{ background: color }} />
                      {label}
                    </span>
                  ))}
                </div>
              </div>
              {overlay.ranked.length > 0 ? (
                <ol aria-label={overlay.title + ' results'}>
                  {overlay.ranked.map((i) => (
                    <li key={i}>
                      <button
                        className="ym-lens-result"
                        aria-label={'Center ' + network.nodes[i].path}
                        aria-description={overlay.measures[i].description}
                        title={overlay.measures[i].description}
                        onClick={() => {
                          setOpen(false);
                          choose(i);
                        }}
                      >
                        <span style={{ background: overlay.measures[i].color }} aria-hidden="true">
                          {overlay.measures[i].badge}
                        </span>
                        <span>{network.nodes[i].path}</span>
                        <ChevronRight size={14} aria-hidden="true" />
                      </button>
                    </li>
                  ))}
                </ol>
              ) : (
                <p>Try a wider scope or a different file.</p>
              )}
            </>
          ) : (
            <p>
              Files use their language color. Choose a lens to inspect the visible links without moving the
              nodes.
            </p>
          )}
        </section>
      )}
    </div>
  );
}
