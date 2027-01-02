// Procedural 3D meshes for bridges, tunnel portals, and a neutral patrol-boat hull.
// Uses the same vertex layout ([px, py, pz, nx, ny, nz, u, v, partId]), CCW outward winding,
// metric scale (+Y up, +Z forward), and partId convention as `meshes.ts` and `parts.ts`.

import { UNIT_VERTEX_FLOATS, type UnitMeshGeometry } from './meshes';
import type { MapPiers } from './layers';
import { PART_BARREL, PART_TURRET } from './parts';

export interface BridgeGeometryOptions {
  length: number;
  width: number;
  thickness: number;
  startHeight: number;
  endHeight: number;
  clearance: number;
  /** Where the simulation has them, so that what is drawn is what is solid. */
  piers: MapPiers;
}

export interface TunnelPortalGeometryOptions {
  /** How far the walls reach below y = 0. */
  footing?: number;
  /** Length of the solid casing behind the barrel, and how much higher than the barrel it is. */
  cover?: number;
  coverRise?: number;
  width: number;
  height: number;
  depth: number;
}

export interface ShipGeometryOptions {
  length: number;
  beam: number;
  draught: number;
}

type Vec3 = readonly [number, number, number];

interface BoxOmit {
  top?: boolean;
  bottom?: boolean;
  front?: boolean;
  back?: boolean;
  left?: boolean;
  right?: boolean;
}

/** Metres between the joints across a roadway, how wide they are, and metres between railing posts. */
const SLAB_LENGTH = 6;
const JOINT_WIDTH = 0.22;
const POST_SPACING = 3;
/** The most posts of a railing; a longer bridge has them further apart. */
const MAX_POSTS = 24;

const PART_MAIN = 0.0;
const PART_DARK = 1.0;
/** Drawn like `PART_MAIN` and `PART_DARK` until the game gives decks materials, see `splitDeckSurfaces`. */
const PART_ROAD = 0.1;
const PART_PIER = 0.9;

/** What the faces of a bridge or portal are made of. `plain` ones, such as railings and girders, have no pictures. */
export type DeckSurface = 'road' | 'concrete' | 'plain';

const SURFACES: readonly DeckSurface[] = ['road', 'concrete', 'plain'];

const surfaceOf = (part: number): DeckSurface => {
  const near = Math.fround(part);
  if (near === Math.fround(PART_ROAD)) return 'road';
  return near === PART_MAIN || near === Math.fround(PART_PIER) ? 'concrete' : 'plain';
};

/**
 * A copy of a deck's mesh with its triangles in one run per surface, and its uv, which is in metres, divided by
 * the surface's `tileSize`.
 */
