import { create } from 'zustand';
import { devtools } from 'zustand/middleware';
import type {
  GraphNodeType,
  GraphEdgeType,
  NodeType,
  EdgeType,
  LayoutAlgorithm,
  ViewMode,
  VisualizationType,
  FilterState,
  CameraState,
  SelectionState,
  CircularDependency,
  CodeMetricsResult,
  FileChurn,
  SearchResult,
  CallGraph,
  CallChain
} from '../../shared/types';

// ============= STORE STATE =============
interface GraphStore {
  // ============= DATA =============
  nodes: GraphNodeType[];
  edges: GraphEdgeType[];
  projectPath: string | null;
  projectName: string | null;
  circularDependencies: CircularDependency[];

  // ============= PHASE 3: ANALYSIS DATA =============
  codeMetrics: Map<string, CodeMetricsResult>;
  fileChurn: Map<string, FileChurn>;
  symbolSearchResults: SearchResult[];
  selectedNodeMetrics: CodeMetricsResult | null;
  selectedNodeChurn: FileChurn | null;
  selectedNodeCallGraph: CallGraph | null;

  // ============= VIEW STATE =============
  viewMode: ViewMode;
  layoutAlgorithm: LayoutAlgorithm;
  visualizationType: VisualizationType;
  flowFocusNodeId: string | null;
  flowRootNodeId: string | null;  // The initial file clicked from sidebar (anchor of the flow)
  flowExpandedNodes: Set<string>;  // Multiple nodes that can be expanded in Flow view

  // ============= SELECTION =============
  selectedIds: Set<string>;

  // ============= FILTERS =============
  filterState: FilterState;

  // ============= CAMERA =============
  cameraState: CameraState;

  // ============= UI STATE =============
  showMinimap: boolean;
  showFilterPanel: boolean;
  showInspector: boolean;
  sidebarCollapsed: boolean;
  showCyclesPanel: boolean;

  // ============= PERFORMANCE =============
  maxVisibleNodes: number;

  // ============= PHASE 3 ACTIONS =============
  setCodeMetrics: (filePath: string, metrics: CodeMetricsResult) => void;
  setFileChurn: (filePath: string, churn: FileChurn) => void;
  setSymbolSearchResults: (results: SearchResult[]) => void;
  setSelectedNodeMetrics: (metrics: CodeMetricsResult | null) => void;
  setSelectedNodeChurn: (churn: FileChurn | null) => void;
  setSelectedNodeCallGraph: (graph: CallGraph | null) => void;
  loadSelectedNodeAnalysis: (filePath: string) => Promise<void>;

  // ============= ACTIONS =============
  setGraphData: (nodes: GraphNodeType[], edges: GraphEdgeType[], projectPath: string) => void;
  clearGraphData: () => void;
  setCircularDependencies: (cycles: CircularDependency[]) => void;

  setViewMode: (mode: ViewMode) => void;
  setLayoutAlgorithm: (algorithm: LayoutAlgorithm) => void;
  setVisualizationType: (type: VisualizationType) => void;
  setFlowFocusNodeId: (id: string | null) => void;
  setFlowRootNodeId: (id: string | null) => void;
  addFlowExpandedNode: (id: string) => void;
  removeFlowExpandedNode: (id: string) => void;
  clearFlowExpandedNodes: () => void;

  setSelectedIds: (ids: Set<string> | string[]) => void;
  addSelectedId: (id: string) => void;
  removeSelectedId: (id: string) => void;
  toggleSelectedId: (id: string) => void;
  clearSelection: () => void;

  setFilterState: (filters: Partial<FilterState>) => void;
  toggleNodeTypeFilter: (type: NodeType) => void;
  toggleEdgeTypeFilter: (type: EdgeType) => void;
  setMaxDepth: (depth: number) => void;
  setSearchQuery: (query: string) => void;
  clearFilters: () => void;

  setCameraState: (state: Partial<CameraState>) => void;
  resetCamera: () => void;

