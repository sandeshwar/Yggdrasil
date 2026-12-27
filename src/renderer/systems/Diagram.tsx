import { ArrowRight, ArrowLeft, Database, FileCode2, Globe, Radio } from 'lucide-react';
import { useState } from 'react';
import type { SystemKind, SystemLink, SystemNode } from '../../shared/systems';
// Identical basenames in a client and server should be distinguishable.
const shortPath = (path: string) => path.split('/').slice(-2).join('/');

export const roles: Record<SystemKind, string> = {
  request: 'HTTP client',
  route: 'HTTP route',
  read: 'Read',
  write: 'Write',
  table: 'Table',
  publisher: 'Publisher',
  subscriber: 'Consumer',
};
export function group(kind: SystemKind) {
  if (kind === 'request' || kind === 'route') return 'http';
  if (kind === 'table' || kind === 'read' || kind === 'write') return 'database';
  return 'messages';
}
export function caption(item: SystemNode) {
  return (item.method ? item.method + ' ' : '') + item.label;
}
export function location(item: SystemNode, linked: boolean) {
  return (linked ? item.repo + ' / ' : '') + item.path + ' · L' + item.line;
}
export function SymbolIcon({ kind }: { kind: SystemKind }) {
  const icon = {
    route: Globe,
    request: Globe,
    read: FileCode2,
    write: FileCode2,
    table: Database,
    publisher: Radio,
    subscriber: Radio,
  };
  const Icon = icon[kind];
  return <Icon aria-hidden size={14} />;
}

type Neighbor = { item: SystemNode; relation: string; ambiguous?: boolean; nearby?: boolean };
type Props = {
  nodes: SystemNode[];
  center: SystemNode;
  incoming: SystemLink[];
  outgoing: SystemLink[];
  nearby: SystemNode[];
  linked: boolean;
  visit: (item: SystemNode) => void;
};

function columnLabel(edge: SystemLink) {
  return edge.column ? ' · ' + edge.column + (edge.target ? ' → ' + edge.target : '') : '';
}
const incomingNames = {
  calls: 'Client',
  reads: 'Read by',
  writes: 'Written by',
  delivers: 'Published by',
  references: 'Referenced by',
};
const outgoingNames = {
  calls: 'Handler',
  reads: 'Reads',
  writes: 'Writes',
  delivers: 'Consumed by',
  references: 'References',
};
const page = 3;
function Crossing({ count, inbound, links }: { count: number; inbound: boolean; links: Neighbor[] }) {
  if (!count) return null;
  const height = 96 * count;
  const center = height / 2;
  return (
    <svg className="sys-crossing" style={{ height }} viewBox={'0 0 38 ' + height} aria-hidden="true">
      {links.map(({ nearby, ambiguous }, i) => {
        const y = inbound ? 48 + 96 * i : center;
        const end = inbound ? center : 48 + 96 * i;
        return (
          <g key={i} stroke={ambiguous ? 'var(--warning)' : 'var(--dim)'} fill="none">
            <path
              d={'M0 ' + y + ' C24 ' + y + ' 14 ' + end + ' 36 ' + end}
              strokeDasharray={nearby ? '3 4' : undefined}
            />
            {!nearby && <path d={'M31 ' + (end - 4) + ' l5 4 -5 4'} />}
          </g>
        );
      })}
    </svg>
  );
}
function Neighbors({
  items,
  inbound,
  linked,
  visit,
}: {
  items: Neighbor[];
  inbound: boolean;
  linked: boolean;
  visit: Props['visit'];
}) {
  const [start, setStart] = useState(0);
  const visible = items.slice(start, start + page);
  const label = items[0]?.nearby ? 'Nearby' : inbound ? 'Incoming' : 'Outgoing';
  return (
    <section className="sys-side" data-entry={inbound} aria-label={label + ' connections'}>
      <header>
        <span>
          {label} · {items.length}
        </span>
        {items.length > page && (
          <span>
            <button
              aria-label={'Previous ' + label.toLowerCase() + ' connections'}
              onClick={() => setStart(start - page)}
              disabled={start === 0}
            >
              <ArrowLeft size={14} />
            </button>
            <button
              aria-label={'Next ' + label.toLowerCase() + ' connections'}
              onClick={() => setStart(start + page)}
              disabled={start + page >= items.length}
            >
              <ArrowRight size={14} />
            </button>
          </span>
        )}
      </header>
      <div className="sys-neighbors">
        {visible.length ? (
          visible.map(({ item, relation, ambiguous }, idx) => (
            <button
              className="sys-node"
              key={item.id + '-' + idx}
              data-category={group(item.kind)}
              aria-label={relation + ' · ' + caption(item) + ' · ' + location(item, linked)}
              onClick={() => visit(item)}
              title={caption(item) + ' · ' + location(item, linked)}
            >
              <span className="clip">
                {ambiguous ? 'Possible · ' : ''}
                {relation}
              </span>
              <strong className="clip">{caption(item)}</strong>
              <small className="clip">
                {linked && item.repo + ' / '}
                {shortPath(item.path)} · L{item.line}
              </small>
            </button>
          ))
        ) : (
          <p>None found</p>
        )}
      </div>
      <Crossing inbound={inbound} links={visible} count={visible.length} />
    </section>
  );
}

export function Diagram({ nodes, center, incoming, outgoing, nearby, linked, visit }: Props) {
  const before: Neighbor[] = incoming.map((e) => ({
    item: nodes[e.from],
    ambiguous: e.ambiguous,
    relation: incomingNames[e.kind] + columnLabel(e),
  }));
  const after: Neighbor[] = outgoing.map((e) => ({
    item: nodes[e.to],
    ambiguous: e.ambiguous,
    relation: outgoingNames[e.kind] + columnLabel(e),
  }));
  const siblings = nearby.map((item) => ({
    item,
    relation: 'Same file · ' + roles[item.kind],
    nearby: true,
  }));
  // Keep co-location visually distinct. A nearby query might belong to
  // another handler, so the dashed connector has no directional arrow.
  if (!after.length) after.push(...siblings);
  else if (!before.length) before.push(...siblings);
  return (
    <div className="sys-map scroll" role="region" aria-label="System map">
      <div className="sys-diagram">
        <Neighbors inbound items={before} linked={linked} visit={visit} />
        <div className="sys-anchor">
          <span>Selected</span>
          <div className="sys-node" title={caption(center)}>
            <span className="clip">
              <SymbolIcon kind={center.kind} /> {roles[center.kind]}
            </span>
            <strong className="wrap">{caption(center)}</strong>
            <small className="wrap">
              {linked && center.repo + ' / '}
              {shortPath(center.path)} · L{center.line}
            </small>
          </div>
        </div>
        <Neighbors inbound={false} items={after} linked={linked} visit={visit} />
      </div>
    </div>
  );
}
