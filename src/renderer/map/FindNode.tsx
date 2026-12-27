import { useId, useLayoutEffect, useRef, useState } from 'react';
import type { Graph } from '../../shared/platform';

type Props = {
  nodes: Graph['nodes'];
  onChoose: (index: number) => void;
  onDismiss: () => void;
};

// Search the loaded nodes, including labels suppressed by perspective or
// collisions. Unlike filtering, this preserves edges and manual positions.
export function FindNode({ nodes, onChoose, onDismiss }: Props) {
  const [query, setQuery] = useState('');
  const [current, setCurrent] = useState(0);
  const list = useId();
  const active = useRef<HTMLLIElement>(null);
  const needle = query.trim().toLowerCase();
  const matches = nodes.flatMap(({ path }, i) => (path.toLowerCase().includes(needle) ? [i] : []));

  useLayoutEffect(() => {
    active.current?.scrollIntoView?.({ block: 'nearest' });
  }, [current, query]);

  return (
    <div className="ym-find">
      <input
        autoFocus
        autoComplete="off"
        spellCheck={false}
        role="combobox"
        aria-label="Find on map"
        placeholder="Find on map"
        aria-expanded="true"
        aria-controls={list}
        aria-autocomplete="list"
        aria-activedescendant={matches.length ? list + current : undefined}
        value={query}
        onChange={(event) => {
          setQuery(event.target.value);
          setCurrent(0);
        }}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === 'Escape') {
            event.stopPropagation();
            onDismiss();
          }
          if (!matches.length) return;
          if (event.key === 'Enter') onChoose(matches[current]);
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            setCurrent((current + (event.key === 'ArrowDown' ? 1 : -1) + matches.length) % matches.length);
          }
        }}
      />
      <ul id={list} role="listbox" aria-label="Nodes in view" onMouseDown={(event) => event.preventDefault()}>
        {matches.map((index, i) => (
          <li
            key={nodes[index].path}
            id={list + i}
            role="option"
            aria-selected={current === i}
            ref={current === i ? active : null}
            onClick={() => onChoose(index)}
          >
            {nodes[index].path}
          </li>
        ))}
      </ul>
      {!matches.length && <div role="status">No matching nodes in this view</div>}
    </div>
  );
}
