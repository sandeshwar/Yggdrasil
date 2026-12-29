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
  /** Restrict traversal to nodes reachable from this node, including in cycles. */
  root?: string;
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
  typeStyles?: Record<
    string,
    {
      shape?: 'box' | 'rounded' | 'circle' | 'diamond' | 'cylinder';
      color?: string;
      icon?: string;
    }
  >;
}

interface DiagramWriter {
  node(id: string, node: GraphNodeType): string;
  edge(from: string, to: string): string;
}

// Traverse once in breadth-first order. The shortest path from any root
// determines visibility, even when roots share dependencies.
function renderGraph(nodes: GraphNodeType[], options: DiagramExportOptions, writer: DiagramWriter) {
  const { includeOnly, includeFilter, maxDepth = Infinity } = options;
  const ids = includeOnly?.length ? new Set(includeOnly) : undefined;
  const pattern = includeFilter?.pathPattern ? new RegExp(includeFilter.pathPattern, 'i') : undefined;
  const visible = new Map<string, GraphNodeType>();
  for (const node of nodes) {
    if (ids && !ids.has(node.id)) continue;
    if (pattern && !pattern.test(node.path)) continue;
    if (includeFilter?.minLines !== undefined && node.lines < includeFilter.minLines) continue;
    if (includeFilter?.maxLines !== undefined && node.lines > includeFilter.maxLines) continue;
    visible.set(node.id, node);
  }

  // Paths such as a/b and a_b can normalize to the same diagram identifier.
  const aliases = new Map<string, string>();
  const used = new Set<string>();
  let serial = 0;
  for (const key of visible.keys()) {
    const base = sanitizeId(key) || 'node';
    let alias = base;
    while (used.has(alias)) alias = base + '_' + ++serial;
    aliases.set(key, alias);
    used.add(alias);
  }

  let output = '';
  const depths = new Map<string, number>();
  if (options.root !== undefined) {
    if (!visible.has(options.root)) return '';
    depths.set(options.root, 0);
  } else {
    // Derive roots from the same edges we actually traverse. The reverse
    // lists may contain filtered nodes or be absent in partial snapshots.
    const roots = new Set(visible.keys());
    for (const node of visible.values()) for (const target of node.imports) roots.delete(target);
    for (const root of roots) depths.set(root, 0);
  }
  const queue = [...depths.keys()];
  function visit() {
    for (let i = 0; i < queue.length; i++) {
      const key = queue[i];
      const depth = depths.get(key)!;
      const node = visible.get(key)!;
      const id = aliases.get(key)!;
      if (depth <= maxDepth) output += writer.node(id, node);
      if (options.root !== undefined && depth >= maxDepth) continue;
      for (const target of new Set(node.imports)) {
        if (!visible.has(target)) continue;
        if (!depths.has(target)) {
          depths.set(target, depth + 1);
          queue.push(target);
        }
        if (depth < maxDepth) output += writer.edge(id, aliases.get(target)!);
      }
    }
    queue.length = 0;
  }
  visit();
  if (options.root !== undefined) return output;
  // Include disconnected cycles. Nodes beyond the depth limit have
  // already been marked and cannot become independent roots.
  for (const key of visible.keys()) {
    if (depths.has(key)) continue;
    depths.set(key, 0);
    queue.push(key);
    visit();
  }
  return output;
}

export function exportToMermaid(nodes: GraphNodeType[], options: DiagramExportOptions = {}): string {
  const { direction = 'TD', includeNodeTypes = false, typeStyles = {} } = options;
  const groups = new Map<string, string[]>();
  if (includeNodeTypes) for (const key of Object.keys(typeStyles)) groups.set(key, []);
  let output = `graph ${direction}\n`;
  output += renderGraph(nodes, options, {
    node(id, node) {
      // Assign classes only to projected nodes and use their emitted IDs.
      const key = groups.has(node.id) ? node.id : node.type?.toLowerCase();
      if (key) groups.get(key)?.push(id);
      const label = node.label.replace(/[\r\n]+/g, ' ');
      const text = /^[\w.\- /]+$/.test(label) ? label : '"' + label.replaceAll('"', '#quot;') + '"';
      return `  ${id}[${text}]\n`;
    },
    edge: (from, to) => `  ${from} --> ${to}\n`,
  });
  let serial = 0;
  for (const [key, ids] of groups) {
    const color = typeStyles[key].color ?? 'lightblue';
    const name = 'style_' + ++serial;
    output += `  classDef ${name} fill:${color},stroke:#333,stroke-width:2px\n`;
    if (ids.length) output += `  class ${ids.join(',')} ${name}\n`;
  }
  return output;
}

export function exportToPlantUML(nodes: GraphNodeType[], options: DiagramExportOptions = {}): string {
  const { includeMetadata, plantUMLArrowStyle = 'solid', theme = 'neutral', useSkinparams } = options;
  const separator = getArrowSeparator(plantUMLArrowStyle);
  const skin = useSkinparams ? generateSkinparams(theme) : '';
  const body = renderGraph(nodes, options, {
    node(id, node) {
      const label = node.label.replace(/[\r\n]+/g, ' ').replaceAll('"', '<U+0022>');
      let output = `  class "${label}" as ${id}\n`;
      if (includeMetadata) {
        output += `  note right of ${id}\n    Path: ${node.path.replace(/[\r\n]+/g, ' ')}\n`;
        if (node.lines) output += `    Lines: ${node.lines}\n`;
        if (node.imports?.length) output += `    Imports: ${node.imports.length}\n`;
        output += '  end note\n';
      }
      return output;
    },
    edge: (from, to) => `  ${from} ${separator} ${to}\n`,
  });
  return `@startuml\n${skin}\n${body}\n@enduml\n`;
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
      return '..';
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
  options: DiagramExportOptions = {},
): string {
  const render = format === 'mermaid' ? exportToMermaid : exportToPlantUML;
  return render(nodes, { ...options, root: rootNode });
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
        const currentNode = nodes.find((n) => n.id === current);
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
    components,
  };
}
