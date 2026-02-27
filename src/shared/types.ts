// ============= NODE TYPES =============
export type NodeType =
  | 'FILE'           // Any source file
  | 'COMPONENT'      // UI component (React, Vue, etc.)
  | 'FUNCTION'       // Standalone function
  | 'CLASS'          // Class definition
  | 'HOOK'           // React hook or similar
  | 'MODULE'         // ES/CommonJS module
  | 'PAGE'           // Route page
  | 'UTILITY'        // Helper/utility
  | 'STYLE'          // CSS/SCSS/Sass file
  | 'TEST'           // Test file
  | 'TYPE'           // TypeScript type/interface
  | 'ENUM'           // Enum definition
  | 'CONSTANT'       // Exported constants
  | 'CONFIG'         // Config file
  | 'ASSET'          // Image, font, etc.

// ============= EDGE TYPES =============
export type EdgeType =
  | 'IMPORTS'        // ES6 import or CommonJS require
  | 'EXPORTS'        // Re-exports
  | 'CALLS'          // Function call
  | 'EXTENDS'        // Class inheritance
  | 'IMPLEMENTS'     // Interface implementation
  | 'USES'           // Type usage
  | 'CONTAINS'       // File/directory contains
  | 'RENDER'         // Component renders another
  | 'PROVIDES'       // Context provider

// ============= LAYOUT ALGORITHMS =============
export type LayoutAlgorithm = 'grid' | 'force-directed' | 'hierarchical' | 'circular';

// ============= VIEW MODES =============
export type ViewMode = '2d';

// ============= VISUALIZATION TYPES =============
export type VisualizationType = 'graph' | 'flow';

// ============= POSITION TYPES =============
export interface Position2D {
  x: number;
  y: number;
}


// ============= NODE METADATA =============
export interface NodeMetadata {
  filePath: string;
  language: string;
  size: number;
  lineCount: number;
  complexity: number;
  lastModified: Date;
  tags: string[];

  // Code health
  maintainabilityIndex: number;
  coupling: number;
  cohesion: number;

  // Git info (if available)
  gitChurn: number;
  lastCommit?: CommitInfo;
  contributors: string[];
}

export interface CommitInfo {
  hash: string;
  author: string;
  message: string;
  timestamp: Date;
}

// ============= EDGE METADATA =============
export interface EdgeMetadata {
  lineNumbers?: number[];
  isDynamic: boolean;
  isTypeOnly: boolean;
  strength: number;        // 0-1, how strong is the connection
}

// ============= GRAPH NODES =============
export interface GraphNode {
  id: string;
  fileId: string;
  name: string;
  type: NodeType;
  position: Position2D;
  metadata: NodeMetadata;
}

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

// ============= GRAPH EDGES =============
export interface GraphEdge {
  id: string;
  source: string;
  target: string;
  type: EdgeType;
  weight: number;
  metadata: EdgeMetadata;
}

// Legacy edge type for backward compatibility
export type GraphEdgeType = {
  id: string;
  source: string;
  target: string;
  type?: EdgeType;
};

// ============= FILTER STATE =============
export interface FilterState {
  visibleNodeTypes: Set<NodeType>;
  visibleEdgeTypes: Set<EdgeType>;
  maxDepth: number;
  searchQuery: string;
}

// ============= ANALYSIS RESULTS =============
export interface AnalysisResult {
  projectPath: string;
  nodes: GraphNodeType[];
  edges: GraphEdgeType[];
  files: string[];
  projectName?: string;
  languageStats?: Record<string, number>;
}

// ============= RECENT PROJECTS =============
export type RecentProject = {
  path: string;
  lastOpenedAt: string;
};

