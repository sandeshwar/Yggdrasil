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
      {isOpen ? (
        <div className="px-2 pb-2">
          {children}
        </div>
      ) : null}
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
    <div
      style={{
        position: 'absolute',
        top: '1rem',
        left: '1rem',
        bottom: '1rem',
        width: '18rem',
        display: 'flex',
        flexDirection: 'column',
        backgroundColor: 'rgba(15, 23, 42, 0.95)',
        backdropFilter: 'blur(12px)',
        borderRadius: '0.5rem',
        border: '1px solid rgb(30, 41, 59)',
        boxShadow: '0 10px 15px -3px rgba(0, 0, 0, 0.5)',
        zIndex: 10,
      }}
    >
      {/* Header */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '0.75rem 1rem', borderBottom: '1px solid rgb(30, 41, 59)' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
          <Filter size={18} style={{ color: 'rgb(96, 165, 250)' }} />
          <span style={{ fontWeight: 500, color: 'rgb(226, 232, 240)' }}>Filters</span>
        </div>
        <button
          onClick={toggleFilterPanel}
          style={{ padding: '0.25rem', borderRadius: '0.25rem', background: 'transparent', border: 'none', cursor: 'pointer' }}
          title="Hide Filters"
        >
          <X size={16} style={{ color: 'rgb(100, 116, 139)' }} />
        </button>
      </div>

      {/* Stats */}
      <div style={{ padding: '0.5rem 1rem', borderBottom: '1px solid rgb(30, 41, 59)', backgroundColor: 'rgba(30, 41, 59, 0.5)' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.75rem' }}>
          <span style={{ color: 'rgb(148, 163, 184)' }}>Total nodes:</span>
          <span style={{ color: 'rgb(226, 232, 240)', fontWeight: 500 }}>{nodes.length}</span>
        </div>
      </div>

      {/* Scrollable content */}
      <div style={{ flex: 1, overflowY: 'auto', overflowX: 'hidden' }}>
        {/* Search */}
        <div style={{ padding: '0.75rem', borderBottom: '1px solid rgb(30, 41, 59)' }}>
          <input
            type="text"
            value={localSearch}
            onChange={(e) => handleSearchChange(e.target.value)}
            placeholder="Search files..."
            style={{
              width: '100%',
              padding: '0.5rem 0.75rem',
              fontSize: '0.875rem',
              borderRadius: '0.5rem',
              backgroundColor: 'rgb(30, 41, 59)',
              border: '1px solid rgb(51, 65, 85)',
              color: 'rgb(226, 232, 240)',
            }}
          />
        </div>

        {/* Node Types */}
        <FilterSection title="Node Types" defaultOpen={true}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '2px' }}>
            {NODE_TYPES.map((type) => {
              const count = nodeTypeCounts.get(type) ?? 0;
              const color = getNodeTypeColor(type);
              const name = getNodeTypeName(type);
              const checked = filterState.visibleNodeTypes.has(type);

              return (
                <label
                  key={type}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: '0.5rem',
                    padding: '0.375rem 0.5rem',
                    borderRadius: '0.25rem',
                    cursor: 'pointer',
                    backgroundColor: checked ? 'rgb(30, 41, 59)' : 'transparent',
                  }}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => toggleNodeTypeFilter(type)}
                    style={{
                      width: '1rem',
                      height: '1rem',
                      borderRadius: '0.25rem',
                      border: '1px solid rgb(71, 85, 105)',
                      backgroundColor: 'rgb(15, 23, 42)',
                    }}
                  />
                  <div
                    style={{
                      width: '0.625rem',
                      height: '0.625rem',
                      borderRadius: '50%',
                      flexShrink: 0,
                      backgroundColor: color,
                    }}
                  />
                  <span style={{
                    fontSize: '0.875rem',
                    flex: 1,
                    color: checked ? 'rgb(226, 232, 240)' : 'rgb(100, 116, 139)',
                  }}>
                    {name}
                  </span>
                  <span style={{ fontSize: '0.75rem', color: 'rgb(71, 85, 105)' }}>
                    {count}
                  </span>
                </label>
              );
            })}
          </div>
        </FilterSection>

        {/* Edge Types */}
        <FilterSection title="Edge Types" defaultOpen={false}>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.25rem' }}>
            {EDGE_TYPES.map((type) => {
              const checked = filterState.visibleEdgeTypes.has(type);
              return (
                <label
                  key={type}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: '0.5rem',
                    padding: '0.25rem 0.5rem',
                    borderRadius: '0.25rem',
                    cursor: 'pointer',
                    backgroundColor: checked ? 'rgb(30, 41, 59)' : 'transparent',
                  }}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => toggleEdgeTypeFilter(type)}
                    style={{
                      width: '0.875rem',
                      height: '0.875rem',
                      borderRadius: '0.25rem',
                      border: '1px solid rgb(71, 85, 105)',
                      backgroundColor: 'rgb(15, 23, 42)',
                    }}
                  />
                  <span style={{
                    fontSize: '0.75rem',
                    color: checked ? 'rgb(226, 232, 240)' : 'rgb(100, 116, 139)',
                  }}>
                    {type.toLowerCase()}
                  </span>
                </label>
              );
            })}
          </div>
        </FilterSection>

        {/* Depth Filter */}
        <FilterSection title="Max Depth" defaultOpen={false}>
          <div style={{ padding: '0.5rem' }}>
            <input
              type="range"
              min={1}
              max={20}
              value={filterState.maxDepth}
              onChange={(e) => setMaxDepth(Number(e.target.value))}
              style={{ width: '100%', accentColor: 'rgb(59, 130, 246)' }}
            />
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.75rem', color: 'rgb(100, 116, 139)', marginTop: '0.25rem' }}>
              <span>1</span>
              <span style={{ color: 'rgb(226, 232, 240)' }}>{filterState.maxDepth}</span>
              <span>20</span>
            </div>
          </div>
        </FilterSection>
      </div>

      {/* Footer */}
      <div style={{ padding: '0.75rem', borderTop: '1px solid rgb(30, 41, 59)' }}>
        <button
          onClick={clearFilters}
          style={{
            width: '100%',
            padding: '0.5rem 0.75rem',
            fontSize: '0.875rem',
            borderRadius: '0.5rem',
            backgroundColor: 'rgb(30, 41, 59)',
            color: 'rgb(148, 163, 184)',
            border: 'none',
            cursor: 'pointer',
          }}
          onMouseEnter={(e) => {
            e.currentTarget.style.backgroundColor = 'rgb(51, 65, 85)';
            e.currentTarget.style.color = 'rgb(226, 232, 240)';
          }}
          onMouseLeave={(e) => {
            e.currentTarget.style.backgroundColor = 'rgb(30, 41, 59)';
            e.currentTarget.style.color = 'rgb(148, 163, 184)';
          }}
        >
          Clear All Filters
        </button>
      </div>
    </div>
  );
}

FilterPanel.displayName = 'FilterPanel';
