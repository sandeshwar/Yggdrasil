import { useState, useMemo } from 'react';
import { X, ChevronDown, ChevronUp, Filter } from 'lucide-react';
import { cn } from '../lib/utils';
import { useGraphStore } from '../store/useGraphStore';
import type { NodeType, EdgeType } from '../../shared/types';
import { getNodeTypeName, getNodeTypeColor } from '../lib/nodeTypeDetector';

// ============= NODE TYPE DEFINITIONS =============
const NODE_TYPES: NodeType[] = [
  'FILE', 'COMPONENT', 'FUNCTION', 'CLASS', 'HOOK',
  'MODULE', 'PAGE', 'UTILITY', 'STYLE', 'TEST',
  'TYPE', 'ENUM', 'CONSTANT', 'CONFIG', 'ASSET'
];

const EDGE_TYPES: EdgeType[] = [
  'IMPORTS', 'EXPORTS', 'CALLS', 'EXTENDS', 'IMPLEMENTS',
  'USES', 'CONTAINS', 'RENDER', 'PROVIDES'
];

// ============= SECTION COMPONENT =============
interface FilterSectionProps {
  title: string;
  children: React.ReactNode;
  defaultOpen?: boolean;
}

function FilterSection({ title, children, defaultOpen = true }: FilterSectionProps) {
  const [isOpen, setIsOpen] = useState(defaultOpen);

  return (
    <div className="border-b border-[#1e293b]">
      <button
        onClick={() => setIsOpen(!isOpen)}
        className="w-full flex items-center justify-between px-3 py-2 text-sm font-medium text-[#94a3b8] hover:text-[#e2e8f0] transition-colors"
      >
        <span>{title}</span>
        {isOpen ? (
          <ChevronUp size={16} />
        ) : (
          <ChevronDown size={16} />
        )}
      </button>
      {isOpen && (
        <div className="px-2 pb-2">
          {children}
        </div>
      )}
    </div>
  );
}