  toggleMinimap: () => void;
  toggleFilterPanel: () => void;
  toggleInspector: () => void;
  toggleSidebar: () => void;
  toggleCyclesPanel: () => void;

  reset: () => void;
}

// ============= INITIAL VALUES =============
const createInitialFilterState = (): FilterState => ({
  visibleNodeTypes: new Set<NodeType>(['FILE', 'COMPONENT', 'FUNCTION', 'CLASS', 'HOOK', 'MODULE', 'PAGE', 'UTILITY', 'STYLE', 'TYPE', 'ENUM', 'CONSTANT', 'CONFIG']),
  visibleEdgeTypes: new Set<EdgeType>(['IMPORTS', 'EXPORTS', 'CALLS', 'EXTENDS', 'IMPLEMENTS', 'USES', 'CONTAINS', 'RENDER', 'PROVIDES']),
  maxDepth: 10,
  searchQuery: ''
});

const createInitialCameraState = (): CameraState => ({
  position: { x: 0, y: 0 },
  target: { x: 0, y: 0 },
  zoom: 1
});

// ============= STORE CREATION =============
export const useGraphStore = create<GraphStore>()(
  devtools(
    (set, get) => ({
      // ============= INITIAL STATE =============
      nodes: [],
      edges: [],
      projectPath: null,
      projectName: null,
      circularDependencies: [],

      // Phase 3
      codeMetrics: new Map(),
      fileChurn: new Map(),
      symbolSearchResults: [],
      selectedNodeMetrics: null,
      selectedNodeChurn: null,
      selectedNodeCallGraph: null,

      viewMode: '2d',
      layoutAlgorithm: 'grid',
      visualizationType: 'graph' as VisualizationType,
      flowFocusNodeId: null,
      flowRootNodeId: null,
      flowExpandedNodes: new Set(),

      selectedIds: new Set(),

      filterState: createInitialFilterState(),
      cameraState: createInitialCameraState(),

      showMinimap: true,
      showFilterPanel: true,
      showInspector: true,
      sidebarCollapsed: false,
      showCyclesPanel: false,

      maxVisibleNodes: 1000,

      // ============= ACTIONS =============
      setGraphData: (nodes, edges, projectPath) => {
        set({
          nodes,
          edges,
          projectPath,
          projectName: projectPath.split(/[/\\]/).pop() ?? null
        }, false, 'setGraphData');
      },

      clearGraphData: () => {
        set({
          nodes: [],
          edges: [],
          projectPath: null,
          projectName: null,
          circularDependencies: [],
          selectedIds: new Set(),
          codeMetrics: new Map(),
          fileChurn: new Map(),
          symbolSearchResults: [],
          selectedNodeMetrics: null,
          selectedNodeChurn: null,
          selectedNodeCallGraph: null,
          flowRootNodeId: null
        }, false, 'clearGraphData');
      },

      setCircularDependencies: (cycles) => {
        set({ circularDependencies: cycles }, false, 'setCircularDependencies');
      },

      // Phase 3 actions
      setCodeMetrics: (filePath, metrics) => {
        set((state) => {
          const newMap = new Map(state.codeMetrics);
          newMap.set(filePath, metrics);
          return { codeMetrics: newMap };
        }, false, 'setCodeMetrics');
      },

      setFileChurn: (filePath, churn) => {
        set((state) => {
          const newMap = new Map(state.fileChurn);
          newMap.set(filePath, churn);
          return { fileChurn: newMap };
        }, false, 'setFileChurn');
      },

      setSymbolSearchResults: (results) => {
        set({ symbolSearchResults: results }, false, 'setSymbolSearchResults');
      },

      setSelectedNodeMetrics: (metrics) => {
        set({ selectedNodeMetrics: metrics }, false, 'setSelectedNodeMetrics');
      },

      setSelectedNodeChurn: (churn) => {
        set({ selectedNodeChurn: churn }, false, 'setSelectedNodeChurn');
      },

      setSelectedNodeCallGraph: (graph) => {
        set({ selectedNodeCallGraph: graph }, false, 'setSelectedNodeCallGraph');
      },

      loadSelectedNodeAnalysis: async (filePath) => {
        try {
          // Load metrics
          const metrics = await window.yggdrasil.getCodeMetrics(filePath);
          get().setSelectedNodeMetrics(metrics ?? null);

          // Load churn
          const churn = await window.yggdrasil.getFileChurn(filePath);
          get().setSelectedNodeChurn(churn ?? null);

          // Load call graph
          const callGraph = await window.yggdrasil.getCallGraph(filePath);
          get().setSelectedNodeCallGraph(callGraph);
        } catch (error) {
          console.error('Failed to load node analysis:', error);
        }
      },

      setViewMode: (mode) => {
        set({ viewMode: mode }, false, 'setViewMode');
      },

      setLayoutAlgorithm: (algorithm) => {
        set({ layoutAlgorithm: algorithm }, false, 'setLayoutAlgorithm');
      },

      setVisualizationType: (type) => {
        set({ visualizationType: type }, false, 'setVisualizationType');
      },

      setFlowFocusNodeId: (id) => {
        set({ flowFocusNodeId: id }, false, 'setFlowFocusNodeId');
      },

      setFlowRootNodeId: (id) => {
        set({ flowRootNodeId: id }, false, 'setFlowRootNodeId');
      },

      addFlowExpandedNode: (id) => {
        set((state) => ({
          flowExpandedNodes: new Set(state.flowExpandedNodes).add(id)
        }), false, 'addFlowExpandedNode');
      },

      removeFlowExpandedNode: (id) => {
        set((state) => {
          const newSet = new Set(state.flowExpandedNodes);
          newSet.delete(id);
          return { flowExpandedNodes: newSet };
        }, false, 'removeFlowExpandedNode');
      },

      clearFlowExpandedNodes: () => {
        set({ flowExpandedNodes: new Set() }, false, 'clearFlowExpandedNodes');
      },

      setSelectedIds: (ids) => {
        set({
          selectedIds: ids instanceof Set ? ids : new Set(ids)
        }, false, 'setSelectedIds');
      },

      addSelectedId: (id) => {
        set((state) => ({
          selectedIds: new Set(state.selectedIds).add(id)
        }), false, 'addSelectedId');
      },

      removeSelectedId: (id) => {
        set((state) => {
          const newSet = new Set(state.selectedIds);
          newSet.delete(id);
          return { selectedIds: newSet };
        }, false, 'removeSelectedId');
      },

      toggleSelectedId: (id) => {
        set((state) => {
          const newSet = new Set(state.selectedIds);
          if (newSet.has(id)) {
            newSet.delete(id);
          } else {
            newSet.add(id);
          }
          return { selectedIds: newSet };
        }, false, 'toggleSelectedId');
      },

      clearSelection: () => {
        set({ selectedIds: new Set() }, false, 'clearSelection');
      },

      setFilterState: (filters) => {
        set((state) => ({
          filterState: { ...state.filterState, ...filters }
        }), false, 'setFilterState');
      },

      toggleNodeTypeFilter: (type) => {
        set((state) => {
          const newSet = new Set(state.filterState.visibleNodeTypes);
          if (newSet.has(type)) {
            newSet.delete(type);
          } else {
            newSet.add(type);
          }
          return {
            filterState: { ...state.filterState, visibleNodeTypes: newSet }
          };
        }, false, 'toggleNodeTypeFilter');
      },

      toggleEdgeTypeFilter: (type) => {
        set((state) => {
          const newSet = new Set(state.filterState.visibleEdgeTypes);
          if (newSet.has(type)) {
            newSet.delete(type);
          } else {
            newSet.add(type);
          }
          return {
            filterState: { ...state.filterState, visibleEdgeTypes: newSet }
          };
        }, false, 'toggleEdgeTypeFilter');
      },

      setMaxDepth: (depth) => {
        set((state) => ({
          filterState: { ...state.filterState, maxDepth: depth }
        }), false, 'setMaxDepth');
      },

      setSearchQuery: (query) => {
        set((state) => ({
          filterState: { ...state.filterState, searchQuery: query }
        }), false, 'setSearchQuery');
      },

      clearFilters: () => {
        set({ filterState: createInitialFilterState() }, false, 'clearFilters');
      },

      setCameraState: (state) => {
        set((prevState) => ({
          cameraState: { ...prevState.cameraState, ...state }
        }), false, 'setCameraState');
      },

      resetCamera: () => {
        set({ cameraState: createInitialCameraState() }, false, 'resetCamera');
      },

      toggleMinimap: () => {
        set((state) => ({ showMinimap: !state.showMinimap }), false, 'toggleMinimap');
      },

      toggleFilterPanel: () => {
        set((state) => ({ showFilterPanel: !state.showFilterPanel }), false, 'toggleFilterPanel');
      },

      toggleInspector: () => {
        set((state) => ({ showInspector: !state.showInspector }), false, 'toggleInspector');
      },

      toggleSidebar: () => {
        set((state) => ({ sidebarCollapsed: !state.sidebarCollapsed }), false, 'toggleSidebar');
      },

      toggleCyclesPanel: () => {
        set((state) => ({ showCyclesPanel: !state.showCyclesPanel }), false, 'toggleCyclesPanel');
      },

      reset: () => {
        set({
          nodes: [],
          edges: [],
          projectPath: null,
          projectName: null,
          circularDependencies: [],
          codeMetrics: new Map(),
          fileChurn: new Map(),
          symbolSearchResults: [],
          selectedNodeMetrics: null,
          selectedNodeChurn: null,
          selectedNodeCallGraph: null,
          viewMode: '2d',
          layoutAlgorithm: 'grid',
          visualizationType: 'graph' as VisualizationType,
          flowFocusNodeId: null,
          flowRootNodeId: null,
          flowExpandedNodes: new Set(),
          selectedIds: new Set(),
          filterState: createInitialFilterState(),
          cameraState: createInitialCameraState(),
          showMinimap: true,
          showFilterPanel: true,
          showInspector: true,
          sidebarCollapsed: false,
          showCyclesPanel: false
        }, false, 'reset');
      }
    }),
    { name: 'GraphStore', enabled: import.meta.env.DEV }
  )
);

