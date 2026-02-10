import { useEffect, useMemo, useRef, useState } from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { OrbitControls, Text, Html, Line } from '@react-three/drei';
import { Group, Vector3 } from 'three';
import type { GraphNodeType, GraphEdgeType } from '../../shared/types';
import { getNodeTypeColor } from '../lib/nodeTypeDetector';
import * as THREE from 'three';

// ============= 3D NODE COMPONENT =============
interface Node3DProps {
  node: GraphNodeType;
  position: [number, number, number];
  isSelected: boolean;
  isHovered: boolean;
  onClick: (node: GraphNodeType) => void;
  onHover: (node: GraphNodeType | null) => void;
}

function Node3D({ node, position, isSelected, isHovered, onClick, onHover }: Node3DProps) {
  const meshRef = useRef<THREE.Mesh>(null);
  const groupRef = useRef<Group>(null);
  const color = getNodeTypeColor(node.type ?? 'FILE');

  // Hover animation
  useFrame((state) => {
    if (groupRef.current && isHovered) {
      groupRef.current.position.y = Math.sin(state.clock.elapsedTime * 2) * 0.2;
    }
    if (meshRef.current && (isSelected || isHovered)) {
      meshRef.current.scale.setScalar(isSelected ? 1.2 : isHovered ? 1.1 : 1);
    }
  });

  // Determine size based on node type
  const size = node.type === 'PAGE' ? 1.5 : node.type === 'COMPONENT' ? 1.2 : 0.8;

  return (
    <group
      ref={groupRef}
      position={position}
      onClick={(e) => {
        e.stopPropagation();
        onClick(node);
      }}
      onPointerOver={(e) => {
        e.stopPropagation();
        onHover(node);
      }}
      onPointerOut={() => onHover(null)}
    >
      {/* Selection ring */}
      {isSelected && (
        <mesh position={[0, 0, -0.1]}>
          <ringGeometry args={[size * 0.8, size * 0.9, 32]} />
          <meshBasicMaterial color={color} transparent opacity={0.5} />
        </mesh>
      )}

      {/* Main node mesh */}
      <mesh ref={meshRef} castShadow>
        {node.type === 'COMPONENT' || node.type === 'PAGE' ? (
          <boxGeometry args={[size, size, size * 0.3]} />
        ) : node.type === 'HOOK' ? (
          <sphereGeometry args={[size * 0.5, 16, 16]} />
        ) : node.type === 'UTILITY' ? (
          <octahedronGeometry args={[size * 0.5]} />
        ) : (
          <cylinderGeometry args={[size * 0.5, size * 0.5, size * 0.3, 16]} />
        )}
        <meshStandardMaterial
          color={color}
          emissive={color}
          emissiveIntensity={isSelected ? 0.5 : isHovered ? 0.3 : 0.1}
          metalness={0.3}
          roughness={0.4}
        />
      </mesh>

      {/* HTML Label */}
      <Html
        position={[0, size + 0.3, 0]}
        center
        distanceFactor={15}
        style={{
          transition: 'all 0.2s',
          opacity: isSelected || isHovered ? 1 : 0.8,
          pointerEvents: 'none',
          transform: `scale(${isSelected || isHovered ? 1.1 : 1})`
        }}
      >
        <div
          className="px-2 py-1 rounded text-xs font-medium whitespace-nowrap"
          style={{
            backgroundColor: `${color}20`,
            color: '#e2e8f0',
            border: `1px solid ${color}50`,
            backdropFilter: 'blur(4px)'
          }}
        >
          {node.label}
        </div>
      </Html>

      {/* Glow effect */}
      {(isSelected || isHovered) && (
        <pointLight color={color} intensity={2} distance={3} />
      )}
    </group>
  );
}

// ============= 3D EDGE COMPONENT =============
interface Edge3DProps {
  source: [number, number, number];
  target: [number, number, number];
  color: string;
  animated?: boolean;
}

function Edge3D({ source, target, color, animated = false }: Edge3DProps) {
  const points = useMemo(() => [new Vector3(...source), new Vector3(...target)], [source, target]);
  const offsetRef = useRef(0);

  useFrame((state, delta) => {
    if (animated) {
      offsetRef.current = (offsetRef.current + delta * 0.5) % 1;
    }
  });

  return (
    <Line
      points={points}
      color={color}
      lineWidth={1.5}
      opacity={0.4}
      transparent
      dashed={animated ? true : false}
      dashSize={animated ? 0.5 : undefined}
      gapSize={animated ? 0.3 : undefined}
    />
  );
}

// ============= SCENE COMPONENT =============
interface SceneProps {
  nodes: GraphNodeType[];
  edges: GraphEdgeType[];
  layoutPositions: Map<string, [number, number, number]>;
  selectedIds: Set<string>;
  hoveredId: string | null;
  onSelect: (id: string) => void;
  onHover: (id: string | null) => void;
}

