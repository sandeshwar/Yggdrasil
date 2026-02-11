import type { GraphEdgeType, GraphNodeType, CircularDependency, CircularDependencyPath } from '../../shared/types.js';

/**
 * Detects all circular dependencies in the dependency graph using DFS-based algorithm
 * @param nodes - Array of graph nodes
 * @param edges - Array of graph edges
 * @returns Array of detected circular dependencies
 */
export function detectCircularDependencies(
  nodes: GraphNodeType[],
  edges: GraphEdgeType[]
): CircularDependency[] {
  // Build adjacency list for efficient traversal
  const adjacency = new Map<string, string[]>();
  const nodeIds = new Set(nodes.map((n) => n.id));

  for (const node of nodes) {
    adjacency.set(node.id, node.imports.filter((imp: string) => nodeIds.has(imp)));
  }

  const cycles: CircularDependency[] = [];
  const visited = new Set<string>();
  const recursionStack = new Set<string>();
  const allCycles: string[][] = [];

  /**
   * DFS-based cycle detection
   */
  function dfs(nodeId: string, path: string[]): void {
    visited.add(nodeId);
    recursionStack.add(nodeId);
    path.push(nodeId);

    const neighbors = adjacency.get(nodeId) ?? [];

    for (const neighbor of neighbors) {
      // Self-loop detection
      if (neighbor === nodeId) {
        allCycles.push([nodeId]);
        continue;
      }

      // Cycle detected
      if (recursionStack.has(neighbor)) {
        // Extract the cycle from the path
        const cycleStartIndex = path.indexOf(neighbor);
        const cycle = path.slice(cycleStartIndex);
        allCycles.push([...cycle, neighbor]);
        continue;
      }

      // Continue DFS if not visited
      if (!visited.has(neighbor)) {
        dfs(neighbor, [...path]);
      }
    }

    recursionStack.delete(nodeId);
  }

  // Run DFS from each unvisited node
  for (const node of nodes) {
    if (!visited.has(node.id)) {
      dfs(node.id, []);
    }
  }

  // Process raw cycles into unique CircularDependency objects
  const uniqueCycles = deduplicateCycles(allCycles);

  for (const cycle of uniqueCycles) {
    cycles.push(createCircularDependency(cycle, cycles.length));
  }

  // Sort by length (shortest cycles first - often more critical)
  return cycles.sort((a, b) => a.length - b.length);
}

/**
 * Removes duplicate cycles and keeps only unique node sets
 */
function deduplicateCycles(cycles: string[][]): string[][] {
  const unique = new Map<string, string[]>();

  for (const cycle of cycles) {
    // Remove duplicate last node if it's same as first (complete cycle representation)
    let normalizedCycle = [...cycle];
    if (normalizedCycle.length > 1 && normalizedCycle[0] === normalizedCycle[normalizedCycle.length - 1]) {
      normalizedCycle = normalizedCycle.slice(0, -1);
    }

    // For self-loops
    if (normalizedCycle.length === 1) {
      const key = normalizedCycle[0];
      if (!unique.has(key)) {
        unique.set(key, normalizedCycle);
      }
      continue;
    }

    // For longer cycles, normalize by rotating to start with smallest id
    // This ensures cycles are compared regardless of where they start
    const minIndex = normalizedCycle.indexOf(
      normalizedCycle.reduce((min, curr) => (curr < min ? curr : min), normalizedCycle[0])
    );

    const rotated = [...normalizedCycle.slice(minIndex), ...normalizedCycle.slice(0, minIndex)];
    const key = rotated.join(',');

    if (!unique.has(key)) {
      unique.set(key, rotated);
    }
  }

  return Array.from(unique.values());
}

/**
 * Creates a CircularDependency object from a cycle array
 */
function createCircularDependency(cycle: string[], index: number): CircularDependency {
  const length = cycle.length;
  let severity: 'low' | 'medium' | 'high' = 'low';

  // Determine severity based on cycle length
  // Shorter cycles are often more problematic
  if (length === 1) {
    severity = 'high'; // Self-loop
  } else if (length === 2) {
    severity = 'high'; // Direct mutual dependency
  } else if (length <= 4) {
    severity = 'medium';
  } else {
    severity = 'low';
  }

  return {
    id: `cycle-${index}`,
    nodeIds: cycle,
    length,
    severity,
    description: generateCycleDescription(cycle),
  };
}

/**
 * Generates a human-readable description of the cycle
 */
function generateCycleDescription(cycle: string[]): string {
  if (cycle.length === 1) {
    return `Self-loop in ${cycle[0]}`;
  }

  if (cycle.length === 2) {
    return `Mutual dependency between ${cycle[0]} and ${cycle[1]}`;
  }

  return `Circular dependency: ${cycle.join(' → ')} → ${cycle[0]}`;
}

/**
 * Gets the actual edge paths for each detected cycle
 * @param cycles - Array of detected circular dependencies
 * @param edges - Array of all graph edges
 * @returns Array of circular dependency paths with edge details
 */
export function getCircularDependencyPaths(
  cycles: CircularDependency[],
  edges: GraphEdgeType[]
): CircularDependencyPath[] {
  const paths: CircularDependencyPath[] = [];

  // Build edge map for quick lookup
  const edgeMap = new Map<string, GraphEdgeType>();
  for (const edge of edges) {
    edgeMap.set(`${edge.source}->${edge.target}`, edge);
  }

  for (const cycle of cycles) {
    const pathEdges: GraphEdgeType[] = [];
    const nodeIds = cycle.nodeIds;

    // Build the path by following the cycle
    for (let i = 0; i < nodeIds.length; i++) {
      const from = nodeIds[i];
      const to = nodeIds[(i + 1) % nodeIds.length];
      const edgeKey = `${from}->${to}`;
      const edge = edgeMap.get(edgeKey);

      if (edge) {
        pathEdges.push(edge);
      }
    }

    paths.push({
      cycleId: cycle.id,
      edges: pathEdges,
      nodeOrder: [...nodeIds, nodeIds[0]], // Complete the cycle
    });
  }

  return paths;
}

/**
 * Gets all nodes involved in any circular dependency
 */
export function getCyclicNodeIds(cycles: CircularDependency[]): Set<string> {
  const cyclicNodes = new Set<string>();

  for (const cycle of cycles) {
    for (const nodeId of cycle.nodeIds) {
      cyclicNodes.add(nodeId);
    }
  }

  return cyclicNodes;
}

/**
 * Checks if a specific node is part of any circular dependency
 */
export function isNodeCyclic(nodeId: string, cycles: CircularDependency[]): boolean {
  return cycles.some((cycle) => cycle.nodeIds.includes(nodeId));
}

/**
 * Gets all cycles that include a specific node
 */
export function getCyclesForNode(nodeId: string, cycles: CircularDependency[]): CircularDependency[] {
  return cycles.filter((cycle) => cycle.nodeIds.includes(nodeId));
}