// ============= API =============
export type Api = {
  pickFolder: () => Promise<string | null>;
  showSaveDialog: (options?: { defaultName?: string; filters?: Array<{ name: string; extensions: string[] }> }) => Promise<string | null>;
  showOpenDialog: (options?: { filters?: Array<{ name: string; extensions: string[] }> }) => Promise<string | null>;
  analyzeProject: (projectPath: string) => Promise<AnalysisResult>;
  loadDemoProject: () => Promise<AnalysisResult>;
  getRecentProjects: () => Promise<RecentProject[]>;

  // Phase 3: Code Metrics
  getCodeMetrics: (filePath: string) => Promise<CodeMetricsResult | null>;

  // Phase 3: Git Analysis
  getGitHistory: (filePath: string, limit?: number) => Promise<GitCommit[]>;
  getFileChurn: (filePath: string) => Promise<FileChurn | null>;

  // Phase 3: Symbol Search
  searchSymbols: (query: string, options?: SymbolSearchOptions) => Promise<SearchResult[]>;
  findSymbolUsages: (symbolName: string) => Promise<SymbolUsage[]>;

  // Phase 3: Diagram Export
  exportToMermaid: (options?: DiagramExportOptions) => Promise<string>;
  exportToPlantUML: (options?: DiagramExportOptions) => Promise<string>;

  // Phase 3: Call Graph
  getCallGraph: (filePath: string) => Promise<CallGraph>;
  findCallChains: (functionName: string) => Promise<CallChain[]>;

  // Data Flow Analysis
  getDataFlow: (identifier: string, targetFile?: string, variable?: string) => Promise<DataFlowResult>;
  rankFunctionsByImpact: () => Promise<{ rankedFunctions: Array<{ name: string; file: string; impactScore: number }> }>;

  // Phase 6: Project Export/Import
  exportProjectToFile: (outputPath: string, options?: { compressed?: boolean; includeViewState?: boolean }) => Promise<{
    success: boolean;
    path: string;
    size: number;
    error?: string;
  }>;
  importProjectFromFile: (filePath: string) => Promise<{
    success: boolean;
    data?: AnalysisResult;
    validation?: {
      valid: boolean;
      version: string;
      projectName: string;
      nodeCount: number;
      edgeCount: number;
      warnings: string[];
      errors: string[];
    };
    error?: string;
  }>;
  validateImportFile: (filePath: string) => Promise<{
    valid: boolean;
    version: string;
    projectName: string;
    nodeCount: number;
    edgeCount: number;
    warnings: string[];
    errors: string[];
  }>;

  // Phase 6: Git Branch Operations
  gitIsRepo: () => Promise<boolean>;
  gitGetBranches: () => Promise<GitBranch[]>;
  gitGetCurrentBranch: () => Promise<string | null>;
  gitAnalyzeBranch: (branchName: string) => Promise<AnalysisResult>;
  gitCompareBranches: (branchA: string, branchB: string) => Promise<{
    branchA: string;
    branchB: string;
    filesOnlyInA: string[];
    filesOnlyInB: string[];
    filesModified: string[];
  } | null>;

  // Native menu events
  onMenuAction: (callback: (action: string) => void) => void;
  offMenuAction: (callback: (action: string) => void) => void;
};

// ============= PHASE 3 TYPES =============

// Code Metrics
export interface CodeMetricsResult {
  complexity: number;
  coupling: {
    efferent: number;
    afferent: number;
    instability: number;
  };
  maintainabilityIndex: number;
  linesOfCode: number;
  linesOfComments: number;
  volume: number;
  healthRating: 'excellent' | 'good' | 'fair' | 'poor';
  suggestions: string[];
}

// Git Analysis
export interface GitCommit {
  hash: string;
  author: string;
  date: string;
  message: string;
  changes: number;
}

export interface FileChurn {
  filePath: string;
  commitsCount: number;
  totalAdditions: number;
  totalDeletions: number;
  netChange: number;
  churnScore: number;
  authorsCount: number;
}


// Symbol Search
export interface CodeSymbol {
  id: string;
  name: string;
  type: 'function' | 'class' | 'interface' | 'type' | 'enum' | 'const' | 'variable';
  filePath: string;
  line: number;
  column: number;
  exported: boolean;
}

export interface SearchResult {
  symbol: CodeSymbol;
  score: number;
  matches: Array<{
    start: number;
    end: number;
    line: number;
  }>;
}

