// Where a ray meets the ground and the objects of a document. Picking uses the document, not the
// simulation: each object has a volume of its own. No DOM or GPU access.

import { type MapDeck, type MapDocument, type MapObject, type MapTerrain, type ObjectId, type Vec3 } from './map_document';

export interface Ray {
  origin: Vec3;
  dir: Vec3;
}

/** The ground at `(x, z)`, between the four points around it; the nearest edge outside the map. */
export function heightAt(terrain: Readonly<MapTerrain>, x: number, z: number): number {
  const { width, depth, cellSize, originX, originZ, heights } = terrain;
  const gx = Math.min(width - 1, Math.max(0, (x - originX) / cellSize));
  const gz = Math.min(depth - 1, Math.max(0, (z - originZ) / cellSize));
  const ix = Math.min(width - 2, Math.floor(gx));
  const iz = Math.min(depth - 2, Math.floor(gz));
  const [fx, fz] = [gx - ix, gz - iz];
  const at = iz * width + ix;
  const near = heights[at]! + (heights[at + 1]! - heights[at]!) * fx;
  const far = heights[at + width]! + (heights[at + width + 1]! - heights[at + width]!) * fx;
  return near + (far - near) * fz;
}

/** The first point of a ray on the ground `height` gives, or `null` within `reach` metres. */
export function marchGround(height: (x: number, z: number) => number, { origin, dir }: Ray, reach = 2000): [number, number, number] | null {
  const over = (t: number): number => origin[1] + dir[1] * t - height(origin[0] + dir[0] * t, origin[2] + dir[2] * t);
  if (over(0) < 0) return null;
  let from = 0;
  for (let to = 1; from < reach; from = to, to += 1) {
    if (over(to) > 0) continue;
    for (let i = 0; i < 16; i++) {
      const mid = (from + to) / 2;
      if (over(mid) > 0) from = mid;
      else to = mid;
    }
    const [x, z] = [origin[0] + dir[0] * to, origin[2] + dir[2] * to];
    return [x, height(x, z), z];
  }
  return null;
}

/**
 * Where along a ray it enters the space between three pairs of planes: `at` is what the ray measures
 * between each pair at its start, `by` how that grows per metre. `Infinity` for a miss.
 */
function enter(at: Vec3, by: Vec3, low: Vec3, high: Vec3): number {
  let near = 0;
  let far = Infinity;
  for (let i = 0; i < 3; i++) {
    if (Math.abs(by[i]!) < 1e-9) {
      if (at[i]! < low[i]! || at[i]! > high[i]!) return Infinity;
      continue;
    }
    const a = (low[i]! - at[i]!) / by[i]!;
    const b = (high[i]! - at[i]!) / by[i]!;
    near = Math.max(near, Math.min(a, b));
    far = Math.min(far, Math.max(a, b));
  }
  return near <= far ? near : Infinity;
}

/** A box standing on `(x, y, z)`, turned by `yaw`: `size` is width, height, length. */
function hitBox({ origin, dir }: Ray, x: number, y: number, z: number, [w, h, l]: Vec3, yaw: number): number {
  const [sin, cos] = [Math.sin(yaw), Math.cos(yaw)];
  const [ox, oz] = [origin[0] - x, origin[2] - z];
  return enter(
    [ox * cos - oz * sin, origin[1] - y, ox * sin + oz * cos],
    [dir[0] * cos - dir[2] * sin, dir[1], dir[0] * sin + dir[2] * cos],
    [-w / 2, 0, -l / 2],
    [w / 2, h, l / 2],
  );
}

function hitSphere({ origin, dir }: Ray, x: number, y: number, z: number, radius: number): number {
  const [ox, oy, oz] = [origin[0] - x, origin[1] - y, origin[2] - z];
  const b = ox * dir[0] + oy * dir[1] + oz * dir[2];
  const root = b * b - (ox * ox + oy * oy + oz * oz - radius * radius);
  if (root < 0) return Infinity;
  const t = -b - Math.sqrt(root);
  if (t >= 0) return t;
  return -b + Math.sqrt(root) >= 0 ? 0 : Infinity;
}

