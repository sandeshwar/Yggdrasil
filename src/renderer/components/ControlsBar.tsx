import { useState } from 'react';
import {
  ListTree,
  Workflow,
  LayoutGrid,
  Plus,
  Minus,
  Maximize,
  Map,
  Camera,
  Settings,
  HelpCircle,
  AlertTriangle,
  Download,
  FileText,
  Globe,
  GitBranch,
  Network
} from 'lucide-react';
import { cn } from '../lib/utils';
import { useGraphStore } from '../store/useGraphStore';
import { BranchSelector } from './BranchSelector';
import type { LayoutAlgorithm, VisualizationType } from '../../shared/types';

// ============= LAYOUT OPTIONS =============
const LAYOUT_OPTIONS: Array<{ value: LayoutAlgorithm; label: string; icon: React.ReactNode }> = [
  { value: 'grid', label: 'Grid', icon: <LayoutGrid size={16} /> },
  { value: 'force-directed', label: 'Force', icon: <Workflow size={16} /> },
  { value: 'hierarchical', label: 'Tree', icon: <ListTree size={16} /> },
  { value: 'circular', label: 'Circular', icon: <Globe size={16} /> }
];

// ============= SELECT COMPONENT =============
interface SelectProps {
  value: string;
  options: Array<{ value: string; label: string; icon?: React.ReactNode }>;
  onChange: (value: string) => void;
  className?: string;
}