export function splitDeckSurfaces(
  { vertices, indices }: UnitMeshGeometry,
  tileSize: Readonly<Record<DeckSurface, number>>,
): { geometry: UnitMeshGeometry; ranges: { surface: DeckSurface; firstIndex: number; indexCount: number }[] } {
  const scaled = vertices.slice();
  const surfaces: DeckSurface[] = [];
  for (let o = 0; o < scaled.length; o += UNIT_VERTEX_FLOATS) {
    const surface = surfaceOf(scaled[o + 8]!);
    surfaces.push(surface);
    scaled[o + 6]! /= tileSize[surface];
    scaled[o + 7]! /= tileSize[surface];
  }
  const sorted: number[] = [];
  const ranges = SURFACES.map((surface) => {
    const firstIndex = sorted.length;
    // A face's corners are all its own, so one of them speaks for the triangle
    for (let i = 0; i < indices.length; i += 3) {
      if (surfaces[indices[i]!] === surface) sorted.push(indices[i]!, indices[i + 1]!, indices[i + 2]!);
    }
    return { surface, firstIndex, indexCount: sorted.length - firstIndex };
  }).filter((r) => r.indexCount > 0);
  return { geometry: { vertices: scaled, indices: new Uint32Array(sorted) }, ranges };
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

/** Flat-shaded convex polygon wound CCW seen from outside. Emits split normals per face. */
function pushFace(
  vertices: number[],
  indices: number[],
  corners: readonly Vec3[],
  partId: number,
  normal?: Vec3,
): void {
  const a = corners[0]!;
  const b = corners[1]!;
  const c = corners[2]!;
  const ux = b[0] - a[0];
  const uy = b[1] - a[1];
  const uz = b[2] - a[2];
  const vx = c[0] - a[0];
  const vy = c[1] - a[1];
  const vz = c[2] - a[2];
  const nx = uy * vz - uz * vy;
  const ny = uz * vx - ux * vz;
  const nz = ux * vy - uy * vx;
  const len = Math.hypot(nx, ny, nz);
  if (len < 1e-8) return;
  const n: Vec3 = normal ?? [nx / len, ny / len, nz / len];
  const base = vertices.length / UNIT_VERTEX_FLOATS;
  const isFlat = Math.abs(n[1]) > 0.7;
  for (const [x, y, z] of corners) {
    const u = isFlat || Math.abs(n[2]) > Math.abs(n[0]) ? x : z;
    const v = isFlat ? z : y;
    vertices.push(x, y, z, n[0], n[1], n[2], u, v, partId);
  }
  for (let i = 2; i < corners.length; i++) {
    indices.push(base, base + i - 1, base + i);
  }
}

/** Axis-aligned box with optional omitted mating faces to prevent coplanar z-fighting. */
function pushBox(
  vertices: number[],
  indices: number[],
  x0: number,
  y0: number,
  z0: number,
  x1: number,
  y1: number,
  z1: number,
  partId: number,
  omit: BoxOmit = {},
): void {
  if (x1 - x0 <= 1e-6 || y1 - y0 <= 1e-6 || z1 - z0 <= 1e-6) return;
  if (!omit.front) pushFace(vertices, indices, [[x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]], partId);
  if (!omit.back) pushFace(vertices, indices, [[x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0]], partId);
  if (!omit.right) pushFace(vertices, indices, [[x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1]], partId);
  if (!omit.left) pushFace(vertices, indices, [[x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0]], partId);
  if (!omit.top) pushFace(vertices, indices, [[x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0]], partId);
  if (!omit.bottom) pushFace(vertices, indices, [[x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1]], partId);
}

/** Tapered 4-sided frustum/prism along Y with optional omitted top/bottom caps. */
function pushFrustumY(
  vertices: number[],
  indices: number[],
  cx: number,
  cz: number,
  y0: number,
  y1: number,
  hx0: number,
  hz0: number,
  hx1: number,
  hz1: number,
  partId: number,
  omit: Pick<BoxOmit, 'top' | 'bottom'> = {},
): void {
  const b0: Vec3 = [cx - hx0, y0, cz + hz0];
  const b1: Vec3 = [cx + hx0, y0, cz + hz0];
  const b2: Vec3 = [cx + hx0, y0, cz - hz0];
  const b3: Vec3 = [cx - hx0, y0, cz - hz0];
  const t0: Vec3 = [cx - hx1, y1, cz + hz1];
  const t1: Vec3 = [cx + hx1, y1, cz + hz1];
  const t2: Vec3 = [cx + hx1, y1, cz - hz1];
  const t3: Vec3 = [cx - hx1, y1, cz - hz1];
  pushFace(vertices, indices, [b0, b1, t1, t0], partId);
  pushFace(vertices, indices, [b1, b2, t2, t1], partId);
  pushFace(vertices, indices, [b2, b3, t3, t2], partId);
  pushFace(vertices, indices, [b3, b0, t0, t3], partId);
  if (!omit.top) pushFace(vertices, indices, [t0, t1, t2, t3], partId);
  if (!omit.bottom) pushFace(vertices, indices, [b3, b2, b1, b0], partId);
}

/**
 * Generates a military engineering bridge running along +Z, centred on X = 0, Z = 0,
 * sloping evenly from `startHeight` (at z = -length/2) to `endHeight` (at z = +length/2)
 * along the top of the roadway. Includes joints across the roadway, raised chamfered kerbs with a
 * railing on them, longitudinal steel girders underneath, and concrete pier bents where `piers` has them, reaching `clearance` metres down.
 */
export function createBridgeGeometry(opts: BridgeGeometryOptions): UnitMeshGeometry {
  const { length, width, thickness, startHeight, endHeight, clearance, piers } = opts;
  const v: number[] = [];
  const idx: number[] = [];

  const halfL = length * 0.5;
  const halfW = width * 0.5;
  const roadY = (z: number): number => startHeight + ((z + halfL) / length) * (endHeight - startHeight);
  const soffitY = (z: number): number => roadY(z) - thickness;

  // Profiled deck cross-section (roadway + raised chamfered kerbs + chamfered soffit)
  const kerbW = clamp(width * 0.075, 0.35, 0.75);
  const kerbH = clamp(width * 0.055, 0.4, 0.75);
  const kerbBevel = kerbW * 0.35;
  const sideChamfer = Math.min(thickness * 0.35, kerbW * 0.6);
  const innerX = halfW - kerbW;

  // 10-point CCW cross-section in XY (relative to roadY(z))
  const profile: Array<[number, number]> = [
    [-innerX, 0],
    [innerX, 0],
    [innerX + kerbBevel, kerbH],
    [halfW, kerbH],
    [halfW, -thickness + sideChamfer],
    [halfW - sideChamfer, -thickness],
    [-halfW + sideChamfer, -thickness],
    [-halfW, -thickness + sideChamfer],
    [-halfW, kerbH],
    [-innerX - kerbBevel, kerbH],
  ];
  // Edge i connects profile[i] -> profile[(i+1)%n]; soffit is edge 5 (right-bottom -> left-bottom)
  const edgeParts = [
    PART_MAIN, // roadway top
    PART_MAIN, // right kerb inner slope
    PART_MAIN, // right kerb top
    PART_MAIN, // right outer cheek
    PART_PIER, // right lower chamfer
    PART_PIER, // soffit underside
    PART_PIER, // left lower chamfer
    PART_MAIN, // left outer cheek
    PART_MAIN, // left kerb top
    PART_MAIN, // left kerb inner slope
  ];

  const z0 = -halfL;
  const z1 = halfL;
  const y0 = roadY(z0);
  const y1 = roadY(z1);

  // The roadway itself, edge 0, in slabs with a dark joint between them
  const slabs = Math.max(1, Math.round(length / SLAB_LENGTH));
  for (let s = 0; s < slabs; s++) {
    const from = z0 + (s * length) / slabs + (s > 0 ? JOINT_WIDTH * 0.5 : 0);
    const to = z0 + ((s + 1) * length) / slabs - (s + 1 < slabs ? JOINT_WIDTH * 0.5 : 0);
    const strip = (a: number, b: number, part: number): void =>
      pushFace(v, idx, [[-innerX, roadY(a), a], [-innerX, roadY(b), b], [innerX, roadY(b), b], [innerX, roadY(a), a]], part);
    strip(from, to, PART_ROAD);
    if (s + 1 < slabs) strip(to, to + JOINT_WIDTH, PART_DARK);
  }

  for (let i = 1; i < profile.length; i++) {
    const [ax, ay] = profile[i]!;
    const [bx, by] = profile[(i + 1) % profile.length]!;
    // Outward normal: traverse z0->z1 along edge (a->b) gives CCW when viewed from outside
    pushFace(
      v,
      idx,
      [
        [ax, y0 + ay, z0],
        [ax, y1 + ay, z1],
        [bx, y1 + by, z1],
        [bx, y0 + by, z0],
      ],
      edgeParts[i]!,
    );
  }

  // Watertight end caps decomposed into 3 non-overlapping convex polygons (left kerb, right kerb, main slab)
  const pushDeckEndCap = (z: number, ry: number, facingPosZ: boolean): void => {
    const rKerb: Vec3[] = [
      [innerX, ry, z],
      [halfW, ry, z],
      [halfW, ry + kerbH, z],
      [innerX + kerbBevel, ry + kerbH, z],
    ];
    const lKerb: Vec3[] = [
      [-halfW, ry, z],
      [-innerX, ry, z],
      [-innerX - kerbBevel, ry + kerbH, z],
      [-halfW, ry + kerbH, z],
    ];
    const slab: Vec3[] = [
      [-halfW, ry - thickness + sideChamfer, z],
      [-halfW + sideChamfer, ry - thickness, z],
      [halfW - sideChamfer, ry - thickness, z],
      [halfW, ry - thickness + sideChamfer, z],
      [halfW, ry, z],
      [-halfW, ry, z],
    ];
    for (const poly of [rKerb, lKerb, slab]) {
      pushFace(v, idx, facingPosZ ? poly : [...poly].reverse(), PART_MAIN);
    }
  };
  pushDeckEndCap(z1, y1, true);
  pushDeckEndCap(z0, y0, false);

  // Railings on the kerbs: posts and two bars, which follow the slope. A post's ends are never seen.
  const beam = (x: number, half: number, a: number, b: number, low: number, high: number, bar: boolean): void => {
    const at = (side: number, lift: number, z: number): Vec3 => [x + side * half, roadY(z) + lift, z];
    pushFace(v, idx, [at(1, low, b), at(1, low, a), at(1, high, a), at(1, high, b)], PART_DARK);
    pushFace(v, idx, [at(-1, low, a), at(-1, low, b), at(-1, high, b), at(-1, high, a)], PART_DARK);
    pushFace(v, idx, [at(-1, low, b), at(1, low, b), at(1, high, b), at(-1, high, b)], PART_DARK);
    pushFace(v, idx, [at(1, low, a), at(-1, low, a), at(-1, high, a), at(1, high, a)], PART_DARK);
    if (bar) {
      pushFace(v, idx, [at(-1, high, a), at(-1, high, b), at(1, high, b), at(1, high, a)], PART_DARK);
      pushFace(v, idx, [at(-1, low, a), at(1, low, a), at(1, low, b), at(-1, low, b)], PART_DARK);
    }
  };
  const railX = halfW - (kerbW - kerbBevel) * 0.5;
  const gaps = clamp(Math.round(length / POST_SPACING), 1, MAX_POSTS);
  for (const x of [-railX, railX]) {
    beam(x, 0.05, z0 + 0.02, z1 - 0.02, kerbH + 0.62, kerbH + 0.74, true);
    beam(x, 0.03, z0 + 0.02, z1 - 0.02, kerbH + 0.3, kerbH + 0.36, true);
    for (let p = 0; p <= gaps; p++) {
      const z = z0 + 0.15 + (p * (length - 0.3)) / gaps;
      beam(x, 0.07, z - 0.07, z + 0.07, kerbH - 0.02, kerbH + 0.68, false);
    }
  }

  // Longitudinal steel girders beneath the soffit (top face omitted to avoid coplanar overlap with soffit)
  const girderCount = width <= 7 ? 2 : width <= 14 ? 3 : 4;
  const girderH = clamp(thickness * 0.65, 0.3, Math.min(1.0, clearance * 0.32));
  const girderW = clamp(width * 0.045, 0.25, 0.55);
  const soffitHalf = halfW - sideChamfer - girderW * 0.75;
  const gz0 = z0 + 0.06;
  const gz1 = z1 - 0.06;

  for (let g = 0; g < girderCount; g++) {
    const frac = (g / (girderCount - 1)) * 2 - 1;
    const gx = frac * Math.max(soffitHalf, 0);
    const gx0 = gx - girderW * 0.5;
    const gx1 = gx + girderW * 0.5;
    const top0 = soffitY(gz0);
    const top1 = soffitY(gz1);
    const bot0 = top0 - girderH;
    const bot1 = top1 - girderH;

    // Right, left, bottom, front, back (top omitted)
    pushFace(v, idx, [[gx1, bot1, gz1], [gx1, bot0, gz0], [gx1, top0, gz0], [gx1, top1, gz1]], PART_DARK);
    pushFace(v, idx, [[gx0, bot0, gz0], [gx0, bot1, gz1], [gx0, top1, gz1], [gx0, top0, gz0]], PART_DARK);
    pushFace(v, idx, [[gx0, bot0, gz0], [gx1, bot0, gz0], [gx1, bot1, gz1], [gx0, bot1, gz1]], PART_DARK);
    pushFace(v, idx, [[gx0, bot1, gz1], [gx1, bot1, gz1], [gx1, top1, gz1], [gx0, top1, gz1]], PART_DARK);
    pushFace(v, idx, [[gx1, bot0, gz0], [gx0, bot0, gz0], [gx0, top0, gz0], [gx1, top0, gz0]], PART_DARK);
  }

  // Pier bents
  const numSpans = piers.rows - 1;
  const pierD = piers.depth / 0.78;
  const capH = clamp(girderH * 0.85, 0.35, Math.min(0.85, clearance * 0.25));
  const capHalfW = Math.max(halfW - sideChamfer * 0.5, width * 0.35);
  const colCount = piers.columns;
  const colW = piers.width;
  const colD = piers.depth;
  const footPad = clamp(colW * 0.18, 0.12, 0.28);

  for (let p = 0; p <= numSpans; p++) {
    const pz = -halfL + piers.first + p * piers.spacing;
    const pz0 = pz - pierD * 0.5;
    const pz1 = pz + pierD * 0.5;
    // Anchor pier cap below the lower soffit edge across pierD so it never pierces a sloped deck
    const minSoffitAtPier = Math.min(soffitY(pz0), soffitY(pz1));
    const endRefZ = p === 0 ? z0 : p === numSpans ? z1 : pz;
    const pierBottomY = Math.min(soffitY(pz), soffitY(endRefZ)) - clearance;
    const capTopY = minSoffitAtPier - girderH * 0.35;
    const capBotY = Math.max(pierBottomY + 0.25, capTopY - capH);

    // Transverse pier cap beam (embeds cleanly into lower girders, zero coplanar faces)
    pushBox(v, idx, -capHalfW, capBotY, pz0, capHalfW, capTopY, pz1, PART_PIER);

    // Pier columns and flared footing plinths reaching down to `soffitY(pz) - clearance`
    const colAvailH = capBotY - pierBottomY;
    const footH = colAvailH > 0.6 ? clamp(colAvailH * 0.14, 0.25, 0.65) : 0;
    const colStartY = pierBottomY + footH;

    for (let c = 0; c < colCount; c++) {
      const frac = colCount === 1 ? 0 : (c / (colCount - 1)) * 2 - 1;
      const cx = frac * piers.reach;
      if (footH > 0) {
        pushBox(
          v,
          idx,
          cx - colW * 0.5 - footPad,
          pierBottomY,
          pz - colD * 0.5 - footPad,
          cx + colW * 0.5 + footPad,
          colStartY,
          pz + colD * 0.5 + footPad,
          PART_PIER,
        );
      }
      if (capBotY - colStartY > 1e-4) {
        // Omit top and bottom faces where the column meets the pier cap and footing
        pushBox(
          v,
          idx,
          cx - colW * 0.5,
          colStartY,
          pz - colD * 0.5,
          cx + colW * 0.5,
          capBotY,
          pz + colD * 0.5,
          PART_PIER,
          { top: true, bottom: footH > 0 },
        );
      }
    }
  }

  return { vertices: new Float32Array(v), indices: new Uint32Array(idx) };
}

/**
 * A flat three-cornered slab that closes the gap between two bridges meeting at an angle. `corners` are
 * `[x, z]`; the top lies just under y = 0, so that it does not flicker where a third bridge overlaps it.
 */
export function createDeckJointGeometry(corners: readonly (readonly [number, number])[], thickness: number): UnitMeshGeometry {
  const v: number[] = [];
  const idx: number[] = [];
  const [a, b, c] = corners as [readonly [number, number], readonly [number, number], readonly [number, number]];
  const clockwise = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]) > 0;
  const around = clockwise ? [a, c, b] : [a, b, c];
  const at = (y: number): Vec3[] => around.map(([x, z]) => [x, y, z] as const);
  const top = at(-0.01);
  const bottom = at(-thickness);
  pushFace(v, idx, top, PART_ROAD);
  pushFace(v, idx, [...bottom].reverse(), PART_PIER);
  for (let i = 0; i < 3; i++) {
    const j = (i + 1) % 3;
    pushFace(v, idx, [bottom[i]!, bottom[j]!, top[j]!, top[i]!], PART_MAIN);
  }
  return { vertices: new Float32Array(v), indices: new Uint32Array(idx) };
}

