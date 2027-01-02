// @ts-ignore -- bun:test is provided by the Bun test runner at runtime
import { describe, expect, test } from 'bun:test';
import {
  createBridgeGeometry,
  createShipGeometry,
  createTunnelPortalGeometry,
} from './deck_meshes';
import { UNIT_VERTEX_FLOATS, type UnitMeshGeometry } from './meshes';
import { PART_BARREL, PART_TURRET } from './parts';

interface Bounds {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  minZ: number;
  maxZ: number;
}

function triangleCount(mesh: UnitMeshGeometry): number {
  return mesh.indices.length / 3;
}

function meshBounds(mesh: UnitMeshGeometry): Bounds {
  let minX = Infinity, maxX = -Infinity;
  let minY = Infinity, maxY = -Infinity;
  let minZ = Infinity, maxZ = -Infinity;
  for (let o = 0; o < mesh.vertices.length; o += UNIT_VERTEX_FLOATS) {
    const x = mesh.vertices[o]!;
    const y = mesh.vertices[o + 1]!;
    const z = mesh.vertices[o + 2]!;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
  return { minX, maxX, minY, maxY, minZ, maxZ };
}

/** Validates finiteness, index bounds, unit normals, non-degenerate triangles, and winding agreement. */
function assertValidMesh(mesh: UnitMeshGeometry, maxTriangles: number): void {
  expect(mesh.vertices.length).toBeGreaterThan(0);
  expect(mesh.vertices.length % UNIT_VERTEX_FLOATS).toBe(0);
  expect(mesh.indices.length).toBeGreaterThan(0);
  expect(mesh.indices.length % 3).toBe(0);

  const tris = triangleCount(mesh);
  expect(tris).toBeLessThanOrEqual(maxTriangles);

  const vCount = mesh.vertices.length / UNIT_VERTEX_FLOATS;
  for (let i = 0; i < mesh.vertices.length; i++) {
    expect(Number.isFinite(mesh.vertices[i]!)).toBe(true);
  }
  for (let v = 0; v < vCount; v++) {
    const o = v * UNIT_VERTEX_FLOATS;
    const nLen = Math.hypot(mesh.vertices[o + 3]!, mesh.vertices[o + 4]!, mesh.vertices[o + 5]!);
    expect(Math.abs(nLen - 1)).toBeLessThan(1e-4);
  }

  for (let t = 0; t < mesh.indices.length; t += 3) {
    const i0 = mesh.indices[t]!;
    const i1 = mesh.indices[t + 1]!;
    const i2 = mesh.indices[t + 2]!;
    expect(i0).toBeGreaterThanOrEqual(0);
    expect(i0).toBeLessThan(vCount);
    expect(i1).toBeGreaterThanOrEqual(0);
    expect(i1).toBeLessThan(vCount);
    expect(i2).toBeGreaterThanOrEqual(0);
    expect(i2).toBeLessThan(vCount);
    expect(i0).not.toBe(i1);
    expect(i1).not.toBe(i2);
    expect(i2).not.toBe(i0);

    const o0 = i0 * UNIT_VERTEX_FLOATS;
    const o1 = i1 * UNIT_VERTEX_FLOATS;
    const o2 = i2 * UNIT_VERTEX_FLOATS;
    const ux = mesh.vertices[o1]! - mesh.vertices[o0]!;
    const uy = mesh.vertices[o1 + 1]! - mesh.vertices[o0 + 1]!;
    const uz = mesh.vertices[o1 + 2]! - mesh.vertices[o0 + 2]!;
    const vx = mesh.vertices[o2]! - mesh.vertices[o0]!;
    const vy = mesh.vertices[o2 + 1]! - mesh.vertices[o0 + 1]!;
    const vz = mesh.vertices[o2 + 2]! - mesh.vertices[o0 + 2]!;
    const cx = uy * vz - uz * vy;
    const cy = uz * vx - ux * vz;
    const cz = ux * vy - uy * vx;
    const doubleArea = Math.hypot(cx, cy, cz);
    expect(doubleArea).toBeGreaterThan(1e-6);

    const gx = cx / doubleArea;
    const gy = cy / doubleArea;
    const gz = cz / doubleArea;
    for (const o of [o0, o1, o2]) {
      const dot = gx * mesh.vertices[o + 3]! + gy * mesh.vertices[o + 4]! + gz * mesh.vertices[o + 5]!;
      expect(dot).toBeGreaterThan(0.99);
    }
  }
}

/** Checks that no two same-facing triangles lie on the same plane with overlapping 2D projections. */
function assertNoCoplanarOverlaps(mesh: UnitMeshGeometry): void {
  interface TriInfo {
    nx: number; ny: number; nz: number; d: number;
    pts: Array<[number, number, number]>;
  }
  const tris: TriInfo[] = [];
  for (let t = 0; t < mesh.indices.length; t += 3) {
    const pts: Array<[number, number, number]> = [];
    for (let k = 0; k < 3; k++) {
      const o = mesh.indices[t + k]! * UNIT_VERTEX_FLOATS;
      pts.push([mesh.vertices[o]!, mesh.vertices[o + 1]!, mesh.vertices[o + 2]!]);
    }
    const o0 = mesh.indices[t]! * UNIT_VERTEX_FLOATS;
    const nx = mesh.vertices[o0 + 3]!;
    const ny = mesh.vertices[o0 + 4]!;
    const nz = mesh.vertices[o0 + 5]!;
    const d = nx * pts[0]![0] + ny * pts[0]![1] + nz * pts[0]![2];
    tris.push({ nx, ny, nz, d, pts });
  }

  const project2D = (p: [number, number, number], nx: number, ny: number, nz: number): [number, number] => {
    const ax = Math.abs(nx), ay = Math.abs(ny), az = Math.abs(nz);
    if (ax >= ay && ax >= az) return [p[1], p[2]];
    if (ay >= ax && ay >= az) return [p[0], p[2]];
    return [p[0], p[1]];
  };

  const pointInTri = (p: [number, number], a: [number, number], b: [number, number], c: [number, number]): boolean => {
    const s1 = (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);
    const s2 = (c[0] - b[0]) * (p[1] - b[1]) - (c[1] - b[1]) * (p[0] - b[0]);
    const s3 = (a[0] - c[0]) * (p[1] - c[1]) - (a[1] - c[1]) * (p[0] - c[0]);
    const eps = 1e-4;
    return (s1 > eps && s2 > eps && s3 > eps) || (s1 < -eps && s2 < -eps && s3 < -eps);
  };

  const centroid2D = (t: [[number, number], [number, number], [number, number]]): [number, number] => [
    (t[0][0] + t[1][0] + t[2][0]) / 3,
    (t[0][1] + t[1][1] + t[2][1]) / 3,
  ];

  for (let i = 0; i < tris.length; i++) {
    const a = tris[i]!;
    for (let j = i + 1; j < tris.length; j++) {
      const b = tris[j]!;
      if (a.nx * b.nx + a.ny * b.ny + a.nz * b.nz < 0.999) continue;
      if (Math.abs(a.d - b.d) > 1e-4) continue;
      const pa = a.pts.map((p) => project2D(p, a.nx, a.ny, a.nz)) as [[number, number], [number, number], [number, number]];
      const pb = b.pts.map((p) => project2D(p, a.nx, a.ny, a.nz)) as [[number, number], [number, number], [number, number]];
      const overlap =
        pointInTri(centroid2D(pa), pb[0], pb[1], pb[2]) ||
        pointInTri(centroid2D(pb), pa[0], pa[1], pa[2]);
      expect(overlap).toBe(false);
    }
  }
}

describe('createBridgeGeometry', () => {
  test('meets budget and validity at smallest and largest sizes', () => {
    const cases = [
      { length: 8, width: 4, thickness: 0.6, startHeight: 3, endHeight: 3, clearance: 4 },
      { length: 24, width: 8, thickness: 1.0, startHeight: 2, endHeight: 5, clearance: 6 },
      { length: 60, width: 12, thickness: 1.2, startHeight: 4, endHeight: 10, clearance: 8 },
      { length: 200, width: 20, thickness: 1.8, startHeight: 6, endHeight: 14, clearance: 12 },
    ];
    for (const opts of cases) {
      const mesh = createBridgeGeometry(opts);
      assertValidMesh(mesh, 1500);
      assertNoCoplanarOverlaps(mesh);
      const b = meshBounds(mesh);
      expect(b.maxX - b.minX).toBeCloseTo(opts.width, 3);
      expect(b.maxZ - b.minZ).toBeCloseTo(opts.length, 3);
      expect((b.minX + b.maxX) * 0.5).toBeCloseTo(0, 3);
      expect((b.minZ + b.maxZ) * 0.5).toBeCloseTo(0, 3);
      // Piers must reach at least `clearance` metres below the lowest deck underside
      const expectedMinY = Math.min(opts.startHeight, opts.endHeight) - opts.thickness - opts.clearance;
      expect(b.minY).toBeLessThanOrEqual(expectedMinY + 0.05);
    }
  });

  test('roadway slopes evenly from startHeight to endHeight', () => {
    const opts = { length: 40, width: 10, thickness: 1.0, startHeight: 2, endHeight: 10, clearance: 5 };
    const mesh = createBridgeGeometry(opts);
    let foundRoad = false;
    for (let t = 0; t < mesh.indices.length; t += 3) {
      const o0 = mesh.indices[t]! * UNIT_VERTEX_FLOATS;
      const o1 = mesh.indices[t + 1]! * UNIT_VERTEX_FLOATS;
      const o2 = mesh.indices[t + 2]! * UNIT_VERTEX_FLOATS;
      // Roadway top faces are PART_MAIN (0), point upward (ny > 0.9), and span the interior roadway
      if (mesh.vertices[o0 + 8]! !== 0) continue;
      const ny = mesh.vertices[o0 + 4]!;
      if (ny <= 0.9) continue;
      const avgX = (mesh.vertices[o0]! + mesh.vertices[o1]! + mesh.vertices[o2]!) / 3;
      if (Math.abs(avgX) > opts.width * 0.3) continue;
      foundRoad = true;
      for (const o of [o0, o1, o2]) {
        const y = mesh.vertices[o + 1]!;
        const z = mesh.vertices[o + 2]!;
        const expectedY = opts.startHeight + ((z + opts.length * 0.5) / opts.length) * (opts.endHeight - opts.startHeight);
        expect(y).toBeCloseTo(expectedY, 3);
      }
    }
    expect(foundRoad).toBe(true);
  });

  test('has no middle pier on spans shorter than 25 m, and spaces piers 15-25 m on longer spans', () => {
    // Short bridge (< 25 m): no geometry below the girders in the middle third of the span
    const shortOpts = { length: 20, width: 8, thickness: 1.0, startHeight: 5, endHeight: 5, clearance: 8 };
    const shortMesh = createBridgeGeometry(shortOpts);
    const girderCutY = shortOpts.startHeight - shortOpts.thickness - 2.0;
    for (let o = 0; o < shortMesh.vertices.length; o += UNIT_VERTEX_FLOATS) {
      const y = shortMesh.vertices[o + 1]!;
      const z = shortMesh.vertices[o + 2]!;
      if (y < girderCutY) {
        expect(Math.abs(z)).toBeGreaterThan(shortOpts.length * 0.3);
      }
    }

    // Long bridge (100 m): collect unique pier Z centres near the bottom of the piers
    const longOpts = { length: 100, width: 12, thickness: 1.2, startHeight: 8, endHeight: 8, clearance: 10 };
    const longMesh = createBridgeGeometry(longOpts);
    const bottomY = longOpts.startHeight - longOpts.thickness - longOpts.clearance;
    const pierZs: number[] = [];
    for (let o = 0; o < longMesh.vertices.length; o += UNIT_VERTEX_FLOATS) {
      if (longMesh.vertices[o + 1]! <= bottomY + 0.1) {
        const z = longMesh.vertices[o + 2]!;
        if (!pierZs.some((pz) => Math.abs(pz - z) < 2.0)) {
          pierZs.push(z);
        }
      }
    }
    pierZs.sort((a, b) => a - b);
    expect(pierZs.length).toBeGreaterThanOrEqual(5);
    for (let i = 1; i < pierZs.length; i++) {
      const spacing = pierZs[i]! - pierZs[i - 1]!;
      expect(spacing).toBeGreaterThanOrEqual(15);
      expect(spacing).toBeLessThanOrEqual(25);
    }
  });
});

describe('createTunnelPortalGeometry', () => {
  test('meets budget, validity, exact opening clearance, and dark back wall depth', () => {
    const cases = [
      { width: 4, height: 3.5, depth: 4 },
      { width: 8, height: 5, depth: 8 },
      { width: 16, height: 9, depth: 15 },
    ];
    for (const opts of cases) {
      const mesh = createTunnelPortalGeometry(opts);
      assertValidMesh(mesh, 400);
      assertNoCoplanarOverlaps(mesh);

      const halfW = opts.width * 0.5;
      const eps = 1e-3;

      // No triangle may intrude into the open tunnel volume (-halfW, halfW) x (0, height) x (-depth, +inf)
      for (let t = 0; t < mesh.indices.length; t += 3) {
        let minX = Infinity, maxX = -Infinity;
        let minY = Infinity, maxY = -Infinity;
        let minZ = Infinity, maxZ = -Infinity;
        for (let k = 0; k < 3; k++) {
          const o = mesh.indices[t + k]! * UNIT_VERTEX_FLOATS;
          const x = mesh.vertices[o]!;
          const y = mesh.vertices[o + 1]!;
          const z = mesh.vertices[o + 2]!;
          minX = Math.min(minX, x); maxX = Math.max(maxX, x);
          minY = Math.min(minY, y); maxY = Math.max(maxY, y);
          minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z);
        }
        // Check if triangle centroid lies strictly inside the open tunnel corridor
        const o0 = mesh.indices[t]! * UNIT_VERTEX_FLOATS;
        const o1 = mesh.indices[t + 1]! * UNIT_VERTEX_FLOATS;
        const o2 = mesh.indices[t + 2]! * UNIT_VERTEX_FLOATS;
        const cx = (mesh.vertices[o0]! + mesh.vertices[o1]! + mesh.vertices[o2]!) / 3;
        const cy = (mesh.vertices[o0 + 1]! + mesh.vertices[o1 + 1]! + mesh.vertices[o2 + 1]!) / 3;
        const cz = (mesh.vertices[o0 + 2]! + mesh.vertices[o1 + 2]! + mesh.vertices[o2 + 2]!) / 3;
        const insideCorridor =
          Math.abs(cx) < halfW - eps &&
          cy > eps &&
          cy < opts.height - eps &&
          cz > -opts.depth + eps;
        expect(insideCorridor).toBe(false);
        // Also ensure no vertex sits strictly inside the corridor
        for (const o of [o0, o1, o2]) {
          const vx = mesh.vertices[o]!;
          const vy = mesh.vertices[o + 1]!;
          const vz = mesh.vertices[o + 2]!;
          const vInside =
            Math.abs(vx) < halfW - eps &&
            vy > eps &&
            vy < opts.height - eps &&
            vz > -opts.depth + eps;
          expect(vInside).toBe(false);
        }
      }

      // Dark back wall at z = -depth facing +Z must cover the full opening width x height
      let backWallArea = 0;
      for (let t = 0; t < mesh.indices.length; t += 3) {
        const o0 = mesh.indices[t]! * UNIT_VERTEX_FLOATS;
        const o1 = mesh.indices[t + 1]! * UNIT_VERTEX_FLOATS;
        const o2 = mesh.indices[t + 2]! * UNIT_VERTEX_FLOATS;
        if (mesh.vertices[o0 + 8]! !== 1.0) continue;
        if (mesh.vertices[o0 + 5]! < 0.99) continue;
        if (Math.abs(mesh.vertices[o0 + 2]! - -opts.depth) > 1e-3) continue;
        const ux = mesh.vertices[o1]! - mesh.vertices[o0]!;
        const uy = mesh.vertices[o1 + 1]! - mesh.vertices[o0 + 1]!;
        const vx = mesh.vertices[o2]! - mesh.vertices[o0]!;
        const vy = mesh.vertices[o2 + 1]! - mesh.vertices[o0 + 1]!;
        backWallArea += 0.5 * Math.abs(ux * vy - uy * vx);
      }
      expect(backWallArea).toBeCloseTo(opts.width * opts.height, 2);
    }
  });
});

