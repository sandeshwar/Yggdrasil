import { forceSimulation, forceLink, forceManyBody, forceCenter, forceCollide, type SimulationNodeDatum, type SimulationLinkDatum } from 'd3-force';
import { hierarchy, tree, cluster } from 'd3-hierarchy';
import type { GraphNodeType, GraphEdgeType, LayoutAlgorithm, LayoutNode } from '../../shared/types';

// ============= FORCE-DIRECTED LAYOUT =============
interface ForceNode extends SimulationNodeDatum {
  id: string;
  x?: number;
  y?: number;
  fx?: number | null;
  fy?: number | null;
}

interface ForceLink extends SimulationLinkDatum<ForceNode> {
  source: string | ForceNode;
  target: string | ForceNode;
}

/**
 * Creates a force-directed layout using d3-force
 * Nodes position themselves based on their connections
 * Returns centered coordinates
 */
export function computeForceDirectedLayout(
  nodes: GraphNodeType[],
  edges: GraphEdgeType[],
  options: {
    width?: number;
    height?: number;
    nodeRadius?: number;
    linkDistance?: number;
    chargeStrength?: number;
    iterations?: number;
  } = {}
): LayoutNode[] {
  const nodeCount = nodes.length;
  const {
    width = Math.max(800, nodeCount * 150),
    height = Math.max(600, nodeCount * 100),
    nodeRadius = 60,
    linkDistance = Math.max(100, nodeCount * 20),
    chargeStrength = Math.max(-200, -nodeCount * 30),
    iterations = Math.max(100, nodeCount * 10)
  } = options;

  // Create simulation nodes - start at center
  const simNodes: ForceNode[] = nodes.map((node) => ({
    id: node.id,
    x: (Math.random() - 0.5) * 100,
    y: (Math.random() - 0.5) * 100
  }));

  // Create simulation links
  const nodeSet = new Set(simNodes.map((n) => n.id));
  const simLinks: ForceLink[] = edges
    .filter((e) => nodeSet.has(e.source) && nodeSet.has(e.target))
    .map((edge) => ({
      source: edge.source,
      target: edge.target
    }));

  // Run simulation
  const simulation = forceSimulation(simNodes)
    .force(
      'link',
      forceLink(simLinks)
        .id((d) => (d as ForceNode).id)
        .distance(linkDistance)
        .strength(0.5)
    )
    .force('charge', forceManyBody().strength(chargeStrength))
    .force('center', forceCenter(0, 0))
    .force('collide', forceCollide().radius(nodeRadius));

  // Run for specified iterations
  for (let i = 0; i < iterations; i++) {
    simulation.tick();
  }

  simulation.stop();

  return simNodes.map((node) => ({
    id: node.id,
    x: node.x ?? 0,
    y: node.y ?? 0
  }));
}

// ============= HIERARCHICAL LAYOUT =============
/**
 * Creates a hierarchical (tree) layout
 * Good for showing dependency hierarchies
 * Returns centered coordinates
 */
export function computeHierarchicalLayout(
  nodes: GraphNodeType[],
  edges: GraphEdgeType[],
  options: {
    width?: number;
    height?: number;
    nodeSize?: { width: number; height: number };
    direction?: 'horizontal' | 'vertical';
  } = {}
): LayoutNode[] {
  const nodeCount = nodes.length;
  const {
    width = Math.max(800, nodeCount * 150),
    height = Math.max(600, nodeCount * 100),
    nodeSize = { width: 180, height: 80 },
    direction = 'vertical'
  } = options;

  // Build adjacency map
  const childrenMap = new Map<string, string[]>();
  const inDegree = new Map<string, number>();

  // Initialize
  nodes.forEach((node) => {
    childrenMap.set(node.id, []);
    inDegree.set(node.id, 0);
  });

  // Populate edges and calculate in-degrees
  edges.forEach((edge) => {
    if (childrenMap.has(edge.source) && childrenMap.has(edge.target)) {
      childrenMap.get(edge.source)!.push(edge.target);
      inDegree.set(edge.target, (inDegree.get(edge.target) ?? 0) + 1);
    }
  });

  // Find root nodes (nodes with no incoming edges)
  const rootIds = nodes.filter((node) => (inDegree.get(node.id) ?? 0) === 0).map((n) => n.id);

  if (rootIds.length === 0 && nodes.length > 0) {
    // No clear root, use first node as root
    rootIds.push(nodes[0].id);
  }

  // Create a virtual root if multiple roots exist
  let rootData: any;
  if (rootIds.length > 1) {
    rootData = {
      id: '__virtual_root__',
      children: rootIds.map((id) => buildTreeNode(id, childrenMap, nodes))
    };
  } else if (rootIds.length === 1) {
    rootData = buildTreeNode(rootIds[0], childrenMap, nodes);
  } else {
    // Empty graph
    return [];
  }

  // Create hierarchy
  const rootHierarchy = hierarchy(rootData);

  // Compute tree layout
  const treeLayout = direction === 'vertical'
    ? tree<GraphNodeData>()
        .size([width - 200, height - 200])
        .nodeSize([nodeSize.width * 1.5, nodeSize.height * 2])
    : tree<GraphNodeData>()
        .size([height - 200, width - 200])
        .nodeSize([nodeSize.height * 2, nodeSize.width * 1.5]);

  treeLayout(rootHierarchy);

  const result: LayoutNode[] = [];

  // Calculate bounds for centering
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  const tempResults: Array<{ id: string; x: number; y: number }> = [];

  rootHierarchy.each((node) => {
    if (node.data.id !== '__virtual_root__') {
      const x = direction === 'vertical' ? (node.x ?? 0) + 100 : (node.y ?? 0) + 100;
      const y = direction === 'vertical' ? (node.y ?? 0) + 100 : (node.x ?? 0) + 100;
      tempResults.push({ id: node.data.id, x, y });
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minY = Math.min(minY, y);
      maxY = Math.max(maxY, y);
    }
  });

  // Center the results
  const centerX = (minX + maxX) / 2;
  const centerY = (minY + maxY) / 2;

  return tempResults.map((node) => ({
    id: node.id,
    x: node.x - centerX,
    y: node.y - centerY
  }));
}