function Scene({ nodes, edges, layoutPositions, selectedIds, hoveredId, onSelect, onHover }: SceneProps) {
  const { camera } = useThree();

  // Calculate bounds and center camera on nodes
  useEffect(() => {
    if (layoutPositions.size === 0) return;

    // Calculate bounding box of all node positions
    let minX = Infinity, maxX = -Infinity;
    let minY = Infinity, maxY = -Infinity;
    let minZ = Infinity, maxZ = -Infinity;

    layoutPositions.forEach((pos) => {
      const [x, y, z] = pos;
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minY = Math.min(minY, y);
      maxY = Math.max(maxY, y);
      minZ = Math.min(minZ, z);
      maxZ = Math.max(maxZ, z);
    });

    const centerX = (minX + maxX) / 2;
    const centerY = (minY + maxY) / 2;
    const centerZ = (minZ + maxZ) / 2;

    const width = maxX - minX || 100;
    const height = maxY - minY || 100;
    const depth = maxZ - minZ || 100;
    const maxDimension = Math.max(width, height, depth);

    // Position camera to see all nodes
    const cameraDistance = maxDimension * 1.5 + 50;

    camera.position.set(centerX, centerY + cameraDistance * 0.5, centerZ + cameraDistance);
    camera.lookAt(centerX, centerY, centerZ);
    camera.updateProjectionMatrix();
  }, [camera, layoutPositions]);

  return (
    <>
      {/* Lighting */}
      <ambientLight intensity={0.4} />
      <directionalLight position={[10, 20, 10]} intensity={0.8} castShadow />
      <pointLight position={[-10, 10, -10]} intensity={0.3} color="#3b82f6" />
      <pointLight position={[10, -10, 10]} intensity={0.3} color="#a855f7" />

      {/* Grid helper */}
      <gridHelper
        args={[500, 50, '#1e293b', '#0f172a']}
        position={[0, -10, 0]}
      />

      {/* Nodes */}
      {nodes.map((node) => {
        const position = layoutPositions.get(node.id) ?? [0, 0, 0];
        return (
          <Node3D
            key={node.id}
            node={node}
            position={position}
            isSelected={selectedIds.has(node.id)}
            isHovered={hoveredId === node.id}
            onClick={() => onSelect(node.id)}
            onHover={(n) => onHover(n?.id ?? null)}
          />
        );
      })}

      {/* Edges */}
      {edges.map((edge) => {
        const sourcePos = layoutPositions.get(edge.source);
        const targetPos = layoutPositions.get(edge.target);
        if (!sourcePos || !targetPos) return null;

        const color = '#64748b';
        const isAnimated: boolean = Boolean(hoveredId && (edge.source === hoveredId || edge.target === hoveredId));

        return (
          <Edge3D
            key={edge.id}
            source={sourcePos}
            target={targetPos}
            color={color}
            animated={isAnimated}
          />
        );
      })}
    </>
  );
}

// ============= MAIN CANVAS3D COMPONENT =============
interface Canvas3DProps {
  nodes: GraphNodeType[];
  edges: GraphEdgeType[];
  layoutPositions: Map<string, [number, number, number]>;
  selectedIds: Set<string>;
  hoveredId: string | null;
  onSelect: (id: string) => void;
  onHover: (id: string | null) => void;
}

export function Canvas3D({
  nodes,
  edges,
  layoutPositions,
  selectedIds,
  hoveredId,
  onSelect,
  onHover
}: Canvas3DProps) {
  const containerRef = useRef<HTMLDivElement>(null);

  return (
    <div
      ref={containerRef}
      className="w-full h-full bg-[#0B1118]"
      style={{ background: 'radial-gradient(ellipse at center, #161F2C 0%, #0B1118 100%)' }}
    >
      <Canvas
        shadows
        gl={{ antialias: true, alpha: true }}
        camera={{ position: [0, 100, 200], fov: 50 }}
      >
        <Scene
          nodes={nodes}
          edges={edges}
          layoutPositions={layoutPositions}
          selectedIds={selectedIds}
          hoveredId={hoveredId}
          onSelect={onSelect}
          onHover={onHover}
        />
        <OrbitControls
          makeDefault
          enableDamping
          dampingFactor={0.05}
          minDistance={20}
          maxDistance={500}
          maxPolarAngle={Math.PI / 2.1}
        />
      </Canvas>

      {/* 3D Controls overlay */}
      <div className="absolute bottom-4 left-4 p-3 rounded-lg bg-[#1e293b]/80 backdrop-blur-sm border border-[#475569]">
        <div className="text-xs text-[#94a3b8] space-y-1">
          <div className="font-medium text-[#e2e8f0] mb-2">3D Controls</div>
          <div>🖱️ Drag to rotate</div>
          <div>⚙️ Scroll to zoom</div>
          <div>⇧ + Drag to pan</div>
        </div>
      </div>

      {/* View info */}
      <div className="absolute top-4 right-4 px-3 py-1.5 rounded-full bg-[#a855f720] backdrop-blur-sm border border-[#a855f750]">
        <span className="text-sm font-medium text-[#c084fc]">3D View</span>
      </div>
    </div>
  );
}

Canvas3D.displayName = 'Canvas3D';
