import { useState, useMemo } from 'react';
import { Filter, Sliders, X, ChevronDown, ChevronUp } from 'lucide-react';
import type { AnalysisFilterOptions } from '../../shared/types';
import { useGraphStore } from '../store/useGraphStore';

const FILTER_PRESETS = [
  { id: 'highComplexity', name: 'High Complexity', options: { minComplexity: 10 } },
  { id: 'lowMaintainability', name: 'Low Maintainability', options: { maxMaintainabilityIndex: 50 } },
  { id: 'highChurn', name: 'High Churn', options: { minChurnScore: 20 } },
  { id: 'unstable', name: 'Unstable Modules', options: { minInstability: 0.7 } },
  { id: 'largeFiles', name: 'Large Files', options: { minLinesOfCode: 300 } },
];

interface AnalysisFilterPanelProps {
  onClose?: () => void;
}

export function AnalysisFilterPanel({ onClose }: AnalysisFilterPanelProps) {
  const [filters, setFilters] = useState<AnalysisFilterOptions>({});
  const [filteredFiles, setFilteredFiles] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [activeSection, setActiveSection] = useState<string | null>(null);

  const nodes = useGraphStore((s) => s.nodes);
  const setSelectedIds = useGraphStore((s) => s.setSelectedIds);

  const sections = [
    { id: 'complexity', name: 'Complexity', icon: Sliders },
    { id: 'coupling', name: 'Coupling', icon: Sliders },
    { id: 'maintainability', name: 'Maintainability', icon: Sliders },
    { id: 'churn', name: 'Git Churn', icon: Sliders },
    { id: 'size', name: 'File Size', icon: Sliders },
  ];

  const toggleSection = (sectionId: string) => {
    setActiveSection(activeSection === sectionId ? null : sectionId);
  };

  const applyPreset = async (presetOptions: AnalysisFilterOptions) => {
    setLoading(true);
    try {
      const result = await window.yggdrasil.applyAnalysisFilters(presetOptions);
      setFilteredFiles(result.map(f => f.filePath));
    } catch (err) {
      console.error('Failed to apply filters:', err);
    } finally {
      setLoading(false);
    }
  };

  const applyCustomFilters = async () => {
    setLoading(true);
    try {
      const result = await window.yggdrasil.applyAnalysisFilters(filters);
      setFilteredFiles(result.map(f => f.filePath));
    } catch (err) {
      console.error('Failed to apply filters:', err);
    } finally {
      setLoading(false);
    }
  };

  const clearFilters = () => {
    setFilters({});
    setFilteredFiles([]);
  };

  const updateFilter = (key: keyof AnalysisFilterOptions, value: number | undefined) => {
    setFilters(prev => ({
      ...prev,
      [key]: value || undefined
    }));
  };

  const filteredNodes = useMemo(() => {
    if (filteredFiles.length === 0) return [];
    return nodes.filter(n => filteredFiles.includes(n.path));
  }, [nodes, filteredFiles]);

  return (
    <div className="analysis-filter-panel">
      {/* Header */}
      <div className="analysis-filter-header">
        <div className="flex items-center gap-2">
          <Filter size={18} className="text-[#60a5fa]" />
          <h3 className="analysis-filter-title">Analysis Filters</h3>
        </div>
        <button onClick={clearFilters} className="analysis-filter-clear" title="Clear filters">
          Clear
        </button>
        {onClose && (
          <button onClick={onClose} className="analysis-filter-close">
            <X size={14} />
          </button>
        )}
      </div>

      {/* Quick Presets */}
      <div className="analysis-filter-presets">
        <span className="text-xs font-medium text-[#64748b] uppercase mb-2 block">Quick Filters</span>
        <div className="flex flex-wrap gap-1">
          {FILTER_PRESETS.map((preset) => (
            <button
              key={preset.id}
              onClick={() => applyPreset(preset.options)}
              className="analysis-filter-preset"
              style={{
                padding: '0.25rem 0.5rem',
                fontSize: '0.75rem',
                borderRadius: '0.25rem',
                backgroundColor: 'rgb(30, 41, 59)',
                border: '1px solid rgb(51, 65, 85)',
                color: 'rgb(148, 163, 184)',
                cursor: 'pointer',
              }}
              onMouseEnter={(e) => {
                e.currentTarget.style.backgroundColor = 'rgb(51, 65, 85)';
              }}
              onMouseLeave={(e) => {
                e.currentTarget.style.backgroundColor = 'rgb(30, 41, 59)';
              }}
            >
              {preset.name}
            </button>
          ))}
        </div>
      </div>

      {/* Custom Filters */}
      <div className="analysis-filter-sections">
        {/* Complexity Section */}
        <div className="analysis-filter-section">
          <button
            onClick={() => toggleSection('complexity')}
            className="analysis-filter-section-header"
          >
            <span>Complexity</span>
            {activeSection === 'complexity' ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
          </button>
          {activeSection === 'complexity' && (
            <div className="analysis-filter-controls">
              <div className="analysis-filter-control">
                <label>Min Complexity</label>
                <input
                  type="number"
                  min={0}
                  max={100}
                  value={filters.minComplexity ?? ''}
                  onChange={(e) => updateFilter('minComplexity', e.target.valueAsNumber || undefined)}
                  className="analysis-filter-input"
                />
              </div>
              <div className="analysis-filter-control">
                <label>Max Complexity</label>
                <input
                  type="number"
                  min={0}
                  max={100}
                  value={filters.maxComplexity ?? ''}
                  onChange={(e) => updateFilter('maxComplexity', e.target.valueAsNumber || undefined)}
                  className="analysis-filter-input"
                />
              </div>
            </div>
          )}
        </div>

        {/* Maintainability Section */}
        <div className="analysis-filter-section">
          <button
            onClick={() => toggleSection('maintainability')}
            className="analysis-filter-section-header"
          >
            <span>Maintainability</span>
            {activeSection === 'maintainability' ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
          </button>
          {activeSection === 'maintainability' && (
            <div className="analysis-filter-controls">
              <div className="analysis-filter-control">
                <label>Min Maintainability Index</label>
                <input
                  type="number"
                  min={0}
                  max={100}
                  value={filters.minMaintainabilityIndex ?? ''}
                  onChange={(e) => updateFilter('minMaintainabilityIndex', e.target.valueAsNumber || undefined)}
                  className="analysis-filter-input"
                />
              </div>
            </div>
          )}
        </div>

        {/* Churn Section */}
        <div className="analysis-filter-section">
          <button
            onClick={() => toggleSection('churn')}
            className="analysis-filter-section-header"
          >
            <span>Git Churn</span>
            {activeSection === 'churn' ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
          </button>
          {activeSection === 'churn' && (
            <div className="analysis-filter-controls">
              <div className="analysis-filter-control">
                <label>Min Churn Score</label>
                <input
                  type="number"
                  min={0}
                  max={1000}
                  value={filters.minChurnScore ?? ''}
                  onChange={(e) => updateFilter('minChurnScore', e.target.valueAsNumber || undefined)}
                  className="analysis-filter-input"
                />
              </div>
            </div>
          )}
        </div>

        {/* File Size Section */}
        <div className="analysis-filter-section">
          <button
            onClick={() => toggleSection('size')}
            className="analysis-filter-section-header"
          >
            <span>File Size</span>
            {activeSection === 'size' ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
          </button>
          {activeSection === 'size' && (
            <div className="analysis-filter-controls">
              <div className="analysis-filter-control">
                <label>Min Lines of Code</label>
                <input
                  type="number"
                  min={0}
                  max={10000}
                  value={filters.minLinesOfCode ?? ''}
                  onChange={(e) => updateFilter('minLinesOfCode', e.target.valueAsNumber || undefined)}
                  className="analysis-filter-input"
                />
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Apply Button */}
      {(Object.keys(filters).length > 0) && (
        <button
          onClick={applyCustomFilters}
          disabled={loading}
          className="analysis-filter-apply"
          style={{
            width: '100%',
            padding: '0.5rem 0.75rem',
            marginTop: '0.5rem',
            fontSize: '0.875rem',
            borderRadius: '0.5rem',
            backgroundColor: loading ? 'rgb(51, 65, 85)' : 'rgb(59, 130, 246)',
            border: 'none',
            color: 'white',
            cursor: loading ? 'not-allowed' : 'pointer',
          }}
        >
          {loading ? 'Applying...' : 'Apply Filters'}
        </button>
      )}

      {/* Results */}
      {filteredFiles.length > 0 && (
        <div className="analysis-filter-results">
          <span className="text-xs font-medium text-[#64748b] uppercase mb-2 block">
            Found {filteredFiles.length} files
          </span>
          <div className="max-h-48 overflow-y-auto">
            {filteredNodes.slice(0, 20).map((node) => (
              <div
                key={node.id}
                onClick={() => setSelectedIds([node.id])}
                className="analysis-filter-result-item"
              >
                <span className="truncate">{node.label}</span>
              </div>
            ))}
            {filteredNodes.length > 20 && (
              <div className="text-xs text-[#64748b] text-center py-1">
                +{filteredNodes.length - 20} more files
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
