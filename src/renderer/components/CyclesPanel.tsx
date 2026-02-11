import React, { useMemo } from 'react';
import { AlertTriangle, AlertCircle, Info, X, ChevronRight } from 'lucide-react';
import { useGraphStore } from '../store/useGraphStore';
import type { CircularDependency } from '../../shared/types';

const severityIcons = {
  high: AlertTriangle,
  medium: AlertCircle,
  low: Info
};

const severityColors = {
  high: 'text-red-400 bg-red-400/10 border-red-400/30',
  medium: 'text-amber-400 bg-amber-400/10 border-amber-400/30',
  low: 'text-blue-400 bg-blue-400/10 border-blue-400/30'
};

interface CyclesPanelProps {
  className?: string;
}

export const CyclesPanel: React.FC<CyclesPanelProps> = ({ className = '' }) => {
  const { circularDependencies, showCyclesPanel, toggleCyclesPanel, setSelectedIds } = useGraphStore();

  // Group cycles by severity
  const { high, medium, low } = useMemo(() => {
    const grouped = {
      high: [] as CircularDependency[],
      medium: [] as CircularDependency[],
      low: [] as CircularDependency[]
    };

    for (const cycle of circularDependencies) {
      grouped[cycle.severity].push(cycle);
    }

    return grouped;
  }, [circularDependencies]);

  const totalCycles = circularDependencies.length;

  const handleCycleClick = (cycle: CircularDependency) => {
    setSelectedIds(new Set(cycle.nodeIds));
  };

  if (!showCyclesPanel) {
    return null;
  }

  return (
    <div className={`fixed top-20 right-4 w-80 max-h-[60vh] overflow-hidden flex flex-col ${className}`}>
      {/* Header */}
      <div className="bg-[#161F2C] border border-[#2A3F5F] rounded-t-lg p-3 flex items-center justify-between">
        <div className="flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 text-amber-400" />
          <h2 className="text-sm font-semibold text-white">Circular Dependencies</h2>
          <span className="px-2 py-0.5 text-xs rounded-full bg-amber-400/20 text-amber-400 border border-amber-400/30">
            {totalCycles}
          </span>
        </div>
        <button
          onClick={toggleCyclesPanel}
          className="p-1 hover:bg-white/10 rounded transition-colors"
          aria-label="Close panel"
        >
          <X className="w-4 h-4 text-gray-400" />
        </button>
      </div>

      {/* Content */}
      <div className="bg-[#0B1118] border-x border-b border-[#2A3F5F] rounded-b-lg flex-1 overflow-y-auto">
        {totalCycles === 0 ? (
          <div className="p-6 text-center">
            <div className="w-12 h-12 mx-auto mb-3 rounded-full bg-green-400/10 flex items-center justify-center">
              <AlertCircle className="w-6 h-6 text-green-400" />
            </div>
            <p className="text-sm text-gray-400">No circular dependencies detected!</p>
            <p className="text-xs text-gray-500 mt-1">Your code has clean dependency structure.</p>
          </div>
        ) : (
          <div className="divide-y divide-[#1E2D3D]">
            {/* High Severity */}
            {high.length > 0 && (
              <div className="p-3">
                <h3 className="text-xs font-semibold text-red-400 uppercase tracking-wide mb-2 flex items-center gap-1.5">
                  <AlertTriangle className="w-3 h-3" />
                  High Severity ({high.length})
                </h3>
                <div className="space-y-2">
                  {high.map((cycle) => (
                    <CycleItem key={cycle.id} cycle={cycle} onClick={() => handleCycleClick(cycle)} />
                  ))}
                </div>
              </div>
            )}

            {/* Medium Severity */}
            {medium.length > 0 && (
              <div className="p-3">
                <h3 className="text-xs font-semibold text-amber-400 uppercase tracking-wide mb-2 flex items-center gap-1.5">
                  <AlertCircle className="w-3 h-3" />
                  Medium Severity ({medium.length})
                </h3>
                <div className="space-y-2">
                  {medium.map((cycle) => (
                    <CycleItem key={cycle.id} cycle={cycle} onClick={() => handleCycleClick(cycle)} />
                  ))}
                </div>
              </div>
            )}

            {/* Low Severity */}
            {low.length > 0 && (
              <div className="p-3">
                <h3 className="text-xs font-semibold text-blue-400 uppercase tracking-wide mb-2 flex items-center gap-1.5">
                  <Info className="w-3 h-3" />
                  Low Severity ({low.length})
                </h3>
                <div className="space-y-2">
                  {low.map((cycle) => (
                    <CycleItem key={cycle.id} cycle={cycle} onClick={() => handleCycleClick(cycle)} />
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};

interface CycleItemProps {
  cycle: CircularDependency;
  onClick: () => void;
}

const CycleItem: React.FC<CycleItemProps> = ({ cycle, onClick }) => {
  const Icon = severityIcons[cycle.severity];
  const colors = severityColors[cycle.severity];

  return (
    <button
      onClick={onClick}
      className={`w-full text-left p-2.5 rounded-lg border ${colors} hover:opacity-80 transition-opacity`}
    >
      <div className="flex items-start gap-2">
        <Icon className="w-4 h-4 mt-0.5 flex-shrink-0" />
        <div className="flex-1 min-w-0">
          <p className="text-xs font-medium text-white break-words">
            {cycle.description}
          </p>
          <p className="text-xs text-gray-400 mt-1">
            {cycle.length} node{cycle.length !== 1 ? 's' : ''}
          </p>
        </div>
        <ChevronRight className="w-4 h-4 text-gray-500 flex-shrink-0" />
      </div>
    </button>
  );
};

export default CyclesPanel;
