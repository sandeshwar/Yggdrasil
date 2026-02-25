import { useEffect, useMemo, useState, useCallback } from 'react';
import { Download, X, PanelLeft, PanelRight } from 'lucide-react';
import type { RecentProject, CodeSymbol } from '../shared/types';
import { FileTree } from './components/FileTree';
import { Canvas2D } from './components/Canvas2D';
import { FlowCanvas } from './components/FlowCanvas';
import { FilterPanel } from './components/FilterPanel';
import { ControlsBar } from './components/ControlsBar';
import { CyclesPanel } from './components/CyclesPanel';
import { EnhancedInspector } from './components/MetricsPanel';
import { SearchBarWithSymbols } from './components/SymbolSearch';
import { ResizablePanel } from './components/ResizablePanel';
import { useGraphStore } from './store/useGraphStore';
import { detectCircularDependencies } from '../main/analysis/cycleDetection';
import type { ReactFlowInstance } from 'reactflow';

export function App() {
  // Local state for loading/error
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [recentProjects, setRecentProjects] = useState<RecentProject[]>([]);
  const [currentGitBranch, setCurrentGitBranch] = useState<string | null>(null);

  // ReactFlow instance for external controls
  const [rfInstance, setRfInstance] = useState<ReactFlowInstance | null>(null);

  // Zustand store - use hooks for reactive values
  const nodes = useGraphStore((s) => s.nodes);
  const edges = useGraphStore((s) => s.edges);
  const projectPath = useGraphStore((s) => s.projectPath);
  const projectName = useGraphStore((s) => s.projectName);
  const viewMode = useGraphStore((s) => s.viewMode);
  const layoutAlgorithm = useGraphStore((s) => s.layoutAlgorithm);
  const selectedIds = useGraphStore((s) => s.selectedIds);
  const filterState = useGraphStore((s) => s.filterState);
  const showFilterPanel = useGraphStore((s) => s.showFilterPanel);
  const sidebarCollapsed = useGraphStore((s) => s.sidebarCollapsed);
  const showInspector = useGraphStore((s) => s.showInspector);
  const visualizationType = useGraphStore((s) => s.visualizationType);
  const flowFocusNodeId = useGraphStore((s) => s.flowFocusNodeId);
  const flowExpandedNodes = useGraphStore((s) => s.flowExpandedNodes);

  // Actions
  const setGraphData = useGraphStore((s) => s.setGraphData);
  const clearGraphData = useGraphStore((s) => s.clearGraphData);
  const setViewMode = useGraphStore((s) => s.setViewMode);
  const setSelectedIds = useGraphStore((s) => s.setSelectedIds);
  const setSearchQuery = useGraphStore((s) => s.setSearchQuery);
  const clearFilters = useGraphStore((s) => s.clearFilters);
  const toggleFilterPanel = useGraphStore((s) => s.toggleFilterPanel);
  const toggleSidebar = useGraphStore((s) => s.toggleSidebar);
  const toggleInspector = useGraphStore((s) => s.toggleInspector);
  const setCircularDependencies = useGraphStore((s) => s.setCircularDependencies);
  const setFlowFocusNodeId = useGraphStore((s) => s.setFlowFocusNodeId);
  const setFlowRootNodeId = useGraphStore((s) => s.setFlowRootNodeId);
  const addFlowExpandedNode = useGraphStore((s) => s.addFlowExpandedNode);
  const removeFlowExpandedNode = useGraphStore((s) => s.removeFlowExpandedNode);
  const clearFlowExpandedNodes = useGraphStore((s) => s.clearFlowExpandedNodes);

  // Phase 3: Export handlers
  const handleExportMermaid = useCallback(async () => {
    try {
      const mermaid = await window.yggdrasil.exportToMermaid();
      // Download the file
      const blob = new Blob([mermaid], { type: 'text/plain' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'diagram.mmd';
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      console.error('Export failed:', err);
    }
  }, []);

  const handleExportPlantUML = useCallback(async () => {
    try {
      const plantuml = await window.yggdrasil.exportToPlantUML();
      const blob = new Blob([plantuml], { type: 'text/plain' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'diagram.puml';
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      console.error('Export failed:', err);
    }
  }, []);

  // Phase 6: Project Export/Import handlers
  const handleExportProject = useCallback(async () => {
    try {
      if (!projectName || !nodes.length) {
        alert('No project loaded to export.');
        return;
      }

      // Use IPC dialog to pick save location
      const filePath = await window.yggdrasil.showSaveDialog({
        defaultName: `${projectName}.ygg`,
        filters: [
          { name: 'Yggdrasil Project Export', extensions: ['ygg'] },
          { name: 'All Files', extensions: ['*'] }
        ]
      });

      if (!filePath) {
        return;
      }

      const exportResult = await window.yggdrasil.exportProjectToFile(
        filePath,
        { compressed: true, includeViewState: false }
      );

      if (exportResult.success) {
        alert(`Project exported successfully!\nFile: ${exportResult.path}\nSize: ${(exportResult.size / 1024).toFixed(2)} KB`);
      } else {
        alert(`Export failed: ${exportResult.error}`);
      }
    } catch (err) {
      console.error('Project export failed:', err);
      alert(`Export failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }, [projectName, nodes.length]);

  const handleImportProject = useCallback(async () => {
    try {
      // Use IPC dialog to pick file
      const filePath = await window.yggdrasil.showOpenDialog({
        filters: [
          { name: 'Yggdrasil Project Export', extensions: ['ygg'] },
          { name: 'All Files', extensions: ['*'] }
        ]
      });

      if (!filePath) {
        return;
      }

      const importResult = await window.yggdrasil.importProjectFromFile(filePath);

      if (importResult.success && importResult.data) {
        // Validate and warn user
        const validation = importResult.validation;
        if (validation) {
          if (validation.warnings.length > 0) {
            const warningMsg = `Importing project: ${validation.projectName}\n\nWarnings:\n${validation.warnings.join('\n')}\n\nContinue?`;
            if (!confirm(warningMsg)) {
              return;
            }
          }
        }

        // Load the imported data
        clearFilters();
        setGraphData(
          importResult.data.nodes,
          importResult.data.edges,
          importResult.data.projectPath
        );
        setSelectedIds([importResult.data.nodes[0]?.id ?? '']);

        // Detect circular dependencies
        const cycles = detectCircularDependencies(importResult.data.nodes, importResult.data.edges);
        setCircularDependencies(cycles);

        alert(`Project "${importResult.data.projectName}" imported successfully!\nNodes: ${importResult.data.nodes.length}`);
      } else {
        alert(`Import failed: ${importResult.error}`);
      }
    } catch (err) {
      console.error('Project import failed:', err);
      alert(`Import failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }, [clearFilters, setGraphData, setSelectedIds, setCircularDependencies]);

  // Phase 3: Symbol selection handler
  const handleSymbolSelect = useCallback((symbol: CodeSymbol) => {
    // Find and select the node containing this symbol
    const node = nodes.find(n => n.path === symbol.filePath);
    if (node) {
      setSelectedIds([node.id]);
    }
  }, [nodes, setSelectedIds]);

  // Phase 6: Git Branch handlers
  const handleBranchChange = useCallback(async (branchName: string) => {
    try {
      setLoading(true);
      setError(null);

      // Confirm with user if they want to analyze the selected branch
      const confirmed = confirm(`Analyze project at branch "${branchName}"?\n\nThis will analyze files as they exist in that branch without checking out.`);
      if (!confirmed) {
        setLoading(false);
        return;
      }

      // Analyze the selected branch
      const result = await window.yggdrasil.gitAnalyzeBranch(branchName);

      clearFilters();
      setGraphData(result.nodes, result.edges, result.projectPath);
      setSelectedIds([result.nodes[0]?.id ?? '']);
      setCurrentGitBranch(branchName);

      // Detect circular dependencies
      const cycles = detectCircularDependencies(result.nodes, result.edges);
      setCircularDependencies(cycles);

    } catch (err) {
      console.error('Branch analysis failed:', err);
      setError(err instanceof Error ? err.message : 'Failed to analyze branch');
    } finally {
      setLoading(false);
    }
  }, [clearFilters, setGraphData, setSelectedIds, setCircularDependencies]);

  // Update current git branch when project loads
  useEffect(() => {
    const updateCurrentBranch = async () => {
      if (projectPath) {
        try {
          const branch = await window.yggdrasil.gitGetCurrentBranch();
          setCurrentGitBranch(branch);
        } catch {
          setCurrentGitBranch(null);
        }
      } else {
        setCurrentGitBranch(null);
      }
    };
    void updateCurrentBranch();
  }, [projectPath]);


  // Filtered nodes based on filters
  const filteredNodes = useMemo(() => {
    return nodes.filter((node) => {
      const nodeType = node.type ?? 'FILE';
      if (!filterState.visibleNodeTypes.has(nodeType)) return false;
      if (filterState.searchQuery) {
        const query = filterState.searchQuery.toLowerCase();
        return node.label.toLowerCase().includes(query) || node.path.toLowerCase().includes(query);
      }
      return true;
    });
  }, [nodes, filterState]);

  // Filtered edges based on filters
  const filteredEdges = useMemo(() => {
    const visibleNodeIds = new Set(filteredNodes.map((n) => n.id));
    const hasSelection = selectedIds.size > 0;

    return edges.filter((edge) => {
      if (!visibleNodeIds.has(edge.source) || !visibleNodeIds.has(edge.target)) return false;
      if (!filterState.visibleEdgeTypes.has(edge.type ?? 'IMPORTS')) return false;
      if (hasSelection) {
        return Array.from(selectedIds).some((id) => edge.source === id || edge.target === id);
      }
      return true;
    });
  }, [edges, filteredNodes, filterState.visibleEdgeTypes, selectedIds]);

  // Calculate dependency counts per node for Flow view badges/sorting
  // Keyed by node.path so FileTree can look it up directly
  const dependencyCounts = useMemo(() => {
    const counts = new Map<string, number>();
    // Create id -> path mapping
    const idToPath = new Map(nodes.map(n => [n.id, n.path]));

    for (const edge of edges) {
      const sourcePath = idToPath.get(edge.source);
      const targetPath = idToPath.get(edge.target);
      if (sourcePath) counts.set(sourcePath, (counts.get(sourcePath) || 0) + 1);
      if (targetPath) counts.set(targetPath, (counts.get(targetPath) || 0) + 1);
    }
    return counts;
  }, [nodes, edges]);

  // Get selected node
  const selectedNode = useMemo(() => {
    const firstId = Array.from(selectedIds)[0];
    return nodes.find((n) => n.id === firstId) ?? null;
  }, [nodes, selectedIds]);

  // Get circular dependencies for selected node
  const cyclicNodeIds = useMemo(() => {
    const cyclicIds = new Set<string>();
    for (const cycle of useGraphStore.getState().circularDependencies) {
      for (const nodeId of cycle.nodeIds) {
        cyclicIds.add(nodeId);
      }
    }
    return cyclicIds;
  }, [nodes, edges]);

  // Check if selected node is cyclic
  const isNodeCyclic = selectedNode ? cyclicNodeIds.has(selectedNode.id) : false;

  // Refresh recent projects
  const refreshRecentProjects = useCallback(async () => {
    try {
      const projects = await window.yggdrasil.getRecentProjects();
      setRecentProjects(projects);
    } catch (err) {
      console.error('Failed to load recent projects:', err);
    }
  }, []);

  // Open folder
  const openFolder = useCallback(async (folder?: string) => {
    try {
      setLoading(true);
      setError(null);
      clearFilters();
      const projPath = folder ?? (await window.yggdrasil.pickFolder());
      if (!projPath) {
        setLoading(false);
        return;
      }
      const result = await window.yggdrasil.analyzeProject(projPath);
      setGraphData(result.nodes, result.edges, result.projectPath);
      setSelectedIds([result.nodes[0]?.id ?? '']);

      // Detect circular dependencies
      const cycles = detectCircularDependencies(result.nodes, result.edges);
      setCircularDependencies(cycles);

      await refreshRecentProjects();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to analyze project');
    } finally {
      setLoading(false);
    }
  }, [setGraphData, setSelectedIds, clearFilters, refreshRecentProjects, setCircularDependencies]);

  // Load demo
  const loadDemo = useCallback(async () => {
    setLoading(true);
    setError(null);
    clearFilters();
    try {
      const result = await window.yggdrasil.loadDemoProject();
      setGraphData(result.nodes, result.edges, result.projectPath);
      setSelectedIds([result.nodes[0]?.id ?? '']);

      // Detect circular dependencies
      const cycles = detectCircularDependencies(result.nodes, result.edges);
      setCircularDependencies(cycles);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load demo');
    } finally {
      setLoading(false);
    }
  }, [setGraphData, setSelectedIds, clearFilters, setCircularDependencies]);

  // Handle node click from sidebar or canvas
  const handleNodeClick = useCallback((id: string) => {
    setSelectedIds([id]);
    setFlowFocusNodeId(id);
    // In Flow mode, sidebar clicks should always set a new root
    // Canvas node clicks are handled by onExpandNode/onCollapseNode separately
    if (visualizationType === 'flow') {
      const currentRoot = useGraphStore.getState().flowRootNodeId;
      // If clicking a different node than current root, it's a sidebar click - update root
      if (currentRoot !== id) {
        setFlowRootNodeId(id);
        clearFlowExpandedNodes();
        addFlowExpandedNode(id); // Auto-expand root to show connections
      }
      // If clicking the same node, do nothing (canvas toggle handles it)
    }
  }, [setSelectedIds, setFlowFocusNodeId, setFlowRootNodeId, addFlowExpandedNode, clearFlowExpandedNodes, visualizationType]);

  // Handle expanding a node in Flow mode
  const handleExpandNode = useCallback((id: string) => {
    addFlowExpandedNode(id);
  }, [addFlowExpandedNode]);

  // Handle collapsing a node in Flow mode
  const handleCollapseNode = useCallback((id: string) => {
    removeFlowExpandedNode(id);
  }, [removeFlowExpandedNode]);

  // When switching TO flow view, seed with initial node
  useEffect(() => {
    if (visualizationType === 'flow') {
      clearFlowExpandedNodes();
      setFlowRootNodeId(null); // Clear root - will be set when user clicks a file
      const firstSelected = Array.from(selectedIds)[0];
      if (firstSelected) {
        setFlowRootNodeId(firstSelected);
        addFlowExpandedNode(firstSelected);
        setFlowFocusNodeId(firstSelected);
      } else if (filteredNodes.length > 0) {
        // Find node with the most dependencies (connections)
        const mostConnectedNode = filteredNodes.reduce((best, node) => {
          const count = dependencyCounts.get(node.path) || 0;
          const bestCount = dependencyCounts.get(best.path) || 0;
          return count > bestCount ? node : best;
        }, filteredNodes[0]);
        setFlowRootNodeId(mostConnectedNode.id);
        addFlowExpandedNode(mostConnectedNode.id);
        setFlowFocusNodeId(mostConnectedNode.id);
      }
    } else {
      // Clear expanded nodes and root when leaving Flow mode
      clearFlowExpandedNodes();
      setFlowRootNodeId(null);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visualizationType]);

  // Handle node double click
  const handleNodeDoubleClick = useCallback((id: string) => {
    console.log('Double clicked node:', id);
  }, []);

  // Handle search change
  const handleSearchChange = useCallback((value: string) => {
    setSearchQuery(value);
  }, [setSearchQuery]);

  // Keyboard shortcuts
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      // Ctrl/Cmd + 2: Switch to 2D
      if ((e.ctrlKey || e.metaKey) && e.key === '2') {
        e.preventDefault();
        setViewMode('2d');
      }
      // Escape: Clear selection
      if (e.key === 'Escape') {
        setSelectedIds([]);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [setViewMode, setSelectedIds]);

  // Initialize
  useEffect(() => {
    void refreshRecentProjects();
  }, [refreshRecentProjects]);

  // Listen for native menu bar actions (File > Import)
  useEffect(() => {
    const handleMenuAction = (action: string) => {
      if (action === 'import-local') void openFolder();
      if (action === 'import-demo') void loadDemo();
      if (action === 'import-export-file') void handleImportProject();
      if (action === 'export-project') void handleExportProject();
    };
    window.yggdrasil.onMenuAction(handleMenuAction);
    return () => {
      window.yggdrasil.offMenuAction(handleMenuAction);
    };
  }, [openFolder, loadDemo, handleImportProject, handleExportProject]);



  return (
    <div className="layout">
      {/* Top Bar */}
      <header className="topbar">
        <h1>Yggdrasil</h1>
        <div className="actions">
          <SearchBarWithSymbols
            value={filterState.searchQuery}
            onChange={(value) => setSearchQuery(value)}
            onSymbolSelect={handleSymbolSelect}
          />

          {/* Phase 3: Export Buttons */}
          <button
            onClick={handleExportMermaid}
            title="Export to Mermaid"
            className="topbar-icon-btn"
          >
            <Download size={16} />
            <span className="hidden">Mermaid</span>
          </button>
          
          <button
            onClick={toggleSidebar}
            title={sidebarCollapsed ? "Show Sidebar" : "Hide Sidebar"}
            className="topbar-icon-btn flex items-center justify-center"
          >
            <PanelLeft size={16} />
          </button>
          
          <button
            onClick={toggleInspector}
            title={showInspector ? "Hide Inspector" : "Show Inspector"}
            className="topbar-icon-btn flex items-center justify-center"
          >
            <PanelRight size={16} />
          </button>
        </div>
      </header>

      {/* Error Message */}
      {error && <div className="error">{error}</div>}

      {/* Main Content */}
      <div 
        className="content"
        style={{
          '--sidebar-width': sidebarCollapsed ? '0px' : '280px',
          '--inspector-width': showInspector ? '0px' : '320px'
        } as React.CSSProperties}
      >
        {/* Sidebar - File Tree */}
        <aside className="sidebar">
          <div className="sidebar-content" style={{ opacity: sidebarCollapsed ? 0 : 1, transition: 'opacity 0.2s' }}>
            <h2>Files</h2>
            <FileTree
              files={filteredNodes.map((n) => n.path)}
              selectedId={Array.from(selectedIds)[0] ?? null}
              onSelect={handleNodeClick}
              sortByDependencies={visualizationType === 'flow'}
              dependencyCounts={dependencyCounts}
            />
            <h2>Recent Projects</h2>
            <div className="recents">
              {recentProjects.length === 0 ? (
                <p className="text-sm text-[#64748b] p-2">No recent projects yet.</p>
              ) : null}
              {recentProjects.map((project) => (
                <button
                  key={project.path}
                  className="recent-item"
                  onClick={() => void openFolder(project.path)}
                >
                  <span>{project.path}</span>
                  <small>{new Date(project.lastOpenedAt).toLocaleString()}</small>
                </button>
              ))}
            </div>
          </div>
        </aside>

        {/* Graph Panel */}
        <main className="graph-panel">
          {!projectPath ? (
            <div className="empty">
              <p>Import a local folder or load the demo project to start visualizing dependencies.</p>
            </div>
          ) : (
            <>
              {/* Controls Bar */}
              <ControlsBar
                onZoomIn={() => {
                  if (viewMode === '2d' && rfInstance) {
                    rfInstance.zoomIn({ duration: 300 });
                  }
                }}
                onZoomOut={() => {
                  if (viewMode === '2d' && rfInstance) {
                    rfInstance.zoomOut({ duration: 300 });
                  }
                }}
                onFitView={() => {
                  if (viewMode === '2d' && rfInstance) {
                    rfInstance.fitView({ padding: 0.2, duration: 300 });
                  }
                }}
                onCenterView={() => {
                  if (viewMode === '2d' && rfInstance) {
                    rfInstance.setCenter(0, 0, { zoom: 1, duration: 300 });
                  }
                }}
                onExportMermaid={handleExportMermaid}
                onExportPlantUML={handleExportPlantUML}
                onExportProject={handleExportProject}
                onBranchChange={handleBranchChange}
                currentGitBranch={currentGitBranch}
              />


              {/* Filter Panel — Graph only */}
              {visualizationType === 'graph' && <FilterPanel />}

              {/* Cycles Panel — Graph only */}
              {visualizationType === 'graph' && <CyclesPanel />}

              {/* Canvas: Graph or Flow */}
              {visualizationType === 'flow' ? (
                <FlowCanvas
                  nodes={filteredNodes}
                  edges={filteredEdges}
                  focusNodeId={flowFocusNodeId}
                  onNodeClick={handleNodeClick}
                  onExpandNode={handleExpandNode}
                  onCollapseNode={handleCollapseNode}
                  expandedNodes={flowExpandedNodes}
                />
              ) : (
                <Canvas2D
                  nodes={filteredNodes}
                  edges={filteredEdges}
                  layoutAlgorithm={layoutAlgorithm}
                  selectedIds={selectedIds}
                  onNodeClick={handleNodeClick}
                  onNodeDoubleClick={handleNodeDoubleClick}
                  onInit={setRfInstance}
                  cyclicNodeIds={cyclicNodeIds}
                />
              )}
            </>
          )}
        </main>

        {/* Inspector Panel */}
        <aside className="inspector-panel" style={{ padding: showInspector ? '0px' : '16px' }}>
          <div style={{ opacity: showInspector ? 0 : 1, transition: 'opacity 0.2s', width: '288px' }}>
            <h2>Node Inspector</h2>
            <EnhancedInspector nodeId={Array.from(selectedIds)[0] ?? null} />
          </div>
        </aside>
      </div>
    </div>
  );
}
