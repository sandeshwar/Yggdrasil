import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import ReactFlow, {
  Background,
  Controls,
  MiniMap,
  Panel,
  type Node,
  type Edge,
  useReactFlow,
  ReactFlowProvider,
  getBezierPath,
  MarkerType
} from 'reactflow';
import 'reactflow/dist/style.css';
import { cn } from '../lib/utils';
import { computeLayout, compute3DLayout } from '../lib/layout';
import { detectNodeType } from '../lib/nodeTypeDetector';
import type { GraphNodeType, GraphEdgeType, LayoutAlgorithm } from '../../shared/types';
import { ComponentNode, HookNode, PageNode, UtilityNode, StyleNode, TestNode, TypeNode, BaseCustomNode } from './nodes';
import { AnimatedEdge, ImportEdge, CallEdge, RenderEdge, ExtendEdge } from './edges';

// ============= CUSTOM NODE TYPES =============
const nodeTypes = {
  component: ComponentNode,
  hook: HookNode,
  page: PageNode,
  utility: UtilityNode,
  style: StyleNode,
  test: TestNode,
  type: TypeNode,
  base: BaseCustomNode
};

// ============= CUSTOM EDGE TYPES =============
const edgeTypes = {
  animated: AnimatedEdge,
  imports: ImportEdge,
  calls: CallEdge,
  render: RenderEdge,
  extends: ExtendEdge
};

// ============= GRAPH VIEW COMPONENT (INNER) =============
interface GraphViewProps {
  nodes: GraphNodeType[];
  edges: GraphEdgeType[];
  layoutAlgorithm: LayoutAlgorithm;
  selectedIds: Set<string>;
  onNodeClick: (id: string) => void;
  onNodeDoubleClick: (id: string) => void;
  onInit?: (instance: any) => void;
  cyclicNodeIds?: Set<string>;
}

