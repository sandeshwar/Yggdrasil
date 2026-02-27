import { useEffect, useState } from 'react';
import { AlertTriangle, Activity, GitBranch, Flame, Network, Code2, FileCode, ArrowRight, Search } from 'lucide-react';
import type { CodeMetricsResult, FileChurn, CallGraph } from '../../shared/types';
import { DataFlowPanel } from './DataFlowPanel';
import { useGraphStore } from '../store/useGraphStore';

interface MetricBarProps {
  label: string;
  value: number;
  max: number;
  color: string;
  format?: (v: number) => string;
}

function MetricBar({ label, value, max, color, format = (v) => v.toString() }: MetricBarProps) {
  const percentage = Math.min(100, (value / max) * 100);

  return (
    <div className="metric-bar">
      <div className="metric-header">
        <span className="metric-label">{label}</span>
        <span className="metric-value" style={{ color }}>{format(value)}</span>
      </div>
      <div className="metric-track">
        <div className="metric-fill" style={{ width: `${percentage}%`, backgroundColor: color }} />
      </div>
    </div>
  );
}

interface MetricsPanelProps {
  metrics: CodeMetricsResult | null;
  churn: FileChurn | null;
  callGraph: CallGraph | null;
}

export function MetricsPanel({ metrics, churn, callGraph }: MetricsPanelProps) {
  if (!metrics && !churn) {
    return (
      <div className="metrics-empty">
        <Activity size={16} className="text-[#64748b]" />
        <span className="text-sm text-[#64748b]">No analysis data available</span>
      </div>
    );
  }

  const getHealthColor = (rating: string) => {
    switch (rating) {
      case 'excellent': return 'rgb(34, 197, 94)';
      case 'good': return 'rgb(132, 204, 22)';
      case 'fair': return 'rgb(251, 191, 36)';
      case 'poor': return 'rgb(239, 68, 68)';
      default: return 'rgb(100, 116, 139)';
    }
  };

  const getComplexityColor = (complexity: number) => {
    if (complexity < 10) return 'rgb(34, 197, 94)';
    if (complexity < 20) return 'rgb(251, 191, 36)';
    return 'rgb(239, 68, 68)';
  };

  const getMaintainabilityColor = (mi: number) => {
    if (mi >= 80) return 'rgb(34, 197, 94)';
    if (mi >= 60) return 'rgb(132, 204, 22)';
    if (mi >= 40) return 'rgb(251, 191, 36)';
    return 'rgb(239, 68, 68)';
  };

  return (
    <div className="metrics-panel">
      {/* Code Metrics Section */}
      {metrics && (
        <div className="metrics-section">
          <div className="metrics-section-header">
            <Code2 size={14} className="text-[#60a5fa]" />
            <span className="text-sm font-medium text-[#94a3b8]">Code Metrics</span>
          </div>

          <MetricBar
            label="Complexity"
            value={metrics.complexity}
            max={50}
            color={getComplexityColor(metrics.complexity)}
          />

          <MetricBar
            label="Maintainability"
            value={metrics.maintainabilityIndex}
            max={100}
            color={getMaintainabilityColor(metrics.maintainabilityIndex)}
            format={(v) => `${v}/100`}
          />

          <div className="metrics-grid">
            <div className="metric-item">
              <span className="metric-item-label">Lines</span>
              <span className="metric-item-value">{metrics.linesOfCode}</span>
            </div>
            <div className="metric-item">
              <span className="metric-item-label">Comments</span>
              <span className="metric-item-value">{metrics.linesOfComments}</span>
            </div>
            <div className="metric-item">
              <span className="metric-item-label">Coupling Out</span>
              <span className="metric-item-value">{metrics.coupling.efferent}</span>
            </div>
            <div className="metric-item">
              <span className="metric-item-label">Coupling In</span>
              <span className="metric-item-value">{metrics.coupling.afferent}</span>
            </div>
          </div>

          {metrics.suggestions.length > 0 && (
            <div className="metrics-suggestions">
              <span className="text-xs font-medium text-[#64748b] uppercase">Suggestions</span>
              {metrics.suggestions.map((suggestion, i) => (
                <div key={i} className="suggestion-item">
                  • {suggestion}
                </div>
              ))}
            </div>
          )}

          <div className="health-badge" style={{ backgroundColor: `${getHealthColor(metrics.healthRating)}20`, color: getHealthColor(metrics.healthRating) }}>
            Health: {metrics.healthRating.toUpperCase()}
          </div>
        </div>
      )}

      {/* Git Churn Section */}
      {churn && (
        <div className="metrics-section">
          <div className="metrics-section-header">
            <GitBranch size={14} className="text-[#a78bfa]" />
            <span className="text-sm font-medium text-[#94a3b8]">Git Churn</span>
          </div>

          <MetricBar
            label="Churn Score"
            value={churn.churnScore}
            max={100}
            color={churn.churnScore > 50 ? 'rgb(251, 146, 60)' : 'rgb(34, 197, 94)'}
          />

          <div className="metrics-grid">
            <div className="metric-item">
              <span className="metric-item-label">Commits</span>
              <span className="metric-item-value">{churn.commitsCount}</span>
            </div>
            <div className="metric-item">
              <span className="metric-item-label">Authors</span>
              <span className="metric-item-value">{churn.authorsCount}</span>
            </div>
            <div className="metric-item">
              <span className="metric-item-label">Additions</span>
              <span className="metric-item-value text-green-400">+{churn.totalAdditions}</span>
            </div>
            <div className="metric-item">
              <span className="metric-item-label">Deletions</span>
              <span className="metric-item-value text-red-400">-{churn.totalDeletions}</span>
            </div>
          </div>
        </div>
      )}

      {/* Call Graph Section */}
      {callGraph && callGraph.nodes.length > 0 && (
        <div className="metrics-section">
          <div className="metrics-section-header">
            <Network size={14} className="text-[#c084fc]" />
            <span className="text-sm font-medium text-[#94a3b8]">Call Graph</span>
          </div>

          <div className="call-graph-list">
            {callGraph.nodes.slice(0, 10).map((node) => (
              <div key={node.id} className="call-graph-item">
                <div className="call-graph-name">{node.name}</div>
                {node.calls.length > 0 && (
                  <div className="call-graph-calls">
                    Calls: {node.calls.slice(0, 3).join(', ')}
                    {node.calls.length > 3 && '...'}
                  </div>
                )}
              </div>
            ))}
            {callGraph.nodes.length > 10 && (
              <div className="text-xs text-[#64748b]">
                +{callGraph.nodes.length - 10} more functions
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

interface EnhancedInspectorProps {
  nodeId: string | null;
}

export function EnhancedInspector({ nodeId }: EnhancedInspectorProps) {
  const [metrics, setMetrics] = useState<CodeMetricsResult | null>(null);
  const [churn, setChurn] = useState<FileChurn | null>(null);
  const [callGraph, setCallGraph] = useState<CallGraph | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<'metrics' | 'dataflow'>('metrics');
  const [selectedSymbol, setSelectedSymbol] = useState<string | null>(null);

  const node = useGraphStore((s) => s.nodes.find(n => n.id === nodeId));

  useEffect(() => {
    if (!node?.path) {
      setMetrics(null);
      setChurn(null);
      setCallGraph(null);
      return;
    }

    const loadAnalysis = async () => {
      setLoading(true);
      setError(null);

      try {
        // Load metrics
        const metricsData = await window.yggdrasil.getCodeMetrics(node.path);
        setMetrics(metricsData);

        // Load churn
        const churnData = await window.yggdrasil.getFileChurn(node.path);
        setChurn(churnData);

        // Load call graph
        const graphData = await window.yggdrasil.getCallGraph(node.path);
        setCallGraph(graphData);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to load analysis');
      } finally {
        setLoading(false);
      }
    };

    loadAnalysis();
  }, [node?.path]);

  if (!node) {
    return (
      <div className="inspector-empty">
        <FileCode size={24} className="text-[#475569] mx-auto mb-2" />
        <p className="text-sm text-[#64748b]">Select a node to view analysis</p>
      </div>
    );
  }

  return (
    <div className="enhanced-inspector">
      {/* Node Header */}
      <div className="inspector-header">
        <h3 className="inspector-title">{node.label}</h3>
        <span className="inspector-type">{node.type ?? 'FILE'}</span>
      </div>

      {/* Path */}
      <div className="inspector-path">{node.path}</div>

      {/* Basic Info */}
      <div className="inspector-basic">
        <div className="inspector-stat">
          <span className="inspector-stat-label">Lines</span>
          <span className="inspector-stat-value">{node.lines}</span>
        </div>
        <div className="inspector-stat">
          <span className="inspector-stat-label">Imports</span>
          <span className="inspector-stat-value">{node.imports?.length ?? 0}</span>
        </div>
        <div className="inspector-stat">
          <span className="inspector-stat-label">Imported By</span>
          <span className="inspector-stat-value">{node.importedBy?.length ?? 0}</span>
        </div>
      </div>

      {/* Tabs */}
      <div className="inspector-tabs">
        <button
          className={`inspector-tab ${activeTab === 'metrics' ? 'active' : ''}`}
          onClick={() => setActiveTab('metrics')}
        >
          <Activity size={14} />
          <span>Metrics</span>
        </button>
        <button
          className={`inspector-tab ${activeTab === 'dataflow' ? 'active' : ''}`}
          onClick={() => setActiveTab('dataflow')}
        >
          <ArrowRight size={14} />
          <span>Data Flow</span>
        </button>
      </div>

      {/* Loading State */}
      {loading && (
        <div className="inspector-loading">
          <div className="inspector-spinner" />
          <span className="text-sm text-[#64748b]">Loading analysis...</span>
        </div>
      )}

      {/* Error State */}
      {error && (
        <div className="inspector-error">
          <AlertTriangle size={14} className="text-red-400" />
          <span className="text-sm text-red-400">{error}</span>
        </div>
      )}

      {/* Tab Content */}
      {!loading && activeTab === 'metrics' && (
        <MetricsPanel metrics={metrics} churn={churn} callGraph={callGraph} />
      )}

      {!loading && activeTab === 'dataflow' && (
        <div className="data-flow-tab-content">
          {selectedSymbol ? (
            <>
              <div className="data-flow-symbol-header">
                <span className="data-flow-symbol-name">{selectedSymbol}</span>
                <button
                  className="data-flow-back-btn"
                  onClick={() => setSelectedSymbol(null)}
                >
                  Back to file
                </button>
              </div>
              <DataFlowPanel
                filePath={node.path}
                identifier={selectedSymbol}
                onSymbolSelect={(id) => setSelectedSymbol(id)}
              />
            </>
          ) : (
            <div className="data-flow-symbol-select">
              <Search size={16} className="text-[#64748b]" />
              <span className="text-sm text-[#64748b]">Enter a function, type, or variable name to trace data flow</span>
              <div className="data-flow-input-group">
                <input
                  type="text"
                  className="data-flow-input"
                  placeholder="e.g., formatDate, User, useState"
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && e.currentTarget.value.trim()) {
                      setSelectedSymbol(e.currentTarget.value.trim());
                    }
                  }}
                />
                <button
                  className="data-flow-analyze-btn"
                  onClick={() => {
                    const input = document.querySelector('.data-flow-input') as HTMLInputElement;
                    if (input?.value.trim()) {
                      setSelectedSymbol(input.value.trim());
                    }
                  }}
                >
                  Analyze
                </button>
              </div>
              <div className="data-flow-suggestions">
                <span className="text-xs text-[#64748b]">Common exports from this file:</span>
                {callGraph?.nodes.slice(0, 5).map((n) => (
                  <button
                    key={n.id}
                    className="data-flow-suggestion"
                    onClick={() => setSelectedSymbol(n.name)}
                  >
                    {n.name}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Code Preview */}
      <div className="inspector-preview">
        <span className="text-xs font-medium text-[#64748b] uppercase mb-2 block">Code Preview</span>
        <pre className="inspector-code">{node.preview?.slice(0, 500)}{node.preview && node.preview.length > 500 ? '...' : ''}</pre>
      </div>
    </div>
  );
}
