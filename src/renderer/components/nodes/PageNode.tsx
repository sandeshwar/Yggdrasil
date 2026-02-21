import { memo } from 'react';
import { Handle, Position, type NodeProps } from 'reactflow';
import { FileText } from 'lucide-react';
import { cn, getFileName, truncate } from '../../lib/utils';

interface PageNodeData {
  label: string;
  path: string;
  type: 'PAGE';
  lines?: number;
  imports?: string[];
  importedBy?: string[];
}

type PageNodeProps = NodeProps<PageNodeData>;

export const PageNode = memo(({ data, selected }: PageNodeProps) => {
  const fileName = getFileName(data.path);
  const displayName = truncate(fileName, 22);
  const color = '#22c55e'; // Green
  const dimmed = (data as any).dimmed ?? false;

  return (
    <div
      className={cn(
        'page-node',
        'relative transition-all duration-300',
        'border-2 rounded-lg',
        'cursor-pointer',
        'hover:shadow-xl hover:scale-105',
        selected && 'ring-2 ring-offset-2 ring-offset-[#0B1118] ring-[#22c55e]'
      )}
      style={{
        width: 240,
        height: 90,
        borderColor: selected ? color : color,
        backgroundColor: '#1e293b',
        boxShadow: selected ? `0 0 25px ${color}50` : `0 4px 12px #00020`,
        backgroundImage: `linear-gradient(135deg, ${color}10 0%, transparent 50%)`,
        opacity: dimmed ? 0.45 : 1,
        transition: 'opacity 0.2s ease, box-shadow 0.3s ease'
      }}
    >
      {/* Corner accent */}
      <div className="absolute top-0 right-0 w-8 h-8 overflow-hidden">
        <div
          className="absolute transform rotate-45 translate-x-4 -translate-y-4 w-16 h-16"
          style={{ backgroundColor: `${color}30` }}
        />
      </div>

      {/* Input Handle */}
      <Handle
        type="target"
        position={Position.Top}
        className="!bg-[#22c55e] !border-2 !border-[#4ade80] !w-3 !h-3"
        style={{ top: -6 }}
      />

      {/* Content */}
      <div className="flex items-center h-full px-4 gap-3">
        {/* Icon */}
        <div
          className="flex-shrink-0 p-2.5 rounded-lg"
          style={{ backgroundColor: `${color}20` }}
        >
          <FileText size={22} className="text-[#4ade80]" strokeWidth={2} />
        </div>

        {/* Label */}
        <div className="flex-1 min-w-0">
          <div className="text-xs text-[#4ade80] font-medium uppercase tracking-wide mb-1">
            Page / Route
          </div>
          <div
            className="text-base font-semibold text-[#e2e8f0] truncate"
            title={data.path}
          >
            {displayName}
          </div>
        </div>

        {/* Stats */}
        {(data.imports?.length || data.importedBy?.length) && (
          <div className="flex flex-col gap-1 text-xs text-[#64748b]">
            {data.imports && data.imports.length > 0 && (
              <span className="px-1.5 py-0.5 rounded bg-[#22c55e10] text-[#4ade80]">
                ↓{data.imports.length}
              </span>
            )}
            {data.importedBy && data.importedBy.length > 0 && (
              <span className="px-1.5 py-0.5 rounded bg-[#22c55e10] text-[#4ade80]">
                ↑{data.importedBy.length}
              </span>
            )}
          </div>
        )}
      </div>

      {/* Output Handle */}
      <Handle
        type="source"
        position={Position.Bottom}
        className="!bg-[#22c55e] !border-2 !border-[#4ade80] !w-3 !h-3"
        style={{ bottom: -6 }}
      />
    </div>
  );
});

PageNode.displayName = 'PageNode';