/** A bridge's slab hangs under its roadway; a tunnel's room stands on its floor. */
function hitDeck({ origin, dir }: Ray, d: MapDeck): number {
  const length = Math.hypot(d.to[0] - d.from[0], d.to[2] - d.from[2]);
  if (!(length > 0)) return Infinity;
  const [ax, az] = [(d.to[0] - d.from[0]) / length, (d.to[2] - d.from[2]) / length];
  const grade = (d.to[1] - d.from[1]) / length;
  const [ox, oy, oz] = [origin[0] - d.from[0], origin[1] - d.from[1], origin[2] - d.from[2]];
  const along = ox * ax + oz * az;
  const alongBy = dir[0] * ax + dir[2] * az;
  const bridge = d.kind === 'bridge';
  return enter(
    [along, oz * ax - ox * az, oy - along * grade],
    [alongBy, dir[2] * ax - dir[0] * az, dir[1] - alongBy * grade],
    [0, -d.width / 2, bridge ? -d.thickness : 0],
    [length, d.width / 2, bridge ? 0 : d.headroom],
  );
}

/** Looks up the sizes an object's volume needs. Made once per document, as there are thousands of objects. */
export function volumes(doc: MapDocument) {
  const named = (section: 'archetypes' | 'structures') => new Map(doc.data[section].map((e) => [e.name, e]));
  const archetypes = named('archetypes');
  const structures = named('structures');
  const ships = new Set(doc.data.archetypes.filter((a) => a.locomotion === 'ship').map((a) => a.name));
  const number = (v: unknown, fallback: number): number => (typeof v === 'number' && v > 0 ? v : fallback);
  return {
    unitSize(archetype: string): Vec3 {
      const size = archetypes.get(archetype)?.size;
      return Array.isArray(size) && size.length === 3 ? [number(size[0], 1), number(size[1], 1), number(size[2], 1)] : [2, 2, 2];
    },
    floats: (archetype: string): boolean => doc.water !== null && ships.has(archetype),
    structureRadius: (structure: string): number => number(structures.get(structure)?.radius, 3),
  };
}

/** The radius of a prop's picking sphere, by its scale. */
export const propRadius = (scale: number): number => Math.max(0.5, scale);

/** How far along `ray` the volume of `o` begins, or `Infinity`. */
export function hitObject(doc: MapDocument, sizes: ReturnType<typeof volumes>, o: Readonly<MapObject>, ray: Ray): number {
  if ('from' in o) return hitDeck(ray, o);
  const y = heightAt(doc.terrain, o.x, o.z);
  switch (o.kind) {
    case 'unit': {
      // A ship floats, so its box does too
      return hitBox(ray, o.x, sizes.floats(o.archetype) ? Math.max(y, doc.water!) : y, o.z, sizes.unitSize(o.archetype), o.yaw);
    }
    case 'structure':
      return hitSphere(ray, o.x, y, o.z, sizes.structureRadius(o.structure));
    case 'obstacle':
      return hitBox(ray, o.x, y, o.z, o.size, 0);
    case 'prop':
      return hitSphere(ray, o.x, y + o.lift + propRadius(o.scale), o.z, propRadius(o.scale));
    // A circle on the ground has no volume: `pickObject` finds it by the ground under the pointer
    case 'capture_point':
    case 'resource_node':
      return Infinity;
  }
}

/** The smallest circle of a capture point or resource node around `at`, so that a node inside a point can be had. */
function zoneAt(doc: MapDocument, [x, , z]: Vec3): ObjectId | null {
  let radius = Infinity;
  let id: ObjectId | null = null;
  for (const o of doc.objects) {
    if ((o.kind === 'capture_point' || o.kind === 'resource_node') && o.radius < radius && Math.hypot(o.x - x, o.z - z) <= o.radius) {
      radius = o.radius;
      id = o.id;
    }
  }
  return id;
}

/** The nearest object under a ray; failing that, the circle that holds `ground`, the ground under the pointer. */
export function pickObject(doc: MapDocument, ray: Ray, ground: Vec3 | null = null): ObjectId | null {
  const sizes = volumes(doc);
  let best = Infinity;
  let id: ObjectId | null = null;
  for (const o of doc.objects) {
    const t = hitObject(doc, sizes, o, ray);
    if (t < best) {
      best = t;
      id = o.id;
    }
  }
  return id ?? (ground && zoneAt(doc, ground));
}

/** The middle of an object, on the ground for those that stand on it. */
export function centreOf(doc: MapDocument, o: Readonly<MapObject>): [number, number, number] {
  if ('from' in o) return [(o.from[0] + o.to[0]) / 2, (o.from[1] + o.to[1]) / 2, (o.from[2] + o.to[2]) / 2];
  return [o.x, heightAt(doc.terrain, o.x, o.z) + (o.kind === 'prop' ? o.lift : 0), o.z];
}
