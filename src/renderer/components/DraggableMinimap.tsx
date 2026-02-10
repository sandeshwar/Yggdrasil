import { useState, useEffect, useCallback, useRef } from 'react';
import { MiniMap, type Node } from 'reactflow';

interface DraggableMinimapProps {
  nodeColor?: (node: Node) => string;
  className?: string;
  maskColor?: string;
}

export function DraggableMinimap({
  nodeColor,
  className = '',
  maskColor = 'rgba(15, 23, 42, 0.6)'
}: DraggableMinimapProps) {
  const [position, setPosition] = useState({ x: 0, y: 0 });
  const [isDragging, setIsDragging] = useState(false);
  const dragStartRef = useRef({ x: 0, y: 0 });
  const positionStartRef = useRef({ x: 0, y: 0 });

  const handleDragStart = useCallback((e: React.MouseEvent) => {
    if (!(e.target as HTMLElement).dataset.dragHandle) return;
    setIsDragging(true);
    dragStartRef.current = { x: e.clientX, y: e.clientY };
    positionStartRef.current = { x: position.x, y: position.y };
    e.preventDefault();
    e.stopPropagation();
  }, [position]);

  useEffect(() => {
    if (!isDragging) return;

    const handleMouseMove = (e: MouseEvent) => {
      const deltaX = e.clientX - dragStartRef.current.x;
      const deltaY = e.clientY - dragStartRef.current.y;
      setPosition({
        x: positionStartRef.current.x + deltaX,
        y: positionStartRef.current.y + deltaY,
      });
    };

    const handleMouseUp = () => setIsDragging(false);

    window.addEventListener('mousemove', handleMouseMove);
    window.addEventListener('mouseup', handleMouseUp);
    return () => {
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('mouseup', handleMouseUp);
    };
  }, [isDragging]);

  return (
    <div style={{ position: 'relative' }}>
      {/* Pure ReactFlow MiniMap - absolutely zero interference */}
      <MiniMap
        nodeColor={nodeColor}
        className={className}
        maskColor={maskColor}
        style={{
          transform: `translate(${position.x}px, ${position.y}px)`
        }}
      />
      {/* Small drag handle positioned above the minimap */}
      <div
        data-drag-handle="true"
        onMouseDown={handleDragStart}
        style={{
          position: 'absolute',
          top: '-12px',
          left: '50%',
          transform: 'translateX(-50%)',
          width: '40px',
          height: '12px',
          backgroundColor: isDragging ? '#3b82f6' : '#1e293b',
          border: '1px solid #475569',
          borderRadius: '6px 6px 0 0',
          cursor: 'grab',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          zIndex: 10,
        }}
        title="Drag to move minimap"
      >
        <div style={{ width: '20px', height: '2px', backgroundColor: isDragging ? '#fff' : '#64748b', borderRadius: '1px' }} />
      </div>
    </div>
  );
}

DraggableMinimap.displayName = 'DraggableMinimap';
