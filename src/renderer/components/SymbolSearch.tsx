import { useState, useEffect, useRef, useMemo } from 'react';
import { Search, Code, Terminal, SquareFunction, Type as TypeIcon, Braces, Variable } from 'lucide-react';
import type { SearchResult, CodeSymbol } from '../../shared/types';
import { useGraphStore } from '../store/useGraphStore';

interface SymbolSearchDropdownProps {
  query: string;
  onClose: () => void;
  onSelect: (symbol: CodeSymbol) => void;
}

const SYMBOL_ICONS: Record<CodeSymbol['type'], React.ElementType> = {
  function: SquareFunction,
  class: SquareFunction,
  interface: Braces,
  type: TypeIcon,
  enum: Braces,
  const: Variable,
  variable: Variable
};

const SYMBOL_COLORS: Record<CodeSymbol['type'], string> = {
  function: 'text-purple-400',
  class: 'text-blue-400',
  interface: 'text-cyan-400',
  type: 'text-pink-400',
  enum: 'text-orange-400',
  const: 'text-yellow-400',
  variable: 'text-green-400'
};

export function SymbolSearchDropdown({ query, onClose, onSelect }: SymbolSearchDropdownProps) {
  const [results, setResults] = useState<SearchResult[]>([]);
  const [loading, setLoading] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const nodes = useGraphStore((s) => s.nodes);

  // Close on click outside
  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        onClose();
      }
    };

    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [onClose]);

  // Search for symbols
  useEffect(() => {
    if (!query.trim()) {
      setResults([]);
      return;
    }

    const searchSymbols = async () => {
      setLoading(true);
      try {
        const searchResults = await window.yggdrasil.searchSymbols(query, { limit: 10 });
        setResults(searchResults);
      } catch (err) {
        console.error('Symbol search failed:', err);
        setResults([]);
      } finally {
        setLoading(false);
      }
    };

    const timeoutId = setTimeout(searchSymbols, 300);
    return () => clearTimeout(timeoutId);
  }, [query]);

  const getFilePath = (symbol: CodeSymbol): string => {
    return symbol.filePath.split('/').pop() || symbol.filePath;
  };

  if (!query.trim()) {
    return null;
  }

  return (
    <div
      ref={containerRef}
      className="symbol-search-dropdown"
      style={{
        position: 'absolute',
        top: '100%',
        left: 0,
        right: 0,
        marginTop: '0.25rem',
        backgroundColor: 'rgba(15, 23, 42, 0.98)',
        backdropFilter: 'blur(12px)',
        border: '1px solid rgb(51, 65, 85)',
        borderRadius: '0.5rem',
        boxShadow: '0 10px 25px -5px rgba(0, 0, 0, 0.5)',
        maxHeight: '20rem',
        overflow: 'hidden',
        zIndex: 100,
      }}
    >
      {loading ? (
        <div className="p-3 text-center text-sm text-[#64748b]">
          <div className="inline-block animate-spin mr-2">◌</div>
          Searching symbols...
        </div>
      ) : results.length === 0 ? (
        <div className="p-3 text-center text-sm text-[#64748b]">
          No symbols found for "{query}"
        </div>
      ) : (
        <div className="max-h-80 overflow-y-auto">
          {results.map((result, index) => {
            const Icon = SYMBOL_ICONS[result.symbol.type] || Code;
            const colorClass = SYMBOL_COLORS[result.symbol.type] || 'text-gray-400';

            return (
              <button
                key={`${result.symbol.id}-${index}`}
                className="symbol-search-item"
                onClick={() => {
                  onSelect(result.symbol);
                  onClose();
                }}
                style={{
                  width: '100%',
                  padding: '0.5rem 0.75rem',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '0.5rem',
                  textAlign: 'left',
                  backgroundColor: 'transparent',
                  border: 'none',
                  cursor: 'pointer',
                  transition: 'background-color 0.15s',
                }}
                onMouseEnter={(e) => {
                  e.currentTarget.style.backgroundColor = 'rgba(51, 65, 85, 0.5)';
                }}
                onMouseLeave={(e) => {
                  e.currentTarget.style.backgroundColor = 'transparent';
                }}
              >
                <Icon size={14} className={colorClass} />
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="font-medium text-[#e2e8f0]">{result.symbol.name}</span>
                    <span className="text-xs px-1.5 py-0.5 rounded bg-[#1e293b] text-[#64748b]">
                      {result.symbol.type}
                    </span>
                    {result.symbol.exported && (
                      <span className="text-xs px-1.5 py-0.5 rounded bg-green-900/30 text-green-400">
                        exported
                      </span>
                    )}
                  </div>
                  <div className="text-xs text-[#64748b] truncate">
                    {getFilePath(result.symbol.symbol)}:{result.symbol.line}
                  </div>
                </div>
                <div className="text-xs text-[#64748b]">
                  {result.score}%
                </div>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

interface SearchBarWithSymbolsProps {
  value: string;
  onChange: (value: string) => void;
  onSymbolSelect?: (symbol: CodeSymbol) => void;
}

export function SearchBarWithSymbols({ value, onChange, onSymbolSelect }: SearchBarWithSymbolsProps) {
  const [showDropdown, setShowDropdown] = useState(false);
  const [debouncedQuery, setDebouncedQuery] = useState(value);

  useEffect(() => {
    const timeoutId = setTimeout(() => {
      setDebouncedQuery(value);
      setShowDropdown(value.trim().length > 0);
    }, 200);

    return () => clearTimeout(timeoutId);
  }, [value]);

  const handleSelect = (symbol: CodeSymbol) => {
    // Find the node for this symbol and navigate to it
    const nodes = useGraphStore.getState().nodes;
    const node = nodes.find(n => n.path === symbol.filePath);
    if (node && onSymbolSelect) {
      onSymbolSelect(symbol);
    }
    setShowDropdown(false);
    onChange(''); // Clear search after selection
  };

  return (
    <div className="search-bar-with-symbols" style={{ position: 'relative' }}>
      <div className="relative">
        <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-[#64748b]" />
        <input
          type="text"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder="Search files or symbols..."
          onFocus={() => setShowDropdown(value.trim().length > 0)}
          style={{
            width: '100%',
            padding: '0.5rem 0.75rem 0.5rem 2.25rem',
            fontSize: '0.875rem',
            borderRadius: '0.5rem',
            backgroundColor: 'rgb(30, 41, 59)',
            border: '1px solid rgb(51, 65, 85)',
            color: 'rgb(226, 232, 240)',
          }}
        />
      </div>

      {showDropdown && (
        <SymbolSearchDropdown
          query={debouncedQuery}
          onClose={() => setShowDropdown(false)}
          onSelect={handleSelect}
        />
      )}
    </div>
  );
}
