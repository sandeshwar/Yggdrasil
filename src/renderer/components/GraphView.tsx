import { useMemo } from 'react';
import ReactFlow, { Background, Controls, type Edge, type Node } from 'reactflow';
import 'reactflow/dist/style.css';
import type { GraphEdgeType, GraphNodeType } from '../../shared/types';

type Props = {
  nodes: GraphNodeType[];
  edges: GraphEdgeType[];
  selectedId: string | null;
  onSelect: (id: string) => void;
};

export function GraphView({ nodes, edges, selectedId, onSelect }: Props) {
  const rfNodes: Node[] = useMemo(
    () =>
      nodes.map((node, index) => ({
        id: node.id,
        data: { label: node.label },
        position: { x: (index % 8) * 200, y: Math.floor(index / 8) * 120 },
        style: {
          border: selectedId === node.id ? '2px solid #0ea5e9' : '1px solid #475569',
          background: '#1e293b',
          color: '#e2e8f0',
          borderRadius: 8,
          padding: 8
        }
      })),
    [nodes, selectedId]
  );

  const rfEdges: Edge[] = useMemo(
    () =>
      edges.map((edge) => ({
        id: edge.id,
        source: edge.source,
        target: edge.target,
        animated: false,
        style: { stroke: '#64748b' }
      })),
    [edges]
  );

  return (
    <ReactFlow
      nodes={rfNodes}
      edges={rfEdges}
      fitView
      onNodeClick={(_event, node) => onSelect(node.id)}
      proOptions={{ hideAttribution: true }}
    >
      <Background color="#334155" gap={16} />
      <Controls />
    </ReactFlow>
  );
}