/**
 * Generates a reinforced-concrete tunnel portal with front face at z = 0 (+Z outward),
 * splayed wing walls flaring forward, a heavy lintel with cornice cap, and a closed dark
 * interior barrel `depth` metres deep along -Z. The clear opening is exactly `width` by
 * `height` (x in [-width/2, width/2], y in [0, height]) with nothing jutting into it. Behind the barrel a
 * solid casing goes on for `cover` metres, `coverRise` higher, and the walls reach `footing` below y = 0.
 */
export function createTunnelPortalGeometry(opts: TunnelPortalGeometryOptions): UnitMeshGeometry {
  const { width, height, depth, footing = 0, cover = 0, coverRise = 0 } = opts;
  const v: number[] = [];
  const idx: number[] = [];

  const halfW = width * 0.5;
  const pillarW = clamp(width * 0.18, 0.7, 2.2);
  const lintelH = clamp(height * 0.28, 0.9, 2.8);
  const headDepth = Math.min(depth * 0.45, clamp(Math.min(width, height) * 0.18, 0.6, 1.8));
  const wallT = Math.min(pillarW * 0.65, 0.85);
  const corniceH = clamp(lintelH * 0.22, 0.22, 0.55);
  const corniceOver = clamp(pillarW * 0.18, 0.12, 0.35);

  const outerX = halfW + pillarW;
  const outerY = height + lintelH;
  const barrelX = halfW + wallT;
  const barrelY = height + wallT;
  const zFront = 0;
  const zHeadBack = -headDepth;
  const zInnerBack = -depth;
  const zOuterBack = -depth - wallT;

  // 1. Front portal headwall face (z = 0, normal +Z): 3 non-overlapping quads around the opening
  pushFace(v, idx, [[-outerX, 0, zFront], [-halfW, 0, zFront], [-halfW, height, zFront], [-outerX, height, zFront]], PART_MAIN);
  pushFace(v, idx, [[halfW, 0, zFront], [outerX, 0, zFront], [outerX, height, zFront], [halfW, height, zFront]], PART_MAIN);
  pushFace(v, idx, [[-outerX, height, zFront], [outerX, height, zFront], [outerX, outerY, zFront], [-outerX, outerY, zFront]], PART_MAIN);

  // Headwall outer sides and pillar undersides (top face omitted because the cornice sits flush on it)
  pushFace(v, idx, [[outerX, 0, zFront], [outerX, 0, zHeadBack], [outerX, outerY, zHeadBack], [outerX, outerY, zFront]], PART_MAIN);
  pushFace(v, idx, [[-outerX, 0, zHeadBack], [-outerX, 0, zFront], [-outerX, outerY, zFront], [-outerX, outerY, zHeadBack]], PART_MAIN);
  pushFace(v, idx, [[-outerX, 0, zHeadBack], [-halfW, 0, zHeadBack], [-halfW, 0, zFront], [-outerX, 0, zFront]], PART_MAIN);
  pushFace(v, idx, [[halfW, 0, zHeadBack], [outerX, 0, zHeadBack], [outerX, 0, zFront], [halfW, 0, zFront]], PART_MAIN);

  // Back of headwall stepping down to the outer tunnel barrel (z = zHeadBack, normal -Z)
  pushFace(v, idx, [[-barrelX, 0, zHeadBack], [-outerX, 0, zHeadBack], [-outerX, barrelY, zHeadBack], [-barrelX, barrelY, zHeadBack]], PART_MAIN);
  pushFace(v, idx, [[outerX, 0, zHeadBack], [barrelX, 0, zHeadBack], [barrelX, barrelY, zHeadBack], [outerX, barrelY, zHeadBack]], PART_MAIN);
  pushFace(v, idx, [[outerX, barrelY, zHeadBack], [-outerX, barrelY, zHeadBack], [-outerX, outerY, zHeadBack], [outerX, outerY, zHeadBack]], PART_MAIN);

  // Overhanging concrete cornice cap along the top of the lintel
  pushBox(
    v,
    idx,
    -outerX - corniceOver,
    outerY,
    zHeadBack - corniceOver * 0.5,
    outerX + corniceOver,
    outerY + corniceH,
    zFront + corniceOver,
    PART_MAIN,
  );

  // 2. Splayed wing walls flaring outward in +Z (strictly outside |x| >= halfW, back face omitted)
  const wingLen = clamp(height * 0.72, 1.4, 5.5);
  const wingSplay = wingLen * 0.6;
  const wingThick = clamp(pillarW * 0.72, 0.45, Math.max(0.45, pillarW - 0.08));
  const wingTop0 = outerY * 0.92;
  const wingTop1 = Math.max(height * 0.26, 0.65);

  for (const side of [-1, 1] as const) {
    const xOuter0 = side * outerX;
    const xInner0 = side * Math.max(halfW + 0.08, outerX - wingThick);
    const xInner1 = side * (Math.abs(xInner0) + wingSplay);
    const xOuter1 = side * (Math.abs(xOuter0) + wingSplay);

    const bIn0: Vec3 = [xInner0, 0, zFront];
    const bOut0: Vec3 = [xOuter0, 0, zFront];
    const bIn1: Vec3 = [xInner1, 0, wingLen];
    const bOut1: Vec3 = [xOuter1, 0, wingLen];
    const tIn0: Vec3 = [xInner0, wingTop0, zFront];
    const tOut0: Vec3 = [xOuter0, wingTop0, zFront];
    const tIn1: Vec3 = [xInner1, wingTop1, wingLen];
    const tOut1: Vec3 = [xOuter1, wingTop1, wingLen];

    if (side === 1) {
      // Right wing wall: inner faces toward -X/+Z, outer faces toward +X/-Z
      pushFace(v, idx, [bIn0, bIn1, tIn1, tIn0], PART_MAIN);
      pushFace(v, idx, [bOut1, bOut0, tOut0, tOut1], PART_MAIN);
      pushFace(v, idx, [bIn1, bOut1, tOut1, tIn1], PART_MAIN); // nose face
      pushFace(v, idx, [tIn0, tIn1, tOut1, tOut0], PART_MAIN); // sloped top
      pushFace(v, idx, [bOut0, bOut1, bIn1, bIn0], PART_MAIN); // bottom
    } else {
      // Left wing wall: mirrored winding so every normal points outward
      pushFace(v, idx, [bIn1, bIn0, tIn0, tIn1], PART_MAIN);
      pushFace(v, idx, [bOut0, bOut1, tOut1, tOut0], PART_MAIN);
      pushFace(v, idx, [bOut1, bIn1, tIn1, tOut1], PART_MAIN); // nose face
      pushFace(v, idx, [tOut0, tOut1, tIn1, tIn0], PART_MAIN); // sloped top
      pushFace(v, idx, [bIn0, bIn1, bOut1, bOut0], PART_MAIN); // bottom
    }
  }

  // 3. Dark inner tunnel lining (`depth` metres deep, inward-facing normals, opaque back wall)
  pushFace(v, idx, [[-halfW, 0, zFront], [-halfW, 0, zInnerBack], [-halfW, height, zInnerBack], [-halfW, height, zFront]], PART_DARK);
  pushFace(v, idx, [[halfW, 0, zInnerBack], [halfW, 0, zFront], [halfW, height, zFront], [halfW, height, zInnerBack]], PART_DARK);
  pushFace(v, idx, [[-halfW, height, zInnerBack], [halfW, height, zInnerBack], [halfW, height, zFront], [-halfW, height, zFront]], PART_DARK);
  pushFace(v, idx, [[-halfW, 0, zFront], [halfW, 0, zFront], [halfW, 0, zInnerBack], [-halfW, 0, zInnerBack]], PART_DARK);
  pushFace(v, idx, [[-halfW, 0, zInnerBack], [halfW, 0, zInnerBack], [halfW, height, zInnerBack], [-halfW, height, zInnerBack]], PART_DARK);

  // 4. Outer concrete casing around the tunnel barrel so it is solid from above, side, back, and below
  pushFace(v, idx, [[barrelX, 0, zHeadBack], [barrelX, 0, zOuterBack], [barrelX, barrelY, zOuterBack], [barrelX, barrelY, zHeadBack]], PART_MAIN);
  pushFace(v, idx, [[-barrelX, 0, zOuterBack], [-barrelX, 0, zHeadBack], [-barrelX, barrelY, zHeadBack], [-barrelX, barrelY, zOuterBack]], PART_MAIN);
  pushFace(v, idx, [[-barrelX, barrelY, zHeadBack], [barrelX, barrelY, zHeadBack], [barrelX, barrelY, zOuterBack], [-barrelX, barrelY, zOuterBack]], PART_MAIN);
  pushFace(v, idx, [[barrelX, 0, zOuterBack], [-barrelX, 0, zOuterBack], [-barrelX, barrelY, zOuterBack], [barrelX, barrelY, zOuterBack]], PART_MAIN);
  // Bottom underside of outer casing (back-to-back with inner floor at y = 0, opposite normals so solid from below)
  pushFace(v, idx, [[-barrelX, 0, zOuterBack], [barrelX, 0, zOuterBack], [barrelX, 0, zHeadBack], [-barrelX, 0, zHeadBack]], PART_MAIN);
  pushFace(v, idx, [[-halfW, 0, zHeadBack], [halfW, 0, zHeadBack], [halfW, 0, zFront], [-halfW, 0, zFront]], PART_MAIN);

  // 5. The casing over the stretch that the earth does not cover yet
  if (cover > 0) pushBox(v, idx, -barrelX, 0, zOuterBack - cover, barrelX, barrelY + coverRise, zOuterBack, PART_MAIN);

  // The walls go down into the ground; the dark lining keeps its floor
  for (let o = 0; o < v.length; o += UNIT_VERTEX_FLOATS) {
    if (v[o + 1] === 0 && v[o + 8] === PART_MAIN) v[o + 1] = -footing;
  }

  return { vertices: new Float32Array(v), indices: new Uint32Array(idx) };
}