interface GraphNodeData {
  id: string;
  children?: GraphNodeData[];
}

function buildTreeNode(
  nodeId: string,
  childrenMap: Map<string, string[]>,
  nodes: GraphNodeType[]
): GraphNodeData {
  const node = nodes.find((n) => n.id === nodeId);
  return {
    id: nodeId,
    children: childrenMap.get(nodeId)?.map((childId) => buildTreeNode(childId, childrenMap, nodes))
  };
}

// ============= CIRCULAR LAYOUT =============
/**
 * Creates a circular layout
 * Good for detecting cycles
 * Returns centered coordinates
 */
export function computeCircularLayout(
  nodes: GraphNodeType[],
  options: {
    centerX?: number;
    centerY?: number;
    radius?: number;
  } = {}
): LayoutNode[] {
  const { centerX = 0, centerY = 0, radius = Math.max(200, nodes.length * 30) } = options;

  return nodes.map((node, index) => {
    const angle = (2 * Math.PI * index) / nodes.length;
    return {
      id: node.id,
      x: centerX + radius * Math.cos(angle),
      y: centerY + radius * Math.sin(angle)
    };
  });
}

// ============= GRID LAYOUT =============
/**
 * Creates a simple grid layout
 * Good for overview and smaller graphs
 * Returns centered coordinates
 */
export function computeGridLayout(
  nodes: GraphNodeType[],
  options: {
    columns?: number;
    nodeWidth?: number;
    nodeHeight?: number;
    spacingX?: number;
    spacingY?: number;
    offsetX?: number;
    offsetY?: number;
  } = {}
): LayoutNode[] {
  const {
    nodeWidth = 200,
    nodeHeight = 100,
    spacingX = 250,
    spacingY = 150,
  } = options;

  // Calculate optimal columns based on node count
  const nodeCount = nodes.length;
  const columns = Math.max(1, Math.min(Math.ceil(Math.sqrt(nodeCount * 1.5)), 10));
  const rows = Math.ceil(nodeCount / columns);

  // Calculate total dimensions
  const totalWidth = (columns - 1) * spacingX;
  const totalHeight = (rows - 1) * spacingY;

  // Starting positions to center the grid
  const startX = -totalWidth / 2;
  const startY = -totalHeight / 2;

  return nodes.map((node, index) => ({
    id: node.id,
    x: startX + (index % columns) * spacingX,
    y: startY + Math.floor(index / columns) * spacingY
  }));
}

// ============= 3D DEPTH CALCULATION =============
/**
 * Calculates Z-depth for 3D visualization based on dependency depth
 * Returns depth level for each node
 */
export function computeNodeDepth(
  nodeId: string,
  edges: GraphEdgeType[],
  maxDepth: number = 10
): number {
  const visited = new Set<string>();
  const inDegree = new Map<string, number>();

  // Calculate in-degrees
  edges.forEach((edge) => {
    inDegree.set(edge.target, (inDegree.get(edge.target) ?? 0) + 1);
  });

  // BFS to find depth
  const queue: [string, number][] = [[nodeId, 0]];
  let maxDepthFound = 0;

  while (queue.length > 0) {
    const [currentId, depth] = queue.shift()!;

    if (visited.has(currentId)) continue;
    visited.add(currentId);

    maxDepthFound = Math.max(maxDepthFound, depth);

    // Find all outgoing edges
    edges
      .filter((e) => e.source === currentId)
      .forEach((edge) => {
        if (!visited.has(edge.target)) {
          queue.push([edge.target, depth + 1]);
        }
      });
  }

  return Math.min(maxDepthFound, maxDepth);
}

