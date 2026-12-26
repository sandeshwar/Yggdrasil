// ============= NODE TYPES =============
export type NodeType =
  | 'FILE' // Any source file
  | 'COMPONENT' // UI component (React, Vue, etc.)
  | 'FUNCTION' // Standalone function
  | 'CLASS' // Class definition
  | 'HOOK' // React hook or similar
  | 'MODULE' // ES/CommonJS module
  | 'PAGE' // Route page
  | 'UTILITY' // Helper/utility
  | 'STYLE' // CSS/SCSS/Sass file
  | 'TEST' // Test file
  | 'TYPE' // TypeScript type/interface
  | 'ENUM' // Enum definition
  | 'CONSTANT' // Exported constants
  | 'CONFIG' // Config file
  | 'ASSET'; // Image, font, etc.

// ============= EDGE TYPES =============
export type EdgeType =
  | 'IMPORTS' // ES6 import or CommonJS require
  | 'EXPORTS' // Re-exports
  | 'CALLS' // Function call
  | 'EXTENDS' // Class inheritance
  | 'IMPLEMENTS' // Interface implementation
  | 'USES' // Type usage
  | 'CONTAINS' // File/directory contains
  | 'RENDER' // Component renders another
  | 'PROVIDES'; // Context provider

// Legacy node type for backward compatibility
export type GraphNodeType = {
  id: string;
  label: string;
  path: string;
  imports: string[];
  importedBy: string[];
  lines: number;
  preview: string;
  type?: NodeType;
};
export type GraphEdgeType = {
  id: string;
  source: string;
  target: string;
  type?: EdgeType;
};

export interface CodeMetrics {
  cyclomaticComplexity: number;
  linesOfCode: number;
  linesOfComments: number;
  maintainabilityIndex: number;
  coupling: CouplingMetrics;
  cohesion: number;
}

export interface CouplingMetrics {
  efferent: number; // Ce: outgoing dependencies
  afferent: number; // Ca: incoming dependencies
  instability: number; // I = Ce / (Ce + Ca)
}

export interface CircularDependency {
  id: string;
  nodeIds: string[];
  length: number;
  severity: 'low' | 'medium' | 'high';
  description: string;
}

export interface CircularDependencyPath {
  cycleId: string;
  edges: GraphEdgeType[];
  nodeOrder: string[];
}
