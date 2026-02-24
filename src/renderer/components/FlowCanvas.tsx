import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { GitBranch, Code2, FileCode, Wrench, Palette, TestTube, Braces, File } from 'lucide-react';
import type { GraphNodeType, GraphEdgeType, NodeType } from '../../shared/types';

// ============= CONSTANTS =============
const COLUMN_WIDTH = 220;
const COLUMN_GAP = 80;
const NODE_HEIGHT = 80;
const NODE_GAP = 16;
const MAX_DEPTH = 3; // max columns each side

// ============= NODE TYPE CONFIG =============
const NODE_TYPE_CONFIG: Record<string, { color: string; bg: string; border: string; Icon: React.FC<{ size?: number }> }> = {
  COMPONENT: { color: '#60a5fa', bg: '#1e3a5f', border: '#3b82f6', Icon: (p) => <Code2 size={p.size ?? 14} /> },
  HOOK:      { color: '#c084fc', bg: '#3b1e5f', border: '#a855f7', Icon: (p) => <GitBranch size={p.size ?? 14} /> },
  PAGE:      { color: '#4ade80', bg: '#1a3d2b', border: '#22c55e', Icon: (p) => <FileCode size={p.size ?? 14} /> },
  UTILITY:   { color: '#94a3b8', bg: '#1e293b', border: '#475569', Icon: (p) => <Wrench size={p.size ?? 14} /> },
  STYLE:     { color: '#f472b6', bg: '#3d1f31', border: '#ec4899', Icon: (p) => <Palette size={p.size ?? 14} /> },
  TEST:      { color: '#fbbf24', bg: '#3d2e0e', border: '#f59e0b', Icon: (p) => <TestTube size={p.size ?? 14} /> },
  TYPE:      { color: '#22d3ee', bg: '#0e2d35', border: '#06b6d4', Icon: (p) => <Braces size={p.size ?? 14} /> },
  ENUM:      { color: '#22d3ee', bg: '#0e2d35', border: '#06b6d4', Icon: (p) => <Braces size={p.size ?? 14} /> },
  FILE:      { color: '#94a3b8', bg: '#1e293b', border: '#475569', Icon: (p) => <File size={p.size ?? 14} /> },
};

const getNodeTypeConfig = (type?: string) =>
  NODE_TYPE_CONFIG[type ?? 'FILE'] ?? NODE_TYPE_CONFIG.FILE;

// ============= BFS COLUMN ASSIGNMENT =============
interface FlowColumn {
  colIndex: number; // 0 = focus, negative = upstream, positive = downstream
  nodeIds: string[];
}

function buildFlowColumns(
  nodes: GraphNodeType[],
  edges: GraphEdgeType[],
  focusId: string
): FlowColumn[] {
  const nodeMap = new Map(nodes.map((n) => [n.id, n]));
  if (!nodeMap.has(focusId)) return [];

  // Build adjacency: who imports whom
  const downstreamMap = new Map<string, string[]>(); // source → targets (imports)
  const upstreamMap = new Map<string, string[]>();   // target → sources (importedBy)

  nodes.forEach((n) => {
    downstreamMap.set(n.id, []);
    upstreamMap.set(n.id, []);
  });

  edges.forEach((e) => {
    if (nodeMap.has(e.source) && nodeMap.has(e.target)) {
      downstreamMap.get(e.source)?.push(e.target);
      upstreamMap.get(e.target)?.push(e.source);
    }
  });

  const assigned = new Map<string, number>(); // nodeId → colIndex
  assigned.set(focusId, 0);

  const columnMap = new Map<number, string[]>();
  columnMap.set(0, [focusId]);

  // BFS downstream (right side, positive cols)
  let frontier = [focusId];
  for (let depth = 1; depth <= MAX_DEPTH; depth++) {
    const next: string[] = [];
    for (const id of frontier) {
      const targets = downstreamMap.get(id) ?? [];
      for (const t of targets) {
        if (!assigned.has(t)) {
          assigned.set(t, depth);
          const col = columnMap.get(depth) ?? [];
          col.push(t);
          columnMap.set(depth, col);
          next.push(t);
        }
      }
    }
    frontier = next;
    if (frontier.length === 0) break;
  }

  // BFS upstream (left side, negative cols)
  frontier = [focusId];
  for (let depth = 1; depth <= MAX_DEPTH; depth++) {
    const next: string[] = [];
    for (const id of frontier) {
      const sources = upstreamMap.get(id) ?? [];
      for (const s of sources) {
        if (!assigned.has(s)) {
          assigned.set(s, -depth);
          const col = columnMap.get(-depth) ?? [];
          col.push(s);
          columnMap.set(-depth, col);
          next.push(s);
        }
      }
    }
    frontier = next;
    if (frontier.length === 0) break;
  }

  // Sort column indices
  const sortedIndices = Array.from(columnMap.keys()).sort((a, b) => a - b);
  return sortedIndices.map((i) => ({ colIndex: i, nodeIds: columnMap.get(i)! }));
}