interface HullStation {
  zFrac: number;
  deckHalfFrac: number;
  wlHalfFrac: number;
  keelHalfFrac: number;
  keelDepthFrac: number;
  sheerAddFrac: number;
}

const PATROL_HULL_STATIONS: readonly HullStation[] = [
  { zFrac: -0.50, deckHalfFrac: 0.78, wlHalfFrac: 0.70, keelHalfFrac: 0.28, keelDepthFrac: 0.85, sheerAddFrac: 0.00 },
  { zFrac: -0.26, deckHalfFrac: 0.96, wlHalfFrac: 0.88, keelHalfFrac: 0.34, keelDepthFrac: 1.00, sheerAddFrac: 0.00 },
  { zFrac:  0.00, deckHalfFrac: 1.00, wlHalfFrac: 0.92, keelHalfFrac: 0.34, keelDepthFrac: 1.00, sheerAddFrac: 0.00 },
  { zFrac:  0.24, deckHalfFrac: 0.84, wlHalfFrac: 0.74, keelHalfFrac: 0.22, keelDepthFrac: 0.96, sheerAddFrac: 0.00 },
  { zFrac:  0.38, deckHalfFrac: 0.50, wlHalfFrac: 0.40, keelHalfFrac: 0.10, keelDepthFrac: 0.82, sheerAddFrac: 0.14 },
  { zFrac:  0.46, deckHalfFrac: 0.18, wlHalfFrac: 0.12, keelHalfFrac: 0.03, keelDepthFrac: 0.62, sheerAddFrac: 0.26 },
  { zFrac:  0.50, deckHalfFrac: 0.02, wlHalfFrac: 0.015, keelHalfFrac: 0.01, keelDepthFrac: 0.42, sheerAddFrac: 0.34 },
];

