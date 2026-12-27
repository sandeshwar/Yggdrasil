import { rotate, type Camera, type Point } from './layout';

export type Orientation = Pick<Camera, 'yaw' | 'pitch'>;
const side = 0.8;

// The projected silhouette has at most three pairs of parallel sides.
// Intersect a unit ray with those strips to stop arrows at the outline.
export function cubeBoundary({ yaw, pitch }: Orientation) {
  const axes = [
    { x: 1, y: 0, z: 0 },
    { x: 0, y: 1, z: 0 },
    { x: 0, y: 0, z: 1 },
  ].map((p) => rotate(p, yaw, pitch));
  const cross = (a: Point, x: number, y: number) => a.x * y - a.y * x;
  const strips = axes.map((axis) => ({
    axis,
    limit: side * axes.reduce((sum, p) => sum + Math.abs(cross(axis, p.x, p.y)), 0),
  }));
  return (x: number, y: number) => {
    let radius = 2;
    for (const { axis, limit } of strips) {
      const projection = Math.abs(cross(axis, x, y));
      if (projection > 1e-8) radius = Math.min(radius, limit / projection);
    }
    return radius;
  };
}

// All blocks share the camera's orientation. Compute the three visible faces once
// per orbit step. The enclosing projected node supplies perspective and scale.
export function cubeFaces({ yaw, pitch }: Orientation) {
  const corners = Array.from({ length: 8 }, (_, i) =>
    rotate({ x: i & 1 ? 1 : -1, y: i & 2 ? 1 : -1, z: i & 4 ? 1 : -1 }, yaw, pitch),
  );
  return [
    [0, 2, 6, 4],
    [1, 3, 7, 5],
    [0, 1, 5, 4],
    [2, 3, 7, 6],
    [0, 1, 3, 2],
    [4, 5, 7, 6],
  ].flatMap((face, i) => {
    if (face.reduce((z, k) => z + corners[k].z, 0) < 1e-6) return [];
    const points = face
      .map((k) => {
        const { x, y } = corners[k];
        return (x * side).toFixed(4) + ',' + (y * side).toFixed(4);
      })
      .join(' ');
    return [{ points, axis: Math.floor(i / 2) }];
  });
}