/**
 * Calculates Z positions for all nodes based on their dependency depth
 */
export function compute3DPositions(
  nodes: GraphNodeType[],
  edges: GraphEdgeType[],
  baseLayout: LayoutNode[],
  options: {
    depthScale?: number;
    maxDepth?: number;
  } = {}
): LayoutNode[] {
  const { depthScale = 50, maxDepth = 10 } = options;

  // If no edges, give random small z-offsets for visual interest
  if (edges.length === 0) {
    return baseLayout.map((layoutNode, index) => ({
      ...layoutNode,
      z: (index % 3) * depthScale
    }));
  }

  // Calculate depth for each node
  const depthMap = new Map<string, number>();
  nodes.forEach((node) => {
    depthMap.set(node.id, computeNodeDepth(node.id, edges, maxDepth));
  });

  // Combine base layout with depth
  return baseLayout.map((layoutNode) => {
    const depth = depthMap.get(layoutNode.id) ?? 0;
    return {
      ...layoutNode,
      z: depth * depthScale
    };
  });
}

// ============= UNIFIED LAYOUT FUNCTION =============
/**
 * Main layout function that dispatches to the appropriate algorithm
 */
export function computeLayout(
  algorithm: LayoutAlgorithm,
  nodes: GraphNodeType[],
  edges: GraphEdgeType[],
  options?: Record<string, unknown>
): LayoutNode[] {
  switch (algorithm) {
    case 'force-directed':
      return computeForceDirectedLayout(nodes, edges, options);
    case 'hierarchical':
      return computeHierarchicalLayout(nodes, edges, options);
    case 'circular':
      return computeCircularLayout(nodes, options);
    case 'grid':
    default:
      return computeGridLayout(nodes, options);
  }
}

/**
 * Computes 3D positions for nodes
 * Simplified version - keeps all nodes on the same plane (Z=0) for cleaner visualization
 */
export function compute3DLayout(
  algorithm: LayoutAlgorithm,
  nodes: GraphNodeType[],
  edges: GraphEdgeType[],
  options?: Record<string, unknown>
): LayoutNode[] {
  // Use the 2D layout algorithm directly, all nodes stay on Z=0 plane
  // This gives a clean, predictable 3D view where nodes are laid out nicely
  // and the user can rotate/zoom the camera to see the relationships
  return computeLayout(algorithm, nodes, edges, options);
}

// ============= LAYOUT UTILITIES =============

/**
 * Computes the bounding box of a layout
 */
export function computeLayoutBounds(nodes: LayoutNode[]): {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  width: number;
  height: number;
  centerX: number;
  centerY: number;
} {
  if (nodes.length === 0) {
    return {
      minX: 0,
      minY: 0,
      maxX: 0,
      maxY: 0,
      width: 0,
      height: 0,
      centerX: 0,
      centerY: 0
    };
  }

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  nodes.forEach((node) => {
    minX = Math.min(minX, node.x);
    minY = Math.min(minY, node.y);
    maxX = Math.max(maxX, node.x);
    maxY = Math.max(maxY, node.y);
  });

  return {
    minX,
    minY,
    maxX,
    maxY,
    width: maxX - minX,
    height: maxY - minY,
    centerX: (minX + maxX) / 2,
    centerY: (minY + maxY) / 2
  };
}

/**
 * Scales and centers a layout to fit within a viewport
 */
export function fitLayoutToViewport(
  nodes: LayoutNode[],
  viewportWidth: number,
  viewportHeight: number,
  padding: number = 100
): LayoutNode[] {
  const bounds = computeLayoutBounds(nodes);
  const targetWidth = viewportWidth - padding * 2;
  const targetHeight = viewportHeight - padding * 2;

  const scaleX = targetWidth / (bounds.width || 1);
  const scaleY = targetHeight / (bounds.height || 1);
  const scale = Math.min(scaleX, scaleY, 1); // Don't scale up, only down

  return nodes.map((node) => ({
    ...node,
    x: padding + (node.x - bounds.minX) * scale + (targetWidth - bounds.width * scale) / 2,
    y: padding + (node.y - bounds.minY) * scale + (targetHeight - bounds.height * scale) / 2
  }));
}
