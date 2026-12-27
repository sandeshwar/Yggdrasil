import { ArrowRight, ChevronLeft, ChevronRight } from 'lucide-react';
import { useMemo, useState } from 'react';
import type { SystemLink, SystemNode, SystemsResult } from '../../shared/systems';
import { number } from '../ui';

const labels: Record<SystemLink['kind'], string> = {
  calls: 'Calls',
  delivers: 'Publishes',
  reads: 'Reads',
  writes: 'Writes',
  references: 'References',
};
type Bundle = { from: string; to: string; kind: SystemLink['kind']; edges: SystemLink[] };

function groupByFile(data: SystemsResult, linked: boolean) {
  const paths = data.nodes.map((n) => (linked ? n.repo + ' / ' : '') + n.path);
  const groups = new Map<string, Bundle>();
  for (const edge of data.links) {
    const from = paths[edge.from];
    const to = paths[edge.to];
    const key = edge.kind + '\0' + from + '\0' + to;
    let group = groups.get(key);
    if (!group) {
      group = { from, to, kind: edge.kind, edges: [] };
      groups.set(key, group);
    }
    group.edges.push(edge);
  }
  return Array.from(groups.values()).sort((a, b) => b.edges.length - a.edges.length);
}
const size = 8;
type Props = { data: SystemsResult; linked: boolean; open: (from: SystemNode, to: SystemNode) => void };
export function Connections({ data, linked, open }: Props) {
  const [expanded, toggle] = useState(false);
  const [term, change] = useState('');
  const [start, skip] = useState(0);
  const rows = useMemo(() => (expanded ? groupByFile(data, linked) : []), [expanded, data, linked]);
  const search = term.trim().toLowerCase();
  const matches = search
    ? rows.filter((row) => (row.from + ' ' + row.to + ' ' + labels[row.kind]).toLowerCase().includes(search))
    : rows;
  return (
    <details className="sys-overview" open={expanded} onToggle={(e) => toggle(e.currentTarget.open)}>
      <summary>Connections by file</summary>
      {expanded && (
        <>
          <div className="sys-bar">
            <input
              aria-label="Find connected files"
              placeholder="Filter by path or action"
              type="search"
              value={term}
              maxLength={256}
              onChange={(e) => {
                change(e.target.value);
                skip(0);
              }}
            />
            <span>
              {matches.length ? start + 1 : 0}–{Math.min(matches.length, start + size)} of{' '}
              {number(matches.length)}
            </span>
            <button
              className="icon"
              aria-label="Previous file pairs"
              disabled={!start}
              onClick={() => skip(start - size)}
            >
              <ChevronLeft size={14} />
            </button>
            <button
              className="icon"
              aria-label="Next file pairs"
              disabled={start + size >= matches.length}
              onClick={() => skip(start + size)}
            >
              <ChevronRight size={14} />
            </button>
          </div>
          <p>Grouped across the full scan. Select a file pair to inspect the first candidate.</p>
          {matches.slice(start, start + size).map(({ from, to, kind, edges }) => (
            <button
              key={edges[0].from + '-' + edges[0].to + '-' + kind}
              className="sys-pair"
              title={from + ' → ' + to}
              onClick={() => {
                toggle(false);
                open(data.nodes[edges[0].from], data.nodes[edges[0].to]);
              }}
            >
              <small>
                {labels[kind]} · {number(edges.length)}
              </small>
              <span className="clip">{from}</span>
              <ArrowRight aria-hidden size={14} />
              <span className="clip">{to}</span>
            </button>
          ))}
        </>
      )}
    </details>
  );
}
