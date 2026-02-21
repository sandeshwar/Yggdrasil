import { memo } from 'react';
import { Handle, Position, type NodeProps } from 'reactflow';
import { Palette } from 'lucide-react';
import { cn, getFileName, truncate } from '../../lib/utils';

interface StyleNodeData {
  label: string;
  path: string;
  type: 'STYLE';
  lines?: number;
  imports?: string[];
  importedBy?: string[];
}

type StyleNodeProps = NodeProps<StyleNodeData>;

export const StyleNode = memo(({ data, selected }: StyleNodeProps) => {
  const fileName = getFileName(data.path);
  const displayName = truncate(fileName, 14);
  const color = '#ec4899'; // Pink
  const dimmed = (data as any).dimmed ?? false;

  return (
    <div
      className={cn(
        'style-node',
        'relative transition-all duration-300',
        'cursor-pointer',
        'hover:shadow-lg hover:scale-105',
        selected && 'ring-2 ring-offset-2 ring-offset-[#0B1118] ring-[#ec4899]'
      )}
      style={{
        width: 150,
        height: 45,
        borderRadius: 22,
        borderColor: selected ? color : color,
        borderWidth: 2,
        borderStyle: 'solid',
        backgroundColor: '#1e293b',
        boxShadow: selected ? `0 0 15px ${color}40` : `0 2px 6px #00010`,
        backgroundImage: `linear-gradient(90deg, ${color}20 0%, ${color}05 100%)`,
        opacity: dimmed ? 0.45 : 1,
        transition: 'opacity 0.2s ease, box-shadow 0.3s ease'
      }}
    >
      {/* Input Handle */}
      <Handle
        type="target"
        position={Position.Top}
        className="!bg-[#ec4899] !border !border-[#f472b6] !w-2 !h-2"
        style={{ top: -4 }}
      />

      {/* Content */}
      <div className="flex items-center justify-center h-full px-3 gap-2">
        <Palette size={14} className="text-[#f472b6] flex-shrink-0" strokeWidth={2} />
        <div
          className="text-xs text-[#e2e8f0] truncate"
          title={data.path}
        >
          {displayName}
        </div>
      </div>

      {/* Output Handle */}
      <Handle
        type="source"
        position={Position.Bottom}
        className="!bg-[#ec4899] !border !border-[#f472b6] !w-2 !h-2"
        style={{ bottom: -4 }}
      />
    </div>
  );
});

StyleNode.displayName = 'StyleNode';
