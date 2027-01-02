// @ts-ignore -- bun:test is provided by the Bun test runner at runtime
import { describe, expect, test } from 'bun:test';
import { buildBoulderMesh } from './meshes';
import { orderForVertexReuse } from './vertex_order';

/** A grid of `side` x `side` quads, its triangles in a scattered order. */
function scatteredGrid(side: number): { indices: Uint32Array; vertexCount: number } {
  const triangles: number[][] = [];
  for (let y = 0; y < side; y++) {
    for (let x = 0; x < side; x++) {
      const a = y * (side + 1) + x;
      const b = a + side + 1;
      triangles.push([a, a + 1, b], [a + 1, b + 1, b]);
    }
  }
  const count = triangles.length;
  const scattered = Array.from({ length: count }, (_, i) => triangles[(i * 7919) % count]!);
  return { indices: new Uint32Array(scattered.flat()), vertexCount: (side + 1) ** 2 };
}

/** Each triangle from its lowest vertex on, which keeps its winding, in a fixed order. */
function triangles(indices: Uint32Array): string[] {
  return Array.from({ length: indices.length / 3 }, (_, i) => {
    const t = Array.from(indices.subarray(i * 3, i * 3 + 3));
    const first = t.indexOf(Math.min(...t));
    return [t[first], t[(first + 1) % 3], t[(first + 2) % 3]].join();
  }).sort();
}

/** Vertices run per triangle on a GPU that remembers the last `cacheSize`. */
function runsPerTriangle(indices: Uint32Array, cacheSize: number): number {
  const cache: number[] = [];
  let runs = 0;
  for (const v of indices) {
    if (cache.includes(v)) continue;
    runs++;
    cache.push(v);
    if (cache.length > cacheSize) cache.shift();
  }
  return runs / (indices.length / 3);
}

describe('vertex reuse order', () => {
  test('keeps every triangle and its winding, and runs each vertex about once', () => {
    const { indices, vertexCount } = scatteredGrid(40);
    const before = indices.slice();
    const ordered = orderForVertexReuse(indices, vertexCount);
    expect(indices).toEqual(before);
    expect(triangles(ordered)).toEqual(triangles(indices));
    expect(runsPerTriangle(indices, 16)).toBeGreaterThan(2);
    for (const cacheSize of [16, 32]) expect(runsPerTriangle(ordered, cacheSize)).toBeLessThan(0.85);
  });

  test('triangles stay within the range of their material', () => {
    const { indices, vertexCount } = scatteredGrid(12);
    const split = 300;
    const ranges = [{ firstIndex: 0, indexCount: split }, { firstIndex: split, indexCount: indices.length - split }];
    const ordered = orderForVertexReuse(indices, vertexCount, ranges);
    for (const { firstIndex, indexCount } of ranges) {
      const end = firstIndex + indexCount;
      expect(triangles(ordered.subarray(firstIndex, end))).toEqual(triangles(indices.subarray(firstIndex, end)));
    }
  });

  test('takes empty meshes, empty ranges, separate pieces and repeated triangles', () => {
    expect(orderForVertexReuse(new Uint32Array(0), 0)).toEqual(new Uint32Array(0));
    const pieces = new Uint32Array([0, 1, 2, 3, 4, 5, 0, 1, 2, 6, 6, 7]);
    expect(triangles(orderForVertexReuse(pieces, 9))).toEqual(triangles(pieces));
    expect(orderForVertexReuse(pieces, 9, [{ firstIndex: 3, indexCount: 0 }])).toEqual(pieces);
    const boulder = buildBoulderMesh();
    expect(triangles(orderForVertexReuse(boulder.indices, boulder.vertices.length / 9))).toEqual(triangles(boulder.indices));
  });
});