export interface SymbolSearchOptions {
  types?: CodeSymbol['type'][];
  exportedOnly?: boolean;
  limit?: number;
}

export interface SymbolUsage {
  filePath: string;
  line: number;
  context: string;
}

// Call Graph
export interface CallNode {
  id: string;
  name: string;
  calls: string[];
  isEntryPoint?: boolean;
  filePath?: string;
  line?: number;
}

export interface CallGraph {
  nodes: CallNode[];
  edges: Array<{ from: string; to: string }>;
}

export type CallChain = string[];

// Diagram Export
export type MermaidDirection = 'TD' | 'TB' | 'BT' | 'RL' | 'LR';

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
  theme?: 'light' | 'dark' | 'neutral';
}


// ============= CODE METRICS =============
export interface CodeMetrics {
  cyclomaticComplexity: number;
  linesOfCode: number;
  linesOfComments: number;
  maintainabilityIndex: number;
  coupling: CouplingMetrics;
  cohesion: number;
}

export interface CouplingMetrics {
  efferent: number;        // Ce: outgoing dependencies
  afferent: number;        // Ca: incoming dependencies
  instability: number;     // I = Ce / (Ce + Ca)
}

// ============= LAYOUT DATA =============
export interface LayoutNode {
  id: string;
  x: number;
  y: number;
  z?: never;
}

export interface LayoutResult {
  nodes: LayoutNode[];
  edges: GraphEdge[];
}

// ============= VISUALIZATION CONFIG =============
export interface VisualizationConfig {
  nodeSize: {
    small: number;
    medium: number;
    large: number;
  };
  edgeWidth: {
    thin: number;
    normal: number;
    thick: number;
  };
  colors: {
    background: string;
    panel: string;
    border: string;
    text: {
      primary: string;
      secondary: string;
      disabled: string;
    };
    nodeType: Record<NodeType, string>;
    edgeType: Record<EdgeType, string>;
  };
}

// ============= CAMERA STATE =============
export interface CameraState {
  position: Position2D;
  target: Position2D;
  zoom: number;
}

// ============= SELECTION STATE =============
export interface SelectionState {
  selectedIds: Set<string>;
}

// ============= CIRCULAR DEPENDENCY =============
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

// ============= GIT BRANCH =============
export interface GitBranch {
  name: string;
  isCurrent: boolean;
  isRemote: boolean;
  commit: {
    hash: string;
    author: string;
    message: string;
    timestamp: Date;
  };
}

// ============= DATA FLOW =============
export interface DataFlowSource {
  file: string;
  type: 'FUNCTION_DEFINITION' | 'TYPE_DEFINITION' | 'VARIABLE_DEFINITION';
  line?: number;
}

export interface DataFlowConsumer {
  file: string;
  type: 'FUNCTION_CALL' | 'TYPE_REFERENCE' | 'VARIABLE_READ';
  line?: number;
}

export interface DataFlowStep {
  file: string;
  type: 'SOURCE' | 'CONSUMER' | 'TRANSFORMATION';
}

export interface DataFlowTransformation {
  file: string;
  from: string;
  to: string;
  description: string;
}

export interface DataFlowImpact {
  score: number;
  affectedFiles: string[];
  affectedFunctions: string[];
}

export interface VariableUsage {
  definition: { line: number; type: string };
  reads: Array<{ line: number; context: string }>;
  writes: Array<{ line: number; context: string }>;
}

export interface CrossFileFlow {
  sourceFile: string;
  sourceName: string;
  targetFiles: Array<{ file: string; usage: string }>;
}

export interface DataFlowResult {
  source: DataFlowSource | null;
  consumers: DataFlowConsumer[];
  flowChain: DataFlowStep[];
  transformations: DataFlowTransformation[];
  impact: DataFlowImpact;
  variableUsage?: VariableUsage;
  crossFileFlow?: CrossFileFlow[];
  rankedFunctions?: Array<{ name: string; file: string; impactScore: number }>;
}