/**
 * Generates a neutral military patrol-boat hull with waterline at y = 0, keel down to
 * y = -draught, bow pointing along +Z, a low faceted deckhouse, and one foredeck turret
 * using `PART_TURRET` (2) and `PART_BARREL` (3).
 */
export function createShipGeometry(opts: ShipGeometryOptions): UnitMeshGeometry {
  const { length, beam, draught } = opts;
  const v: number[] = [];
  const idx: number[] = [];

  const halfB = beam * 0.5;
  const freeboard = Math.max(draught * 0.85, Math.min(beam * 0.34, draught * 1.35));

  interface Section {
    z: number;
    kl: Vec3;
    kr: Vec3;
    wl: Vec3;
    wr: Vec3;
    dl: Vec3;
    dr: Vec3;
  }

  const sections: Section[] = PATROL_HULL_STATIONS.map((s) => {
    const z = s.zFrac * length;
    const ky = -draught * s.keelDepthFrac;
    const dy = freeboard * (1 + s.sheerAddFrac);
    const kx = halfB * s.keelHalfFrac;
    const wx = halfB * s.wlHalfFrac;
    const dx = halfB * s.deckHalfFrac;
    return {
      z,
      kl: [-kx, ky, z],
      kr: [kx, ky, z],
      wl: [-wx, 0, z],
      wr: [wx, 0, z],
      dl: [-dx, dy, z],
      dr: [dx, dy, z],
    };
  });

  // Loft hull bands as flat triangles so non-planar hull twists keep exact per-triangle normals
  const pushTriQuad = (p0: Vec3, p1: Vec3, p2: Vec3, p3: Vec3, partId: number): void => {
    pushFace(v, idx, [p0, p1, p2], partId);
    pushFace(v, idx, [p0, p2, p3], partId);
  };
  for (let i = 0; i < sections.length - 1; i++) {
    const a = sections[i]!;
    const b = sections[i + 1]!;
    // Bottom keel strip (normal -Y)
    pushTriQuad(a.kl, a.kr, b.kr, b.kl, PART_DARK);
    // Starboard (+X) and port (-X) lower bilge (below waterline y = 0)
    pushTriQuad(b.kr, a.kr, a.wr, b.wr, PART_DARK);
    pushTriQuad(a.kl, b.kl, b.wl, a.wl, PART_DARK);
    // Starboard (+X) and port (-X) freeboard (above waterline y = 0)
    pushTriQuad(b.wr, a.wr, a.dr, b.dr, PART_MAIN);
    pushTriQuad(a.wl, b.wl, b.dl, a.dl, PART_MAIN);
    // Main deck top (normal +Y)
    pushTriQuad(a.dl, b.dl, b.dr, a.dr, PART_MAIN);
  }

  // Stern transom (-Z) and narrow bow stem (+Z) caps
  const stern = sections[0]!;
  pushFace(v, idx, [stern.kr, stern.kl, stern.wl, stern.wr], PART_DARK);
  pushFace(v, idx, [stern.wr, stern.wl, stern.dl, stern.dr], PART_MAIN);

  const bow = sections[sections.length - 1]!;
  pushFace(v, idx, [bow.kl, bow.kr, bow.wr, bow.wl], PART_DARK);
  pushFace(v, idx, [bow.wl, bow.wr, bow.dr, bow.dl], PART_MAIN);

  // Low faceted deckhouse sitting on the flat midship/aft deck (y = freeboard, bottom omitted)
  const dhZ0 = -0.24 * length;
  const dhZ1 = 0.06 * length;
  const dhCz = (dhZ0 + dhZ1) * 0.5;
  const dhHz = (dhZ1 - dhZ0) * 0.5;
  const dhHx = halfB * 0.62;
  const dhH = clamp(freeboard * 0.85, beam * 0.14, beam * 0.28);
  const dhTopY = freeboard + dhH;

  pushFrustumY(v, idx, 0, dhCz, freeboard, dhTopY, dhHx, dhHz, dhHx * 0.84, dhHz * 0.88, PART_MAIN, {
    bottom: true,
  });

  // Compact bridge pilothouse on forward part of deckhouse with recessed dark bridge window band
  const brZ0 = -0.09 * length;
  const brZ1 = 0.03 * length;
  const brCz = (brZ0 + brZ1) * 0.5;
  const brHz = (brZ1 - brZ0) * 0.5;
  const brHx = dhHx * 0.68;
  const winH = dhH * 0.42;
  const roofH = dhH * 0.24;
  const brWinTopY = dhTopY + winH;
  const brRoofTopY = brWinTopY + roofH;

  pushFrustumY(v, idx, 0, brCz, dhTopY, brWinTopY, brHx * 0.94, brHz * 0.94, brHx * 0.88, brHz * 0.88, PART_DARK, {
    top: true,
    bottom: true,
  });
  pushFrustumY(v, idx, 0, brCz, brWinTopY, brRoofTopY, brHx * 0.98, brHz * 0.98, brHx * 0.86, brHz * 0.86, PART_MAIN);

  // Low aft funnel / exhaust casing behind the pilothouse
  const fnZ0 = -0.20 * length;
  const fnZ1 = -0.12 * length;
  const fnCz = (fnZ0 + fnZ1) * 0.5;
  const fnHz = (fnZ1 - fnZ0) * 0.5;
  const fnHx = dhHx * 0.36;
  const fnH = dhH * 0.52;
  pushFrustumY(v, idx, 0, fnCz, dhTopY, dhTopY + fnH, fnHx, fnHz, fnHx * 0.78, fnHz * 0.8, PART_DARK, {
    bottom: true,
  });

  // Compact radar mast & crossbar on bridge roof
  const mastW = clamp(beam * 0.055, 0.14, 0.45);
  const mastH = clamp(dhH * 1.15, 0.6, 2.4);
  const mastCz = brCz - brHz * 0.15;
  pushFrustumY(
    v,
    idx,
    0,
    mastCz,
    brRoofTopY,
    brRoofTopY + mastH,
    mastW * 0.7,
    mastW * 0.8,
    mastW * 0.35,
    mastW * 0.4,
    PART_MAIN,
    { bottom: true },
  );
  const barY0 = brRoofTopY + mastH * 0.68;
  const barY1 = barY0 + mastW * 0.45;
  const barHalfX = clamp(beam * 0.18, 0.5, 1.5);
  pushBox(v, idx, -barHalfX, barY0, mastCz - mastW * 0.25, barHalfX, barY1, mastCz + mastW * 0.25, PART_DARK);

  // Foredeck gun mount: static barbette (PART_MAIN), rotating turret (PART_TURRET), gun barrel (PART_BARREL)
  const turCz = 0.17 * length;
  const barbH = clamp(freeboard * 0.18, 0.12, 0.45);
  const barbR = clamp(beam * 0.15, 0.45, 1.4);
  const barbTopY = freeboard + barbH;

  pushFrustumY(v, idx, 0, turCz, freeboard, barbTopY, barbR, barbR, barbR * 0.92, barbR * 0.92, PART_MAIN, {
    bottom: true,
  });

  const turHx = barbR * 0.88;
  const turHz = clamp(length * 0.055, barbR * 0.9, barbR * 1.35);
  const turH = clamp(dhH * 0.68, 0.35, 1.25);
  const turTopY = barbTopY + turH;

  pushFrustumY(v, idx, 0, turCz, barbTopY, turTopY, turHx, turHz, turHx * 0.68, turHz * 0.72, PART_TURRET, {
    bottom: true,
  });

  // Forward gun barrel (PART_BARREL) with slight upward elevation along +Z
  const barLen = clamp(length * 0.13, turHz * 1.4, turHz * 2.8);
  const barR = clamp(turH * 0.14, 0.06, 0.22);
  const barBaseY = barbTopY + turH * 0.54;
  const barBaseZ = turCz + turHz * 0.65;
  const barElev = 0.09; // ~5 degrees upward
  const barTipY = barBaseY + Math.sin(barElev) * barLen;
  const barTipZ = barBaseZ + Math.cos(barElev) * barLen;
  const tipR = barR * 0.78;

  // 4-sided tapered barrel tube (back cap inside turret omitted, muzzle cap included)
  const br0: Vec3 = [-barR, barBaseY - barR, barBaseZ];
  const br1: Vec3 = [barR, barBaseY - barR, barBaseZ];
  const br2: Vec3 = [barR, barBaseY + barR, barBaseZ];
  const br3: Vec3 = [-barR, barBaseY + barR, barBaseZ];
  const bt0: Vec3 = [-tipR, barTipY - tipR, barTipZ];
  const bt1: Vec3 = [tipR, barTipY - tipR, barTipZ];
  const bt2: Vec3 = [tipR, barTipY + tipR, barTipZ];
  const bt3: Vec3 = [-tipR, barTipY + tipR, barTipZ];

  pushFace(v, idx, [br0, br1, bt1, bt0], PART_BARREL); // underside
  pushFace(v, idx, [br1, br2, bt2, bt1], PART_BARREL); // right
  pushFace(v, idx, [br2, br3, bt3, bt2], PART_BARREL); // top
  pushFace(v, idx, [br3, br0, bt0, bt3], PART_BARREL); // left
  pushFace(v, idx, [bt0, bt1, bt2, bt3], PART_BARREL); // muzzle face

  return { vertices: new Float32Array(v), indices: new Uint32Array(idx) };
}
