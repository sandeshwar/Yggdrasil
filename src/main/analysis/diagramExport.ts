/**
 * Export graph structure to diagram formats (Mermaid, PlantUML)
 */

import type { GraphNodeType } from '../../shared/types.js';

/**
 * Supported diagram formats
 */
export type DiagramFormat = 'mermaid' | 'plantuml';

/**
 * Mermaid graph direction
 */
export type MermaidDirection = 'TD' | 'TB' | 'BT' | 'RL' | 'LR';

/**
 * PlantUML arrow style
 */
export type PlantUMLArrowStyle = 'solid' | 'dashed' | 'dotted' | 'bold';

/**
 * Diagram export options
 */
export interface DiagramExportOptions {
  direction?: MermaidDirection;
  maxDepth?: number;
  includeOnly?: string[];
  includeFilter?: {
    pathPattern?: string;
    minLines?: number;
    maxLines?: number;
  };
  includeNodeTypes?: boolean;
  includeMetadata?: boolean;
  plantUMLArrowStyle?: PlantUMLArrowStyle;
  theme?: 'light' | 'dark' | 'neutral';
  useSkinparams?: boolean;
  typeStyles?: Record<string, {
    shape?: 'box' | 'rounded' | 'circle' | 'diamond' | 'cylinder';
    color?: string;
    icon?: string;
  }>;
}

/**
 * Export graph to Mermaid format
 */
export function exportToMermaid(
  nodes: GraphNodeType[],
  options: DiagramExportOptions = {}
): string {
  const {
    direction = 'TD',
    maxDepth = Infinity,
    includeOnly,
    includeFilter,
    includeNodeTypes = false,
    typeStyles = {}
  } = options;

  let output = `graph ${direction}\n`;

  // Apply filters
  let filteredNodes = nodes;
  if (includeOnly && includeOnly.length > 0) {
    const includeSet = new Set(includeOnly);
    filteredNodes = nodes.filter(n => includeSet.has(n.id));
  }
  if (includeFilter?.pathPattern) {
    const pattern = new RegExp(includeFilter.pathPattern, 'i');
    filteredNodes = filteredNodes.filter(n => pattern.test(n.path));
  }

  // Track visited nodes and edges for depth limiting
  const visited = new Set<string>();
  const processedEdges = new Set<string>();

  // Build node map
  const nodeMap = new Map(filteredNodes.map(n => [n.id, n]));

  // Collect all nodes to be styled
  const nodesByStyle: Record<string, string[]> = {};

  // Process nodes starting with roots (nodes not imported by others in filtered set)
  const roots = filteredNodes.filter(n =>
    !n.importedBy || !n.importedBy.some((id: string) => nodeMap.has(id))
  );

  function processNode(node: GraphNodeType, depth: number) {
    if (depth > maxDepth || visited.has(node.id)) {
      return;
    }
    visited.add(node.id);

    // Define the node
    const label = node.label;
    const nodeId = sanitizeId(node.id);

    // Apply node type styling
    let nodeDef = `${nodeId}[${label}]`;

    output += `  ${nodeDef}\n`;

    // Process imports (edges)
    if (node.imports) {
      for (const importId of node.imports) {
        const edgeKey = `${node.id}->${importId}`;

        if (!processedEdges.has(edgeKey) && nodeMap.has(importId)) {
          processedEdges.add(edgeKey);

          // Only output edges and recurse if we're not at maxDepth yet
          // At maxDepth, we show the node but don't show its children edges
          if (depth < maxDepth) {
            output += `  ${nodeId} --> ${sanitizeId(importId)}\n`;

            const childNode = nodeMap.get(importId);
            if (childNode) {
              processNode(childNode, depth + 1);
            }
          }
        }
      }
    }
  }

  // Process all roots (or all nodes if no roots found)
  const startNodes = roots.length > 0 ? roots : filteredNodes;
  for (const node of startNodes) {
    processNode(node, 0);
  }

  // Add classDef styles at the end if typeStyles provided
  if (includeNodeTypes && Object.keys(typeStyles).length > 0) {
    output += '\n';

    // Group nodes by style
    for (const [nodeId, style] of Object.entries(typeStyles)) {
      const styleKey = `${style.shape || 'box'}_${style.color || 'default'}`;
      if (!nodesByStyle[styleKey]) {
        nodesByStyle[styleKey] = [];
      }
      nodesByStyle[styleKey].push(nodeId);
    }

    // Generate class definitions
    for (const [styleKey, nodeIds] of Object.entries(nodesByStyle)) {
      if (nodeIds.length > 0) {
        const [shape, color] = styleKey.split('_');
        const className = `style_${styleKey}`;
        output += `  classDef ${className} fill:${color || '#lightblue'},stroke:#333,stroke-width:2px\n`;
        output += `  class ${nodeIds.join(',')} ${className}\n`;
      }
    }
  }

  return output;
}