// ============= LAYOUT POSITIONS =============
interface NodeRect {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
  colIndex: number;
}

function computePositions(columns: FlowColumn[]): NodeRect[] {
  const rects: NodeRect[] = [];

  // Map colIndex → display X (columns sorted left to right already)
  const colIndices = columns.map((c) => c.colIndex);
  const minCol = Math.min(...colIndices, 0);
  const maxCol = Math.max(...colIndices, 0);

  // Total width
  const colCount = maxCol - minCol + 1;
  const totalWidth = colCount * COLUMN_WIDTH + (colCount - 1) * COLUMN_GAP;

  // x for a given colIndex (0 = focus, displayed at center)
  const focusX = -minCol * (COLUMN_WIDTH + COLUMN_GAP);

  for (const col of columns) {
    const colX = focusX + col.colIndex * (COLUMN_WIDTH + COLUMN_GAP);
    const colHeight = col.nodeIds.length * NODE_HEIGHT + (col.nodeIds.length - 1) * NODE_GAP;
    const startY = -colHeight / 2;

    col.nodeIds.forEach((id, i) => {
      rects.push({
        id,
        x: colX,
        y: startY + i * (NODE_HEIGHT + NODE_GAP),
        width: COLUMN_WIDTH,
        height: NODE_HEIGHT,
        colIndex: col.colIndex,
      });
    });
  }

  return rects;
}

// ============= EDGE PATH =============
function buildEdgePath(
  sourceRect: NodeRect,
  targetRect: NodeRect,
  isUpstream: boolean
): string {
  // source: right edge if downstream, left edge if upstream
  const sx = isUpstream
    ? sourceRect.x
    : sourceRect.x + sourceRect.width;
  const sy = sourceRect.y + sourceRect.height / 2;

  const tx = isUpstream
    ? targetRect.x + targetRect.width
    : targetRect.x;
  const ty = targetRect.y + targetRect.height / 2;

  const cp = Math.abs(tx - sx) * 0.45;

  const c1x = isUpstream ? sx - cp : sx + cp;
  const c2x = isUpstream ? tx + cp : tx - cp;

  return `M ${sx} ${sy} C ${c1x} ${sy} ${c2x} ${ty} ${tx} ${ty}`;
}

// ============= FLOW NODE CARD =============
interface FlowNodeCardProps {
  node: GraphNodeType;
  rect: NodeRect;
  isFocus: boolean;
  isConnected: boolean;
  isDimmed: boolean;
  onClick: (id: string) => void;
}