function Select({ value, options, onChange, className }: SelectProps) {
  const [isOpen, setIsOpen] = useState(false);
  const selectedOption = options.find((o) => o.value === value);

  return (
    <div className={cn('relative', className)}>
      <button
        onClick={() => setIsOpen(!isOpen)}
        className={cn(
          'flex items-center gap-2 px-3 py-2 rounded-lg',
          'bg-[#1e293b] border border-[#475569]',
          'hover:border-[#64748b] transition-colors',
          'text-sm text-[#e2e8f0]'
        )}
      >
        {selectedOption?.icon}
        <span>{selectedOption?.label ?? 'Select'}</span>
      </button>

      {isOpen && (
        <>
          {/* Backdrop */}
          <div
            className="fixed inset-0 z-10"
            onClick={() => setIsOpen(false)}
          />

          {/* Dropdown */}
          <div className="absolute top-full left-0 mt-1 z-20 min-w-[150px] rounded-lg bg-[#1e293b] border border-[#475569] shadow-xl overflow-hidden">
            {options.map((option) => (
              <button
                key={option.value}
                onClick={() => {
                  onChange(option.value);
                  setIsOpen(false);
                }}
                className={cn(
                  'w-full flex items-center gap-2 px-3 py-2 text-sm text-left',
                  'hover:bg-[#334155] transition-colors',
                  value === option.value
                    ? 'text-[#60a5fa] bg-[#3b82f610]'
                    : 'text-[#94a3b8]'
                )}
              >
                {option.icon}
                <span>{option.label}</span>
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

// ============= ICON BUTTON =============
interface IconButtonProps {
  icon: React.ReactNode;
  label: string;
  onClick: () => void;
  isActive?: boolean;
  disabled?: boolean;
}

function IconButton({ icon, label, onClick, isActive, disabled }: IconButtonProps) {
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      className={cn(
        'p-2 rounded-lg transition-all',
        'bg-[#1e293b] border border-[#475569]',
        'hover:border-[#64748b] hover:bg-[#334155]',
        isActive && 'border-[#3b82f6] bg-[#3b82f620]',
        disabled && 'opacity-50 cursor-not-allowed'
      )}
      title={label}
    >
      {icon}
    </button>
  );
}

// ============= CONTROLS BAR COMPONENT =============
interface ControlsBarProps {
  onZoomIn?: () => void;
  onZoomOut?: () => void;
  onFitView?: () => void;
  onCenterView?: () => void;
  onExportMermaid?: () => void;
  onExportPlantUML?: () => void;
  onExportProject?: () => void;
  onBranchChange?: (branchName: string) => void;
  currentGitBranch?: string | null;
}

export function ControlsBar({
  onZoomIn,
  onZoomOut,
  onFitView,
  onCenterView,
  onExportMermaid,
  onExportPlantUML,
  onExportProject,
  onBranchChange,
  currentGitBranch
}: ControlsBarProps) {
  const {
    layoutAlgorithm,
    setLayoutAlgorithm,
    showMinimap,
    toggleMinimap,
    circularDependencies,
    showCyclesPanel,
    toggleCyclesPanel,
    visualizationType,
    setVisualizationType
  } = useGraphStore();

  const [showExportMenu, setShowExportMenu] = useState(false);
  const hasCycles = circularDependencies.length > 0;


  return (
    <div className="absolute top-4 left-1/2 -translate-x-1/2 z-10">
      <div className="flex items-center gap-2 px-4 py-2 rounded-xl bg-[#0f172a]/95 backdrop-blur-md border border-[#1e293b] shadow-xl">

        {/* Visualization Type Toggle: Graph | Flow */}
        <div className="flex items-center rounded-lg bg-[#0d1520] border border-[#1e293b] overflow-hidden">
          <button
            onClick={() => setVisualizationType('graph')}
            className={cn(
              'flex items-center gap-1.5 px-3 py-1.5 text-sm transition-all',
              visualizationType === 'graph'
                ? 'bg-[#3b82f620] text-[#60a5fa] border-r border-[#1e293b]'
                : 'text-[#64748b] hover:text-[#94a3b8] border-r border-[#1e293b]'
            )}
          >
            <Network size={14} />
            <span>Graph</span>
          </button>
          <button
            onClick={() => setVisualizationType('flow')}
            className={cn(
              'flex items-center gap-1.5 px-3 py-1.5 text-sm transition-all',
              visualizationType === 'flow'
                ? 'bg-[#a855f720] text-[#c084fc]'
                : 'text-[#64748b] hover:text-[#94a3b8]'
            )}
          >
            <GitBranch size={14} />
            <span>Flow</span>
          </button>
        </div>

        {/* Separator */}
        <div className="w-px h-6 bg-[#1e293b]" />

        {/* Git Branch Selector */}
        <BranchSelector
          currentBranch={currentGitBranch}
          onBranchSelect={onBranchChange}
        />

        {/* Separator */}
        <div className="w-px h-6 bg-[#1e293b]" />

        {/* Layout Selector — only visible in Graph mode */}
        {visualizationType === 'graph' && (
          <>
            <Select
              value={layoutAlgorithm}
              options={LAYOUT_OPTIONS}
              onChange={(value) => setLayoutAlgorithm(value as LayoutAlgorithm)}
            />
            {/* Separator */}
            <div className="w-px h-6 bg-[#1e293b]" />
          </>
        )}

        {/* Zoom Controls */}
        <div className="flex items-center gap-1">
          <IconButton
            icon={<Plus size={16} className="text-[#94a3b8]" />}
            label="Zoom In"
            onClick={onZoomIn ?? (() => {})}
          />
          <IconButton
            icon={<Minus size={16} className="text-[#94a3b8]" />}
            label="Zoom Out"
            onClick={onZoomOut ?? (() => {})}
          />
        </div>

        {/* Separator */}
        <div className="w-px h-6 bg-[#1e293b]" />

        {/* View Controls */}
        <div className="flex items-center gap-1">
          <IconButton
            icon={<Maximize size={16} className="text-[#94a3b8]" />}
            label="Fit View"
            onClick={onFitView ?? (() => {})}
          />
          <IconButton
            icon={<Camera size={16} className="text-[#94a3b8]" />}
            label="Center View"
            onClick={onCenterView ?? (() => {})}
          />
          <IconButton
            icon={<Map size={16} className="text-[#94a3b8]" />}
            label="Toggle Minimap"
            onClick={toggleMinimap}
            isActive={showMinimap}
          />
          <IconButton
            icon={
              <AlertTriangle
                size={16}
                className={hasCycles ? 'text-amber-400' : 'text-[#94a3b8]'}
              />
            }
            label="Circular Dependencies"
            onClick={toggleCyclesPanel}
            isActive={showCyclesPanel}
          />
        </div>

        {/* Separator */}
        <div className="w-px h-6 bg-[#1e293b]" />

        {/* Phase 3: Export */}
        <div className="relative">
          <button
            onClick={() => setShowExportMenu(!showExportMenu)}
            className={cn(
              'flex items-center gap-2 px-3 py-2 rounded-lg transition-all',
              'text-sm font-medium bg-[#1e293b] border border-[#475569]',
              'hover:border-[#64748b]',
              showExportMenu && 'border-[#64748b] bg-[#334155]'
            )}
          >
            <Download size={16} />
            <span>Export</span>
          </button>

          {showExportMenu && (
            <>
              <div
                className="fixed inset-0 z-10"
                onClick={() => setShowExportMenu(false)}
              />
              <div className="absolute top-full right-0 mt-1 z-20 min-w-[200px] rounded-lg bg-[#1e293b] border border-[#475569] shadow-xl overflow-hidden">
                <button
                  onClick={() => {
                    onExportMermaid?.();
                    setShowExportMenu(false);
                  }}
                  className="w-full flex items-center gap-2 px-3 py-2 text-sm text-left hover:bg-[#334155] text-[#94a3b8]"
                >
                  <FileText size={14} />
                  <span>Mermaid (.mmd)</span>
                </button>
                <button
                  onClick={() => {
                    onExportPlantUML?.();
                    setShowExportMenu(false);
                  }}
                  className="w-full flex items-center gap-2 px-3 py-2 text-sm text-left hover:bg-[#334155] text-[#94a3b8]"
                >
                  <FileText size={14} />
                  <span>PlantUML (.puml)</span>
                </button>
                <div className="h-px bg-[#334155] my-1" />
                <button
                  onClick={() => {
                    onExportProject?.();
                    setShowExportMenu(false);
                  }}
                  className="w-full flex items-center gap-2 px-3 py-2 text-sm text-left hover:bg-[#334155] text-[#60a5fa]"
                >
                  <Download size={14} />
                  <span>Export Project (.ygg)</span>
                </button>
              </div>
            </>
          )}
        </div>
      </div>

      {/* Keyboard shortcuts hint */}
      <div className="hidden lg:flex absolute -bottom-8 left-1/2 -translate-x-1/2 items-center gap-4 text-xs text-[#64748b]">
        <span>Ctrl+2: 2D</span>
        <span>Scroll: Zoom</span>
        <span>Drag: Pan</span>
      </div>
    </div>
  );
}

ControlsBar.displayName = 'ControlsBar';