/**
 * Export graph to PlantUML format
 */
export function exportToPlantUML(
  nodes: GraphNodeType[],
  options: DiagramExportOptions = {}
): string {
  const {
    maxDepth = Infinity,
    includeOnly,
    includeFilter,
    includeMetadata = false,
    plantUMLArrowStyle = 'solid',
    theme = 'neutral',
    useSkinparams = false
  } = options;

  let output = '@startuml\n';

  // Add skinparams for styling
  if (useSkinparams) {
    output += generateSkinparams(theme);
  }

  output += '\n';

  // Apply filters
  let filteredNodes = nodes;
  if (includeOnly && includeOnly.length > 0) {
    const includeSet = new Set(includeOnly);
    filteredNodes = nodes.filter(n => includeSet.has(n.id));
  }
  if (includeFilter?.pathPattern) {
    const pattern = new RegExp(includeFilter.pathPattern, 'i');
    filteredNodes = filteredNodes.filter(n => pattern.test(n.path));
  }

  // Track visited nodes and edges
  const visited = new Set<string>();
  const processedEdges = new Set<string>();
  const nodeMap = new Map(filteredNodes.map(n => [n.id, n]));

  // Get arrow separator
  const arrowSeparator = getArrowSeparator(plantUMLArrowStyle);

  function processNode(node: GraphNodeType, depth: number) {
    if (depth > maxDepth || visited.has(node.id)) {
      return;
    }
    visited.add(node.id);

    const nodeId = sanitizeId(node.id);
    const label = node.label;

    // Define the node
    output += `  class "${label}" as ${nodeId}\n`;

    // Add metadata as note
    if (includeMetadata) {
      output += `  note right of ${nodeId}\n`;
      output += `    Path: ${node.path}\n`;
      if (node.lines) {
        output += `    Lines: ${node.lines}\n`;
      }
      if (node.imports && node.imports.length > 0) {
        output += `    Imports: ${node.imports.length}\n`;
      }
      output += `  end note\n`;
    }

    // Process imports (relationships)
    if (node.imports) {
      for (const importId of node.imports) {
        const edgeKey = `${node.id}->${importId}`;

        if (!processedEdges.has(edgeKey) && nodeMap.has(importId)) {
          processedEdges.add(edgeKey);

          // Format: dashed uses "X .. Y", solid uses "X --> Y"
          if (plantUMLArrowStyle === 'dashed') {
            output += `  ${nodeId} .. ${sanitizeId(importId)}\n`;
          } else {
            output += `  ${nodeId} --> ${sanitizeId(importId)}\n`;
          }

          // Only recursively process child nodes if we haven't reached maxDepth
          if (depth < maxDepth) {
            const childNode = nodeMap.get(importId);
            if (childNode) {
              processNode(childNode, depth + 1);
            }
          }
        }
      }
    }
  }

  // Find roots and process
  const roots = filteredNodes.filter(n =>
    !n.importedBy || !n.importedBy.some((id: string) => nodeMap.has(id))
  );
  const startNodes = roots.length > 0 ? roots : filteredNodes;

  for (const node of startNodes) {
    processNode(node, 0);
  }

  output += '\n@enduml\n';
  return output;
}

/**
 * Generate PlantUML skinparams for styling
 */