// ============= SELECTORS =============

/**
 * Gets filtered nodes based on current filter state
 */
export const selectFilteredNodes = (state: GraphStore): GraphNodeType[] => {
  const { nodes, filterState } = state;
  const { visibleNodeTypes, searchQuery } = filterState;

  return nodes.filter((node) => {
    // Type filter
    const nodeType = node.type ?? 'FILE';
    if (!visibleNodeTypes.has(nodeType)) {
      return false;
    }

    // Search filter
    if (searchQuery.trim()) {
      const query = searchQuery.toLowerCase();
      return (
        node.label.toLowerCase().includes(query) ||
        node.path.toLowerCase().includes(query)
      );
    }

    return true;
  });
};

/**
 * Gets filtered edges based on current filter state
 */
export const selectFilteredEdges = (state: GraphStore): GraphEdgeType[] => {
  const { edges, filterState, selectedIds } = state;
  const filteredNodes = selectFilteredNodes(state);
  const visibleNodeIds = new Set(filteredNodes.map((n) => n.id));
  const { visibleEdgeTypes } = filterState;

  // If nodes are selected, only show edges connected to selected nodes
  const hasSelection = selectedIds.size > 0;

  return edges.filter((edge) => {
    // Check if both endpoints are visible
    if (!visibleNodeIds.has(edge.source) || !visibleNodeIds.has(edge.target)) {
      return false;
    }

    // Edge type filter
    const edgeType = edge.type ?? 'IMPORTS';
    if (!visibleEdgeTypes.has(edgeType)) {
      return false;
    }

    // If selection exists, only show edges connected to selection
    if (hasSelection) {
      return Array.from(selectedIds).some((id) =>
        edge.source === id || edge.target === id
      );
    }

    return true;
  });
};

