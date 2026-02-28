# bring_to_life.md

> **Project Working Name**: Yggdrasil (World Tree) - Codebase Visualization Platform
> **Motto**: *See Your Code, Understand Your Architecture*
> **Version**: 0.1.0 - Initial Architecture Plan
> **Last Updated**: 2026-02-25

---

## Table of Contents

1. [Executive Summary](#executive-summary)
2. [Project Vision](#project-vision)
3. [Technical Architecture](#technical-architecture)
4. [System Components](#system-components)
5. [Data Flow & Processing](#data-flow--processing)
6. [Visualization Engine](#visualization-engine)
7. [User Interface Design](#user-interface-design)
8. [Feature Roadmap](#feature-roadmap)
9. [Database Schema](#database-schema)
10. [API Design](#api-design)
11. [Security & Privacy](#security--privacy)
12. [Performance Strategy](#performance-strategy)
13. [Testing Strategy](#testing-strategy)
14. [Deployment & Distribution](#deployment--distribution)
15. [Future Plugin Architecture](#future-plugin-architecture)
16. [Diagrams & Flow Charts](#diagrams--flow-charts)

---

## 1. Executive Summary

### What We're Building

Yggdrasil is a **desktop application** that transforms codebases into **interactive 2D/3D visualizations**, enabling developers to:

- **Visually navigate** complex code relationships without reading thousands of files
- **Understand architecture** at a glance through dependency graphs and structural trees
- **Deep dive** into specific nodes to understand implementation details
- **Detect issues** like circular dependencies, code health problems, and architectural hotspots
- **Collaborate** with team members through shared visual understanding

### Key Differentiators

| Feature | Traditional Tools | Yggdrasil |
|---------|------------------|-----------|
| Navigation | File tree, text search | Visual graph exploration |
| Understanding | Mental model from reading | Explicit visual representation |
| Scale | Manual effort | Automatic for any size |
| Collaboration | Screenshots, docs | Interactive shared sessions (future) |
| Learning Curve | High (new codebase) | Low (visual onboarding) |

---

## 2. Project Vision

### Core Philosophy

> *"A developer should never have to read more than 10 files to understand what a module does and how it connects to the rest of the codebase."*

### Pain Points Addressed

1. **Cognitive Overload**: New developers spend weeks understanding codebase structure
2. **Hidden Dependencies**: Import chains create unexpected coupling
3. **Architectural Drift**: Code organization degrades over time
4. **Knowledge Silos**: Only seniors know certain parts of the codebase
5. **Onboarding Friction**: Getting productive takes too long

### Success Metrics

- **Time to First Understanding**: < 5 minutes for new codebases
- **Navigation Efficiency**: 10x faster than traditional file tree exploration
- **Issue Detection**: Identify 90% of circular dependencies automatically
- **User Adoption**: Active daily use by >70% of team members

---

## 3. Technical Architecture

### High-Level Stack

```
┌─────────────────────────────────────────────────────────────────┐
│                    Yggdrasil Desktop App                        │
├─────────────────────────────────────────────────────────────────┤
│  Frontend (Renderer Process)                                     │
│  ├─ React 18+ with TypeScript                                    │
│  ├─ React Three Fiber (3D) / React Flow (2D)                    │
│  ├─ Zustand (State Management)                                   │
│  ├─ TailwindCSS (Styling)                                        │
│  └─ Framer Motion (Animations)                                   │
├─────────────────────────────────────────────────────────────────┤
│  Backend (Main Process)                                           │
│  ├─ Node.js with TypeScript                                      │
│  ├─ Electron (Desktop Wrapper)                                   │
│  ├─ Worker Threads (Analysis Processing)                         │
│  ├─ Chokidar (File Watching)                                     │
│  └─ better-sqlite3 (Local Database)                              │
├─────────────────────────────────────────────────────────────────┤
│  Analysis Layer                                                   │
│  ├─ AST Parsers (per-language)                                   │
│  ├─ Dependency Graph Builder                                     │
│  ├─ Code Metrics Calculator                                      │
│  └─ Git History Analyzer                                         │
├─────────────────────────────────────────────────────────────────┤
│  Data Layer                                                       │
│  ├─ SQLite (Local Cache & Indexed Storage)                       │
│  ├─ File System (Raw Source Access)                              │
│  └─ IPC Bridge (Main ↔ Renderer Communication)                   │
└─────────────────────────────────────────────────────────────────┘
```

### Technology Choices

| Layer | Technology | Rationale |
|-------|-----------|-----------|
| **Desktop Wrapper** | Electron | Battle-tested, great ecosystem, easy to migrate to Tauri later |
| **Frontend Framework** | React + TypeScript | Mature ecosystem, excellent viz libraries (Three.js, D3, React Flow) |
| **3D Rendering** | React Three Fiber | Declarative Three.js, excellent for node-edge visualizations |
| **2D Graph** | React Flow | Purpose-built for node graphs, great performance |
| **State Management** | Zustand | Lightweight, TypeScript-first, no boilerplate |
| **Database** | SQLite (better-sqlite3) | Embedded, fast, perfect for local caching |
| **AST Parsing** | TypeScript Compiler API, @babel/parser, tree-sitter | Language-specific parsers for accuracy |
| **File Watching** | Chokidar | Reliable cross-platform file watcher |
| **Build Tool** | Vite | Fast HMR, modern, great for Electron |
| **Testing** | Vitest, Playwright, Testing Library | Fast unit tests, E2E coverage |

### Migration Paths (Architecture Flexibility)

```typescript
// TODO: Performance optimization escape hatches
// If performance issues arise with React, consider:
// - Rust + WASM core for analysis (via Tauri migration)
// - Canvas/WebGL direct rendering instead of React
// - Web Workers for off-main-thread processing

// MIGRATION_PATH_TAURI: When migrating to Tauri:
// 1. Move Node.js backend to Rust
// 2. Keep React frontend (mostly compatible)
// 3. Use Tauri's IPC instead of Electron's
// 4. Replace better-sqlite3 with rusqlite
```

---

## 4. System Components

### 4.1 Component Architecture Diagram

```
┌──────────────────────────────────────────────────────────────────────┐
│                          ELECTRON SHELL                              │
│  ┌─────────────────────┐          ┌─────────────────────────────┐   │
│  │   MAIN PROCESS      │          │      RENDERER PROCESS        │   │
│  │   (Node.js)         │  IPC     │      (React)                │   │
│  │                     │◄────────►│                             │   │
│  │ ┌─────────────────┐ │          │ ┌─────────────────────────┐ │   │
│  │ │ ProjectManager   │ │          │ │ AppRoot                 │ │   │
│  │ │ FileWatcher      │ │          │ │ ├─ LandingScreen        │ │   │
│  │ │ DatabaseManager  │ │          │ │ ├─ Workspace            │ │   │
│  │ │ IPCBridge        │ │          │ │ │   ├─ Sidebar          │ │   │
│  │ └─────────────────┘ │          │ │ │   ├─ Canvas2D/3D      │ │   │
│  │ ┌─────────────────┐ │          │ │ │   ├─ InspectorPanel   │ │   │
│  │ │ AnalysisOrchestrator│       │ │ │   └─ FilterPanel      │ │   │
│  │ │ ┌──────────────┐│ │          │ │ └─────────────────────────┘ │   │
│  │ │ │AST Parsers   ││ │          │ └─────────────────────────────┘   │
│  │ │ │Graph Builder ││ │                                            │
│  │ │ │Metrics Calc  ││ │                                            │
│  │ │ └──────────────┘│ │          ┌─────────────────────────────┐   │
│  │ ┌─────────────────┐ │          │      WORKER POOL             │   │
│  │ │ GitAnalyzer     │ │          │  (Web Workers)               │   │
│  │ │ PluginManager   │ │          │  ┌─────────────────────────┐ │   │
│  │ └─────────────────┘ │          │  │ GraphLayoutEngine       │ │   │
│  └─────────────────────┘          │  │ MetricsWorker           │ │   │
│                                    │  │ SearchIndexer           │ │   │
│                                    │  └─────────────────────────┘ │   │
│                                    └─────────────────────────────┘   │
└──────────────────────────────────────────────────────────────────────┘
```

### 4.2 Core Components

#### A. ProjectManager (Main Process)

**Responsibilities:**
- Manage multiple project instances
- Track recent projects with metadata
- Handle project lifecycle (open, close, switch)
- Coordinate between analysis and visualization

**Interface:**
```typescript
interface ProjectManager {
  // Project Management
  createProject(path: string, config: ProjectConfig): Promise<Project>;
  openProject(projectId: string): Promise<Project>;
  closeProject(projectId: string): Promise<void>;
  switchProject(projectId: string): Promise<void>;
  getRecentProjects(limit?: number): Promise<RecentProject[]>;

  // Demo Data
  loadDemoProject(): Promise<Project>;
  isDemoProject(projectId: string): boolean;
}
```

#### B. AnalysisOrchestrator (Main Process)

**Responsibilities:**
- Coordinate multi-stage analysis pipeline
- Manage worker thread pool
- Handle incremental updates
- Cache analysis results

**Interface:**
```typescript
interface AnalysisOrchestrator {
  // Full Analysis
  analyzeProject(project: Project): Promise<AnalysisResult>;
  analyzeIncremental(project: Project, changedFiles: string[]): Promise<AnalysisDelta>;

  // Stage Access
  getAST(filePath: string): Promise<ASTNode>;
  getDependencies(filePath: string): Promise<Dependency[]>;
  getDependents(filePath: string): Promise<Dependency[]>;
  getMetrics(filePath: string): Promise<CodeMetrics>;

  // Progress Reporting
  onProgress(callback: (progress: AnalysisProgress) => void): void;
}
```

#### C. AST Parsers (Worker Pool)

**Language Support Matrix:**

| Language | Parser | Status | Notes |
|----------|--------|--------|-------|
| TypeScript | TypeScript Compiler API | ✅ Implemented | Full type info, imports/exports |
| JavaScript | Babel Parser | ✅ Implemented | JSX support |
| **Go** | **tree-sitter-go** | ✅ **Implemented** | **Package decls, imports, functions, structs, interfaces** |
| Python | tree-sitter-python | ❌ Not Started | Planned for Phase 4 |
| Rust | tree-sitter-rust | ❌ Not Started | Planned for Phase 4 |
| Java | tree-sitter-java | ❌ Not Started | Planned for Phase 4 |
| C# | tree-sitter-c-sharp | ❌ Not Started | Planned for Phase 4 |
| PHP | tree-sitter-php | ❌ Not Started | Planned for Phase 4 |
| Ruby | tree-sitter-ruby | ❌ Not Started | Planned for Phase 4 |

**Parser Interface:**
```typescript
interface LanguageParser {
  language: string;
  extensions: string[];

  parse(filePath: string, content: string): ParseResult;
  extractImports(ast: ASTNode): Import[];
  extractExports(ast: ASTNode): Export[];
  extractDefinitions(ast: ASTNode): Definition[];
  extractReferences(ast: ASTNode, position: Position): Reference[];

  // Optional advanced features
  extractTypes?(ast: ASTNode): TypeDefinition[];
  extractCallGraph?(ast: ASTNode): CallEdge[];
}
```

#### D. GraphBuilder (Worker Pool)

**Responsibilities:**
- Build dependency graph from AST data
- Detect circular dependencies
- Calculate graph metrics
- Support incremental updates

**Graph Structure:**
```typescript
interface CodeGraph {
  nodes: Map<NodeId, GraphNode>;
  edges: Map<EdgeId, GraphEdge>;
  metadata: GraphMetadata;

  // Indexes for fast queries
  nodesByFile: Map<FilePath, NodeId[]>;
  nodesByType: Map<NodeType, NodeId[]>;
  adjacencyList: Map<NodeId, Set<EdgeId>>;
  reverseAdjacencyList: Map<NodeId, Set<EdgeId>>;
}

interface GraphNode {
  id: NodeId;
  fileId: string;
  name: string;
  type: NodeType;
  // NodeType: FILE | COMPONENT | FUNCTION | CLASS | HOOK | MODULE | PAGE | UTILITY | STYLE | TEST

  position: NodePosition;  // For 2D/3D layout
  metadata: NodeMetadata;
}

interface GraphEdge {
  id: EdgeId;
  source: NodeId;
  target: NodeId;
  type: EdgeType;
  // EdgeType: IMPORTS | EXPORTS | CALLS | EXTENDS | IMPLEMENTS | USES | CONTAINS

  weight: number;
  metadata: EdgeMetadata;
}
```

#### E. GraphLayoutEngine (Worker Pool)

**Layout Algorithms:**

1. **Force-Directed** (Default 2D)
   - D3-force based
   - Configurable repulsion/attraction
   - Good for overview

2. **Hierarchical** (Top-Down / Left-Right)
   - Dagre-based
   - Layer-based assignment
   - Good for understanding flow

3. **Circular**
   - Radial layout
   - Good for detecting cycles

4. **3D Isometric**
   - Multi-layered force-directed
   - Z-axis by dependency depth
   - Good for large codebases

#### F. VisualizationEngine (Renderer)

**Components:**
- `Canvas2D`: React Flow based 2D graph
- `Canvas3D`: React Three Fiber based 3D scene
- `NodeRenderer`: Handles different node types with custom renderers
- `EdgeRenderer`: Handles different edge types with animations
- `CameraController`: Unified camera for both 2D/3D
- `InteractionHandler`: Click, hover, drag, zoom, pan

#### G. DatabaseManager (Main Process)

**Responsibilities:**
- Manage SQLite database lifecycle
- Provide query interface
- Handle migrations
- Implement caching strategy

---

## 5. Data Flow & Processing

### 5.1 Analysis Pipeline

```
┌─────────────────────────────────────────────────────────────────────────┐
│                         ANALYSIS PIPELINE                               │
└─────────────────────────────────────────────────────────────────────────┘

   USER ACTION
       │
       ▼
┌──────────────┐     ┌──────────────┐     ┌──────────────┐
│ Project      │────▶│ File Scanner │────▶│ File Filter  │
│ Selection    │     │              │     │ (ignore list)│
└──────────────┘     └──────────────┘     └──────────────┘
                                                │
                                                ▼
                                         ┌──────────────┐
                                         │ Language     │
                                         │ Detection    │
                                         └──────────────┘
                                                │
                    ┌───────────────────────────┼───────────────────────────┐
                    ▼                           ▼                           ▼
            ┌───────────────┐           ┌───────────────┐           ┌───────────────┐
            │ TypeScript    │           │ JavaScript    │           │ Other         │
            │ Parser        │           │ Parser        │           │ Parsers       │
            └───────────────┘           └───────────────┘           └───────────────┘
                    │                           │                           │
                    └───────────────────────────┼───────────────────────────┘
                                                ▼
                                         ┌──────────────┐
                                         │ Import/      │
                                         │ Export       │
                                         │ Extraction   │
                                         └──────────────┘
                                                │
                                                ▼
                                         ┌──────────────┐
                                         │ Dependency   │
                                         │ Graph Build  │
                                         └──────────────┘
                                                │
                    ┌───────────────────────────┼───────────────────────────┐
                    ▼                           ▼                           ▼
            ┌───────────────┐           ┌───────────────┐           ┌───────────────┐
            │ Cycle         │           │ Metrics       │           │ Layout        │
            │ Detection     │           │ Calculation   │           │ Computation   │
            └───────────────┘           └───────────────┘           └───────────────┘
                    │                           │                           │
                    └───────────────────────────┼───────────────────────────┘
                                                ▼
                                         ┌──────────────┐
                                         │ Result       │
                                         │ Storage      │
                                         │ (SQLite)     │
                                         └──────────────┘
                                                │
                                                ▼
                                         ┌──────────────┐
                                         │ Visualization│
                                         │ Data         │
                                         │ Preparation  │
                                         └──────────────┘
                                                │
                                                ▼
                                         ┌──────────────┐
                                         │ Renderer     │
                                         │ Update       │
                                         └──────────────┘
```

### 5.2 Incremental Update Flow

```
┌─────────────────────────────────────────────────────────────────────────┐
│                      INCREMENTAL UPDATE PIPELINE                         │
└─────────────────────────────────────────────────────────────────────────┘

   FILE WATCHER (Chokidar)
       │
       │ on('change') | on('add') | on('unlink')
       ▼
┌──────────────┐
│ Debounce     │ (100ms default, configurable)
│ Aggregator   │
└──────────────┘
       │
       ▼
┌──────────────┐     ┌──────────────┐
│ Affected     │────▶│ Dependency   │
│ File Set     │     │ Subgraph     │
└──────────────┘     └──────────────┘
       │                     │
       │                     ▼
       │              ┌──────────────┐
       │              │ Invalidate   │
       │              │ Cache        │
       │              └──────────────┘
       │                     │
       ▼                     ▼
┌──────────────┐     ┌──────────────┐
│ Re-parse     │────▶│ Graph Update │
│ Changed Only │     │ (Delta)      │
└──────────────┘     └──────────────┘
                            │
                            ▼
                     ┌──────────────┐
                     │ Metrics      │
                     │ Recalculation│
                     └──────────────┘
                            │
                            ▼
                     ┌──────────────┐
                     │ Layout       │
                     │ Adjustment   │
                     └──────────────┘
                            │
                            ▼
                     ┌──────────────┐
                     │ Renderer     │
                     │ Update       │
                     └──────────────┘
```

### 5.3 Data Models

#### Core Data Types

```typescript
// ============= PROJECT =============
interface Project {
  id: string;
  name: string;
  path: string;
  createdAt: Date;
  lastAccessed: Date;
  languageStats: LanguageStats[];
  config: ProjectConfig;
  isDemo: boolean;
}

interface ProjectConfig {
  ignorePatterns: string[];
  includePatterns: string[];
  analysisDepth: number;
  excludedNodeTypes: NodeType[];
  layoutAlgorithm: LayoutAlgorithm;
}

// ============= ANALYSIS RESULTS =============
interface AnalysisResult {
  projectId: string;
  version: string;
  timestamp: Date;
  graph: CodeGraph;
  metrics: ProjectMetrics;
  issues: DetectedIssue[];
}

interface ProjectMetrics {
  totalFiles: number;
  totalLines: number;
  totalNodes: number;
  totalEdges: number;
  maxDepth: number;
  avgCyclomaticComplexity: number;
  languageDistribution: Map<string, number>;
  fileStats: FileStats;
}

interface FileStats {
  byExtension: Map<string, number>;
  byType: Map<NodeType, number>;
  largestFiles: FileSizeInfo[];
  mostComplexFiles: ComplexityInfo[];
}

interface DetectedIssue {
  id: string;
  type: IssueType;
  // IssueType: CIRCULAR_DEPENDENCY | HIGH_CYCLOMATIC | DEEP_NESTING |
  //           LARGE_FILE | DUPLICATE_CODE | ORPHANED_FILE

  severity: 'low' | 'medium' | 'high' | 'critical';
  message: string;
  locations: Location[];
  suggestions: string[];
}

// ============= GRAPH DATA =============
type NodeType =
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

type EdgeType =
  | 'IMPORTS'        // ES6 import or CommonJS require
  | 'EXPORTS'        // Re-exports
  | 'CALLS'          // Function call
  | 'EXTENDS'        // Class inheritance
  | 'IMPLEMENTS'     // Interface implementation
  | 'USES'           // Type usage
  | 'CONTAINS'       // File/directory contains
  | 'RENDER'         // Component renders another
  | 'PROVIDES'       // Context provider

interface NodeMetadata {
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
  gitChurn: number;        // How often this file changes
  lastCommit: CommitInfo;
  contributors: string[];
}

interface EdgeMetadata {
  lineNumbers?: number[];
  isDynamic: boolean;
  isTypeOnly: boolean;
  strength: number;        // 0-1, how strong is the connection
}

// ============= CODE METRICS =============
interface CodeMetrics {
  cyclomaticComplexity: number;
  linesOfCode: number;
  linesOfComments: number;
  maintainabilityIndex: number;
  halsteadMetrics?: HalsteadMetrics;
  coupling: CouplingMetrics;
  cohesion: number;
}

interface CouplingMetrics {
  efferent: number;        // Ce: outgoing dependencies
  afferent: number;        // Ca: incoming dependencies
  instability: number;     // I = Ce / (Ce + Ca)
}

// ============= SEARCH =============
interface SearchIndex {
  files: Map<string, FileIndex>;
  symbols: Map<string, SymbolIndex>;
  dependencies: Map<string, DepIndex>;
}

interface SearchResult {
  type: 'file' | 'symbol' | 'dependency';
  id: string;
  name: string;
  path: string;
  matchType: MatchType;
  relevanceScore: number;
  context: SearchContext;
}
```

---

## 6. Visualization Engine

### 6.1 Rendering Architecture

```
┌─────────────────────────────────────────────────────────────────────────┐
│                        VISUALIZATION ENGINE                             │
├─────────────────────────────────────────────────────────────────────────┤
│                                                                         │
│   ┌─────────────────────────────────────────────────────────────────┐   │
│   │                     VisualizationService                        │   │
│   │  ┌─────────────┐  ┌─────────────┐  ┌─────────────┐             │   │
│   │  │ Data        │  │ Layout      │  │ Animation   │             │   │
│   │  │ Transform   │  │ Engine      │  │ Controller  │             │   │
│   │  └─────────────┘  └─────────────┘  └─────────────┘             │   │
│   └─────────────────────────────────────────────────────────────────┘   │
│                              │                                          │
│           ┌──────────────────┼──────────────────┐                      │
│           ▼                  ▼                  ▼                      │
│   ┌───────────────┐  ┌───────────────┐  ┌───────────────┐              │
│   │ Canvas2D      │  │ Canvas3D      │  │ Minimap       │              │
│   │ (React Flow)  │  │ (Three.js)    │  │ (Custom)      │              │
│   └───────────────┘  └───────────────┘  └───────────────┘              │
│           │                  │                  │                      │
│           └──────────────────┼──────────────────┘                      │
│                              ▼                                          │
│                    ┌─────────────────────┐                              │
│                    │ Unified Camera      │                              │
│                    │ Controller          │                              │
│                    └─────────────────────┘                              │
└─────────────────────────────────────────────────────────────────────────┘
```

### 6.2 2D Visualization (React Flow)

**Features:**
- Force-directed layout with D3-force
- Custom node components for each type
- Animated edge connections
- Mini-map for navigation
- Zoom/pan controls
- Selection multi-select
- Drag to reorganize

**Node Styles by Type:**

```typescript
const NODE_STYLES: Record<NodeType, NodeStyleConfig> = {
  COMPONENT: {
    shape: 'rounded-rect',
    color: '#3b82f6',      // Blue
    icon: 'widgets',
    size: 'medium',
    borderColor: 'blue-500',
    borderWidth: 2,
  },
  HOOK: {
    shape: 'pill',
    color: '#a855f7',      // Purple
    icon: 'functions',
    size: 'small',
    borderColor: 'purple-500',
  },
  PAGE: {
    shape: 'rect',
    color: '#22c55e',      // Green
    icon: 'web',
    size: 'large',
    borderColor: 'green-500',
    borderWidth: 2,
  },
  UTILITY: {
    shape: 'rounded-rect',
    color: '#64748b',      // Slate
    icon: 'code',
    size: 'small',
    borderColor: 'slate-500',
  },
  STYLE: {
    shape: 'pill',
    color: '#ec4899',      // Pink
    icon: 'palette',
    size: 'small',
    borderColor: 'pink-500',
  },
  TEST: {
    shape: 'diamond',
    color: '#f59e0b',      // Amber
    icon: 'science',
    size: 'medium',
    borderColor: 'amber-500',
    borderStyle: 'dashed',
  },
  // ... more types
};
```

**Edge Styles:**

```typescript
const EDGE_STYLES: Record<EdgeType, EdgeStyleConfig> = {
  IMPORTS: {
    type: 'smoothstep',
    color: '#64748b',
    strokeWidth: 1.5,
    animated: false,
    arrowhead: true,
  },
  CALLS: {
    type: 'bezier',
    color: '#2b7cee',
    strokeWidth: 2,
    animated: true,        // Flow animation
    arrowhead: true,
  },
  RENDER: {
    type: 'bezier',
    color: '#22c55e',
    strokeWidth: 2,
    animated: true,
    arrowhead: false,
    pattern: 'dashed',
  },
  EXTENDS: {
    type: 'elbow',
    color: '#a855f7',
    strokeWidth: 2,
    animated: false,
    arrowhead: true,
    pattern: 'solid',
  },
};
```

### 6.3 3D Visualization (React Three Fiber)

**Scene Layout:**

```
        ┌─────────────────────────────────────────┐
        │           3D Viewport                   │
        │  ┌─────────────────────────────────┐   │
        │  │         Lighting                │   │
        │  │  ┌─────────┐  ┌─────────┐       │   │
        │  │  │ Ambient │  │ Point   │       │   │
        │  │  └─────────┘  └─────────┘       │   │
        │  └─────────────────────────────────┘   │
        │                                        │
        │  ┌─────────────────────────────────┐   │
        │  │         Grid Floor              │   │
        │  │  (40x40 units, radial fade)     │   │
        │  └─────────────────────────────────┘   │
        │                                        │
        │  ┌─────────────────────────────────┐   │
        │  │         Node Clusters           │   │
        │  │  ┌─────────────────────────┐    │   │
        │  │  │  Z-axis: Depth Level    │    │   │
        │  │  │  ┌─────┐ ┌─────┐ ┌─────┐│    │   │
        │  │  │  │Node │ │Node │ │Node ││    │   │
        │  │  │  │ L3  │ │ L2  │ │ L1  ││    │   │
        │  │  │  └─────┘ └─────┘ └─────┘│    │   │
        │  │  └─────────────────────────┘    │   │
        │  └─────────────────────────────────┘   │
        │                                        │
        │  ┌─────────────────────────────────┐   │
        │  │         Connection Lines        │   │
        │  │  (Curved, gradient opacity)     │   │
        │  └─────────────────────────────────┘   │
        │                                        │
        │  ┌─────────────────────────────────┐   │
        │  │         Camera Control          │   │
        │  │  (OrbitControls with limits)    │   │
        │  └─────────────────────────────────┘   │
        └─────────────────────────────────────────┘
```

**3D Node Implementation:**

```typescript
interface Node3DProps {
  node: GraphNode;
  position: [number, number, number];
  isSelected: boolean;
  isHighlighted: boolean;
  onClick: (node: GraphNode) => void;
  onHover: (node: GraphNode | null) => void;
}

// Node3D: React Three Fiber component
// - Uses HTML/CSS3DRenderer for labels
// - Uses Mesh for node body
// - Emissive glow for selected state
// - Scale animation on hover
```

**Camera Controls:**

```typescript
interface CameraController {
  // 2D Mode
  fitToScreen(): void;
  zoomToNode(nodeId: string): void;
  panToCenter(): void;

  // 3D Mode
  orbit(target: Vector3): void;
  setViewAngle(polar: number, azimuthal: number): void;
  resetCamera(): void;

  // Shared
  setZoomLevel(level: number): void;
  animateTransition(to: CameraState, duration: number): void;
}
```

### 6.4 View Transitions

```typescript
// Seamlessly transition between 2D and 3D views
interface ViewTransition {
  from: '2d' | '3d';
  to: '2d' | '3d';
  duration: number;

  // Interpolate node positions from 2D (x,y) to 3D (x,y,z)
  interpolateNodes(
    nodes2D: NodePosition2D[],
    nodes3D: NodePosition3D[],
    progress: number
  ): NodePosition[];

  // Camera transition
  animateCamera(
    from: CameraState2D | CameraState3D,
    to: CameraState2D | CameraState3D
  ): void;
}
```

---

## 7. User Interface Design

### 7.1 Screen Map

```
┌─────────────────────────────────────────────────────────────────────────┐
│                              UI SCREEN FLOW                             │
└─────────────────────────────────────────────────────────────────────────┘

                    ┌──────────────────┐
                    │   SPLASH SCREEN  │
                    │   (Loading)      │
                    └────────┬─────────┘
                             │
                             ▼
                    ┌──────────────────┐
                    │  LANDING SCREEN  │◄─────────────┐
                    │  (Project Select)│              │
                    └────────┬─────────┘              │
                             │                        │
                             │ New / Open Project     │
                             ▼                        │
                    ┌──────────────────┐              │
                    │  LOADING SCREEN  │              │
                    │  (Analysis)      │              │
                    └────────┬─────────┘              │
                             │                        │
                             ▼                        │
                    ┌──────────────────┐              │
                    │   MAIN WORKSPACE │              │
                    │ ┌──────────────┐ │              │
                    │ │   Sidebar    │ │              │
                    │ │ (File Tree)  │ │              │
                    │ └──────────────┘ │              │
                    │ ┌──────────────┐ │              │
                    │ │   Canvas     │ │              │
                    │ │ (2D / 3D)    │ │              │
                    │ └──────────────┘ │              │
                    │ ┌──────────────┐ │              │
                    │ │  Inspector   │ │              │
                    │ │  (Selected)  │ │              │
                    │ └──────────────┘ │              │
                    └────────┬─────────┘              │
                             │                        │
                    ┌────────┴─────────┐              │
                    ▼                  ▼              │
            ┌───────────┐       ┌───────────┐         │
            │ SETTINGS  │       │ FILTERS   │         │
            │ PANEL     │       │ PANEL     │         │
            └───────────┘       └───────────┘         │
                                                          │
                                    ┌─────────────────────┘
                                    │
                                    │ Cmd/Ctrl + K
                                    ▼
                             ┌──────────────┐
                             │ COMMAND      │
                             │ PALETTE      │
                             │ (Quick       │
                             │  Actions)    │
                             └──────────────┘
```

### 7.2 Component Hierarchy

```typescript
// ============= APP ROOT =============
AppRoot
├─ SplashScreen
├─ LandingScreen
│  ├─ ProjectCard (recent projects)
│  ├─ ImportActions
│  │  ├─ LocalFolderPicker
│  │  ├─ GitUrlInput
│  │  ├─ ArchiveImporter
│  │  └─ DemoLoader
│  └─ DiscoverFeatures (tutorials)
├─ LoadingScreen
│  ├─ ProgressBar
│  ├─ StatusMessage
│  └─ TerminalLog
├─ MainWorkspace
│  ├─ TopNav
│  │  ├─ Logo
│  │  ├─ Breadcrumb
│  │  ├─ ViewToggle (2D/3D)
│  │  ├─ SearchBar
│  │  └─ UserMenu
│  ├─ Sidebar
│  │  ├─ FileTree
│  │  ├─ FilterControls
│  │  └─ Minimap
│  ├─ CanvasContainer
│  │  ├─ Canvas2D / Canvas3D
│  │  ├─ FloatingControls
│  │  │  ├─ ZoomControls
│  │  │  ├─ LayoutSelector
│  │  │  └─ ExportButton
│  │  └─ Legend
│  ├─ InspectorPanel
│  │  ├─ NodeInfo
│  │  ├─ DependenciesList
│  │  ├─ MetricsCard
│  │  ├─ CodePreview
│  │  └─ ActionsBar
│  └─ StatusBar
│     ├─ ProjectInfo
│     ├─ AnalysisStatus
│     └─ PerformanceMetrics
├─ SettingsPanel
└─ CommandPalette (overlay)
```

### 7.3 Design System

**Color Palette (Dark Mode Default):**

```typescript
const THEME = {
  // Primary colors
  primary: {
    50: '#eff6ff',
    100: '#dbeafe',
    400: '#60a5fa',
    500: '#3b82f6',  // Main brand color
    600: '#2563eb',
  },

  // Node type colors
  nodeType: {
    component: '#3b82f6',   // Blue
    hook: '#a855f7',        // Purple
    page: '#22c55e',        // Green
    utility: '#64748b',     // Slate
    style: '#ec4899',       // Pink
    test: '#f59e0b',        // Amber
    type: '#06b6d4',        // Cyan
    config: '#8b5cf6',      // Violet
  },

  // Background colors
  background: {
    main: '#0B1118',        // Deep charcoal
    panel: '#161F2C',       // Slightly lighter
    elevated: '#1a2432',    // For cards/modals
  },

  // Status colors
  status: {
    success: '#22c55e',
    warning: '#f59e0b',
    error: '#ef4444',
    info: '#3b82f6',
  },

  // Text colors
  text: {
    primary: '#f1f5f9',
    secondary: '#94a3b8',
    tertiary: '#64748b',
    disabled: '#475569',
  },
};
```

**Typography:**

```typescript
const TYPOGRAPHY = {
  fontFamily: {
    sans: 'Inter, system-ui, sans-serif',
    mono: 'JetBrains Mono, monospace',
  },

  fontSize: {
    xs: '0.75rem',    // 12px
    sm: '0.875rem',   // 14px
    base: '1rem',     // 16px
    lg: '1.125rem',   // 18px
    xl: '1.25rem',    // 20px
    '2xl': '1.5rem',  // 24px
  },

  fontWeight: {
    normal: 400,
    medium: 500,
    semibold: 600,
    bold: 700,
  },
};
```

**Spacing (8px grid):**

```typescript
const SPACING = {
  1: '4px',
  2: '8px',
  3: '12px',
  4: '16px',
  5: '20px',
  6: '24px',
  8: '32px',
  10: '40px',
  12: '48px',
  16: '64px',
};
```

---

## 8. Feature Roadmap

### Phase 1: MVP (0-3 months) ✅ **COMPLETED**

**Goal:** Functional desktop app that visualizes JS/TS codebases

- [x] Project scaffolding (Electron + React + TS)
- [x] Basic AST parser for TypeScript/JavaScript
- [x] Simple dependency graph construction
- [x] 2D graph visualization (React Flow)
- [x] File tree sidebar
- [x] Node inspector panel
- [x] Local folder import
- [x] Demo project data
- [x] Recent projects list
- [x] Basic search (filename)

**Deliverable:** Usable tool for small React/Next.js projects (<1000 files) ✅

### Phase 2: Enhanced Visualization (1-2 months) ⚠️ **PARTIALLY COMPLETED**

**Goal:** Professional visualization experience

- [ ] 3D visualization (React Three Fiber) — **REMOVED/NOT IMPLEMENTED**
- [ ] 2D/3D view switching with transition — **N/A (no 3D view)**
- [x] Force-directed layout algorithm
- [x] Hierarchical layout option
- [x] Minimap navigation
- [x] Zoom/pan controls
- [x] Node grouping/clustering
- [x] Edge filtering by type
- [x] Custom node renderers by type
- [x] Animated edge connections
- [x] Flow view (focus-based upstream/downstream visualization)

**Deliverable:** Polished 2D visualization supporting medium projects ✅
**Note:** 3D view was removed. Current implementation has two 2D views: "Graph" (full dependency graph) and "Flow" (focus-based flow visualization).

### Phase 3: Analysis Features (2-3 months) ✅ **COMPLETED**

**Goal:** Deeper code understanding features

- [x] Circular dependency detection
- [x] Code health metrics (complexity, coupling)
- [x] Git history analysis
- [x] File watching + incremental updates
- [x] Advanced search (symbol-based)
- [x] Filter panel with controls
- [x] Bundle size analysis (webpack/vite)
- [x] Hotspot detection (git churn)
- [x] Call graph traversal
- [x] Export to diagram (Mermaid/PlantUML)
- [x] Project export/import (snapshots)

**Deliverable:** Comprehensive analysis tool ✅
**Status:** All features implemented with test coverage

### Phase 4: Multi-Language Support (2-3 months) 🔄 **IN PROGRESS**

**Goal:** Support for all major languages

- [x] TypeScript parser (MVP - TypeScript Compiler API)
- [x] JavaScript/JSX parser (MVP - Babel parser)
- [ ] Python parser (tree-sitter)
- [x] **Go parser (tree-sitter)** ✅ **COMPLETED**
- [ ] Rust parser (tree-sitter)
- [ ] Java parser (tree-sitter)
- [ ] C# parser (tree-sitter)
- [ ] PHP parser (tree-sitter)
- [ ] Ruby parser (tree-sitter)
- [ ] Language-agnostic heuristics
- [x] **Multi-language project support** (TS/JS + Go)

**Deliverable:** Language-agnostic codebase visualizer
**Status:** TypeScript/JavaScript/Go supported. TDD approach with comprehensive test coverage (22 Go parser tests, 11 data flow tests, 17 integration tests).

### Phase 5: Advanced Features (3-4 months) 🔄 **IN PROGRESS**

**Goal:** Differentiating features

- [x] **Data flow analysis** ✅ **COMPLETED**
  - Source identification (where functions/types are defined)
  - Consumer detection (find all files using an identifier)
  - Impact analysis (change impact scores)
  - Variable tracking within files
  - Cross-file flow visualization
  - Function ranking by impact
  - UI with tabs (Metrics/Data Flow) in Inspector panel
- [ ] Feature-to-code tracing
- [ ] Semantic code search (future AI integration)
- [ ] Auto-documentation generation
- [ ] Predictive insights (refactoring suggestions)
- [ ] Knowledge mapping (team awareness)
- [x] Git branch filtering
- [x] Commit diff visualization
- [ ] PR impact analysis

**Deliverable:** Advanced code intelligence platform
**Status:** Data flow analysis fully implemented with UI. Git branch filtering implemented.

### Phase 6: Collaboration (3-4 months) 🔄 **IN PROGRESS**

**Goal:** Team features

- [x] Project export/import (shareable format)
- [ ] Async collaboration (comments on nodes)
- [ ] Session recording and replay
- [ ] Guided tours creation
- [ ] Real-time collaboration foundation

**Deliverable:** Team-ready platform
**Status:** Project export/import implemented with compression and validation

### Phase 7: Polish & Optimization (2-3 months)

**Goal:** Production-ready performance

- [ ] Performance optimization for large projects
- [ ] Virtual rendering for 10000+ nodes
- [ ] Web Workers for all analysis
- [ ] Caching optimization
- [ ] Memory profiling and fixes
- [ ] Accessibility audit and fixes
- [ ] Internationalization (i18n)
- [ ] Keyboard shortcut customization
- [ ] Theme customization

**Deliverable:** Production-ready application

### Phase 8: Ecosystem (Ongoing)

**Goal:** Extensibility and community

- [ ] Plugin architecture foundation
- [ ] Custom visualizer API
- [ ] Custom parser API
- [ ] Custom exporter API
- [ ] Community extension registry
- [ ] CLI tool headless mode
- [ ] CI/CD integration
- [ ] Team dashboard (web version)

---

## 9. Database Schema

### 9.1 SQLite Schema

```sql
-- ============= PROJECTS =============
CREATE TABLE projects (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    path TEXT NOT NULL UNIQUE,
    created_at INTEGER NOT NULL,
    last_accessed INTEGER NOT NULL,
    is_demo INTEGER DEFAULT 0,
    config_json TEXT,  -- JSON for ProjectConfig
);

-- Index for recent projects lookup
CREATE INDEX idx_projects_last_accessed ON projects(last_accessed DESC);

-- ============= FILES =============
CREATE TABLE files (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    path TEXT NOT NULL,
    relative_path TEXT NOT NULL,
    language TEXT NOT NULL,
    size INTEGER NOT NULL,
    line_count INTEGER NOT NULL,
    last_modified INTEGER NOT NULL,
    hash TEXT NOT NULL,  -- For change detection
    FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
    UNIQUE(project_id, relative_path)
);

CREATE INDEX idx_files_project ON files(project_id);
CREATE INDEX idx_files_language ON files(language);

-- ============= NODES =============
CREATE TABLE nodes (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    file_id TEXT NOT NULL,
    name TEXT NOT NULL,
    type TEXT NOT NULL,  -- NodeType enum
    parent_id TEXT,      -- For nested definitions
    metadata_json TEXT,  -- NodeMetadata as JSON
    position_x REAL,
    position_y REAL,
    position_z REAL,
    FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
    FOREIGN KEY (file_id) REFERENCES files(id) ON DELETE CASCADE,
    FOREIGN KEY (parent_id) REFERENCES nodes(id)
);

CREATE INDEX idx_nodes_project ON nodes(project_id);
CREATE INDEX idx_nodes_file ON nodes(file_id);
CREATE INDEX idx_nodes_type ON nodes(type);
CREATE INDEX idx_nodes_parent ON nodes(parent_id);

-- ============= EDGES =============
CREATE TABLE edges (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    source_id TEXT NOT NULL,
    target_id TEXT NOT NULL,
    type TEXT NOT NULL,  -- EdgeType enum
    weight REAL DEFAULT 1.0,
    metadata_json TEXT,  -- EdgeMetadata as JSON
    FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
    FOREIGN KEY (source_id) REFERENCES nodes(id) ON DELETE CASCADE,
    FOREIGN KEY (target_id) REFERENCES nodes(id) ON DELETE CASCADE
);

CREATE INDEX idx_edges_project ON edges(project_id);
CREATE INDEX idx_edges_source ON edges(source_id);
CREATE INDEX idx_edges_target ON edges(target_id);
CREATE INDEX idx_edges_type ON edges(type);

-- ============= METRICS =============
CREATE TABLE file_metrics (
    file_id TEXT PRIMARY KEY,
    cyclomatic_complexity INTEGER DEFAULT 1,
    lines_of_code INTEGER DEFAULT 0,
    lines_of_comments INTEGER DEFAULT 0,
    maintainability_index REAL DEFAULT 0,
    coupling_efferent INTEGER DEFAULT 0,
    coupling_afferent INTEGER DEFAULT 0,
    instability REAL DEFAULT 0,
    FOREIGN KEY (file_id) REFERENCES files(id) ON DELETE CASCADE
);

-- ============= ISSUES =============
CREATE TABLE issues (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    type TEXT NOT NULL,
    severity TEXT NOT NULL,
    message TEXT NOT NULL,
    locations_json TEXT,  -- Array of Location
    suggestions_json TEXT,  -- Array of string
    created_at INTEGER NOT NULL,
    resolved INTEGER DEFAULT 0,
    FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
);

CREATE INDEX idx_issues_project ON issues(project_id);
CREATE INDEX idx_issues_severity ON issues(severity);
CREATE INDEX idx_issues_resolved ON issues(resolved);

-- ============= GIT HISTORY =============
CREATE TABLE git_commits (
    hash TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    author TEXT NOT NULL,
    message TEXT NOT NULL,
    committed_at INTEGER NOT NULL,
    FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
);

CREATE TABLE git_file_changes (
    id TEXT PRIMARY KEY,
    commit_hash TEXT NOT NULL,
    file_id TEXT NOT NULL,
    change_type TEXT NOT NULL,  -- ADDED, MODIFIED, DELETED, RENAMED
    lines_added INTEGER DEFAULT 0,
    lines_deleted INTEGER DEFAULT 0,
    FOREIGN KEY (commit_hash) REFERENCES git_commits(hash) ON DELETE CASCADE,
    FOREIGN KEY (file_id) REFERENCES files(id) ON DELETE CASCADE
);

-- ============= SEARCH INDEX =============
CREATE VIRTUAL TABLE files_fts USING fts5(
    path,
    name,
    content,
    tokenize = 'porter ascii'
);

-- Trigger to keep FTS updated
CREATE TRIGGER files_fts_insert AFTER INSERT ON files BEGIN
    INSERT INTO files_fts(rowid, path, name)
    VALUES (new.id, new.relative_path, substr(new.relative_path, -1, instr(new.relative_path, '/')));
END;

-- ============= ANALYSIS VERSIONS =============
CREATE TABLE analysis_versions (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    version TEXT NOT NULL,  -- Semver-like versioning
    timestamp INTEGER NOT NULL,
    node_count INTEGER NOT NULL,
    edge_count INTEGER NOT NULL,
    duration_ms INTEGER NOT NULL,
    FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
);

CREATE INDEX idx_analysis_versions_project ON analysis_versions(project_id);

-- ============= RECENT PROJECTS CACHE =============
CREATE TABLE recent_projects_cache (
    project_id TEXT PRIMARY KEY,
    last_node_count INTEGER,
    last_edge_count INTEGER,
    thumbnail_image TEXT,  -- Base64 preview image
    FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
);
```

### 9.2 Data Access Layer

```typescript
// ============= DATABASE MANAGER =============
interface DatabaseManager {
    // Projects
    createProject(project: Project): Promise<void>;
    getProject(id: string): Promise<Project | null>;
    getProjectByPath(path: string): Promise<Project | null>;
    updateProject(id: string, updates: Partial<Project>): Promise<void>;
    deleteProject(id: string): Promise<void>;
    getRecentProjects(limit?: number): Promise<RecentProject[]>;
    markProjectAccessed(id: string): Promise<void>;

    // Files
    upsertFile(file: FileInfo): Promise<void>;
    getFile(id: string): Promise<FileInfo | null>;
    getFilesByProject(projectId: string): Promise<FileInfo[]>;
    deleteFile(id: string): Promise<void>;
    getModifiedFiles(projectId: string, since: Date): Promise<FileInfo[]>;

    // Nodes
    upsertNode(node: GraphNode): Promise<void>;
    getNodesByProject(projectId: string): Promise<GraphNode[]>;
    getNodesByFile(fileId: string): Promise<GraphNode[]>;
    getNode(id: string): Promise<GraphNode | null>;
    deleteNode(id: string): Promise<void>;
    updateNodePosition(id: string, position: NodePosition): Promise<void>;

    // Edges
    upsertEdge(edge: GraphEdge): Promise<void>;
    getEdgesByProject(projectId: string): Promise<GraphEdge[]>;
    getEdgesBySource(sourceId: string): Promise<GraphEdge[]>;
    getEdgesByTarget(targetId: string): Promise<GraphEdge[]>;
    deleteEdge(id: string): Promise<void>;

    // Metrics
    upsertMetrics(fileId: string, metrics: CodeMetrics): Promise<void>;
    getMetrics(fileId: string): Promise<CodeMetrics | null>;

    // Issues
    createIssue(issue: DetectedIssue): Promise<void>;
    getIssuesByProject(projectId: string): Promise<DetectedIssue[]>;
    resolveIssue(id: string): Promise<void>;

    // Search
    searchFiles(query: string, projectId?: string): Promise<SearchResult[]>;
    searchNodes(query: string, projectId?: string): Promise<SearchResult[]>;

    // Batch operations
    transaction<T>(fn: () => Promise<T>): Promise<T>;

    // Maintenance
    optimize(): Promise<void>;
    vacuum(): Promise<void>;
    backup(path: string): Promise<void>;
}
```

---

## 10. API Design

### 10.1 IPC API (Main ↔ Renderer)

```typescript
// ============= CHANNELS =============
const IPC_CHANNELS = {
    // Project Management
    PROJECT_CREATE: 'project:create',
    PROJECT_OPEN: 'project:open',
    PROJECT_CLOSE: 'project:close',
    PROJECT_GET_RECENT: 'project:get-recent',
    PROJECT_GET_DEMO: 'project:get-demo',

    // Analysis
    ANALYSIS_START: 'analysis:start',
    ANALYSIS_CANCEL: 'analysis:cancel',
    ANALYSIS_PROGRESS: 'analysis:progress',
    ANALYSIS_COMPLETE: 'analysis:complete',

    // Data Query
    QUERY_GRAPH: 'query:graph',
    QUERY_NODE: 'query:node',
    QUERY_DEPENDENCIES: 'query:dependencies',
    QUERY_DEPENDENTS: 'query:dependents',
    QUERY_METRICS: 'query:metrics',
    QUERY_ISSUES: 'query:issues',

    // Search
    SEARCH: 'search',
    SEARCH_SUGGEST: 'search:suggest',

    // File Operations
    FILE_OPEN_EXTERNAL: 'file:open-external',
    FILE_GET_CONTENT: 'file:get-content',

    // Git Operations
    GIT_GET_HISTORY: 'git:get-history',
    GIT_GET_FILE_CHANGES: 'git:get-file-changes',

    // Settings
    SETTINGS_GET: 'settings:get',
    SETTINGS_SET: 'settings:set',
    SETTINGS_RESET: 'settings:reset',

    // Export
    EXPORT_GRAPH: 'export:graph',
    EXPORT_IMAGE: 'export:image',
    EXPORT_DIAGRAM: 'export:diagram',
} as const;

// ============= REQUEST/RESPONSE TYPES =============
interface IPCRequest<Channel, Payload = unknown> {
    channel: Channel;
    payload: Payload;
    requestId?: string;
}

interface IPCResponse<T = unknown> {
    success: boolean;
    data?: T;
    error?: Error;
}

interface IPCEvent<T = unknown> {
    channel: string;
    data: T;
}

// ============= EXAMPLE HANDLERS =============
// Main Process
ipcMain.handle(IPC_CHANNELS.PROJECT_CREATE, async (event, payload) => {
    const { path, config } = payload;
    const project = await projectManager.createProject(path, config);
    return { success: true, data: project };
});

// Renderer Process
const createProject = (path: string, config: ProjectConfig) => {
    return ipcRenderer.invoke(IPC_CHANNELS.PROJECT_CREATE, { path, config });
};

// ============= EVENT STREAMING =============
// For progress updates
ipcMain.on(IPC_CHANNELS.ANALYSIS_PROGRESS, (event, progress) => {
    mainWindow.webContents.send(IPC_CHANNELS.ANALYSIS_PROGRESS, progress);
});

// Renderer process listens
ipcRenderer.on(IPC_CHANNELS.ANALYSIS_PROGRESS, (_event, progress) => {
    updateProgressBar(progress);
});
```

### 10.2 Service Layer API

```typescript
// ============= PROJECT SERVICE =============
interface ProjectService {
    // Lifecycle
    create(path: string, options?: CreateProjectOptions): Promise<Project>;
    open(projectId: string): Promise<void>;
    close(projectId?: string): Promise<void>;
    switch(projectId: string): Promise<void>;

    // Query
    getCurrent(): Project | null;
    getRecent(limit?: number): Promise<Project[]>;
    isDemo(): boolean;

    // Events
    onChange(callback: (project: Project) => void): () => void;
    onProgress(callback: (progress: AnalysisProgress) => void): () => void;
}

// ============= GRAPH SERVICE =============
interface GraphService {
    // Query
    getNodes(filter?: NodeFilter): Promise<GraphNode[]>;
    getEdges(filter?: EdgeFilter): Promise<GraphEdge[]>;
    getNode(id: string): Promise<GraphNode | null>;
    getPath(from: string, to: string): Promise<GraphNode[]>;
    getSubgraph(centerId: string, depth: number): Promise<CodeGraph>;

    // Manipulation
    setLayout(algorithm: LayoutAlgorithm): Promise<void>;
    setNodePosition(id: string, position: NodePosition): Promise<void>;
    groupNodes(nodeIds: string[], label: string): Promise<void>;

    // Analysis
    getCycles(): Promise<CycleInfo[]>;
    getOrphans(): Promise<GraphNode[]>;
    getHotspots(): Promise<HotspotInfo[]>;

    // Events
    onUpdate(callback: (delta: GraphDelta) => void): () => void;
}

// ============= SEARCH SERVICE =============
interface SearchService {
    // Search
    search(query: string, options?: SearchOptions): Promise<SearchResult[]>;
    suggest(prefix: string): Promise<string[]>;

    // Quick actions
    goToNode(nodeId: string): Promise<void>;
    goToFile(filePath: string, line?: number): Promise<void>;
    goToSymbol(symbolName: string): Promise<void>;
}

// ============= INSPECTOR SERVICE =============
interface InspectorService {
    // Selection
    select(node: GraphNode | null): void;
    getSelection(): GraphNode | null;
    multiSelect(nodes: GraphNode[]): void;

    // Query
    getDependencies(nodeId: string): Promise<Dependency[]>;
    getDependents(nodeId: string): Promise<Dependency[]>;
    getMetrics(nodeId: string): Promise<CodeMetrics>;
    getFileContent(filePath: string): Promise<string>;

    // Actions
    openInEditor(node: GraphNode): Promise<void>;
    isolate(nodeId: string): void;
    focus(nodeId: string): void;

    // Events
    onSelectionChange(callback: (node: GraphNode | null) => void): () => void;
}

// ============= FILTER SERVICE =============
interface FilterService {
    // Filters
    setVisibleNodeTypes(types: NodeType[]): void;
    setVisibleEdgeTypes(types: EdgeType[]): void;
    setDepth(depth: number): void;
    setQuery(query: string): void;
    clearFilters(): void;

    // State
    getActiveFilters(): FilterState;
    getFilteredGraph(): CodeGraph;

    // Events
    onFilterChange(callback: (filters: FilterState) => void): () => void;
}
```

---

## 11. Security & Privacy

### 11.1 Privacy First

**Core Principles:**

1. **Local-First**: All analysis happens on the user's machine
2. **No Code Transmission**: Source code never leaves the device
3. **Opt-In Everything**: Features that require external data are opt-in
4. **Transparent**: User can see exactly what data is collected

**Data Collection (Opt-In Telemetry):**

```typescript
// Only collected with explicit user consent
interface TelemetryData {
    // App usage
    sessionDuration: number;
    featuresUsed: string[];  // Which features were used
    projectSize: number;     // File count (not content)

    // Performance
    analysisTime: number;
    renderTime: number;

    // Issues
    crashes: number;
    errors: string[];

    // NEVER collected:
    // - Source code content
    // - File names or paths
    // - Import/dependency structure
    // - User's code patterns
    // - Anything identifying the codebase
}
```

### 11.2 Security Considerations

**File Access:**
- Only read files in user-selected directories
- Respect .gitignore and custom ignore patterns
- Never follow symlinks outside project root

**Electron Security:**
```javascript
// main.js - Security best practices
const mainWindow = new BrowserWindow({
    webPreferences: {
        nodeIntegration: false,      // Disable node in renderer
        contextIsolation: true,      // Isolate renderer
        preload: path.join(__dirname, 'preload.js'),
        sandbox: true,               // Enable sandbox
    },
});

// Disable dangerous protocols
app.on('web-contents-created', (_event, contents) => {
    contents.on('will-navigate', (event, url) => {
        // Only allow safe navigation
        if (!url.startsWith('app://')) {
            event.preventDefault();
        }
    });
});
```

**Plugin Security (Future):**
```typescript
// TODO: When implementing plugin architecture:
// - Sandboxed plugin execution
// - Explicit permission prompts
// - Code signing requirement
// - Limited API exposure
```

---

## 12. Performance Strategy

### 12.1 Performance Targets

| Metric | Target | Measurement |
|--------|--------|-------------|
| Initial Analysis | <30s for 1000 files | Time to first render |
| Incremental Update | <2s for 10 changed files | File change to view update |
| Graph Rendering | 60 FPS | FPS meter |
| Large Projects | Support 50,000+ nodes | Memory usage |
| Search | <100ms response time | Search latency |
| Startup | <3s cold start | App launch to landing |

### 12.2 Performance Techniques

**1. Progressive Rendering**

```typescript
interface ProgressiveRenderStrategy {
    // Stage 1: Quick overview (first 100 nodes)
    renderInitial: (nodes: GraphNode[]) => void;

    // Stage 2: Expand visible area
    renderViewport: (nodes: GraphNode[]) => void;

    // Stage 3: Background render remaining
    renderBackground: (nodes: GraphNode[]) => void;
}
```

**2. Virtualization**

```typescript
// Only render nodes in viewport + buffer
interface ViewportManager {
    getVisibleNodes(viewport: Viewport): NodeId[];
    preloadBuffer(viewport: Viewport, buffer: number): void;
    disposeOffscreenNodes(): void;
}
```

**3. Web Workers**

```typescript
// Heavy computation in workers
const WORKER_POOL_SIZE = navigator.hardwareConcurrency || 4;

interface WorkerJob {
    type: 'analysis' | 'layout' | 'metrics' | 'search';
    data: unknown;
    priority: 'high' | 'normal' | 'low';
}
```

**4. Incremental Analysis**

```typescript
// Only re-analyze changed files + affected dependents
interface IncrementalAnalyzer {
    getAffectedFiles(changedFiles: string[]): string[];
    analyzeIncremental(
        changedFiles: string[],
        affectedFiles: string[]
    ): AnalysisDelta;
}
```

**5. Caching Strategy**

```typescript
// Multi-level cache
interface CacheStrategy {
    // Memory: Hot data (current view)
    memory: Map<string, GraphNode>;

    // SQLite: Analysis results
    database: DatabaseManager;

    // Disk: Compressed snapshots
    disk: Map<string, string>;  // project ID -> snapshot path
}
```

### 12.3 Memory Management

```typescript
interface MemoryManager {
    // Soft limits (GC triggers)
    softLimit: number;  // 512MB default
    hardLimit: number;  // 2GB default

    // Strategies
    disposeOffscreenGraphs(): void;
    purgeOldSnapshots(): void;
    compactDatabase(): void;

    // Monitoring
    getMemoryUsage(): MemoryUsage;
    onMemoryWarning(callback: () => void): void;
}
```

---

## 13. Testing Strategy

### 13.1 Testing Pyramid

```
                    ┌─────────────┐
                    │   E2E       │  Playwright, user scenarios
                    │   ~10%      │  ~50 tests
                    └─────────────┘
                  ┌─────────────────┐
                  │   Integration   │  IPC, worker, DB
                  │     ~30%        │  ~150 tests
                  └─────────────────┘
                ┌───────────────────────┐
                │   Unit Tests          │  Pure functions, parsers
                │       ~60%            │  ~500 tests
                └───────────────────────┘
```

### 13.2 Test Categories

**Unit Tests (Vitest):**
- AST parsers for each language
- Graph algorithms (cycle detection, pathfinding)
- Metrics calculations
- Search indexers
- Data transformers
- Validation functions

**Integration Tests:**
- IPC communication
- Database operations
- Worker thread coordination
- File system operations
- Git operations
- Analysis pipeline end-to-end

**E2E Tests (Playwright):**
- User flows (import project, navigate graph)
- View transitions (2D ↔ 3D)
- Search functionality
- Filter operations
- Inspector panel interactions
- Settings changes
- Keyboard shortcuts

**Performance Tests:**
- Large project analysis time
- Memory usage over time
- Rendering FPS
- Search response time
- Incremental update speed

**Visual Regression Tests:**
- Screenshot comparisons
- Layout verification
- Theme consistency

---

## 14. Deployment & Distribution

### 14.1 Build Process

```typescript
// ============= BUILD PIPELINE =============
interface BuildPipeline {
    // Development
    dev(): void;  // Vite dev server with HMR

    // Production Build
    build(): {
        // 1. Clean
        clean(): void;

        // 2. Compile TypeScript
        compile(): void;

        // 3. Bundle Renderer
        bundleRenderer(): void;

        // 4. Bundle Main
        bundleMain(): void;

        // 5. Package
        package(): void;
    };
}

// ============= OUTPUT STRUCTURE =============
// dist/
// ├── main/              // Main process
// │   ├── index.js
// │   └── workers/
// │       └── analysis.worker.js
// ├── renderer/          // Renderer process
// │   ├── assets/
// │   └── index.html
// ├── preload.js         // Preload script
// └── package.json
```

### 14.2 Distribution

**Platforms:**
- Windows 10+ (NSIS installer + portable)
- macOS 11+ (DMG + Intel/ARM universal)
- Linux (AppImage, deb, rpm)

**Release Channels:**
- Stable: Monthly releases
- Beta: Bi-weekly with new features
- Nightly: Automated builds from main

**Auto-Update:**
```typescript
interface AutoUpdater {
    checkForUpdates(): Promise<UpdateInfo | null>;
    downloadUpdate(): Promise<void>;
    installUpdate(): void;
    setChannel(channel: 'stable' | 'beta' | 'nightly'): void;
}
```

---

## 15. Future Plugin Architecture

### 15.1 Design Notes (For Future Implementation)

```typescript
/**
 * TODO: PLUGIN ARCHITECTURE (Post-MVP)
 *
 * When implementing plugins, consider:
 *
 * 1. Plugin Types:
 *    - Custom Visualizers (new node/edge renderers)
 *    - Custom Parsers (new language support)
 *    - Custom Exporters (new output formats)
 *    - Custom Analyzers (new metrics/detections)
 *    - Custom Layouts (new graph layouts)
 *    - Custom Themes (new color schemes)
 *
 * 2. Plugin API Structure:
 *    - declare(): PluginMetadata
 *    - activate(context: PluginContext): void
 *    - deactivate(): void
 *    - configSchema(): JSONSchema
 *
 * 3. Security Model:
 *    - Sandboxed execution (iframe or worker)
 *    - Explicit permission prompts
 *    - Code signing requirement
 *    - API rate limiting
 *
 * 4. Plugin Discovery:
 *    - npm package registry
 *    - Local file loading
 *    - Official plugin marketplace
 *
 * 5. Example Plugin:
 *
 * ```typescript
 * // my-custom-plugin/package.json
 * {
 *   "name": "my-custom-plugin",
 *   "yggdrasil": {
 *     "type": "visualizer",
 *     "entry": "dist/index.js",
 *     "permissions": ["graph:read", "ui:register-renderer"]
 *   }
 * }
 *
 * // my-custom-plugin/src/index.ts
 * import { Plugin, VisualizerApi } from '@yggdrasil/plugin-api';
 *
 * export default class MyVisualizer implements Plugin {
 *   declare() {
 *     return {
 *       name: 'My Custom Visualizer',
 *       version: '1.0.0',
 *       description: 'Renders nodes as emoji',
 *     };
 *   }
 *
 *   activate(api: VisualizerApi) {
 *     api.nodes.registerRenderer('emoji', {
 *       render: (node) => {
 *         return <span>{getEmoji(node.type)}</span>;
 *       },
 *     });
 *   }
 * }
 * ```
 */
```

---

## 16. Diagrams & Flow Charts

### 16.1 Architecture Overview

```
┌─────────────────────────────────────────────────────────────────────────┐
│                        YGGDRASIL ARCHITECTURE                           │
│                         "The World Tree"                               │
└─────────────────────────────────────────────────────────────────────────┘

┌─────────────────────────────────────────────────────────────────────────┐
│                           USER INTERFACE                                │
│  ┌───────────────┐  ┌───────────────┐  ┌───────────────┐              │
│  │   Landing     │  │   Workspace   │  │   Settings    │              │
│  │   Screen      │  │   (Main)      │  │   Panel       │              │
│  └───────────────┘  └───────────────┘  └───────────────┘              │
│                                                                              │
│  ┌─────────────────────────────────────────────────────────────────────┐   │
│  │                         WORKSPACE COMPONENTS                        │   │
│  │  ┌─────────┐  ┌─────────┐  ┌─────────┐  ┌─────────┐  ┌─────────┐  │   │
│  │  │ Sidebar │  │ Canvas2D│  │ Canvas3D│  │Inspector│  │ Filters │  │   │
│  │  │         │  │         │  │         │  │         │  │         │  │   │
│  │  └─────────┘  └─────────┘  └─────────┘  └─────────┘  └─────────┘  │   │
│  └─────────────────────────────────────────────────────────────────────┘   │
└─────────────────────────────────────────────────────────────────────────┘
                                    │
                                    ▼
┌─────────────────────────────────────────────────────────────────────────┐
│                           APPLICATION LAYER                              │
│  ┌───────────────────────────────────────────────────────────────────┐  │
│  │                    REACT RENDERER PROCESS                          │  │
│  │                                                                   │  │
│  │  ┌──────────────┐  ┌──────────────┐  ┌──────────────┐           │  │
│  │  │   State      │  │  Services    │  │  Components  │           │  │
│  │  │  (Zustand)   │  │  (Business   │  │  (UI)        │           │  │
│  │  │              │  │   Logic)     │  │              │           │  │
│  │  └──────────────┘  └──────────────┘  └──────────────┘           │  │
│  │                                                                   │  │
│  │  ┌──────────────┐  ┌──────────────┐  ┌──────────────┐           │  │
│  │  │ Canvas2D     │  │ Canvas3D     │  │ Command      │           │  │
│  │  │ (React Flow) │  │ (Three.js)   │  │ Palette      │           │  │
│  │  └──────────────┘  └──────────────┘  └──────────────┘           │  │
│  └───────────────────────────────────────────────────────────────────┘  │
│                                    │                                      │
│                                    │ IPC                                   │
│                                    ▼                                      │
│  ┌───────────────────────────────────────────────────────────────────┐  │
│  │                    ELECTRON MAIN PROCESS                           │  │
│  │                                                                   │  │
│  │  ┌──────────────┐  ┌──────────────┐  ┌──────────────┐           │  │
│  │  │  Project     │  │   Analysis   │  │    IPC       │           │  │
│  │  │  Manager     │  │ Orchestrator │  │   Bridge     │           │  │
│  │  └──────────────┘  └──────────────┘  └──────────────┘           │  │
│  │                                                                   │  │
│  │  ┌──────────────┐  ┌──────────────┐  ┌──────────────┐           │  │
│  │  │    File      │  │   Database   │  │     Git      │           │  │
│  │  │   Watcher    │  │   Manager    │  │  Analyzer    │           │  │
│  │  └──────────────┘  └──────────────┘  └──────────────┘           │  │
│  └───────────────────────────────────────────────────────────────────┘  │
└─────────────────────────────────────────────────────────────────────────┘
                                    │
                                    ▼
┌─────────────────────────────────────────────────────────────────────────┐
│                            WORKER POOL                                   │
│  ┌──────────────┐  ┌──────────────┐  ┌──────────────┐                  │
│  │   Parser     │  │   Graph      │  │   Layout     │                  │
│  │   Workers    │  │   Builder    │  │   Engine     │                  │
│  │              │  │   Workers    │  │   Workers    │                  │
│  └──────────────┘  └──────────────┘  └──────────────┘                  │
│                                                                              │
│  ┌──────────────┐  ┌──────────────┐  ┌──────────────┐                  │
│  │   Metrics    │  │   Search     │  │   Export     │                  │
│  │   Workers    │  │   Indexer    │  │   Workers    │                  │
│  └──────────────┘  └──────────────┘  └──────────────┘                  │
└─────────────────────────────────────────────────────────────────────────┘
                                    │
                                    ▼
┌─────────────────────────────────────────────────────────────────────────┐
│                            DATA LAYER                                   │
│  ┌──────────────┐  ┌──────────────┐  ┌──────────────┐                  │
│  │   File       │  │   SQLite     │  │   Cache      │                  │
│  │   System     │  │   Database   │  │   Memory     │                  │
│  └──────────────┘  └──────────────┘  └──────────────┘                  │
└─────────────────────────────────────────────────────────────────────────┘
```

### 16.2 Data Flow Diagram

```
┌─────────────────────────────────────────────────────────────────────────┐
│                         DATA FLOW DIAGRAM                               │
└─────────────────────────────────────────────────────────────────────────┘

   USER ACTION                              EXTERNAL SYSTEMS
       │                                          │
       │  Import Project                         │
       ▼                                          ▼
┌──────────────┐    Select     ┌──────────────┐     Git Clone
│   Landing    │──────────────▶│  Project     │─────────────▶ Local Repo
│   Screen     │               │  Manager     │               │
└──────────────┘               └──────────────┘               │
       ▲                                │                      │
       │                                │                      ▼
       │                         Load Demo Data          ┌─────────┐
       │                                │                  │  Git    │
       │                                ▼                  │  Repo   │
       │                         ┌──────────────┐         └─────────┘
       │                         │   File       │               │
       └─────────────────────────│  Scanner     │◄──────────────┘
              Recent Projects    └──────────────┘
                                 │
                                 ▼
                         ┌──────────────┐
                         │   Language   │
                         │  Detection   │
                         └──────────────┘
                                 │
                    ┌──────────────┼──────────────┐
                    ▼              ▼              ▼
            ┌──────────────┐ ┌──────────────┐ ┌──────────────┐
            │  TypeScript  │ │  JavaScript  │ │  Other       │
            │   Parser     │ │   Parser     │ │  Parsers     │
            └──────────────┘ └──────────────┘ └──────────────┘
                    │              │              │
                    └──────────────┼──────────────┘
                                   ▼
                         ┌──────────────┐
                         │  Import/     │
                         │  Export      │
                         │ Extraction   │
                         └──────────────┘
                                   │
                                   ▼
                         ┌──────────────┐
                         │   Graph      │
                         │   Builder    │
                         └──────────────┘
                                   │
              ┌──────────────────────┼──────────────────────┐
              ▼                      ▼                      ▼
    ┌──────────────┐      ┌──────────────┐      ┌──────────────┐
    │   Cycle      │      │   Metrics    │      │   Layout     │
    │  Detection   │      │ Calculation  │      │ Computation  │
    └──────────────┘      └──────────────┘      └──────────────┘
              │                      │                      │
              └──────────────────────┼──────────────┬────────┘
                                     ▼              ▼
                          ┌──────────────┐  ┌──────────────┐
                          │   Result     │  │   Position    │
                          │   Storage    │  │   Data        │
                          └──────────────┘  └──────────────┘
                                     │              │
                                     └──────┬───────┘
                                            ▼
                                     ┌──────────────┐
                                     │   Database   │
                                     │   (SQLite)   │
                                     └──────────────┘
                                            │
                                            ▼
                                     ┌──────────────┐
                                     │  IPC Bridge  │
                                     └──────────────┘
                                            │
                                            ▼
                                     ┌──────────────┐
                                     │   Renderer   │
                                     │   Process    │
                                     └──────────────┘
                                            │
                           ┌────────────────┴────────────────┐
                           ▼                                 ▼
                    ┌──────────────┐                 ┌──────────────┐
                    │   Canvas2D   │                 │   Canvas3D   │
                    │   (React     │                 │   (Three.js) │
                    │    Flow)     │                 │              │
                    └──────────────┘                 └──────────────┘
                           │                                 │
                           └────────────────┬────────────────┘
                                            ▼
                                     ┌──────────────┐
                                     │   User       │
                                     │  Feedback    │
                                     └──────────────┘
```

### 16.3 State Management Flow

```
┌─────────────────────────────────────────────────────────────────────────┐
│                         STATE MANAGEMENT                                │
└─────────────────────────────────────────────────────────────────────────┘

                        ┌─────────────────┐
                        │  Zustand Store  │
                        │  (Single Source) │
                        └────────┬─────────┘
                                 │
                    ┌────────────┼────────────┐
                    ▼            ▼            ▼
          ┌─────────────┐ ┌─────────────┐ ┌─────────────┐
          │  project    │ │    graph    │ │    ui       │
          │   slice     │ │    slice    │ │   slice     │
          └─────────────┘ └─────────────┘ └─────────────┘
                    │             │             │
                    ▼             ▼             ▼
    ┌───────────────────────┐ ┌───────────────────────────┐
    │ - currentProject      │ │ - nodes                   │
    │ - recentProjects      │ │ - edges                   │
    │ - isLoading           │ │ - selectedNode            │
    │ - progress            │ │ - filteredNodes           │
    │ - isDemo              │ │ - cameraPosition          │
    └───────────────────────┘ │ - viewMode (2D/3D)        │
                              └───────────────────────────┘
                                        │
                              ┌─────────┴─────────┐
                              ▼                   ▼
                    ┌─────────────┐       ┌─────────────┐
                    │  computed   │       │  actions    │
                    │  selectors  │       │  (async)   │
                    └─────────────┘       └─────────────┘
                              │                   │
                              ▼                   ▼
                    ┌───────────────────────────────────┐
                    │           Components               │
                    │  - React to state changes          │
                    │  - Trigger actions via hooks       │
                    └───────────────────────────────────┘
```

### 16.4 Analysis Pipeline Sequence Diagram

```
┌─────────────┐      ┌─────────────┐      ┌─────────────┐      ┌─────────────┐
│    User     │      │   Renderer  │      │    Main     │      │  Workers    │
└──────┬──────┘      └──────┬──────┘      └──────┬──────┘      └──────┬──────┘
       │                    │                    │                    │
       │  Import Project    │                    │                    │
       │───────────────────▶│                    │                    │
       │                    │  IPC: project:open │                    │
       │                    │───────────────────▶│                    │
       │                    │                    │                    │
       │                    │                    │  Start Analysis     │
       │                    │                    │───────────────────▶│
       │                    │                    │                    │
       │  Show Loading      │                    │  Scan Files        │
       │◀───────────────────│                    │◀───────────────────│
       │                    │                    │                    │
       │                    │                    │  Parse Files       │
       │                    │                    │◀───────────────────│
       │                    │                    │                    │
       │  Progress Update   │                    │  Build Graph       │
       │◀───────────────────│◀───────────────────│◀───────────────────│
       │                    │                    │                    │
       │                    │                    │  Calculate Metrics │
       │                    │                    │◀───────────────────│
       │                    │                    │                    │
       │                    │                    │  Detect Cycles     │
       │                    │                    │◀───────────────────│
       │                    │                    │                    │
       │                    │                    │  Compute Layout    │
       │                    │                    │◀───────────────────│
       │                    │                    │                    │
       │  Analysis Complete │                    │  Store Results     │
       │◀───────────────────│◀───────────────────│                    │
       │                    │                    │                    │
       │  Show Workspace    │                    │                    │
       │───────────────────▶│                    │                    │
       │                    │                    │                    │
       │                    │  Request Graph Data │                    │
       │                    │───────────────────▶│                    │
       │                    │  Graph Data        │                    │
       │                    │◀───────────────────│                    │
       │                    │                    │                    │
       │  Render Graph      │                    │                    │
       │◀───────────────────│                    │                    │
       │                    │                    │                    │
```

---

## Appendix

### A. Keyboard Shortcuts

| Shortcut | Action |
|----------|--------|
| `Cmd/Ctrl + K` | Command Palette |
| `Cmd/Ctrl + P` | Quick Open Project |
| `Cmd/Ctrl + F` | Search Files |
| `Cmd/Ctrl + Shift + F` | Search Symbols |
| `Cmd/Ctrl + B` | Toggle Sidebar |
| `Cmd/Ctrl + I` | Toggle Inspector |
| `Cmd/Ctrl + ,` | Open Settings |
| `Cmd/Ctrl + 2` | Switch to 2D View |
| `Cmd/Ctrl + 3` | Switch to 3D View |
| `Cmd/Ctrl + +` | Zoom In |
| `Cmd/Ctrl + -` | Zoom Out |
| `Cmd/Ctrl + 0` | Reset View |
| `Space` | Pan Mode (hold) |
| `Shift + Drag` | Multi-Select |
| `Double Click` | Open Node in Inspector |
| `Enter` | Open in External Editor |
| `Escape` | Clear Selection / Close Panel |
| `Cmd/Ctrl + R` | Refresh Analysis |

### B. File Structure

```
yggdrasil/
├── packages/
│   ├── main/                    # Electron main process
│   │   ├── src/
│   │   │   ├── analysis/        # Analysis orchestration
│   │   │   ├── database/        # SQLite management
│   │   │   ├── ipc/             # IPC handlers
│   │   │   ├── project/         # Project management
│   │   │   ├── git/             # Git operations
│   │   │   ├── workers/         # Worker scripts
│   │   │   └── index.ts
│   │   └── package.json
│   │
│   ├── renderer/                # React UI
│   │   ├── src/
│   │   │   ├── components/      # UI components
│   │   │   │   ├── workspace/
│   │   │   │   │   ├── Sidebar/
│   │   │   │   │   ├── Canvas/
│   │   │   │   │   │   ├── Canvas2D.tsx
│   │   │   │   │   │   └── Canvas3D.tsx
│   │   │   │   │   └── Inspector/
│   │   │   │   ├── landing/
│   │   │   │   ├── shared/
│   │   │   │   └── index.tsx
│   │   │   ├── hooks/           # React hooks
│   │   │   ├── services/        # Business logic
│   │   │   ├── stores/          # Zustand stores
│   │   │   ├── utils/           # Utilities
│   │   │   ├── types/           # TypeScript types
│   │   │   └── index.tsx
│   │   └── package.json
│   │
│   ├── shared/                  # Shared code
│   │   ├── src/
│   │   │   ├── types/           # Shared types
│   │   │   ├── constants/       # Constants
│   │   │   ├── utils/           # Utilities
│   │   │   └── validators/      # Validation schemas
│   │   └── package.json
│   │
│   └── workers/                 # Web Workers
│       ├── src/
│       │   ├── parsers/         # AST parsers
│       │   ├── graph/           # Graph building
│       │   ├── layout/          # Layout algorithms
│       │   ├── metrics/         # Metrics calculation
│       │   └── search/          # Search indexing
│       └── package.json
│
├── demo-data/                   # Demo project data
│   └── sample-project/
│
├── docs/                        # Documentation
│   ├── bring_to_life.md         # This file
│   └── api/                     # API documentation
│
├── scripts/                     # Build & dev scripts
├── .github/                     # GitHub workflows
├── package.json                 # Root package.json
├── tsconfig.base.json           # Base TS config
└── vite.config.ts               # Vite config
```

### C. Environment Variables

```bash
# .env.example

# Application
YGGDRASIL_VERSION=0.1.0
YGGDRASIL_ENV=development

# Database
YGGDRASIL_DB_PATH=~/.yggdrasil/projects.db

# Analysis
YGGDRASIL_WORKER_COUNT=4
YGGDRASIL_MAX_FILE_SIZE=10MB
YGGDRASIL_ANALYSIS_TIMEOUT=300000

# Telemetry (Opt-in)
YGGDRASIL_TELEMETRY_ENABLED=false
YGGDRASIL_TELEMETRY_URL=https://telemetry.yggdrasil.dev

# Git
YGGDRASIL_GIT_ENABLED=true
YGGDRASIL_GIT_HISTORY_DEPTH=100

# Performance
YGGDRASIL_MEMORY_SOFT_LIMIT=512
YGGDRASIL_MEMORY_HARD_LIMIT=2048
YGGDRASIL_VIRTUALIZATION_ENABLED=true
```

### D. Configuration Files

**Project Config (`.yggdrasil.json`):**

```json
{
  "$schema": "https://schema.yggdrasil.dev/project-config.v1.json",
  "version": "1.0.0",
  "name": "my-project",
  "ignore": [
    "node_modules/**",
    "dist/**",
    "build/**",
    ".git/**",
    "*.test.{ts,js}",
    "*.spec.{ts,js}"
  ],
  "include": [
    "src/**",
    "lib/**"
  ],
  "analysis": {
    "depth": 5,
    "detectCycles": true,
    "calculateMetrics": true,
    "gitAnalysis": true
  },
  "visualization": {
    "defaultView": "2d",
    "layoutAlgorithm": "force-directed",
    "nodeGrouping": true,
    "showOrphans": false
  },
  "plugins": []
}
```

**User Config (stored in app data):**

```json
{
  "version": "1.0.0",
  "theme": "dark",
  "telemetry": {
    "enabled": false
  },
  "editor": {
    "command": "code",
    "args": ["--goto", "{file}:{line}"]
  },
  "recentProjects": {
    "maxCount": 10
  },
  "keyboardShortcuts": {
    "customizations": {}
  }
}
```

---

## Document Metadata

- **Author**: Claude (Architecture Planning Session)
- **Date**: 2025-02-10
- **Version**: 0.1.0-initial
- **Status**: Ready for Review
- **Next Steps**: Begin Phase 1 Implementation

---

*This document is a living architecture plan. It will be updated as the project evolves and new requirements emerge.*