describe('createShipGeometry', () => {
  test('meets budget, dimensions, waterline, bow orientation, and turret/weapon part ids', () => {
    const cases = [
      { length: 14, beam: 4, draught: 1.2 },
      { length: 28, beam: 6.5, draught: 2.0 },
      { length: 55, beam: 10, draught: 3.2 },
    ];
    for (const opts of cases) {
      const mesh = createShipGeometry(opts);
      assertValidMesh(mesh, 900);
      assertNoCoplanarOverlaps(mesh);

      const b = meshBounds(mesh);
      expect(b.maxX - b.minX).toBeCloseTo(opts.beam, 3);
      expect(b.maxZ - b.minZ).toBeCloseTo(opts.length, 3);
      expect(b.minY).toBeCloseTo(-opts.draught, 3);
      expect(b.maxY).toBeGreaterThan(0);

      // Waterline vertices sit cleanly at y = 0, with bow (+Z) narrower than stern (-Z)
      let bowHalfW = 0;
      let sternHalfW = 0;
      let hasTurret = false;
      let hasBarrel = false;
      let hasWaterline = false;

      for (let o = 0; o < mesh.vertices.length; o += UNIT_VERTEX_FLOATS) {
        const x = mesh.vertices[o]!;
        const y = mesh.vertices[o + 1]!;
        const z = mesh.vertices[o + 2]!;
        const partId = mesh.vertices[o + 8]!;
        if (Math.abs(y) < 1e-4) hasWaterline = true;
        if (z > opts.length * 0.49) bowHalfW = Math.max(bowHalfW, Math.abs(x));
        if (z < -opts.length * 0.49) sternHalfW = Math.max(sternHalfW, Math.abs(x));
        if (partId === PART_TURRET) hasTurret = true;
        if (partId === PART_BARREL) hasBarrel = true;
      }

      expect(hasWaterline).toBe(true);
      expect(bowHalfW).toBeLessThan(sternHalfW * 0.25);
      expect(hasTurret).toBe(true);
      expect(hasBarrel).toBe(true);
    }
  });
});
