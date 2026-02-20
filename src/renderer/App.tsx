import { useEffect, useMemo, useState, useCallback } from 'react';
import { Download, Flame, Sliders, X, PanelLeft, PanelRight } from 'lucide-react';
import type { RecentProject, CodeSymbol } from '../shared/types';
import { FileTree } from './components/FileTree';
import { Canvas2D } from './components/Canvas2D';
import { Canvas3D } from './components/Canvas3D';
import { FilterPanel } from './components/FilterPanel';
import { ControlsBar } from './components/ControlsBar';
import { CyclesPanel } from './components/CyclesPanel';
import { EnhancedInspector } from './components/MetricsPanel';
import { HotspotPanel } from './components/HotspotPanel';
import { AnalysisFilterPanel } from './components/AnalysisFilterPanel';
import { SearchBarWithSymbols } from './components/SymbolSearch';
import { ResizablePanel } from './components/ResizablePanel';
import { useGraphStore } from './store/useGraphStore';
import { compute3DLayout } from './lib/layout';
import { detectCircularDependencies } from '../main/analysis/cycleDetection';
import type { ReactFlowInstance } from 'reactflow';

export function App() {
  // Local state for loading/error
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [recentProjects, setRecentProjects] = useState<RecentProject[]>([]);

  // Phase 3: UI panel states
  const [showHotspotPanel, setShowHotspotPanel] = useState(false);
  const [showAnalysisFilters, setShowAnalysisFilters] = useState(false);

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
  const hoveredId = useGraphStore((s) => s.hoveredId);
  const filterState = useGraphStore((s) => s.filterState);
  const showFilterPanel = useGraphStore((s) => s.showFilterPanel);
  const sidebarCollapsed = useGraphStore((s) => s.sidebarCollapsed);
  const showInspector = useGraphStore((s) => s.showInspector);

  // Actions
  const setGraphData = useGraphStore((s) => s.setGraphData);
  const clearGraphData = useGraphStore((s) => s.clearGraphData);
  const setViewMode = useGraphStore((s) => s.setViewMode);
  const setSelectedIds = useGraphStore((s) => s.setSelectedIds);
  const setHoveredId = useGraphStore((s) => s.setHoveredId);
  const setSearchQuery = useGraphStore((s) => s.setSearchQuery);
  const clearFilters = useGraphStore((s) => s.clearFilters);
  const toggleFilterPanel = useGraphStore((s) => s.toggleFilterPanel);
  const toggleSidebar = useGraphStore((s) => s.toggleSidebar);
  const toggleInspector = useGraphStore((s) => s.toggleInspector);
  const setCircularDependencies = useGraphStore((s) => s.setCircularDependencies);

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

  // Phase 3: Symbol selection handler
  const handleSymbolSelect = useCallback((symbol: CodeSymbol) => {
    // Find and select the node containing this symbol
    const node = nodes.find(n => n.path === symbol.filePath);
    if (node) {
      setSelectedIds([node.id]);
    }
  }, [nodes, setSelectedIds]);

  // Compute 3D layout positions (always compute, regardless of view mode)
  // Force all nodes to Z=0 plane for cleaner visualization
  const layout3D = useMemo(() => {
    if (nodes.length === 0) {
      return new Map();
    }
    const layout = compute3DLayout(layoutAlgorithm, nodes, edges);
    // Map layout to positions, ensuring Z is always 0 for clean flat visualization
    const positionMap = new Map(layout.map((node) => [node.id, [node.x, node.y, 0] as [number, number, number]]));
    return positionMap;
  }, [nodes, edges, layoutAlgorithm]);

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

  // Handle node click
  const handleNodeClick = useCallback((id: string) => {
    setSelectedIds([id]);
  }, [setSelectedIds]);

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
      // Ctrl/Cmd + 3: Switch to 3D
      if ((e.ctrlKey || e.metaKey) && e.key === '3') {
        e.preventDefault();
        setViewMode('3d');
      }
      // Escape: Clear selection
      if (e.key === 'Escape') {
        setSelectedIds([]);
        setHoveredId(null);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [setViewMode, setSelectedIds, setHoveredId]);

  // Initialize
  useEffect(() => {
    void refreshRecentProjects();
  }, [refreshRecentProjects]);

  return (
    <div className="layout">
      {/* Top Bar */}
      <header className="topbar">
        <h1>Yggdrasil</h1>
        <div className="actions">
          <button onClick={() => void openFolder()} disabled={loading}>
            {loading ? 'Loading...' : 'Import Local Folder'}
          </button>
          <button onClick={() => void loadDemo()} disabled={loading}>
            Load Demo Project
          </button>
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
              />

              {/* Phase 3: Analysis Panels Toggle Buttons */}
              {(!showHotspotPanel && !showAnalysisFilters) && (
                <div className="analysis-toggles">
                  <button
                    onClick={() => setShowHotspotPanel(true)}
                    className="analysis-toggle"
                    title="Show Hotspots"
                  >
                    <Flame size={18} />
                  </button>
                  <button
                    onClick={() => setShowAnalysisFilters(true)}
                    className="analysis-toggle"
                    title="Analysis Filters"
                  >
                    <Sliders size={18} />
                  </button>
                </div>
              )}

              {/* Filter Panel */}
              <FilterPanel />

              {/* Cycles Panel */}
              <CyclesPanel />

              {/* Phase 3: Hotspot Panel */}
              {showHotspotPanel && (
                <ResizablePanel
                  onClose={() => setShowHotspotPanel(false)}
                >
                  <div className="hotspot-panel-wrapper">
                    <HotspotPanel onClose={() => setShowHotspotPanel(false)} />
                  </div>
                </ResizablePanel>
              )}

              {/* Phase 3: Analysis Filter Panel */}
              {showAnalysisFilters && (
                <ResizablePanel
                  onClose={() => setShowAnalysisFilters(false)}
                >
                  <div className="analysis-filter-panel-wrapper">
                    <AnalysisFilterPanel onClose={() => setShowAnalysisFilters(false)} />
                  </div>
                </ResizablePanel>
              )}

              {/* Canvas */}
              {viewMode === '2d' ? (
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
              ) : (
                <>
                  <Canvas3D
                    nodes={filteredNodes}
                    edges={filteredEdges}
                    layoutPositions={layout3D}
                    selectedIds={selectedIds}
                    hoveredId={hoveredId}
                    onSelect={handleNodeClick}
                    onHover={setHoveredId}
                  />
                </>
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