function generateSkinparams(theme: 'light' | 'dark' | 'neutral'): string {
  let params = '  skinparam {\n';

  switch (theme) {
    case 'light':
      params += '    ActivityBackgroundColor #FEFECE\n';
      params += '    ActivityBorderColor #A80036\n';
      params += '    BackgroundColor #FFFFFF\n';
      params += '    ClassAttributeIconSize 0\n';
      params += '    ClassFontSize 11\n';
      break;
    case 'dark':
      params += '    ActivityBackgroundColor #4A4A4A\n';
      params += '    ActivityBorderColor #FFFFFF\n';
      params += '    BackgroundColor #2B2B2B\n';
      params += '    ClassAttributeIconSize 0\n';
      params += '    ClassFontSize 11\n';
      params += '    FontColor #FFFFFF\n';
      break;
    case 'neutral':
    default:
      params += '    ActivityBackgroundColor #E3E3E3\n';
      params += '    ActivityBorderColor #666666\n';
      params += '    BackgroundColor #F5F5F5\n';
      params += '    ClassAttributeIconSize 0\n';
      break;
  }

  params += '  }\n\n';
  return params;
}

/**
 * Get PlantUML arrow separator based on style
 */
function getArrowSeparator(style: PlantUMLArrowStyle): string {
  switch (style) {
    case 'dashed':
      return '..>';
    case 'dotted':
      return '..>';
    case 'bold':
      return '==>';
    case 'solid':
    default:
      return '-->';
  }
}

/**
 * Sanitize node ID for diagram formats
 */
function sanitizeId(id: string): string {
  // Replace special characters with underscores
  return id.replace(/[^a-zA-Z0-9_-]/g, '_');
}

/**
 * Export a subgraph (filtered nodes)
 */
export function exportSubgraph(
  nodes: GraphNodeType[],
  rootNode: string,
  format: DiagramFormat = 'mermaid',
  options: DiagramExportOptions = {}
): string {
  const nodeMap = new Map(nodes.map(n => [n.id, n]));
  const reachable = new Set<string>();
  const toVisit: string[] = [rootNode];

  // BFS to find all reachable nodes
  while (toVisit.length > 0) {
    const current = toVisit.shift()!;
    if (reachable.has(current)) continue;

    reachable.add(current);
    const node = nodeMap.get(current);
    if (node?.imports) {
      for (const imp of node.imports) {
        if (nodeMap.has(imp) && !reachable.has(imp)) {
          toVisit.push(imp);
        }
      }
    }
  }

  // Filter to reachable nodes
  const subgraphNodes = nodes.filter(n => reachable.has(n.id));

  return format === 'mermaid'
    ? exportToMermaid(subgraphNodes, options)
    : exportToPlantUML(subgraphNodes, options);
}

/**
 * Generate statistics about the graph
 */
export interface GraphStatistics {
  totalNodes: number;
  totalEdges: number;
  avgImportsPerNode: number;
  maxImports: number;
  nodeTypes: Record<string, number>;
  components: number;
}

export function calculateGraphStatistics(nodes: GraphNodeType[]): GraphStatistics {
  let totalEdges = 0;
  let maxImports = 0;
  const nodeTypes: Record<string, number> = {};

  for (const node of nodes) {
    const imports = node.imports?.length || 0;
    totalEdges += imports;
    if (imports > maxImports) {
      maxImports = imports;
    }

    // Count node types by extension
    const ext = node.path.split('.').pop() || 'unknown';
    nodeTypes[ext] = (nodeTypes[ext] || 0) + 1;
  }

  // Find connected components (simplified)
  const visited = new Set<string>();
  let components = 0;

  for (const node of nodes) {
    if (!visited.has(node.id)) {
      components++;
      const toVisit: string[] = [node.id];

      while (toVisit.length > 0) {
        const current = toVisit.shift()!;
        if (visited.has(current)) continue;

        visited.add(current);
        const currentNode = nodes.find(n => n.id === current);
        if (currentNode?.imports) {
          toVisit.push(...currentNode.imports);
        }
        if (currentNode?.importedBy) {
          toVisit.push(...currentNode.importedBy);
        }
      }
    }
  }

  return {
    totalNodes: nodes.length,
    totalEdges,
    avgImportsPerNode: nodes.length > 0 ? totalEdges / nodes.length : 0,
    maxImports,
    nodeTypes,
    components
  };
}
