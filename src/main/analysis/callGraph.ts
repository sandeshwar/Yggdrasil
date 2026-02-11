/**
 * Call graph traversal for analyzing function call relationships
 */

/**
 * A node in the call graph
 */
export interface CallNode {
  id: string;
  name: string;
  calls: string[];
  isEntryPoint?: boolean;
  filePath?: string;
  line?: number;
}

/**
 * Call graph structure
 */
export interface CallGraph {
  nodes: CallNode[];
  edges: Array<{ from: string; to: string }>;
}

/**
 * Call chain (sequence of function calls)
 */
export type CallChain = string[];

/**
 * Recursive call detection result
 */
export interface RecursiveCall {
  functionName: string;
  type: 'direct' | 'indirect';
  cycle?: string[];
}

/**
 * Orphaned function (never called from entry points)
 */
export interface OrphanedFunction {
  name: string;
  id: string;
  filePath?: string;
  isPublic: boolean;
}

/**
 * Build a call graph from source code
 */
export function buildCallGraph(sourceCode: string, filePath: string): CallGraph {
  const nodes: CallNode[] = [];
  const edges: Array<{ from: string; to: string }> = [];
  const nodeMap = new Map<string, CallNode>();
  const nodeBodies = new Map<string, string>();

  let nodeIndex = 0;

  // Helper to add a node
  const addNode = (name: string, body: string = '') => {
    if (!nodeMap.has(name)) {
      const node: CallNode = {
        id: `node-${nodeIndex++}`,
        name,
        calls: [],
        filePath
      };
      nodeMap.set(name, node);
      nodes.push(node);
      if (body) {
        nodeBodies.set(name, body);
      }
    }
  };

  // Helper to find matching brace and extract body
  const extractBody = (code: string, startPos: number): string => {
    let depth = 0;
    let bodyStart = -1;

    for (let i = startPos; i < code.length; i++) {
      if (code[i] === '{') {
        if (depth === 0) {
          bodyStart = i + 1;
        }
        depth++;
      } else if (code[i] === '}') {
        depth--;
        if (depth === 0 && bodyStart !== -1) {
          return code.substring(bodyStart, i).trim();
        }
      }
    }
    return '';
  };

  // Extract function declarations: function name() { body }
  const functionPattern = /function\s+(\w+)\s*\([^)]*\)\s*\{/g;
  let match;

  functionPattern.lastIndex = 0;
  while ((match = functionPattern.exec(sourceCode)) !== null) {
    const body = extractBody(sourceCode, match.index);
    addNode(match[1], body);
  }

  // Extract arrow functions with braces: const name = () => { body }
  const arrowBracePattern = /const\s+(\w+)\s*=\s*(?:async\s+)?\s*\([^)]*\)\s*=>\s*\{/g;
  arrowBracePattern.lastIndex = 0;
  while ((match = arrowBracePattern.exec(sourceCode)) !== null) {
    const body = extractBody(sourceCode, match.index);
    addNode(match[1], body);
  }

  // Extract method declarations - look for className { methodName() { body } }
  const classPattern = /class\s+\w+\s*\{/g;
  classPattern.lastIndex = 0;
  while ((match = classPattern.exec(sourceCode)) !== null) {
    const classBody = extractBody(sourceCode, match.index);

    // Extract methods from class body
    const methodPattern = /(\w+)\s*\([^)]*\)\s*\{/g;
    let methodMatch;
    methodPattern.lastIndex = 0;
    while ((methodMatch = methodPattern.exec(classBody)) !== null) {
      const name = methodMatch[1];
      if (!['if', 'while', 'for', 'catch', 'switch', 'else', 'do', 'constructor'].includes(name)) {
        const body = extractBody(classBody, methodMatch.index);
        addNode(name, body);
      }
    }
  }

  // Extract function calls within each function body
  const callPattern = /(\w+)\s*\(/g;

  for (const node of nodes) {
    const body = nodeBodies.get(node.name);

    if (body) {
      // Find all function calls in the body
      callPattern.lastIndex = 0;
      let callMatch;

      while ((callMatch = callPattern.exec(body)) !== null) {
        const calledName = callMatch[1];

        // Skip common built-ins and the function itself
        const skipNames = ['console', 'Math', 'JSON', 'Array', 'Object', 'String', 'Number', 'Boolean', 'if', 'while', 'for', 'return', 'function'];
        if (skipNames.includes(calledName) || calledName === node.name) {
          continue;
        }

        if (nodeMap.has(calledName) && !node.calls.includes(calledName)) {
          node.calls.push(calledName);
          edges.push({ from: node.name, to: calledName });
        }
      }
    }
  }

  return { nodes, edges };
}

/**
 * Find all call chains from a starting function
 */
export function findCallChains(graph: CallGraph, startFunction: string): CallChain[] {
  const chains: CallChain[] = [];
  const visited = new Set<string>();

  function dfs(currentFunction: string, currentChain: string[]) {
    const chainKey = currentChain.join('->');
    if (visited.has(chainKey)) {
      return;
    }
    visited.add(chainKey);

    const node = graph.nodes.find(n => n.name === currentFunction);
    if (!node || node.calls.length === 0) {
      chains.push([...currentChain]);
      return;
    }

    for (const called of node.calls) {
      dfs(called, [...currentChain, called]);
    }
  }

  dfs(startFunction, [startFunction]);
  return chains;
}

/**
 * Detect recursive calls (direct and indirect)
 */
export function detectRecursiveCalls(graph: CallGraph): RecursiveCall[] {
  const recursive: RecursiveCall[] = [];
  const adjacency = new Map<string, string[]>();

  // Build adjacency list
  for (const node of graph.nodes) {
    adjacency.set(node.name, node.calls);
  }

  // Detect direct recursion
  for (const node of graph.nodes) {
    if (node.calls.includes(node.name)) {
      recursive.push({
        functionName: node.name,
        type: 'direct'
      });
    }
  }

  // Detect indirect recursion using cycle detection
  const visited = new Set<string>();
  const recStack = new Set<string>();
  const inCycle = new Set<string>(); // Track all nodes in any cycle

  function detectCycle(node: string, path: string[]): boolean {
    visited.add(node);
    recStack.add(node);

    const neighbors = adjacency.get(node) || [];
    for (const neighbor of neighbors) {
      if (!visited.has(neighbor)) {
        if (detectCycle(neighbor, [...path, neighbor])) {
          return true;
        }
      } else if (recStack.has(neighbor)) {
        // Found a cycle - mark all nodes in the cycle
        const cycleStart = path.indexOf(neighbor);
        const cycle = [...path.slice(cycleStart), neighbor];

        // Mark all nodes in this cycle
        for (const cycleNode of cycle) {
          inCycle.add(cycleNode);
        }

        // Add recursive entry for the node where we detected the cycle
        if (!recursive.find(r => r.functionName === neighbor)) {
          recursive.push({
            functionName: neighbor,
            type: 'indirect',
            cycle
          });
        }
        return true;
      }
    }

    recStack.delete(node);
    return false;
  }

  // Check for cycles starting from each unvisited node
  for (const node of graph.nodes) {
    if (!visited.has(node.name)) {
      detectCycle(node.name, [node.name]);
    }
  }

  // Add entries for all nodes in cycles
  for (const nodeName of inCycle) {
    if (!recursive.find(r => r.functionName === nodeName)) {
      recursive.push({
        functionName: nodeName,
        type: 'indirect'
      });
    }
  }

  return recursive;
}

/**
 * Find functions that are never called from entry points
 */
export function findOrphanedFunctions(
  graph: CallGraph,
  entryPoints: string[] = []
): OrphanedFunction[] {
  const reachable = new Set<string>();
  const visited = new Set<string>();

  // BFS from entry points to find all reachable functions
  function bfs(startNode: string) {
    const queue = [startNode];

    while (queue.length > 0) {
      const current = queue.shift()!;

      if (visited.has(current)) {
        continue;
      }
      visited.add(current);
      reachable.add(current);

      const node = graph.nodes.find(n => n.name === current);
      if (node) {
        for (const called of node.calls) {
          if (!visited.has(called)) {
            queue.push(called);
          }
        }
      }
    }
  }

  // Mark all entry points as reachable
  for (const entry of entryPoints) {
    if (graph.nodes.find(n => n.name === entry)) {
      bfs(entry);
    }
  }

  // Find unreachable functions
  const orphans: OrphanedFunction[] = [];

  for (const node of graph.nodes) {
    if (!reachable.has(node.name)) {
      // Consider functions starting with underscore as private
      const isPublic = !node.name.startsWith('_');

      orphans.push({
        name: node.name,
        id: node.id,
        filePath: node.filePath,
        isPublic
      });
    }
  }

  return orphans;
}

/**
 * Find the longest call chain in the graph
 */
export function findLongestChain(graph: CallGraph): CallChain | null {
  let longestChain: CallChain | null = null;
  let maxLength = 0;

  for (const node of graph.nodes) {
    const chains = findCallChains(graph, node.name);

    for (const chain of chains) {
      if (chain.length > maxLength) {
        maxLength = chain.length;
        longestChain = chain;
      }
    }
  }

  return longestChain;
}

/**
 * Calculate call graph metrics
 */
export interface CallGraphMetrics {
  totalNodes: number;
  totalEdges: number;
  averageOutDegree: number;
  maxDepth: number;
  cyclicNodes: number;
}

export function calculateCallGraphMetrics(graph: CallGraph): CallGraphMetrics {
  const totalNodes = graph.nodes.length;
  const totalEdges = graph.edges.length;

  const outDegrees = graph.nodes.map(n => n.calls.length);
  const averageOutDegree = outDegrees.length > 0
    ? outDegrees.reduce((a, b) => a + b, 0) / outDegrees.length
    : 0;

  // Find max depth
  let maxDepth = 0;
  for (const node of graph.nodes) {
    const chains = findCallChains(graph, node.name);
    for (const chain of chains) {
      if (chain.length > maxDepth) {
        maxDepth = chain.length;
      }
    }
  }

  const cyclicNodes = detectRecursiveCalls(graph).length;

  return {
    totalNodes,
    totalEdges,
    averageOutDegree,
    maxDepth,
    cyclicNodes
  };
}
