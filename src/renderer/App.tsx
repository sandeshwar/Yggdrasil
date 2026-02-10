import { useEffect, useMemo, useState } from 'react';
import type { AnalysisResult, RecentProject } from '../shared/types';
import { FileTree } from './components/FileTree';
import { GraphView } from './components/GraphView';
import { Inspector } from './components/Inspector';

export function App() {
  const [analysis, setAnalysis] = useState<AnalysisResult | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [recentProjects, setRecentProjects] = useState<RecentProject[]>([]);

  const selectedNode = useMemo(
    () => analysis?.nodes.find((node) => node.id === selectedId) ?? null,
    [analysis, selectedId]
  );

  const filteredFiles = useMemo(() => {
    const allFiles = analysis?.files ?? [];
    const query = search.trim().toLowerCase();
    if (!query) return allFiles;
    return allFiles.filter((file) => file.toLowerCase().includes(query));
  }, [analysis?.files, search]);

  const filteredNodes = useMemo(
    () => analysis?.nodes.filter((node) => filteredFiles.includes(node.id)) ?? [],
    [analysis?.nodes, filteredFiles]
  );

  const filteredEdges = useMemo(() => {
    if (!analysis) return [];
    const visible = new Set(filteredNodes.map((node) => node.id));
    return analysis.edges.filter((edge) => visible.has(edge.source) && visible.has(edge.target));
  }, [analysis, filteredNodes]);

  async function refreshRecentProjects(): Promise<void> {
    const projects = await window.yggdrasil.getRecentProjects();
    setRecentProjects(projects);
  }

  async function openFolder(folder?: string): Promise<void> {
    try {
      setLoading(true);
      setError(null);
      const projectPath = folder ?? (await window.yggdrasil.pickFolder());
      if (!projectPath) {
        setLoading(false);
        return;
      }
      const result = await window.yggdrasil.analyzeProject(projectPath);
      setAnalysis(result);
      setSelectedId(result.nodes[0]?.id ?? null);
      await refreshRecentProjects();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to analyze project');
    } finally {
      setLoading(false);
    }
  }

  async function loadDemo(): Promise<void> {
    setLoading(true);
    setError(null);
    try {
      const result = await window.yggdrasil.loadDemoProject();
      setAnalysis(result);
      setSelectedId(result.nodes[0]?.id ?? null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load demo');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void refreshRecentProjects();
  }, []);

  return (
    <div className="layout">
      <header className="topbar">
        <h1>Yggdrasil MVP</h1>
        <div className="actions">
          <button onClick={() => void openFolder()} disabled={loading}>{loading ? 'Loading...' : 'Import Local Folder'}</button>
          <button onClick={() => void loadDemo()} disabled={loading}>Load Demo Project</button>
          <input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Search filename..."
          />
        </div>
      </header>

      {error && <div className="error">{error}</div>}

      <div className="content">
        <aside className="sidebar">
          <h2>Files</h2>
          <FileTree files={filteredFiles} selectedId={selectedId} onSelect={setSelectedId} />
          <h2>Recent Projects</h2>
          <div className="recents">
            {recentProjects.length === 0 ? <p>No recent projects yet.</p> : null}
            {recentProjects.map((project) => (
              <button key={project.path} className="recent-item" onClick={() => void openFolder(project.path)}>
                <span>{project.path}</span>
                <small>{new Date(project.lastOpenedAt).toLocaleString()}</small>
              </button>
            ))}
          </div>
        </aside>

        <main className="graph-panel">
          {!analysis ? (
            <div className="empty">Import a local folder or load the demo project to start visualizing dependencies.</div>
          ) : (
            <GraphView nodes={filteredNodes} edges={filteredEdges} selectedId={selectedId} onSelect={setSelectedId} />
          )}
        </main>

        <aside className="inspector-panel">
          <h2>Node Inspector</h2>
          <Inspector node={selectedNode} />
        </aside>
      </div>
    </div>
  );
}
