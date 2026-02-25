import { useState, useEffect } from 'react';
import { GitBranch, Loader, RefreshCw, AlertCircle } from 'lucide-react';
import type { GitBranch as GitBranchType } from '../../shared/types';
import { cn } from '../lib/utils';

interface BranchSelectorProps {
  currentBranch?: string | null;
  onBranchSelect?: (branchName: string) => void;
  disabled?: boolean;
  className?: string;
}

export function BranchSelector({
  currentBranch,
  onBranchSelect,
  disabled = false,
  className
}: BranchSelectorProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [branches, setBranches] = useState<GitBranchType[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selectedBranch, setSelectedBranch] = useState<string | null>(null);

  // Load branches when component mounts
  useEffect(() => {
    void loadBranches();
  }, []);

  const loadBranches = async () => {
    setIsLoading(true);
    setError(null);

    try {
      const isRepo = await window.yggdrasil.gitIsRepo();

      if (!isRepo) {
        setError('Not a git repository');
        setBranches([]);
        return;
      }

      const branchList = await window.yggdrasil.gitGetBranches();
      setBranches(branchList);

      // Set selected branch to current
      const current = branchList.find(b => b.isCurrent);
      if (current) {
        setSelectedBranch(current.name);
      }
    } catch (err) {
      console.error('Failed to load branches:', err);
      setError('Failed to load branches');
    } finally {
      setIsLoading(false);
    }
  };

  const handleBranchSelect = (branchName: string) => {
    setSelectedBranch(branchName);
    setIsOpen(false);
    onBranchSelect?.(branchName);
  };

  const displayBranch = selectedBranch || currentBranch;

  return (
    <div className={cn('relative', className)}>
      <button
        onClick={() => !isLoading && !disabled && setIsOpen(!isOpen)}
        disabled={disabled || isLoading}
        className={cn(
          'flex items-center gap-2 px-3 py-2 rounded-lg min-w-[160px]',
          'bg-[#1e293b] border border-[#475569]',
          'hover:border-[#64748b] transition-colors',
          'text-sm text-[#e2e8f0]',
          disabled && 'opacity-50 cursor-not-allowed'
        )}
        title="Current Git Branch"
      >
        <GitBranch size={16} className={cn(
          branches.length > 0 ? 'text-green-400' : 'text-[#64748b]'
        )} />
        <span className="truncate">
          {isLoading ? 'Loading...' : displayBranch || 'No branches'}
        </span>
        {isLoading && (
          <Loader size={14} className="animate-spin ml-auto" />
        )}
      </button>

      {isOpen && !isLoading && (
        <>
          {/* Backdrop */}
          <div
            className="fixed inset-0 z-10"
            onClick={() => setIsOpen(false)}
          />

          {/* Dropdown */}
          <div className="absolute top-full left-0 mt-1 z-20 min-w-[280px] max-h-[400px] overflow-y-auto rounded-lg bg-[#1e293b] border border-[#475569] shadow-xl">
            {/* Header */}
            <div className="flex items-center justify-between px-3 py-2 border-b border-[#334155]">
              <span className="text-xs font-medium text-[#94a3b8] uppercase tracking-wide">
                Branches
              </span>
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  void loadBranches();
                }}
                className="p-1 rounded hover:bg-[#334155] text-[#64748b] hover:text-[#e2e8f0]"
                title="Refresh branches"
              >
                <RefreshCw size={14} />
              </button>
            </div>

            {error ? (
              <div className="flex items-center gap-2 px-3 py-4 text-sm text-[#ef4444]">
                <AlertCircle size={16} />
                <span>{error}</span>
              </div>
            ) : branches.length === 0 ? (
              <div className="px-3 py-4 text-sm text-[#64748b] text-center">
                No branches found
              </div>
            ) : (
              <div className="py-1">
                {/* Local branches */}
                <div className="px-3 py-1 text-xs text-[#64748b] font-medium">
                  Local
                </div>
                {branches.filter(b => !b.isRemote).map((branch) => (
                  <button
                    key={branch.name}
                    onClick={() => handleBranchSelect(branch.name)}
                    className={cn(
                      'w-full flex items-center gap-2 px-3 py-2 text-sm text-left hover:bg-[#334155] transition-colors',
                      branch.name === selectedBranch
                        ? 'text-[#60a5fa] bg-[#3b82f610]'
                        : 'text-[#94a3b8]'
                    )}
                  >
                    {branch.isCurrent && (
                      <span className="text-[10px] px-1.5 py-0.5 rounded bg-[#22c55e] text-white font-medium">
                        current
                      </span>
                    )}
                    <span className="truncate">{branch.name}</span>
                  </button>
                ))}

                {/* Remote branches */}
                {branches.some(b => b.isRemote) && (
                  <>
                    <div className="px-3 py-1 text-xs text-[#64748b] font-medium mt-1">
                      Remote
                    </div>
                    {branches.filter(b => b.isRemote).map((branch) => (
                      <button
                        key={branch.name}
                        onClick={() => handleBranchSelect(branch.name)}
                        className={cn(
                          'w-full flex items-center gap-2 px-3 py-2 text-sm text-left hover:bg-[#334155] transition-colors',
                          branch.name === selectedBranch
                            ? 'text-[#60a5fa] bg-[#3b82f610]'
                            : 'text-[#94a3b8]'
                        )}
                      >
                        <span className="truncate">{branch.name}</span>
                      </button>
                    ))}
                  </>
                )}
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}

BranchSelector.displayName = 'BranchSelector';