/**
 * Gets the first selected node
 */
export const selectSelectedNode = (state: GraphStore): GraphNodeType | null => {
  const firstId = Array.from(state.selectedIds)[0];
  return state.nodes.find((n) => n.id === firstId) ?? null;
};

/**
 * Gets node by ID
 */
export const selectNodeById = (state: GraphStore, id: string): GraphNodeType | undefined => {
  return state.nodes.find((n) => n.id === id);
};

/**
 * Gets connected nodes for a given node
 */
export const selectConnectedNodes = (state: GraphStore, nodeId: string): {
  incoming: GraphNodeType[];
  outgoing: GraphNodeType[];
} => {
  const node = state.nodes.find((n) => n.id === nodeId);
  if (!node) {
    return { incoming: [], outgoing: [] };
  }

  const incoming = state.nodes.filter((n) => n.imports?.includes(nodeId) ?? false);
  const outgoing = (node.imports ?? [])
    .map((id) => state.nodes.find((n) => n.id === id))
    .filter((n): n is GraphNodeType => n !== undefined);

  return { incoming, outgoing };
};

/**
 * Gets node type statistics
 */
export const selectNodeTypeStats = (state: GraphStore): Map<NodeType, number> => {
  const stats = new Map<NodeType, number>();
  state.nodes.forEach((node) => {
    const type = node.type ?? 'FILE';
    stats.set(type, (stats.get(type) ?? 0) + 1);
  });
  return stats;
};

