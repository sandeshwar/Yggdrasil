import { useEffect, useRef } from 'react';
import type { GraphNodeType, GraphEdgeType } from '../../shared/types';
import { getNodeTypeColor } from '../lib/nodeTypeDetector';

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
  onSelect
}: Canvas3DProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const rendererRef = useRef<any>(null);

  useEffect(() => {
    if (!containerRef.current || rendererRef.current) return;

    const container = containerRef.current;
    const width = container.clientWidth;
    const height = container.clientHeight;

    // Import THREE and create the 3D scene
    import('three').then((THREE) => {
      // Create scene
      const scene = new THREE.Scene();
      scene.background = new THREE.Color(0x0B1118);

      // Create camera
      const camera = new THREE.PerspectiveCamera(60, width / height, 1, 10000);
      camera.position.set(0, 500, 800);
      camera.lookAt(0, 0, 0);

      // Create renderer
      const renderer = new THREE.WebGLRenderer({
        antialias: true,
        alpha: false
      });
      renderer.setSize(width, height);
      renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
      renderer.setClearColor(0x0B1118, 1);

      container.appendChild(renderer.domElement);
      rendererRef.current = renderer;

      // Create a group for all objects
      const world = new THREE.Group();
      scene.add(world);

      // Create shared geometry for nodes (smaller size)
      const nodeGeometry = new THREE.BoxGeometry(40, 40, 40);
      const nodeMeshes: THREE.Mesh[] = [];

      // Add nodes
      nodes.forEach((node) => {
        const pos = layoutPositions.get(node.id) ?? [0, 0, 0];
        const color = getNodeTypeColor(node.type ?? 'FILE');
        const material = new THREE.MeshBasicMaterial({ color: color as any });
        const mesh = new THREE.Mesh(nodeGeometry, material);
        mesh.position.set(pos[0], pos[1], pos[2]);
        mesh.userData = { nodeId: node.id };
        world.add(mesh);
        nodeMeshes.push(mesh);
      });

      // Add nodes
      nodes.forEach((node) => {
        const pos = layoutPositions.get(node.id) ?? [0, 0, 0];
        const color = getNodeTypeColor(node.type ?? 'FILE');
        const material = new THREE.MeshBasicMaterial({ color: color as any });
        const mesh = new THREE.Mesh(nodeGeometry, material);
        mesh.position.set(pos[0], pos[1], pos[2]);
        mesh.userData = { nodeId: node.id };
        world.add(mesh);
        nodeMeshes.push(mesh);
      });

      // Add edges
      const edgeMaterial = new THREE.LineBasicMaterial({ color: 0x64748b, transparent: true, opacity: 0.6 });
      edges.forEach((edge) => {
        const sourcePos = layoutPositions.get(edge.source);
        const targetPos = layoutPositions.get(edge.target);
        if (!sourcePos || !targetPos) return;

        const points = [
          new THREE.Vector3(sourcePos[0], sourcePos[1], sourcePos[2]),
          new THREE.Vector3(targetPos[0], targetPos[1], targetPos[2])
        ];
        const lineGeom = new THREE.BufferGeometry().setFromPoints(points);
        const line = new THREE.Line(lineGeom, edgeMaterial);
        world.add(line);
      });

      // Camera controls state
      let isDragging = false;
      let previousMousePosition = { x: 0, y: 0 };
      let cameraDistance = 800;
      let cameraRotationX = 0;
      let cameraRotationY = 0;

      // Click handler using raycasting
      const raycaster = new THREE.Raycaster();
      const mouse = new THREE.Vector2();

      renderer.domElement.addEventListener('click', (e) => {
        if (isDragging) return;
        const rect = renderer.domElement.getBoundingClientRect();
        mouse.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
        mouse.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;

        raycaster.setFromCamera(mouse, camera);
        const intersects = raycaster.intersectObjects(nodeMeshes);

        if (intersects.length > 0) {
          const id = intersects[0].object.userData?.nodeId;
          if (id) onSelect(id);
        }
      });

      // Mouse wheel zoom
      renderer.domElement.addEventListener('wheel', (e) => {
        e.preventDefault();
        cameraDistance += e.deltaY * 0.5;
        cameraDistance = Math.max(200, Math.min(2000, cameraDistance));
        updateCameraPosition();
      }, { passive: false });

      // Mouse drag for rotation
      renderer.domElement.addEventListener('mousedown', (e) => {
        isDragging = true;
        previousMousePosition = { x: e.clientX, y: e.clientY };
      });

      window.addEventListener('mousemove', (e) => {
        if (!isDragging) return;
        const deltaX = e.clientX - previousMousePosition.x;
        const deltaY = e.clientY - previousMousePosition.y;

        cameraRotationY += deltaX * 0.005;
        cameraRotationX += deltaY * 0.005;
        cameraRotationX = Math.max(-Math.PI / 2, Math.min(Math.PI / 2, cameraRotationX));

        updateCameraPosition();
        previousMousePosition = { x: e.clientX, y: e.clientY };
      });

      window.addEventListener('mouseup', () => {
        isDragging = false;
      });

      function updateCameraPosition() {
        camera.position.x = Math.sin(cameraRotationY) * Math.cos(cameraRotationX) * cameraDistance;
        camera.position.y = Math.sin(cameraRotationX) * cameraDistance;
        camera.position.z = Math.cos(cameraRotationY) * Math.cos(cameraRotationX) * cameraDistance;
        camera.lookAt(0, 0, 0);
      }

      // Initial camera position
      updateCameraPosition();

      // Animation loop (render only, no auto-rotation)
      const animate = () => {
        requestAnimationFrame(animate);
        renderer.render(scene, camera);
      };
      animate();

      // Cleanup
      return () => {
        rendererRef.current = null;
        scene.traverse((obj: any) => {
          if (obj.geometry) obj.geometry.dispose();
          if (obj.material) obj.material.dispose();
        });
        renderer.dispose();
        if (renderer.domElement.parentNode === container) {
          container.removeChild(renderer.domElement);
        }
      };
    }).catch(console.error);

    return () => {
      if (rendererRef.current?.domElement?.parentNode) {
        rendererRef.current.domElement.parentNode.removeChild(rendererRef.current.domElement);
      }
    };
  }, [nodes.length, edges.length, layoutPositions, onSelect]);

  return (
    <div
      ref={containerRef}
      style={{
        width: '100%',
        height: '100%',
        background: '#0B1118',
        position: 'relative',
        overflow: 'hidden'
      }}
    >
      {/* Controls overlay */}
      <div style={{
        position: 'absolute',
        bottom: '16px',
        left: '16px',
        padding: '12px',
        borderRadius: '8px',
        background: 'rgba(30, 41, 59, 0.9)',
        border: '1px solid rgb(71, 85, 105)',
        color: 'rgb(148, 163, 184)',
        fontSize: '12px',
        pointerEvents: 'none'
      }}>
        <div style={{ fontWeight: 600, marginBottom: '8px', color: 'rgb(226, 232, 240)' }}>
          3D View
        </div>
        <div>🖱️ Drag to rotate</div>
        <div>⚙️ Scroll to zoom</div>
      </div>

      {/* View badge */}
      <div style={{
        position: 'absolute',
        top: '16px',
        right: '16px',
        padding: '8px 16px',
        borderRadius: '9999px',
        background: 'rgba(168, 85, 247, 0.2)',
        border: '1px solid rgba(168, 85, 247, 0.5)',
        color: 'rgb(192, 132, 252)',
        fontSize: '14px',
        fontWeight: 'bold',
        pointerEvents: 'none'
      }}>
        3D
      </div>

      {/* Node/edge count */}
      <div style={{
        position: 'absolute',
        bottom: '16px',
        right: '16px',
        padding: '8px 12px',
        borderRadius: '8px',
        background: 'rgba(30, 41, 59, 0.8)',
        border: '1px solid rgb(71, 85, 105)',
        color: 'rgb(148, 163, 184)',
        fontSize: '12px',
        pointerEvents: 'none'
      }}>
        <span style={{ fontWeight: 600, color: 'rgb(226, 232, 240)' }}>{nodes.length}</span> nodes ·
        <span style={{ fontWeight: 600, color: 'rgb(226, 232, 240)', marginLeft: '4px' }}>{edges.length}</span> edges
      </div>
    </div>
  );
}

Canvas3D.displayName = 'Canvas3D';
