import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ChevronUp, Focus, RotateCcw } from 'lucide-react';
import { amount, chart, location, percent, type Recording } from './frames';

const step = 24;

type Props = {
  data: Recording;
  selected: number;
  root: number;
  zoom: (id: number) => void;
  inspect: (id: number) => void;
};

export default function FlameGraph({ data, selected, root, zoom, inspect }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const [width, measure] = useState(0);
  const [over, hover] = useState(-1);
  useLayoutEffect(() => {
    const el = host.current!;
    const update = () => measure(el.clientWidth);
    const observer = new ResizeObserver(update);
    observer.observe(el);
    update();
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => {
    host.current!.scrollTop = 0;
    hover(-1);
  }, [root]);
  const { segments, rows, clipped } = useMemo(() => chart(data, root, width), [data, root, width]);
  // Leave the expensive flame segments intact while moving the pointer.
  const buttons = useMemo(() => {
    const entry = segments.some((s) => s.index === selected) ? selected : segments[0]?.index;
    return segments.map(({ index, depth, x, width: span }, order) => {
      const { frame, total } = data.nodes[index];
      const name = frame.name;
      const fraction = percent(total, data.total);
      const details =
        name + ' · ' + fraction + ' · ' + amount(total, data.unit) + (frame.file ? '\n' + location(frame) : '');
      const tone = (name.charCodeAt(0) + name.length + depth) % 5;
      return (
        <button
          key={index}
          type="button"
          data-frame={index}
          tabIndex={index === entry ? 0 : -1}
          onKeyDown={(event) => {
            if (event.altKey || event.ctrlKey || event.metaKey) return;
            const target =
              event.key === 'ArrowUp'
                ? data.nodes[index].parent
                : event.key === 'ArrowDown'
                  ? data.nodes[index].children[0]
                  : event.key === 'ArrowRight'
                    ? segments[order + 1]?.index
                    : event.key === 'ArrowLeft'
                      ? segments[order - 1]?.index
                      : undefined;
            if (target !== undefined) {
              event.preventDefault();
              host.current?.querySelector<HTMLButtonElement>(`[data-frame="${target}"]`)?.focus();
            }
          }}
          aria-pressed={index === selected}
          className={'prof-segment prof-tone-' + tone}
          title={details}
          aria-label={details}
          style={{ top: depth * step, left: x * 100 + '%', width: 'calc(' + span * 100 + '% - 1px)' }}
          onPointerEnter={() => hover(index)}
          onPointerLeave={() => hover(-1)}
          onFocus={() => hover(index)}
          onBlur={() => hover(-1)}
          onClick={() => inspect(index)}
          onDoubleClick={() => zoom(index)}
        >
          {span * width > 22 && <span>{name}</span>}
        </button>
      );
    });
  }, [data, selected, segments, width, inspect, zoom]);
  const tip = data.nodes[over];
  const scope = data.nodes[root];
  return (
    <section className="prof-flame">
      <div className="prof-bar">
        <strong>Flame graph</strong>
        {scope && (
          <span className="clip" title={scope.frame.name}>
            {scope.frame.name}
          </span>
        )}
        <div className="prof-spacer" />
        {root >= 0 && (
          <>
            <button type="button" className="icon" title="Zoom out one frame" onClick={() => zoom(scope.parent)}>
              <ChevronUp size={15} />
            </button>
            <button type="button" className="icon" title="Reset flame graph" onClick={() => zoom(-1)}>
              <RotateCcw size={14} />
            </button>
          </>
        )}
        <button
          type="button"
          className="small"
          disabled={selected === root || selected < 0}
          onClick={() => zoom(selected)}
        >
          <Focus size={14} />
          Focus stack
        </button>
      </div>
      <div
        ref={host}
        className="prof-chart scroll"
        role="group"
        aria-label="Sampled call stacks. Use arrows to navigate frames and Enter to inspect."
      >
        <div className="prof-layers" style={{ height: Math.max(step * 3, rows * step) }}>
          {buttons}
          {!rows && <div className="prof-no-stacks">No stacks to display at this scale</div>}
        </div>
      </div>
      <div className="prof-note clip">
        {tip
          ? tip.frame.name +
            ' · ' +
            amount(tip.total, data.unit) +
            ' · ' +
            percent(tip.total, data.total) +
            ' of profile'
          : clipped
            ? 'Some frames are hidden at this scale. Focus a stack to see more detail.'
            : 'Width shows total cost including calls. Double-click a frame to zoom.'}
      </div>
    </section>
  );
}
