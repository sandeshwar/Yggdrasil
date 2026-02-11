import { useEffect, useState, useRef } from 'react';
import { Flame, AlertTriangle, X, RefreshCw } from 'lucide-react';
import type { HotspotResult, HotspotFile } from '../../shared/types';
import { useGraphStore } from '../store/useGraphStore';

interface HotspotPanelProps {
  onClose?: () => void;
}

export function HotspotPanel({ onClose }: HotspotPanelProps) {
  const [hotspots, setHotspots] = useState<HotspotResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const selectedIds = useGraphStore((s) => s.selectedIds);
  const setSelectedIds = useGraphStore((s) => s.setSelectedIds);
  const hasLoaded = useRef(false);

  const loadHotspots = async () => {
    setLoading(true);
    setError(null);
    try {
      // Use setTimeout to allow UI to render before starting heavy work
      const data = await new Promise<HotspotResult>((resolve, reject) => {
        setTimeout(async () => {
          try {
            const result = await window.yggdrasil.getHotspots();
            resolve(result);
          } catch (err) {
            reject(err);
          }
        }, 50);
      });
      setHotspots(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load hotspots');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    // Only load once when panel opens
    if (!hasLoaded.current) {
      hasLoaded.current = true;
      loadHotspots();
    }
  }, []);

  const handleFileClick = (filePath: string) => {
    // Find the node for this file and select it
    const nodes = useGraphStore.getState().nodes;
    const node = nodes.find(n => n.path === filePath);
    if (node) {
      setSelectedIds([node.id]);
    }
  };

  const getSeverityColor = (severity: HotspotFile['severity']) => {
    switch (severity) {
      case 'critical': return 'text-red-400 bg-red-400/10 border-red-400/30';
      case 'warning': return 'text-yellow-400 bg-yellow-400/10 border-yellow-400/30';
      default: return 'text-blue-400 bg-blue-400/10 border-blue-400/30';
    }
  };

  const getSeverityIcon = (severity: HotspotFile['severity']) => {
    switch (severity) {
      case 'critical': return AlertTriangle;
      case 'warning': return Flame;
      default: return null;
    }
  };

  const renderHotspotList = (files: HotspotFile[], title: string, emptyMsg: string) => {
    if (files.length === 0) return null;

    return (
      <div className="hotspot-section">
        <h4 className="hotspot-section-title">{title} ({files.length})</h4>
        {files.map((hotspot) => {
          const Icon = getSeverityIcon(hotspot.severity);
          const colorClass = getSeverityColor(hotspot.severity);
          const isSelected = Array.from(selectedIds).some(id => {
            const node = useGraphStore.getState().nodes.find(n => n.id === id);
            return node?.path === hotspot.filePath;
          });

          return (
            <div
              key={hotspot.filePath}
              className={`hotspot-item ${colorClass} ${isSelected ? 'ring-1 ring-white/20' : ''}`}
              onClick={() => handleFileClick(hotspot.filePath)}
            >
              <div className="hotspot-item-header">
                {Icon && <Icon size={14} />}
                <span className="hotspot-file-name" title={hotspot.filePath}>
                  {hotspot.filePath.split('/').pop() || hotspot.filePath}
                </span>
                <span className="hotspot-risk">Risk: {hotspot.riskScore}</span>
              </div>
              <div className="hotspot-item-details">
                <span>Churn: {hotspot.churnScore}</span>
                <span>Commits: {hotspot.commitsCount}</span>
                <span>Authors: {hotspot.authorsCount}</span>
              </div>
              <div className="hotspot-file-path" title={hotspot.filePath}>{hotspot.filePath}</div>
            </div>
          );
        })}
      </div>
    );
  };

  return (
    <div className="hotspot-panel">
      {/* Header */}
      <div className="hotspot-panel-header">
        <div className="flex items-center gap-2">
          <Flame size={18} className="text-orange-400" />
          <h3 className="hotspot-panel-title">Code Hotspots</h3>
        </div>
        <div className="flex items-center gap-1">
          <button
            onClick={loadHotspots}
            disabled={loading}
            className="hotspot-refresh-btn"
            title="Refresh hotspots"
          >
            <RefreshCw size={14} className={loading ? 'animate-spin' : ''} />
          </button>
          {onClose && (
            <button
              onClick={onClose}
              className="hotspot-close-btn"
              title="Close (Esc)"
            >
              <X size={14} />
            </button>
          )}
        </div>
      </div>

      {/* Loading */}
      {loading && (
        <div className="hotspot-loading">
          <div className="hotspot-spinner" />
          <span className="text-sm text-[#64748b]">Analyzing git history...</span>
          <span className="text-xs text-[#475569]">This may take a moment for large projects</span>
        </div>
      )}

      {/* Error */}
      {error && !loading && (
        <div className="hotspot-error">
          <AlertTriangle size={14} className="text-red-400" />
          <span className="text-sm text-red-400">{error}</span>
        </div>
      )}

      {/* Content */}
      {!loading && !error && hotspots && (
        <div className="hotspot-content">
          {renderHotspotList(hotspots.critical, 'Critical Hotspots', 'No critical hotspots found')}
          {renderHotspotList(hotspots.warning, 'Warning Hotspots', 'No warning hotspots found')}

          {hotspots.critical.length === 0 && hotspots.warning.length === 0 && (
            <div className="hotspot-empty">
              <Flame size={32} className="text-[#475569] mx-auto mb-2" />
              <p className="text-sm text-[#64748b]">No hotspots detected in this project.</p>
              <p className="text-xs text-[#64748b]">Hotspots are files with high churn and many authors.</p>
            </div>
          )}

          {/* Summary - at bottom of scroll */}
          <div className="hotspot-summary">
            <span className="hotspot-summary-text">Total Files Analyzed: {hotspots.totalFiles}</span>
          </div>
        </div>
      )}
    </div>
  );
}