// ============= MAIN FILTER PANEL =============
export function FilterPanel() {
  const {
    nodes,
    filterState,
    toggleNodeTypeFilter,
    toggleEdgeTypeFilter,
    setMaxDepth,
    setSearchQuery,
    clearFilters,
    showFilterPanel,
    toggleFilterPanel
  } = useGraphStore();

  // Calculate node type counts
  const nodeTypeCounts = useMemo(() => {
    const counts = new Map<NodeType, number>();
    // Initialize all types with 0
    NODE_TYPES.forEach((type) => counts.set(type, 0));
    // Count actual nodes
    nodes.forEach((node) => {
      const type = node.type ?? 'FILE';
      counts.set(type, (counts.get(type) ?? 0) + 1);
    });
    return counts;
  }, [nodes]);

  // Local search state
  const [localSearch, setLocalSearch] = useState(filterState.searchQuery);

  const handleSearchChange = (value: string) => {
    setLocalSearch(value);
    setSearchQuery(value);
  };

  if (!showFilterPanel) {
    return (
      <button
        onClick={toggleFilterPanel}
        className="absolute top-4 left-4 z-10 p-2 rounded-lg bg-[#1e293b] border border-[#475569] hover:border-[#64748b] transition-colors"
        title="Show Filters"
      >
        <Filter size={18} className="text-[#94a3b8]" />
      </button>
    );
  }

  return (
    <div className="absolute top-4 left-4 z-10 w-72 max-h-[calc(100vh-2rem)] flex flex-col rounded-lg bg-[#0f172a]/95 backdrop-blur-md border border-[#1e293b] shadow-xl">
      {/* Header */}
      <div className="flex items-center justify-between px-4 py-3 border-b border-[#1e293b]">
        <div className="flex items-center gap-2">
          <Filter size={18} className="text-[#60a5fa]" />
          <span className="font-medium text-[#e2e8f0]">Filters</span>
        </div>
        <button
          onClick={toggleFilterPanel}
          className="p-1 rounded hover:bg-[#1e293b] transition-colors"
          title="Hide Filters"
        >
          <X size={16} className="text-[#64748b]" />
        </button>
      </div>

      {/* Stats */}
      <div className="px-4 py-2 border-b border-[#1e293b] bg-[#1e293b]/50">
        <div className="flex justify-between text-xs">
          <span className="text-[#94a3b8]">Total nodes:</span>
          <span className="text-[#e2e8f0] font-medium">{nodes.length}</span>
        </div>
      </div>

      {/* Scrollable content */}
      <div className="flex-1 overflow-y-auto custom-scrollbar">
        {/* Search */}
        <div className="p-3 border-b border-[#1e293b]">
          <input
            type="text"
            value={localSearch}
            onChange={(e) => handleSearchChange(e.target.value)}
            placeholder="Search files..."
            className="w-full px-3 py-2 text-sm rounded-lg bg-[#1e293b] border border-[#334155] text-[#e2e8f0] placeholder-[#64748b] focus:outline-none focus:border-[#3b82f6] transition-colors"
          />
        </div>

        {/* Node Types */}
        <FilterSection title="Node Types" defaultOpen={true}>
          <div className="space-y-0.5">
            {NODE_TYPES.map((type) => {
              const count = nodeTypeCounts.get(type) ?? 0;
              const color = getNodeTypeColor(type);
              const name = getNodeTypeName(type);
              const checked = filterState.visibleNodeTypes.has(type);

              return (
                <label
                  key={type}
                  className={cn(
                    'flex items-center gap-2 px-2 py-1.5 rounded cursor-pointer',
                    'hover:bg-[#1e293b] transition-colors',
                    checked && 'bg-[#1e293b]'
                  )}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => toggleNodeTypeFilter(type)}
                    className="w-4 h-4 rounded border-[#475569] bg-[#0f172a] text-[#3b82f6] focus:ring-0 focus:ring-offset-0"
                  />
                  <div
                    className="w-2.5 h-2.5 rounded-full flex-shrink-0"
                    style={{ backgroundColor: color }}
                  />
                  <span className={cn(
                    'text-sm flex-1',
                    checked ? 'text-[#e2e8f0]' : 'text-[#64748b]'
                  )}>
                    {name}
                  </span>
                  <span className="text-xs text-[#475569] tabular-nums">
                    {count}
                  </span>
                </label>
              );
            })}
          </div>
        </FilterSection>

        {/* Edge Types */}
        <FilterSection title="Edge Types" defaultOpen={false}>
          <div className="flex flex-wrap gap-1">
            {EDGE_TYPES.map((type) => {
              const checked = filterState.visibleEdgeTypes.has(type);
              return (
                <label
                  key={type}
                  className={cn(
                    'flex items-center gap-2 px-2 py-1 rounded cursor-pointer',
                    'hover:bg-[#1e293b] transition-colors',
                    checked && 'bg-[#1e293b]'
                  )}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => toggleEdgeTypeFilter(type)}
                    className="w-3.5 h-3.5 rounded border-[#475569] bg-[#0f172a] text-[#3b82f6] focus:ring-0 focus:ring-offset-0"
                  />
                  <span className={cn(
                    'text-xs',
                    checked ? 'text-[#e2e8f0]' : 'text-[#64748b]'
                  )}>
                    {type.toLowerCase()}
                  </span>
                </label>
              );
            })}
          </div>
        </FilterSection>

        {/* Depth Filter */}
        <FilterSection title="Max Depth" defaultOpen={false}>
          <div className="px-2 py-2">
            <input
              type="range"
              min={1}
              max={20}
              value={filterState.maxDepth}
              onChange={(e) => setMaxDepth(Number(e.target.value))}
              className="w-full accent-[#3b82f6]"
            />
            <div className="flex justify-between text-xs text-[#64748b] mt-1">
              <span>1</span>
              <span className="text-[#e2e8f0]">{filterState.maxDepth}</span>
              <span>20</span>
            </div>
          </div>
        </FilterSection>
      </div>

      {/* Footer */}
      <div className="p-3 border-t border-[#1e293b]">
        <button
          onClick={clearFilters}
          className="w-full px-3 py-2 text-sm rounded-lg bg-[#1e293b] text-[#94a3b8] hover:text-[#e2e8f0] hover:bg-[#334155] transition-colors"
        >
          Clear All Filters
        </button>
      </div>
    </div>
  );
}

FilterPanel.displayName = 'FilterPanel';