/**
 * Gets all cyclic nodes (nodes involved in circular dependencies)
 */
export const selectCyclicNodeIds = (state: GraphStore): Set<string> => {
  const cyclicNodes = new Set<string>();
  for (const cycle of state.circularDependencies) {
    for (const nodeId of cycle.nodeIds) {
      cyclicNodes.add(nodeId);
    }
  }
  return cyclicNodes;
};

/**
 * Checks if a node is part of a circular dependency
 */
export const selectIsNodeCyclic = (state: GraphStore, nodeId: string): boolean => {
  return selectCyclicNodeIds(state).has(nodeId);
};

/**
 * Gets cycles by severity
 */
export const selectCyclesBySeverity = (state: GraphStore): Record<string, CircularDependency[]> => {
  const result: Record<string, CircularDependency[]> = {
    high: [],
    medium: [],
    low: []
  };

  for (const cycle of state.circularDependencies) {
    result[cycle.severity].push(cycle);
  }

  return result;
};

// ============= PHASE 3 SELECTORS =============

/**
 * Gets code metrics for a file
 */
export const selectCodeMetrics = (state: GraphStore, filePath: string): CodeMetricsResult | undefined => {
  return state.codeMetrics.get(filePath);
};

/**
 * Gets file churn data
 */
export const selectFileChurn = (state: GraphStore, filePath: string): FileChurn | undefined => {
  return state.fileChurn.get(filePath);
};


// ============= HOOKS =============

/**
 * Hook to get filtered nodes
 */
export const useFilteredNodes = () => {
  return useGraphStore(selectFilteredNodes);
};

/**
 * Hook to get filtered edges
 */
export const useFilteredEdges = () => {
  return useGraphStore(selectFilteredEdges);
};

/**
 * Hook to get selected node
 */
export const useSelectedNode = () => {
  return useGraphStore(selectSelectedNode);
};

/**
 * Hook to get node type stats
 */
export const useNodeTypeStats = () => {
  return useGraphStore(selectNodeTypeStats);
};

/**
 * Hook to get cyclic node IDs
 */
export const useCyclicNodeIds = () => {
  return useGraphStore(selectCyclicNodeIds);
};

/**
 * Hook to get cycles by severity
 */
export const useCyclesBySeverity = () => {
  return useGraphStore(selectCyclesBySeverity);
};
