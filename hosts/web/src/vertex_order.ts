// Orders a mesh's triangles so that the GPU computes each vertex about once. It remembers only the last
// few vertices it ran, so triangles in the scattered order of most exporters run each vertex several times.

/** Vertices a GPU is assumed to remember. Real ones differ, and a small guess works on all of them. */
const CACHE_SIZE = 16;

/** A run of triangles that has to stay together, such as those of one material. */
export interface IndexRange {
  firstIndex: number;
  indexCount: number;
}

/**
 * The same triangles, each still wound the same way, ordered for vertex reuse. Triangles stay within
 * their range; those outside all `ranges` keep their place. Uses Tipsify (Sander, Nehab and Barczak,
 * 2007): it draws all triangles around one vertex, then moves on to a neighbour still remembered.
 */
export function orderForVertexReuse(indices: Uint32Array, vertexCount: number, ranges?: readonly IndexRange[]): Uint32Array<ArrayBuffer> {
  const ordered = new Uint32Array(indices);
  for (const { firstIndex, indexCount } of ranges ?? [{ firstIndex: 0, indexCount: indices.length }]) {
    orderRange(indices.subarray(firstIndex, firstIndex + indexCount), vertexCount, ordered.subarray(firstIndex));
  }
  return ordered;
}

function orderRange(indices: Uint32Array, vertexCount: number, out: Uint32Array): void {
  const triangleCount = Math.floor(indices.length / 3);
  const cornerCount = triangleCount * 3;
  // Triangles around each vertex, one vertex after the other
  const remaining = new Uint32Array(vertexCount);
  for (let i = 0; i < cornerCount; i++) remaining[indices[i]!]!++;
  const firstTriangle = new Uint32Array(vertexCount + 1);
  for (let v = 0; v < vertexCount; v++) firstTriangle[v + 1] = firstTriangle[v]! + remaining[v]!;
  const nextSlot = firstTriangle.slice(0, vertexCount);
  const trianglesAround = new Uint32Array(cornerCount);
  for (let i = 0; i < cornerCount; i++) trianglesAround[nextSlot[indices[i]!]!++] = Math.floor(i / 3);

  const ranAt = new Uint32Array(vertexCount);
  const drawn = new Uint8Array(triangleCount);
  const recent: number[] = [];
  let clock = CACHE_SIZE + 1;
  let written = 0;
  let scan = 0;
  let center = cornerCount > 0 ? indices[0]! : -1;

  while (center >= 0) {
    const ring: number[] = [];
    for (let slot = firstTriangle[center]!; slot < firstTriangle[center + 1]!; slot++) {
      const triangle = trianglesAround[slot]!;
      if (drawn[triangle]) continue;
      drawn[triangle] = 1;
      for (let corner = 0; corner < 3; corner++) {
        const v = indices[triangle * 3 + corner]!;
        out[written++] = v;
        ring.push(v);
        recent.push(v);
        remaining[v]!--;
        if (clock - ranAt[v]! > CACHE_SIZE) ranAt[v] = clock++;
      }
    }

    // Next, the oldest neighbour that is still remembered once its own triangles are drawn
    center = -1;
    let bestAge = -1;
    for (const v of ring) {
      if (remaining[v] === 0) continue;
      const age = clock - ranAt[v]!;
      const priority = age + 2 * remaining[v]! <= CACHE_SIZE ? age : 0;
      if (priority > bestAge) {
        bestAge = priority;
        center = v;
      }
    }
    // At a dead end, go back to the latest vertex with triangles left, else to the first in the mesh
    while (center < 0 && recent.length > 0) {
      const v = recent.pop()!;
      if (remaining[v]! > 0) center = v;
    }
    while (center < 0 && scan < cornerCount) {
      const v = indices[scan++]!;
      if (remaining[v]! > 0) center = v;
    }
  }
}