function FlowNodeCard({ node, rect, isFocus, isConnected, isDimmed, onClick }: FlowNodeCardProps) {
  const cfg = getNodeTypeConfig(node.type);
  const label = node.label ?? node.path.split('/').pop() ?? node.id;
  const shortPath = node.path.split('/').slice(-2).join('/');

  return (
    <div
      onClick={() => onClick(node.id)}
      title={node.path}
      style={{
        position: 'absolute',
        left: rect.x,
        top: rect.y,
        width: rect.width,
        height: rect.height,
        boxSizing: 'border-box',
        cursor: 'pointer',
        borderRadius: 10,
        border: `2px solid ${isFocus ? cfg.color : isConnected ? cfg.border : '#2d3748'}`,
        background: isFocus
          ? `linear-gradient(135deg, ${cfg.bg}ee, #0f172aee)`
          : isDimmed
          ? '#0d1520aa'
          : '#141c2bee',
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'center',
        padding: '8px 12px',
        gap: 4,
        transition: 'all 0.18s ease',
        boxShadow: isFocus
          ? `0 0 0 3px ${cfg.color}60, 0 4px 24px ${cfg.color}30`
          : isConnected
          ? `0 2px 12px #00000060`
          : 'none',
        opacity: isDimmed ? 0.35 : 1,
        userSelect: 'none',
        backdropFilter: 'blur(6px)',
      }}
    >
      {/* Header: icon + type badge */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
        <span style={{ color: cfg.color, flexShrink: 0 }}>
          <cfg.Icon size={13} />
        </span>
        <span style={{
          fontSize: 10,
          fontWeight: 600,
          letterSpacing: '0.06em',
          textTransform: 'uppercase',
          color: cfg.color,
          opacity: 0.85,
        }}>
          {node.type ?? 'FILE'}
        </span>
        {isFocus && (
          <span style={{
            marginLeft: 'auto',
            fontSize: 9,
            fontWeight: 700,
            letterSpacing: '0.08em',
            textTransform: 'uppercase',
            color: cfg.color,
            background: `${cfg.color}22`,
            border: `1px solid ${cfg.color}55`,
            borderRadius: 4,
            padding: '1px 5px',
          }}>
            Focus
          </span>
        )}
      </div>

      {/* Label */}
      <div style={{
        fontSize: 13,
        fontWeight: 600,
        color: isFocus ? '#f1f5f9' : isConnected ? '#e2e8f0' : '#94a3b8',
        whiteSpace: 'nowrap',
        overflow: 'hidden',
        textOverflow: 'ellipsis',
        lineHeight: 1.3,
      }}>
        {label}
      </div>

      {/* Path */}
      <div style={{
        fontSize: 10,
        color: '#475569',
        whiteSpace: 'nowrap',
        overflow: 'hidden',
        textOverflow: 'ellipsis',
      }}>
        {shortPath}
      </div>
    </div>
  );
}

// ============= COLUMN HEADER =============
function ColumnHeader({ colIndex, x, nodeCount }: { colIndex: number; x: number; nodeCount: number }) {
  const label =
    colIndex === 0
      ? 'Focus'
      : colIndex < 0
      ? `${-colIndex} level${-colIndex > 1 ? 's' : ''} upstream`
      : `${colIndex} level${colIndex > 1 ? 's' : ''} downstream`;

  const color =
    colIndex === 0
      ? '#60a5fa'
      : colIndex < 0
      ? '#a78bfa'
      : '#34d399';

  return (
    <div
      style={{
        position: 'absolute',
        left: x,
        top: -52,
        width: COLUMN_WIDTH,
        textAlign: 'center',
        fontSize: 11,
        fontWeight: 600,
        color,
        letterSpacing: '0.05em',
        textTransform: 'uppercase',
        pointerEvents: 'none',
      }}
    >
      {label}
      <div style={{ fontSize: 10, fontWeight: 400, color: '#475569', marginTop: 2 }}>
        {nodeCount} node{nodeCount !== 1 ? 's' : ''}
      </div>
    </div>
  );
}

// ============= MAIN FLOW CANVAS =============
export interface FlowCanvasProps {
  nodes: GraphNodeType[];
  edges: GraphEdgeType[];
  focusNodeId: string | null;
  onNodeClick: (id: string) => void;
}

export function FlowCanvas({ nodes, edges, focusNodeId, onNodeClick }: FlowCanvasProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [hoveredId, setHoveredId] = useState<string | null>(null);

  // Build columns and rects
  const { columns, rects, rectMap } = useMemo(() => {
    if (!focusNodeId) return { columns: [], rects: [], rectMap: new Map<string, NodeRect>() };
    const cols = buildFlowColumns(nodes, edges, focusNodeId);
    const r = computePositions(cols);
    const rm = new Map(r.map((rc) => [rc.id, rc]));
    return { columns: cols, rects: r, rectMap: rm };
  }, [nodes, edges, focusNodeId]);

  // Compute canvas bounding box
  const { canvasWidth, canvasHeight, offsetX, offsetY } = useMemo(() => {
    if (rects.length === 0) return { canvasWidth: 0, canvasHeight: 0, offsetX: 0, offsetY: 0 };
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    rects.forEach((r) => {
      minX = Math.min(minX, r.x);
      maxX = Math.max(maxX, r.x + r.width);
      minY = Math.min(minY, r.y);
      maxY = Math.max(maxY, r.y + r.height);
    });
    const pad = 80;
    const headerPad = 80;
    return {
      canvasWidth: maxX - minX + pad * 2,
      canvasHeight: maxY - minY + pad * 2 + headerPad,
      offsetX: -minX + pad,
      offsetY: -minY + pad + headerPad,
    };
  }, [rects]);

  // Scroll focus node into view on change
  useEffect(() => {
    if (!containerRef.current || !focusNodeId) return;
    const focusRect = rectMap.get(focusNodeId);
    if (!focusRect) return;
    const cx = offsetX + focusRect.x + focusRect.width / 2;
    const container = containerRef.current;
    const targetScroll = cx - container.clientWidth / 2;
    container.scrollTo({ left: targetScroll, behavior: 'smooth' });
  }, [focusNodeId, offsetX, rectMap]);

  // Build visible edges (only between nodes in the layout)
  const visibleEdges = useMemo(() => {
    const assignedIds = new Set(rects.map((r) => r.id));
    return edges.filter(
      (e) => assignedIds.has(e.source) && assignedIds.has(e.target)
    );
  }, [edges, rects]);

  // Connected neighbours of hovered / focus
  const connectedIds = useMemo(() => {
    const active = hoveredId ?? focusNodeId;
    if (!active) return new Set<string>();
    const s = new Set<string>([active]);
    visibleEdges.forEach((e) => {
      if (e.source === active) s.add(e.target);
      if (e.target === active) s.add(e.source);
    });
    return s;
  }, [hoveredId, focusNodeId, visibleEdges]);

  const nodeMap = useMemo(() => new Map(nodes.map((n) => [n.id, n])), [nodes]);

  if (!focusNodeId) {
    return (
      <div style={{
        width: '100%',
        height: '100%',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        color: '#475569',
        gap: 12,
        fontFamily: 'Inter, system-ui, sans-serif',
      }}>
        <GitBranch size={40} style={{ opacity: 0.3 }} />
        <div style={{ fontSize: 16, fontWeight: 600, color: '#64748b' }}>No focus node selected</div>
        <div style={{ fontSize: 13, color: '#475569' }}>Click a node in the Graph view first, then switch to Flow</div>
      </div>
    );
  }

  return (
    <div
      ref={containerRef}
      style={{
        width: '100%',
        height: '100%',
        overflowX: 'auto',
        overflowY: 'auto',
        background: '#0B1118',
        position: 'relative',
        fontFamily: 'Inter, system-ui, sans-serif',
      }}
    >
      {/* Inner canvas — sized to content */}
      <div style={{
        position: 'relative',
        width: canvasWidth,
        height: canvasHeight,
        minWidth: '100%',
        minHeight: '100%',
      }}>

        {/* SVG edge layer */}
        <svg
          style={{
            position: 'absolute',
            top: 0,
            left: 0,
            width: canvasWidth,
            height: canvasHeight,
            pointerEvents: 'none',
            zIndex: 0,
          }}
        >
          <defs>
            <marker
              id="flow-arrow"
              markerWidth="8"
              markerHeight="8"
              refX="7"
              refY="3"
              orient="auto"
            >
              <path d="M 0 0 L 8 3 L 0 6 Z" fill="#475569" />
            </marker>
            <marker
              id="flow-arrow-highlight"
              markerWidth="8"
              markerHeight="8"
              refX="7"
              refY="3"
              orient="auto"
            >
              <path d="M 0 0 L 8 3 L 0 6 Z" fill="#60a5fa" />
            </marker>
          </defs>

          {visibleEdges.map((edge) => {
            const srcRect = rectMap.get(edge.source);
            const tgtRect = rectMap.get(edge.target);
            if (!srcRect || !tgtRect) return null;

            // Offset rects by canvas offset
            const sr: NodeRect = { ...srcRect, x: srcRect.x + offsetX, y: srcRect.y + offsetY };
            const tr: NodeRect = { ...tgtRect, x: tgtRect.x + offsetX, y: tgtRect.y + offsetY };

            const isUpstream = srcRect.colIndex > tgtRect.colIndex;
            const path = buildEdgePath(sr, tr, isUpstream);

            const active = hoveredId ?? focusNodeId;
            const isHighlighted = active ? (edge.source === active || edge.target === active) : false;
            const isDimmed = active ? !isHighlighted : false;

            return (
              <path
                key={edge.id}
                d={path}
                fill="none"
                stroke={isHighlighted ? '#60a5fa' : '#2d3748'}
                strokeWidth={isHighlighted ? 2 : 1.5}
                strokeOpacity={isDimmed ? 0.15 : isHighlighted ? 0.9 : 0.45}
                markerEnd={`url(#${isHighlighted ? 'flow-arrow-highlight' : 'flow-arrow'})`}
                style={{ transition: 'stroke-opacity 0.2s, stroke 0.2s' }}
              />
            );
          })}
        </svg>

        {/* Column header labels */}
        {columns.map((col) => {
          const colX = (rectMap.get(col.nodeIds[0])?.x ?? 0) + offsetX;
          return (
            <ColumnHeader
              key={col.colIndex}
              colIndex={col.colIndex}
              x={colX}
              nodeCount={col.nodeIds.length}
            />
          );
        })}

        {/* Column vertical dividers (subtle) */}
        {columns.map((col, i) => {
          if (i === 0) return null;
          const colX = (rectMap.get(col.nodeIds[0])?.x ?? 0) + offsetX - COLUMN_GAP / 2;
          return (
            <div
              key={`divider-${col.colIndex}`}
              style={{
                position: 'absolute',
                left: colX,
                top: 40,
                width: 1,
                height: canvasHeight - 60,
                background: 'linear-gradient(to bottom, transparent, #1e293b55, transparent)',
                pointerEvents: 'none',
              }}
            />
          );
        })}

        {/* Node cards layer */}
        {rects.map((rect) => {
          const node = nodeMap.get(rect.id);
          if (!node) return null;
          const isFocus = rect.id === focusNodeId;
          const isConnected = connectedIds.has(rect.id);
          const isDimmed = !isConnected && (hoveredId !== null || false);
          return (
            <FlowNodeCard
              key={rect.id}
              node={node}
              rect={{ ...rect, x: rect.x + offsetX, y: rect.y + offsetY }}
              isFocus={isFocus}
              isConnected={isConnected}
              isDimmed={isDimmed}
              onClick={onNodeClick}
            />
          );
        })}
      </div>

      {/* Legend overlay */}
      <div style={{
        position: 'sticky',
        bottom: 16,
        left: '50%',
        transform: 'translateX(-50%)',
        display: 'flex',
        alignItems: 'center',
        gap: 20,
        padding: '6px 20px',
        borderRadius: 999,
        background: 'rgba(15,23,42,0.92)',
        border: '1px solid #1e293b',
        backdropFilter: 'blur(12px)',
        fontSize: 11,
        color: '#64748b',
        pointerEvents: 'none',
        width: 'max-content',
        zIndex: 50,
      }}>
        <span style={{ color: '#a78bfa' }}>← Upstream (imports this)</span>
        <span style={{ color: '#60a5fa', fontWeight: 700 }}>● Focus</span>
        <span style={{ color: '#34d399' }}>Downstream (imported by this) →</span>
        <span style={{ color: '#475569' }}>· Click any node to re-focus</span>
      </div>
    </div>
  );
}

FlowCanvas.displayName = 'FlowCanvas';
