// Breaks a mesh into pieces along slanted cuts, for buildings that collapse.

import { UNIT_VERTEX_FLOATS, type UnitMeshGeometry } from './meshes';
import type { IndexRange } from './vertex_order';

export interface MeshPiece {
  /** Middle and size of its box, in the mesh's own coordinates. */
  centre: [number, number, number];
  size: [number, number, number];
  /** What to draw of it, for each range of the mesh it was broken from that has a share in it. */
  draws: Array<IndexRange & { range: number }>;
}

export interface BrokenMesh {
  geometry: UnitMeshGeometry;
  pieces: MeshPiece[];
}

/** Metres: pieces this short are not cut again. */
const SMALLEST = 1.1;
/** How far cuts may lean. */
const SLANT = 0.45;

interface Chunk {
  /** Three vertices and the range they belong to, for each triangle. */
  triangles: number[];
  min: [number, number, number];
  max: [number, number, number];
  whole: boolean;
}

/**
 * Cuts `geometry` into at most `count` pieces. `scale` is the size it is drawn at, so that cuts go
 * across what is long in the world. Walls have no thickness, so each piece also gets its inner side.
 */
export function breakMesh(
  geometry: UnitMeshGeometry,
  scale: readonly [number, number, number],
  count: number,
  ranges: readonly IndexRange[] = [{ firstIndex: 0, indexCount: geometry.indices.length }],
): BrokenMesh {
  const stride = UNIT_VERTEX_FLOATS;
  const vertices: number[] = Array.from(geometry.vertices);
  let seed = 0x2545f491;
  const random = (): number => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };

  const chunkOf = (triangles: number[]): Chunk => {
    const min: [number, number, number] = [Infinity, Infinity, Infinity];
    const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
    for (let t = 0; t < triangles.length; t += 4) {
      for (let c = 0; c < 3; c++) {
        const v = triangles[t + c]! * stride;
        for (let k = 0; k < 3; k++) {
          const at = vertices[v + k]!;
          if (at < min[k]!) min[k] = at;
          if (at > max[k]!) max[k] = at;
        }
      }
    }
    return { triangles, min, max, whole: false };
  };
  const sides = (c: Chunk): number[] => [0, 1, 2].map((k) => (c.max[k]! - c.min[k]!) * scale[k]!);

  const all: number[] = [];
  ranges.forEach(({ firstIndex, indexCount }, range) => {
    for (let i = firstIndex; i + 2 < firstIndex + indexCount; i += 3) {
      all.push(geometry.indices[i]!, geometry.indices[i + 1]!, geometry.indices[i + 2]!, range);
    }
  });
  if (all.length === 0) return { geometry, pieces: [] };

  const chunks = [chunkOf(all)];
  while (chunks.length < count) {
    // The largest one that can still be cut
    let at = -1;
    let most = 0;
    chunks.forEach((c, k) => {
      const [a, b, d] = sides(c) as [number, number, number];
      const size = (a + 0.3) * (b + 0.3) * (d + 0.3);
      if (!c.whole && Math.max(a, b, d) > SMALLEST && size > most) {
        most = size;
        at = k;
      }
    });
    if (at < 0) break;
    const chunk = chunks[at]!;
    const long = sides(chunk);
    const axis = long.indexOf(Math.max(...long));
    // A plane across its longest side, in metres about the chunk's middle
    const plane = [0, 1, 2].map((k) => (k === axis ? 1 : (random() * 2 - 1) * SLANT) * scale[k]!);
    const through = (random() - 0.5) * 0.3 * long[axis]!;
    plane.push(-through - [0, 1, 2].reduce((sum, k) => sum + plane[k]! * (chunk.min[k]! + chunk.max[k]!) / 2, 0));
    const [near, far] = cut(chunk.triangles, vertices, plane as [number, number, number, number]);
    if (near.length === 0 || far.length === 0) {
      chunk.whole = true;
      continue;
    }
    chunks.splice(at, 1, chunkOf(near), chunkOf(far));
  }

  // The inner side: the same vertices facing the other way
  const outer = vertices.length / stride;
  const both = new Float32Array(vertices.length * 2);
  both.set(vertices);
  both.set(vertices, vertices.length);
  for (let v = vertices.length; v < both.length; v += stride) {
    for (let k = 3; k < 6; k++) both[v + k] = -both[v + k]!;
  }
  const indices: number[] = [];
  const pieces = chunks.map((c): MeshPiece => {
    const draws: MeshPiece['draws'] = [];
    for (let range = 0; range < ranges.length; range++) {
      const firstIndex = indices.length;
      for (let t = 0; t < c.triangles.length; t += 4) {
        if (c.triangles[t + 3] !== range) continue;
        const a = c.triangles[t]!;
        const b = c.triangles[t + 1]!;
        const d = c.triangles[t + 2]!;
        indices.push(a, b, d, a + outer, d + outer, b + outer);
      }
      if (indices.length > firstIndex) draws.push({ range, firstIndex, indexCount: indices.length - firstIndex });
    }
    return {
      centre: [0, 1, 2].map((k) => (c.min[k]! + c.max[k]!) / 2) as [number, number, number],
      size: [0, 1, 2].map((k) => c.max[k]! - c.min[k]!) as [number, number, number],
      draws,
    };
  });
  return { geometry: { vertices: both, indices: new Uint32Array(indices) }, pieces };
}

/** Parts triangles into those on the negative and the positive side of a plane, cutting those it runs through. */
function cut(triangles: readonly number[], vertices: number[], [nx, ny, nz, off]: readonly [number, number, number, number]): [number[], number[]] {
  const near: number[] = [];
  const far: number[] = [];
  const side = (v: number): number => {
    const o = v * UNIT_VERTEX_FLOATS;
    return vertices[o]! * nx + vertices[o + 1]! * ny + vertices[o + 2]! * nz + off;
  };
  const between = (a: number, b: number, t: number): number => {
    const made = vertices.length / UNIT_VERTEX_FLOATS;
    for (let k = 0; k < UNIT_VERTEX_FLOATS; k++) {
      const from = vertices[a * UNIT_VERTEX_FLOATS + k]!;
      // The part a vertex belongs to is a name, not a measure
      vertices.push(k === PART ? from : from + (vertices[b * UNIT_VERTEX_FLOATS + k]! - from) * t);
    }
    return made;
  };
  for (let t = 0; t < triangles.length; t += 4) {
    const range = triangles[t + 3]!;
    let a = triangles[t]!;
    let b = triangles[t + 1]!;
    let c = triangles[t + 2]!;
    let da = side(a);
    let db = side(b);
    let dc = side(c);
    const ahead = (da > 0 ? 1 : 0) + (db > 0 ? 1 : 0) + (dc > 0 ? 1 : 0);
    if (ahead === 0 || ahead === 3) {
      (ahead === 0 ? near : far).push(a, b, c, range);
      continue;
    }
    // Turned until the corner that is alone on its side comes first
    while (da > 0 !== (ahead === 1)) {
      [a, b, c] = [b, c, a];
      [da, db, dc] = [db, dc, da];
    }
    const ab = between(a, b, da / (da - db));
    const ac = between(a, c, da / (da - dc));
    const [alone, pair] = ahead === 1 ? [far, near] : [near, far];
    alone.push(a, ab, ac, range);
    pair.push(ab, b, c, range, ab, c, ac, range);
  }
  return [near, far];
}

/** Where a vertex keeps its part id. */
const PART = 8;
