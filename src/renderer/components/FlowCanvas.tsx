import { useCallback, useEffect, useState, useRef } from 'react';
import ReactFlow, {
  Background,
  Controls,
  MiniMap,
  Handle,
  Connection,
  Position,
  MarkerType,
  type Node,
  type Edge,
} from 'reactflow';
import 'reactflow/dist/style.css';
import { Code2, GitBranch, FileCode, Wrench, Palette, TestTube, Braces, File } from 'lucide-react';
import type { GraphNodeType, GraphEdgeType } from '../../shared/types';
import { useGraphStore } from '../store/useGraphStore';

// ============= CONSTANTS =============
const NODE_WIDTH = 180;
const NODE_HEIGHT = 70;
const HORIZONTAL_SPACING = 150;
const VERTICAL_SPACING = 80;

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

// ============= CUSTOM NODE COMPONENT =============
interface CustomNodeData {
  label: string;
  path: string;
  nodeType: string;
  isExpanded: boolean;
  isConnected: boolean;
  onToggle: () => void;
  hiddenConnectionCount: number;
  isShaking?: boolean;
}

function CustomNode({ data }: { data: CustomNodeData }) {
  const cfg = getNodeTypeConfig(data.nodeType);
  const fileName = data.path.split('/').pop() ?? data.path;
  const shortPath = data.path.split('/').slice(-2).join('/');

  return (
    <div
      onClick={data.onToggle}
      style={{
        width: NODE_WIDTH,
        height: NODE_HEIGHT,
        background: data.isConnected ? '#141c2bee' : '#0d1520aa',
        border: `2px solid ${data.isConnected ? cfg.border : '#2d3748'}`,
        borderRadius: 8,
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'center',
        padding: '8px 12px',
        gap: 4,
        boxShadow: data.isExpanded
          ? `0 0 12px ${cfg.color}66, 0 0 24px ${cfg.color}33, 0 2px 8px #00000040`
          : data.isConnected ? `0 2px 8px #00000040` : 'none',
        opacity: data.isConnected ? 1 : 0.4,
        transition: 'all 0.2s ease',
        cursor: 'pointer',
        position: 'relative',
        animation: data.isShaking ? 'shake 0.5s ease-in-out' : 'none',
      }}
    >
      {/* Handle for incoming connections (left side) */}
      <Handle
        type="target"
        position={Position.Left}
        style={{
          background: cfg.color,
          width: 8,
          height: 8,
          border: '2px solid #fff',
        }}
      />

      {/* Handle for outgoing connections (right side) */}
      <Handle
        type="source"
        position={Position.Right}
        style={{
          background: cfg.color,
          width: 8,
          height: 8,
          border: '2px solid #fff',
        }}
      />

      {/* Type badge */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
        {data.hiddenConnectionCount > 0 && (
          <span style={{
            position: 'absolute',
            top: -6,
            right: -6,
            background: '#ef4444',
            color: '#fff',
            fontSize: 10,
            fontWeight: 700,
            borderRadius: 999,
            minWidth: 18,
            height: 18,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '0 5px',
            boxShadow: '0 2px 4px rgba(0,0,0,0.3)',
            zIndex: 10,
          }}>
            {data.hiddenConnectionCount}
          </span>
        )}
        <span style={{ color: cfg.color, flexShrink: 0 }}>
          <cfg.Icon size={12} />
        </span>
        <span style={{
          fontSize: 10,
          fontWeight: 600,
          color: cfg.color,
          opacity: 0.85,
          textTransform: 'uppercase',
          letterSpacing: '0.05em',
        }}>
          {data.nodeType ?? 'FILE'}
        </span>
        {data.isExpanded && (
          <span style={{
            marginLeft: 'auto',
            fontSize: 10,
            color: '#4ade80',
            fontWeight: 600,
          }}>
            ●
          </span>
        )}
      </div>

      {/* File name */}
      <div style={{
        fontSize: 13,
        fontWeight: 600,
        color: data.isConnected ? '#e2e8f0' : '#94a3b8',
        whiteSpace: 'nowrap',
        overflow: 'hidden',
        textOverflow: 'ellipsis',
      }}>
        {fileName}
      </div>

      {/* Path */}
      <div style={{
        fontSize: 9,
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

const nodeTypes = {
  customNode: CustomNode,
};

// ============= LAYOUT FUNCTIONS =============

/**
 * Build upstream and downstream adjacency maps
 */
function buildAdjacencyMaps(edges: GraphEdgeType[]) {
  const downstreamMap = new Map<string, string[]>();
  const upstreamMap = new Map<string, string[]>();

  edges.forEach(e => {
    if (!downstreamMap.has(e.source)) downstreamMap.set(e.source, []);
    if (!downstreamMap.has(e.target)) downstreamMap.set(e.target, []);
    if (!upstreamMap.has(e.source)) upstreamMap.set(e.source, []);
    if (!upstreamMap.has(e.target)) upstreamMap.set(e.target, []);

    downstreamMap.get(e.source)!.push(e.target);
    upstreamMap.get(e.target)!.push(e.source);
  });

  return { downstreamMap, upstreamMap };
}

/**
 * Calculate the visible nodes and their positions based on:
 * - rootNodeId: the anchor file from sidebar
 * - expandedNodeIds: nodes that have been clicked to show their connections
 */
function calculateFlowLayout(
  rootNodeId: string | null,
  expandedNodeIds: Set<string>,
  allNodes: GraphNodeType[],
  allEdges: GraphEdgeType[]
): { nodes: Node<CustomNodeData>[]; edges: Edge[] } {
  if (!rootNodeId || !allNodes.find(n => n.id === rootNodeId)) {
    return { nodes: [], edges: [] };
  }

  const nodeMap = new Map(allNodes.map(n => [n.id, n]));
  const { downstreamMap, upstreamMap } = buildAdjacencyMaps(allEdges);

  const reactFlowNodes: Node<CustomNodeData>[] = [];
  const reactFlowEdges: Edge[] = [];
  const placedNodeIds = new Set<string>();

  // Helper to add a node at a position
  const addNode = (
    nodeId: string,
    x: number,
    y: number,
    isExpanded: boolean
  ) => {
    if (placedNodeIds.has(nodeId)) return null;

    const node = nodeMap.get(nodeId);
    if (!node) return null;

    placedNodeIds.add(nodeId);

    reactFlowNodes.push({
      id: nodeId,
      type: 'customNode',
      position: { x, y },
      data: {
        label: node.label ?? node.path.split('/').pop() ?? node.id,
        path: node.path,
        nodeType: node.type ?? 'FILE',
        isExpanded,
        isConnected: true,
        onToggle: () => {}, // Will be set by the component
        hiddenConnectionCount: 0, // Will be calculated after all nodes placed
      },
      sourcePosition: Position.Right,
      targetPosition: Position.Left,
    });

    return node;
  };

  // Helper to add an edge
  const addFlowEdge = (source: string, target: string) => {
    const edgeKey = `${source}-${target}`;
    const edgeKeyReverse = `${target}-${source}`;

    // Avoid duplicate edges
    if (reactFlowEdges.some(e => e.id === edgeKey || e.id === edgeKeyReverse)) {
      return;
    }

    // Create minimal edge - let defaultEdgeOptions handle styling
    reactFlowEdges.push({
      id: edgeKey,
      source,
      target,
    });
  };

  // Helper to add connection lines between nodes
  const addConnections = (nodeId: string) => {
    // Add downstream edges
    const downstream = downstreamMap.get(nodeId) ?? [];
    downstream.forEach(targetId => {
      if (placedNodeIds.has(targetId)) {
        addFlowEdge(nodeId, targetId);
      }
    });

    // Add upstream edges
    const upstream = upstreamMap.get(nodeId) ?? [];
    upstream.forEach(sourceId => {
      if (placedNodeIds.has(sourceId)) {
        addFlowEdge(sourceId, nodeId);
      }
    });
  };

  // ============= STEP 1: Place root node at center-left =============
  const rootX = 100;
  const rootY = 300;
  addNode(rootNodeId, rootX, rootY, expandedNodeIds.has(rootNodeId));

  // ============= STEP 2: Expand root node's immediate connections =============
  // Show both upstream and downstream for root (always visible)
  if (expandedNodeIds.has(rootNodeId)) {
    const downstream = downstreamMap.get(rootNodeId) ?? [];
    const upstream = upstreamMap.get(rootNodeId) ?? [];

    // Position downstream nodes to the right
    downstream.forEach((targetId, i) => {
      const offset = (i - (downstream.length - 1) / 2) * (NODE_HEIGHT + VERTICAL_SPACING);
      const addedNode = addNode(targetId, rootX + NODE_WIDTH + HORIZONTAL_SPACING, rootY + offset, expandedNodeIds.has(targetId));
      if (addedNode) {
        addFlowEdge(rootNodeId, targetId);
      }
    });

    // Position upstream nodes to the left
    upstream.forEach((sourceId, i) => {
      const offset = (i - (upstream.length - 1) / 2) * (NODE_HEIGHT + VERTICAL_SPACING);
      const addedNode = addNode(sourceId, rootX - NODE_WIDTH - HORIZONTAL_SPACING, rootY + offset, expandedNodeIds.has(sourceId));
      if (addedNode) {
        addFlowEdge(sourceId, rootNodeId);
      }
    });
  }

  // ============= STEP 3: Expand other expanded nodes =============
  // For each expanded node (except root), show its children
  for (const expandedId of expandedNodeIds) {
    if (expandedId === rootNodeId) continue;
    if (!placedNodeIds.has(expandedId)) continue;

    // Find the parent that caused this node to be visible
    // This determines which side we expand to
    const parentNode = reactFlowNodes.find(n =>
      downstreamMap.get(n.id)?.includes(expandedId) ||
      upstreamMap.get(n.id)?.includes(expandedId)
    );

    if (!parentNode) continue;

    const downstream = downstreamMap.get(expandedId) ?? [];
    const upstream = upstreamMap.get(expandedId) ?? [];

    // Expand downstream (to the right)
    downstream.forEach((targetId, i) => {
      if (placedNodeIds.has(targetId)) {
        addFlowEdge(expandedId, targetId);
        return;
      }

      // Position relative to parent node
      const verticalOffset = (i - (downstream.length - 1) / 2) * (NODE_HEIGHT + VERTICAL_SPACING);
      addNode(
        targetId,
        parentNode.position.x + NODE_WIDTH + HORIZONTAL_SPACING * 2,
        parentNode.position.y + verticalOffset,
        expandedNodeIds.has(targetId)
      );
      addFlowEdge(expandedId, targetId);
    });

    // Expand upstream (to the left)
    upstream.forEach((sourceId, i) => {
      if (placedNodeIds.has(sourceId)) {
        addFlowEdge(sourceId, expandedId);
        return;
      }

      // Skip if this is the node that led us here (avoid back-edge)
      if (sourceId === parentNode.id) return;

      const verticalOffset = (i - (upstream.length - 1) / 2) * (NODE_HEIGHT + VERTICAL_SPACING);
      addNode(
        sourceId,
        parentNode.position.x - NODE_WIDTH - HORIZONTAL_SPACING * 2,
        parentNode.position.y + verticalOffset,
        expandedNodeIds.has(sourceId)
      );
      addFlowEdge(sourceId, expandedId);
    });
  }

  // ============= STEP 4: 2-Level Deep Expansion =============
  // For each expanded node, also show its children's connections (level 2)
  // This creates a deeper tree view automatically
  const nodesToExpandFurther: string[] = [];

  // Collect all visible nodes that should have their children expanded (level 2)
  for (const expandedId of expandedNodeIds) {
    if (!placedNodeIds.has(expandedId)) continue;

    const downstream = downstreamMap.get(expandedId) ?? [];
    const upstream = upstreamMap.get(expandedId) ?? [];

    // Add downstream children for level 2 expansion
    downstream.forEach(targetId => {
      if (placedNodeIds.has(targetId)) {
        nodesToExpandFurther.push(targetId);
      }
    });

    // Add upstream children for level 2 expansion
    upstream.forEach(sourceId => {
      if (placedNodeIds.has(sourceId)) {
        nodesToExpandFurther.push(sourceId);
      }
    });
  }

  // Now expand the level 2 nodes (children of expanded nodes)
  for (const nodeId of nodesToExpandFurther) {
    const expandedNode = reactFlowNodes.find(n => n.id === nodeId);
    if (!expandedNode) continue;

    const downstream = downstreamMap.get(nodeId) ?? [];
    const upstream = upstreamMap.get(nodeId) ?? [];

    // Expand downstream (to the right) - level 2
    downstream.forEach((targetId, i) => {
      if (placedNodeIds.has(targetId)) {
        addFlowEdge(nodeId, targetId);
        return;
      }

      const verticalOffset = (i - (downstream.length - 1) / 2) * (NODE_HEIGHT + VERTICAL_SPACING);
      addNode(
        targetId,
        expandedNode.position.x + NODE_WIDTH + HORIZONTAL_SPACING,
        expandedNode.position.y + verticalOffset,
        expandedNodeIds.has(targetId)
      );
      addFlowEdge(nodeId, targetId);
    });

    // Expand upstream (to the left) - level 2
    upstream.forEach((sourceId, i) => {
      if (placedNodeIds.has(sourceId)) {
        addFlowEdge(sourceId, nodeId);
        return;
      }

      const verticalOffset = (i - (upstream.length - 1) / 2) * (NODE_HEIGHT + VERTICAL_SPACING);
      addNode(
        sourceId,
        expandedNode.position.x - NODE_WIDTH - HORIZONTAL_SPACING,
        expandedNode.position.y + verticalOffset,
        expandedNodeIds.has(sourceId)
      );
      addFlowEdge(sourceId, nodeId);
    });
  }

  // Calculate hidden connection counts for each node
  // Hidden = total connections - visible connections
  reactFlowNodes.forEach(node => {
    const nodeId = node.id;
    const downstream = downstreamMap.get(nodeId) ?? [];
    const upstream = upstreamMap.get(nodeId) ?? [];
    const totalConnections = downstream.length + upstream.length;

    // Count visible connections (both endpoints in placedNodeIds)
    let visibleConnections = 0;
    downstream.forEach(targetId => {
      if (placedNodeIds.has(targetId)) visibleConnections++;
    });
    upstream.forEach(sourceId => {
      if (placedNodeIds.has(sourceId)) visibleConnections++;
    });

    node.data.hiddenConnectionCount = Math.max(0, totalConnections - visibleConnections);
  });

  return { nodes: reactFlowNodes, edges: reactFlowEdges };
}

// ============= MAIN FLOW CANVAS =============
export interface FlowCanvasProps {
  nodes: GraphNodeType[];
  edges: GraphEdgeType[];
  focusNodeId: string | null;
  onNodeClick: (id: string) => void;
  onExpandNode?: (id: string) => void;
  onCollapseNode?: (id: string) => void;
  expandedNodes?: Set<string>;
}

export function FlowCanvas({
  nodes,
  edges,
  focusNodeId,
  onNodeClick,
  onExpandNode,
  onCollapseNode,
  expandedNodes = new Set(),
}: FlowCanvasProps) {
  const [rfNodes, setRfNodes] = useState<Node<CustomNodeData>[]>([]);
  const [rfEdges, setRfEdges] = useState<Edge[]>([]);
  const [toast, setToast] = useState<{ message: string; visible: boolean } | null>(null);
  const [shakingNodeId, setShakingNodeId] = useState<string | null>(null);

  // Track previous state to detect when expansion adds no new nodes
  const previousStateRef = useRef<{
    rootNodeId: string | null;
    expandedSize: number;
    nodeCount: number;
  }>({ rootNodeId: null, expandedSize: 0, nodeCount: 0 });

  // Get the root node from store - this is the initial file clicked from sidebar
  const flowRootNodeId = useGraphStore(state => state.flowRootNodeId);

  // Handle node click - toggle expanded/collapsed
  // Use ref to avoid changing when expandedNodes changes
  const expandedNodesRef = useRef(expandedNodes);
  useEffect(() => {
    expandedNodesRef.current = expandedNodes;
  }, [expandedNodes]);

  const handleNodeToggle = useCallback((nodeId: string) => {
    const isExpanded = expandedNodesRef.current.has(nodeId);
    if (isExpanded) {
      onCollapseNode?.(nodeId);
    } else {
      onExpandNode?.(nodeId);
    }
  }, [onExpandNode, onCollapseNode]);

  // Separate effect for shake state - doesn't affect layout
  useEffect(() => {
    if (!shakingNodeId) {
      setRfNodes(prev => prev.map(node => ({
        ...node,
        data: { ...node.data, isShaking: false },
      })));
      return;
    }

    setRfNodes(prev => prev.map(node => ({
      ...node,
      data: { ...node.data, isShaking: node.id === shakingNodeId },
    })));

    const shakeTimer = setTimeout(() => setShakingNodeId(null), 500);
    return () => clearTimeout(shakeTimer);
  }, [shakingNodeId]);

  // Calculate nodes and edges based on root + expanded nodes
  useEffect(() => {
    const layout = calculateFlowLayout(flowRootNodeId, expandedNodes, nodes, edges);
    const nodesWithHandler = layout.nodes.map(node => ({
      ...node,
      data: {
        ...node.data,
        onToggle: () => handleNodeToggle(node.id),
        isShaking: false, // Set by separate effect
      },
    }));

    console.log('FlowCanvas: setting', nodesWithHandler.length, 'nodes and', layout.edges.length, 'edges');

    const currentRootNodeId = flowRootNodeId;
    const currentExpandedSize = expandedNodes.size;
    const currentNodeCount = nodesWithHandler.length;

    const prev = previousStateRef.current;

    // Detect if expansion resulted in no new nodes
    // Only check if:
    // 1. Root hasn't changed
    // 2. Expanded size increased (user clicked to expand)
    // 3. Node count stayed the same
    if (
      prev.rootNodeId === currentRootNodeId &&
      currentExpandedSize > prev.expandedSize &&
      currentNodeCount === prev.nodeCount &&
      prev.nodeCount > 0
    ) {
      // Expansion added no new nodes - trigger feedback
      const lastExpanded = Array.from(expandedNodes).pop() ?? null;
      setShakingNodeId(lastExpanded);
      setToast({ message: 'No new connections', visible: true });

      // Clear toast after 1.5 seconds
      const toastTimer = setTimeout(() => setToast(null), 1500);
      return () => clearTimeout(toastTimer);
    }

    // Update ref for next comparison
    previousStateRef.current = {
      rootNodeId: currentRootNodeId,
      expandedSize: currentExpandedSize,
      nodeCount: currentNodeCount,
    };

    setRfNodes(nodesWithHandler);
    setRfEdges(layout.edges);
  }, [flowRootNodeId, expandedNodes, nodes, edges, handleNodeToggle]);

  // Handle new connections (not used in read-only view)
  const onConnect = useCallback((connection: Connection) => {
    // Not used in read-only mode
  }, []);

  // Handle nodes/edges changes (required by ReactFlow)
  const onNodesChange = useCallback((changes: any) => {
    // Not used in read-only mode
  }, []);

  const onEdgesChange = useCallback((changes: any) => {
    // Not used in read-only mode
  }, []);

  // Empty state
  if (!flowRootNodeId || rfNodes.length === 0) {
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
        background: '#0B1118',
      }}>
        <GitBranch size={40} style={{ opacity: 0.3 }} />
        <div style={{ fontSize: 16, fontWeight: 600, color: '#64748b' }}>No file selected</div>
        <div style={{ fontSize: 13, color: '#475569' }}>Click a file from the sidebar to explore its relationships</div>
      </div>
    );
  }

  return (
    <div style={{ width: '100%', height: '100%', background: '#0B1118' }}>
      <ReactFlow
        nodes={rfNodes}
        edges={rfEdges}
        onNodesChange={onNodesChange}
        onEdgesChange={onEdgesChange}
        onConnect={onConnect}
        nodeTypes={nodeTypes}
        fitView
        fitViewOptions={{ padding: 0.2, maxZoom: 1 }}
        defaultViewport={{ x: 0, y: 0, zoom: 1 }}
        minZoom={0.2}
        maxZoom={2}
        style={{ background: '#0B1118' }}
        defaultEdgeOptions={{
          style: { stroke: '#60a5fa', strokeWidth: 2 },
          markerEnd: {
            type: MarkerType.ArrowClosed,
            color: '#60a5fa',
            width: 16,
            height: 16,
          },
        }}
        selectNodesOnDrag={false}
      >
        {/* Temporarily removed Background to debug edge visibility */}
        {/* <Background color="#1e293b" gap={16} /> */}
        <Controls />
        <MiniMap
          nodeColor={(node) => {
            const data = node.data as CustomNodeData;
            const cfg = getNodeTypeConfig(data.nodeType);
            return cfg.color;
          }}
          maskColor="rgba(0, 0, 0, 0.6)"
          style={{
            background: '#0f172a',
            border: '1px solid #1e293b',
          }}
        />
      </ReactFlow>

      {/* Toast notification */}
      {toast?.visible && (
        <div style={{
          position: 'absolute',
          top: 20,
          left: '50%',
          transform: 'translateX(-50%)',
          background: 'rgba(239, 68, 68, 0.95)',
          color: '#fff',
          padding: '10px 20px',
          borderRadius: 8,
          fontSize: 13,
          fontWeight: 600,
          boxShadow: '0 4px 12px rgba(0,0,0,0.3)',
          zIndex: 100,
          animation: 'fadeIn 0.3s ease-out',
        }}>
          {toast.message}
        </div>
      )}

      {/* Legend */}
      <div style={{
        position: 'absolute',
        bottom: 16,
        left: '50%',
        transform: 'translateX(-50%)',
        display: 'flex',
        alignItems: 'center',
        gap: 16,
        padding: '6px 16px',
        borderRadius: 999,
        background: 'rgba(15,23,42,0.92)',
        border: '1px solid #1e293b',
        fontSize: 11,
        color: '#64748b',
        pointerEvents: 'none',
        zIndex: 10,
      }}>
        <span style={{ color: '#60a5fa', fontWeight: 700 }}>● Click node to expand/collapse</span>
        <span style={{ color: '#4ade80', fontWeight: 700 }}>● = Expanded</span>
      </div>
    </div>
  );
}

FlowCanvas.displayName = 'FlowCanvas';