function GraphViewInner({
  nodes,
  edges,
  layoutAlgorithm,
  selectedIds,
  onNodeClick,
  onNodeDoubleClick,
  onInit,
  cyclicNodeIds = new Set()
}: GraphViewProps) {
  const { fitView, zoomIn, zoomOut, setCenter } = useReactFlow();
  const [isInitialized, setIsInitialized] = useState(false);

  // Compute node positions based on layout algorithm
  const { rfNodes, rfEdges } = useMemo(() => {
    // Detect node types
    const nodesWithTypes = nodes.map((node) => ({
      ...node,
      type: detectNodeType(node.path)
    }));

    // Compute layout - let the layout function determine canvas size
    const layout = computeLayout(layoutAlgorithm, nodesWithTypes, edges, {
      // Let layout use defaults based on node count
    });

    // Create React Flow nodes
    const nodeMap = new Map(nodes.map((n) => [n.id, n]));
    const rfNodes: Node[] = layout.map((pos) => {
      const node = nodeMap.get(pos.id)!;
      const nodeType = node.type ?? 'FILE';
      const isCyclic = cyclicNodeIds.has(node.id);

      // Determine node component type
      let componentType = 'base';
      if (nodeType === 'COMPONENT') componentType = 'component';
      else if (nodeType === 'HOOK') componentType = 'hook';
      else if (nodeType === 'PAGE') componentType = 'page';
      else if (nodeType === 'UTILITY') componentType = 'utility';
      else if (nodeType === 'STYLE') componentType = 'style';
      else if (nodeType === 'TEST') componentType = 'test';
      else if (nodeType === 'TYPE' || nodeType === 'ENUM') componentType = 'type';

      return {
        id: node.id,
        type: componentType,
        position: { x: pos.x, y: pos.y },
        data: {
          label: node.label,
          path: node.path,
          type: nodeType,
          lines: node.lines,
          imports: node.imports,
          importedBy: node.importedBy,
          isCyclic
        },
        selected: selectedIds.has(node.id)
      };
    });

    // Create React Flow edges
    const edgeMap = new Map(edges.map((e) => [e.id, e]));
    const visibleNodeIds = new Set(nodes.map((n) => n.id));

    const rfEdges: Edge[] = edges
      .filter((e) => visibleNodeIds.has(e.source) && visibleNodeIds.has(e.target))
      .map((edge) => ({
        id: edge.id,
        source: edge.source,
        target: edge.target,
        type: 'imports',
        animated: selectedIds.size > 0 &&
                 (selectedIds.has(edge.source) || selectedIds.has(edge.target)),
        style: {
          stroke: '#64748b',
          strokeWidth: selectedIds.has(edge.source) || selectedIds.has(edge.target) ? 2 : 1.5,
          opacity: 0.6
        },
        markerEnd: {
          type: MarkerType.ArrowClosed,
          color: '#64748b',
          width: 15,
          height: 15
        }
      }));

    return { rfNodes, rfEdges };
  }, [nodes, edges, layoutAlgorithm, selectedIds]);

  // Fit view when layout changes
  useEffect(() => {
    if (isInitialized && rfNodes.length > 0) {
      const timer = setTimeout(() => {
        fitView({ padding: 0.15, duration: 300, minZoom: 0.1, maxZoom: 1 });
      }, 50);
      return () => clearTimeout(timer);
    }
  }, [layoutAlgorithm, rfNodes.length, isInitialized, fitView]);

  // Initial fit view
  useEffect(() => {
    if (!isInitialized && rfNodes.length > 0) {
      setIsInitialized(true);
      const timer = setTimeout(() => {
        fitView({ padding: 0.15, minZoom: 0.1, maxZoom: 1 });
      }, 100);
      return () => clearTimeout(timer);
    }
  }, [rfNodes.length, isInitialized, fitView]);

  const handleNodeClick = useCallback((_event: React.MouseEvent, node: Node) => {
    onNodeClick(node.id);
  }, [onNodeClick]);

  const handleNodeDoubleClick = useCallback((_event: React.MouseEvent, node: Node) => {
    onNodeDoubleClick(node.id);
  }, [onNodeDoubleClick]);

  return (
    <ReactFlow
      nodes={rfNodes}
      edges={rfEdges}
      nodeTypes={nodeTypes}
      edgeTypes={edgeTypes}
      onNodeClick={handleNodeClick}
      onNodeDoubleClick={handleNodeDoubleClick}
      onInit={onInit}
      fitView
      fitViewOptions={{ padding: 0.2 }}
      proOptions={{ hideAttribution: true }}
      minZoom={0.1}
      maxZoom={2}
      defaultEdgeOptions={{
        animated: false,
        style: { stroke: '#64748b', strokeWidth: 1.5 }
      }}
    >
      <Background
        color="#1e293b"
        gap={16}
        size={1}
        style={{ backgroundColor: '#0B1118' }}
      />
      <Controls
        className="!bg-[#1e293b] !border-[#475569]"
        showZoom={true}
        showFitView={true}
        showInteractive={true}
      />
      {/* TODO: Make minimap draggable while preserving its ability to control the main graph
       * Currently, any wrapper or positioning applied to MiniMap breaks its click/drag interaction.
       * The minimap displays correctly and responds to zoom/pan from the main graph, but users cannot
       * click/drag inside the minimap to navigate the main graph view.
       */}
      <MiniMap
        nodeColor={(node) => {
          const type = node.data?.type ?? 'FILE';
          switch (type) {
            case 'COMPONENT': return '#3b82f6';
            case 'HOOK': return '#a855f7';
            case 'PAGE': return '#22c55e';
            case 'UTILITY': return '#64748b';
            case 'STYLE': return '#ec4899';
            case 'TEST': return '#f59e0b';
            case 'TYPE': return '#06b6d4';
            default: return '#64748b';
          }
        }}
        className="!bg-[#1e293b] !border-[#475569]"
        maskColor="rgba(15, 23, 42, 0.6)"
      />

      {/* Layout indicator */}
      <Panel position="top-right" className="!bg-transparent !border-none">
        <div className="px-3 py-1.5 rounded-full bg-[#3b82f620] backdrop-blur-sm border border-[#3b82f650]">
          <span className="text-sm font-medium text-[#60a5fa]">2D View</span>
        </div>
      </Panel>

      {/* Node count indicator */}
      {rfNodes.length > 0 && (
        <Panel position="top-left" className="!bg-transparent !border-none">
          <div className="px-3 py-1.5 rounded-lg bg-[#1e293b80] backdrop-blur-sm border border-[#47556950]">
            <span className="text-xs text-[#94a3b8]">
              {rfNodes.length} nodes · {rfEdges.length} edges
            </span>
          </div>
        </Panel>
      )}
    </ReactFlow>
  );
}

// ============= MAIN CANVAS2D COMPONENT =============
interface Canvas2DProps {
  nodes: GraphNodeType[];
  edges: GraphEdgeType[];
  layoutAlgorithm: LayoutAlgorithm;
  selectedIds: Set<string>;
  onNodeClick: (id: string) => void;
  onNodeDoubleClick: (id: string) => void;
  onInit?: (instance: any) => void;
  onFitView?: () => void;
  cyclicNodeIds?: Set<string>;
}

export function Canvas2D({
  nodes,
  edges,
  layoutAlgorithm,
  selectedIds,
  onNodeClick,
  onNodeDoubleClick,
  onInit,
  onFitView,
  cyclicNodeIds = new Set()
}: Canvas2DProps) {
  return (
    <div className="w-full h-full relative">
      <ReactFlowProvider>
        <GraphViewInner
          nodes={nodes}
          edges={edges}
          layoutAlgorithm={layoutAlgorithm}
          selectedIds={selectedIds}
          onNodeClick={onNodeClick}
          onNodeDoubleClick={onNodeDoubleClick}
          onInit={onInit}
          cyclicNodeIds={cyclicNodeIds}
        />
      </ReactFlowProvider>
    </div>
  );
}

Canvas2D.displayName = 'Canvas2D';
