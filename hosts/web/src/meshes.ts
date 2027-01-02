// Generic procedural kitbash mesh generator + 3-tier LOD builder + zero-dependency glTF 2.0 / GLB static mesh loader.
// Vertex layout across all unit meshes: [px, py, pz, nx, ny, nz, u, v, partId] (9 floats = 36 bytes).
// Normalized unit bounds: base at y = 0, top at y = 1, centered in X/Z, local +Z is forward.
//
// Canonical partId convention (consumed by tactical.wgsl unit_vs, shadow_unit_vs, unit_fs):
//   0.0  = Main chassis / armored hull (static relative to hull_yaw)
//   1.0  = Tracks / wheels / heavy foundation (dark undercarriage, static relative to hull_yaw)
//   1.25 = Hull accent / glacis chevron / ground chevron (static relative to hull_yaw, emissive accent)
//   2.0  = Turret / cupola / emitter yoke / trooper helmet (rotates by turret_yaw - hull_yaw)
//   3.0  = Barrel / muzzle / weapon / emitter core (rotates by turret_yaw - hull_yaw + recoils along local -Z by 0.45, or by what
//          the id is above 3.0; see `barrelPartId` in parts.ts)

import { createShipGeometry } from './deck_meshes';

export const UNIT_VERTEX_FLOATS = 9;

export interface UnitMeshGeometry {
  vertices: Float32Array;
  indices: Uint32Array;
}

export interface UnitLodSet {
  lod0: UnitMeshGeometry;
  lod1: UnitMeshGeometry;
  lod2: UnitMeshGeometry;
}

function pushBox(
  vertices: number[],
  indices: number[],
  cx: number,
  cy: number,
  cz: number,
  sx: number,
  sy: number,
  sz: number,
  partId: number,
  tiltX = 0,
): void {
  const hx = sx * 0.5;
  const hy = sy * 0.5;
  const hz = sz * 0.5;
  const cosX = Math.cos(tiltX);
  const sinX = Math.sin(tiltX);

  const rot = (x: number, y: number, z: number): [number, number, number] => {
    if (tiltX === 0) return [x, y, z];
    return [x, y * cosX - z * sinX, y * sinX + z * cosX];
  };

  const uvs: Array<[number, number]> = [[0, 0], [1, 0], [1, 1], [0, 1]];
  const faces: Array<{ n: [number, number, number]; corners: Array<[number, number, number]> }> = [
    { n: [0, 0, 1], corners: [[-hx, -hy, hz], [hx, -hy, hz], [hx, hy, hz], [-hx, hy, hz]] },
    { n: [0, 0, -1], corners: [[hx, -hy, -hz], [-hx, -hy, -hz], [-hx, hy, -hz], [hx, hy, -hz]] },
    { n: [1, 0, 0], corners: [[hx, -hy, hz], [hx, -hy, -hz], [hx, hy, -hz], [hx, hy, hz]] },
    { n: [-1, 0, 0], corners: [[-hx, -hy, -hz], [-hx, -hy, hz], [-hx, hy, hz], [-hx, hy, -hz]] },
    { n: [0, 1, 0], corners: [[-hx, hy, hz], [hx, hy, hz], [hx, hy, -hz], [-hx, hy, -hz]] },
    { n: [0, -1, 0], corners: [[-hx, -hy, -hz], [hx, -hy, -hz], [hx, -hy, hz], [-hx, -hy, hz]] },
  ];

  for (const face of faces) {
    const baseIndex = vertices.length / UNIT_VERTEX_FLOATS;
    const rn = rot(face.n[0], face.n[1], face.n[2]);
    for (let k = 0; k < face.corners.length; k++) {
      const [px, py, pz] = face.corners[k]!;
      const rp = rot(px, py, pz);
      const [u, v] = uvs[k]!;
      vertices.push(cx + rp[0], cy + rp[1], cz + rp[2], rn[0], rn[1], rn[2], u, v, partId);
    }
    indices.push(baseIndex, baseIndex + 1, baseIndex + 2, baseIndex, baseIndex + 2, baseIndex + 3);
  }
}

/** Ultra-light 12-triangle prism impostor (LOD2) for distant units (> 165m). */
export function buildLod2ImpostorMesh(
  sx = 0.88,
  sy = 0.86,
  sz = 0.96,
  partId = 0.0,
): UnitMeshGeometry {
  const v: number[] = [];
  const idx: number[] = [];
  pushBox(v, idx, 0.0, sy * 0.5, 0.0, sx, sy, sz, partId);
  return { vertices: new Float32Array(v), indices: new Uint32Array(idx) };
}

/** MeshKind 0: Armored tracked hull with side sponsons, beveled turret, and heavy direct cannon. */
export function buildTrackedArmorMesh(): UnitMeshGeometry {
  const v: number[] = [];
  const idx: number[] = [];
  // Track sponsons (part 1.0: dark undercarriage)
  pushBox(v, idx, -0.42, 0.16, 0.0, 0.18, 0.32, 1.04, 1.0);
  pushBox(v, idx, 0.42, 0.16, 0.0, 0.18, 0.32, 1.04, 1.0);
  // Sloped main armored chassis (part 0.0)
  pushBox(v, idx, 0.0, 0.32, -0.02, 0.72, 0.38, 0.96, 0.0);
  // Bright glacis chevron on hull front (part 1.25: static hull accent)
  pushBox(v, idx, 0.0, 0.52, 0.42, 0.48, 0.06, 0.14, 1.25);
  // Upper turret + commander cupola (part 2.0: rotates with turret_yaw)
  pushBox(v, idx, 0.0, 0.70, -0.06, 0.56, 0.36, 0.58, 2.0);
  pushBox(v, idx, -0.12, 0.93, -0.12, 0.18, 0.12, 0.18, 2.0);
  // Forward cannon barrel + muzzle brake (part 3.0: rotates with turret_yaw + recoils -Z)
  pushBox(v, idx, 0.0, 0.72, 0.50, 0.11, 0.10, 0.74, 3.0);
  pushBox(v, idx, 0.0, 0.72, 0.88, 0.16, 0.14, 0.12, 3.0);
  return { vertices: new Float32Array(v), indices: new Uint32Array(idx) };
}

function buildTrackedArmorLod1(): UnitMeshGeometry {
  const v: number[] = [];
  const idx: number[] = [];
  pushBox(v, idx, 0.0, 0.28, 0.0, 0.96, 0.48, 1.02, 0.0);
  pushBox(v, idx, 0.0, 0.70, -0.06, 0.56, 0.36, 0.58, 2.0);
  pushBox(v, idx, 0.0, 0.72, 0.54, 0.12, 0.12, 0.82, 3.0);
  return { vertices: new Float32Array(v), indices: new Uint32Array(idx) };
}

/** MeshKind 1: Four-trooper tactical squad formation with helmets, armor vests, and ground chevron. */
export function buildSquadTrooperMesh(): UnitMeshGeometry {
  const v: number[] = [];
  const idx: number[] = [];
  const troopers: Array<[number, number, number]> = [
    [0.0, 0.28, 0.0],
    [-0.42, -0.22, 0.0],
    [0.42, -0.22, 0.0],
    [0.0, -0.45, 1.0],
  ];
  for (const [tx, tz, part] of troopers) {
    // Torso & legs (hull)
    pushBox(v, idx, tx, 0.38, tz, 0.28, 0.64, 0.24, part);
    // Helmet (turret part 2.0)
    pushBox(v, idx, tx, 0.84, tz, 0.22, 0.24, 0.22, 2.0);
    // Forward weapon silhouette (barrel part 3.0)
    pushBox(v, idx, tx + 0.12, 0.52, tz + 0.18, 0.07, 0.07, 0.34, 3.0);
  }
  // Ground directional chevron (static hull accent)
  pushBox(v, idx, 0.0, 0.04, 0.54, 0.58, 0.06, 0.14, 1.25);
  return { vertices: new Float32Array(v), indices: new Uint32Array(idx) };
}

function buildSquadTrooperLod1(): UnitMeshGeometry {
  const v: number[] = [];
  const idx: number[] = [];
  pushBox(v, idx, 0.0, 0.45, 0.24, 0.30, 0.86, 0.26, 0.0);
  pushBox(v, idx, -0.38, 0.45, -0.22, 0.30, 0.86, 0.26, 0.0);
  pushBox(v, idx, 0.38, 0.45, -0.22, 0.30, 0.86, 0.26, 0.0);
  return { vertices: new Float32Array(v), indices: new Uint32Array(idx) };
}

/** MeshKind 2: Indirect artillery carrier with elevated mortar/howitzer barrel. */
export function buildArtilleryCarrierMesh(): UnitMeshGeometry {
  const v: number[] = [];
  const idx: number[] = [];
  // Tracks (part 1.0)
  pushBox(v, idx, -0.40, 0.16, 0.0, 0.16, 0.30, 0.98, 1.0);
  pushBox(v, idx, 0.40, 0.16, 0.0, 0.16, 0.30, 0.98, 1.0);
  // Flat carrier deck + forward cab (part 0.0)
  pushBox(v, idx, 0.0, 0.30, 0.0, 0.72, 0.32, 0.92, 0.0);
  pushBox(v, idx, 0.0, 0.54, 0.24, 0.62, 0.22, 0.34, 0.0);
  // Rear breech cradle (part 2.0: turret)
  pushBox(v, idx, 0.0, 0.58, -0.18, 0.44, 0.28, 0.40, 2.0);
  // Steeply elevated indirect-fire barrel (part 3.0: barrel + recoil)
  pushBox(v, idx, 0.0, 0.86, 0.06, 0.15, 0.15, 0.84, 3.0, -0.78);
  return { vertices: new Float32Array(v), indices: new Uint32Array(idx) };
}

function buildArtilleryCarrierLod1(): UnitMeshGeometry {
  const v: number[] = [];
  const idx: number[] = [];
  pushBox(v, idx, 0.0, 0.28, 0.0, 0.92, 0.44, 0.98, 0.0);
  pushBox(v, idx, 0.0, 0.58, -0.16, 0.46, 0.28, 0.42, 2.0);
  pushBox(v, idx, 0.0, 0.86, 0.06, 0.16, 0.16, 0.84, 3.0, -0.78);
  return { vertices: new Float32Array(v), indices: new Uint32Array(idx) };
}

/** MeshKind 3: Orbital defense / radar emplacement with heavy bastion base and skyward array. */
export function buildEmplacementMesh(): UnitMeshGeometry {
  const v: number[] = [];
  const idx: number[] = [];
  // Heavy cruciform foundation (part 1.0)
  pushBox(v, idx, 0.0, 0.14, 0.0, 1.02, 0.28, 0.64, 1.0);
  pushBox(v, idx, 0.0, 0.14, 0.0, 0.64, 0.28, 1.02, 1.0);
  // Armored turret pedestal (part 0.0)
  pushBox(v, idx, 0.0, 0.42, 0.0, 0.68, 0.34, 0.68, 0.0);
  // Rotating emitter yoke (part 2.0: turret)
  pushBox(v, idx, -0.24, 0.68, 0.0, 0.12, 0.30, 0.28, 2.0);
  pushBox(v, idx, 0.24, 0.68, 0.0, 0.12, 0.30, 0.28, 2.0);
  // Skyward glowing ion dish / twin emitter core (part 3.0: barrel + recoil)
  pushBox(v, idx, 0.0, 0.82, 0.0, 0.42, 0.14, 0.42, 3.0, -0.25);
  pushBox(v, idx, 0.0, 0.96, -0.04, 0.14, 0.26, 0.14, 3.0, -0.25);
  return { vertices: new Float32Array(v), indices: new Uint32Array(idx) };
}

function buildEmplacementLod1(): UnitMeshGeometry {
  const v: number[] = [];
  const idx: number[] = [];
  pushBox(v, idx, 0.0, 0.26, 0.0, 0.92, 0.52, 0.92, 0.0);
  pushBox(v, idx, 0.0, 0.72, 0.0, 0.52, 0.36, 0.46, 2.0);
  pushBox(v, idx, 0.0, 0.92, -0.02, 0.28, 0.22, 0.28, 3.0, -0.25);
  return { vertices: new Float32Array(v), indices: new Uint32Array(idx) };
}

/** MeshKind 4: Fast low-profile recon scout hull with wheel pods and twin autocannon mast. */
export function buildScoutVehicleMesh(): UnitMeshGeometry {
  const v: number[] = [];
  const idx: number[] = [];
  // 4 armored wheel pods (part 1.0)
  for (const sx of [-0.42, 0.42]) {
    for (const sz of [-0.32, 0.32]) {
      pushBox(v, idx, sx, 0.18, sz, 0.16, 0.36, 0.28, 1.0);
    }
  }
  // Low sleek wedge chassis (part 0.0)
  pushBox(v, idx, 0.0, 0.36, 0.0, 0.72, 0.34, 0.96, 0.0);
  // Compact sensor turret (part 2.0)
  pushBox(v, idx, 0.0, 0.66, -0.06, 0.42, 0.28, 0.46, 2.0);
  pushBox(v, idx, 0.0, 0.86, -0.10, 0.30, 0.08, 0.12, 2.0);
  // Twin light autocannons (part 3.0)
  pushBox(v, idx, -0.10, 0.68, 0.36, 0.07, 0.07, 0.56, 3.0);
  pushBox(v, idx, 0.10, 0.68, 0.36, 0.07, 0.07, 0.56, 3.0);
  return { vertices: new Float32Array(v), indices: new Uint32Array(idx) };
}

function buildScoutVehicleLod1(): UnitMeshGeometry {
  const v: number[] = [];
  const idx: number[] = [];
  pushBox(v, idx, 0.0, 0.30, 0.0, 0.88, 0.46, 0.96, 0.0);
  pushBox(v, idx, 0.0, 0.68, -0.06, 0.44, 0.30, 0.46, 2.0);
  pushBox(v, idx, 0.0, 0.68, 0.36, 0.22, 0.08, 0.56, 3.0);
  return { vertices: new Float32Array(v), indices: new Uint32Array(idx) };
}

/** MeshKind 5: Patrol boat afloat at y = 0, with a deckhouse and a gun on its foredeck. */
export function buildShipMesh(): UnitMeshGeometry {
  // Made at a boat's own size, where its proportions are right, and then brought to one unit each way
  const [beam, height, length] = [3.6, 2.8, 11];
  const { vertices, indices } = createShipGeometry({ length, beam, draught: 1.2 });
  const scale = [1 / beam, 1 / height, 1 / length];
  for (let o = 0; o < vertices.length; o += UNIT_VERTEX_FLOATS) {
    const normal = scale.map((s, k) => vertices[o + 3 + k]! / s);
    const long = Math.hypot(...normal);
    for (let k = 0; k < 3; k++) {
      vertices[o + k]! *= scale[k]!;
      vertices[o + 3 + k] = normal[k]! / long;
    }
  }
  return { vertices, indices };
}

/**
 * Generates a 3-tier LOD set for built-in mesh codes (0..5):
 * - LOD0 (< 75m): full procedural kitbash
 * - LOD1 (75..165m): simplified hull + turret + barrel (retains animation parts)
 * - LOD2 (> 165m): ultra-light 12-triangle prism impostor
 */
export function buildUnitLodSet(meshCode: number): UnitLodSet {
  switch (meshCode) {
    case 0:
      return {
        lod0: buildTrackedArmorMesh(),
        lod1: buildTrackedArmorLod1(),
        lod2: buildLod2ImpostorMesh(0.96, 0.82, 1.04, 0.0),
      };
    case 1:
      return {
        lod0: buildSquadTrooperMesh(),
        lod1: buildSquadTrooperLod1(),
        lod2: buildLod2ImpostorMesh(0.84, 0.88, 0.84, 0.0),
      };
    case 2:
      return {
        lod0: buildArtilleryCarrierMesh(),
        lod1: buildArtilleryCarrierLod1(),
        lod2: buildLod2ImpostorMesh(0.92, 0.92, 0.98, 0.0),
      };
    case 3:
      return {
        lod0: buildEmplacementMesh(),
        lod1: buildEmplacementLod1(),
        lod2: buildLod2ImpostorMesh(0.98, 0.96, 0.98, 0.0),
      };
    case 4:
      return {
        lod0: buildScoutVehicleMesh(),
        lod1: buildScoutVehicleLod1(),
        lod2: buildLod2ImpostorMesh(0.86, 0.74, 0.96, 0.0),
      };
    case 5: {
      const ship = buildShipMesh();
      return { lod0: ship, lod1: ship, lod2: buildLod2ImpostorMesh(0.9, 0.7, 0.96, 0.0) };
    }
    default:
      return {
        lod0: buildTrackedArmorMesh(),
        lod1: buildTrackedArmorLod1(),
        lod2: buildLod2ImpostorMesh(0.92, 0.84, 0.98, 0.0),
      };
  }
}

type Vec3 = readonly [number, number, number];

/** Flat-shaded convex polygon, wound counter-clockwise seen from outside. `normal` overrides the face's own. */
function pushFace(vertices: number[], indices: number[], corners: readonly Vec3[], partId: number, normal?: Vec3): void {
  const [a, b, c] = corners as [Vec3, Vec3, Vec3];
  const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
  const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
  const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
  const len = Math.hypot(nx, ny, nz) || 1;
  const n = normal ?? [nx / len, ny / len, nz / len];
  const base = vertices.length / UNIT_VERTEX_FLOATS;
  // Steep faces run their V up the wall; flat ones are mapped from above.
  const isFlat = Math.abs(n[1]) > 0.7;
  for (const [x, y, z] of corners) {
    const u = (isFlat || Math.abs(n[2]) > Math.abs(n[0]) ? x : z) + 0.5;
    vertices.push(x, y, z, n[0], n[1], n[2], u, isFlat ? z + 0.5 : y, partId);
  }
  for (let i = 2; i < corners.length; i++) indices.push(base, base + i - 1, base + i);
}

/** One horizontal cross-section of a lofted hull: a rectangle with its corners cut off by `chamfer`. */
interface LoftRing {
  y: number;
  halfX: number;
  halfZ: number;
  chamfer: number;
  /** Part of the band between this ring and the one before it. */
  partId: number;
}

function loftRingPoints(r: LoftRing, cx: number, cz: number): Vec3[] {
  const { y, halfX: x, halfZ: z, chamfer: c } = r;
  return [
    [cx + x - c, y, cz + z], [cx + x, y, cz + z - c], [cx + x, y, cz - z + c], [cx + x - c, y, cz - z],
    [cx - x + c, y, cz - z], [cx - x, y, cz - z + c], [cx - x, y, cz + z - c], [cx - x + c, y, cz + z],
  ];
}

/** Skins consecutive rings into one shell and closes its top; the underside stays open on the ground. */
function pushLoft(vertices: number[], indices: number[], rings: readonly LoftRing[], capPartId: number, cx = 0, cz = 0): void {
  let prev = loftRingPoints(rings[0]!, cx, cz);
  for (const ring of rings.slice(1)) {
    const next = loftRingPoints(ring, cx, cz);
    for (let i = 0; i < 8; i++) {
      const j = (i + 1) % 8;
      pushFace(vertices, indices, [prev[i]!, prev[j]!, next[j]!, next[i]!], ring.partId);
    }
    prev = next;
  }
  pushFace(vertices, indices, prev, capPartId);
}

/**
 * Armored casemate for rigid obstacles and structures: fills x, z in [-0.5, 0.5] and y in [0, 1].
 * Its part ids differ from the unit convention and are read by `obstacle_fs`:
 *   0.0 = foundation plinth, 0.5 = sloped walls and buttresses, 1.0 = recessed slits and doors,
 *   2.0 = roof cap, parapet, vents and mast, 3.0 = glowing status beacons
 */
export function buildFortificationMesh(): UnitMeshGeometry {
  const v: number[] = [];
  const idx: number[] = [];
  const ring = (y: number, half: number, chamfer: number, partId: number): LoftRing => ({
    y, halfX: half, halfZ: half, chamfer, partId,
  });
  pushLoft(v, idx, [
    // Foundation plinth with a beveled shoulder
    ring(0.0, 0.5, 0.05, 0.0),
    ring(0.1, 0.5, 0.05, 0.0),
    ring(0.135, 0.47, 0.06, 0.0),
    ring(0.135, 0.445, 0.08, 0.0),
    // Sloped lower wall
    ring(0.5, 0.4, 0.09, 0.5),
    ring(0.515, 0.385, 0.09, 0.5),
    // Observation slit cut back into the wall all the way round
    ring(0.515, 0.335, 0.08, 1.0),
    ring(0.625, 0.335, 0.08, 1.0),
    ring(0.625, 0.395, 0.09, 1.0),
    // Upper wall
    ring(0.73, 0.385, 0.09, 0.5),
    // Overhanging armored roof cap with a raised parapet rim around a sunken deck
    ring(0.73, 0.425, 0.09, 2.0),
    ring(0.8, 0.425, 0.09, 2.0),
    ring(0.83, 0.4, 0.085, 2.0),
    ring(0.83, 0.365, 0.08, 2.0),
    ring(0.79, 0.355, 0.08, 2.0),
  ], 2.0);

  for (const side of [-1, 1]) {
    // Pillars split each slit into separate embrasures
    for (const at of [-0.2, 0.0, 0.2]) {
      pushBox(v, idx, at, 0.57, side * 0.355, 0.05, 0.12, 0.07, 0.5);
      pushBox(v, idx, side * 0.355, 0.57, at, 0.07, 0.12, 0.05, 0.5);
    }
    // Buttresses carry the walls down onto the plinth
    for (const at of [-0.3, 0.3]) {
      pushBox(v, idx, at, 0.29, side * 0.43, 0.08, 0.34, 0.08, 0.5);
      pushBox(v, idx, side * 0.43, 0.29, at, 0.08, 0.34, 0.08, 0.5);
    }
    // Framed blast door, front and back
    pushBox(v, idx, 0.0, 0.265, side * 0.425, 0.24, 0.27, 0.07, 0.5);
    pushBox(v, idx, 0.0, 0.25, side * 0.445, 0.17, 0.23, 0.04, 1.0);
    // Status beacons: a strip over each door and a lamp on each flank
    pushBox(v, idx, 0.0, 0.415, side * 0.437, 0.16, 0.018, 0.05, 3.0);
    pushBox(v, idx, side * 0.428, 0.765, 0.0, 0.012, 0.022, 0.22, 3.0);
  }

  // Roof: octagonal hatch, louvred vent stacks, sensor mast
  pushLoft(v, idx, [ring(0.79, 0.11, 0.05, 2.0), ring(0.84, 0.11, 0.05, 2.0), ring(0.865, 0.08, 0.035, 2.0)], 2.0, 0.12, 0.1);
  pushBox(v, idx, -0.2, 0.835, 0.17, 0.16, 0.09, 0.12, 2.0);
  pushBox(v, idx, -0.2, 0.84, 0.17, 0.13, 0.03, 0.13, 1.0);
  pushBox(v, idx, 0.2, 0.825, -0.2, 0.12, 0.07, 0.16, 2.0);
  pushBox(v, idx, -0.2, 0.825, -0.2, 0.1, 0.07, 0.1, 2.0);
  pushBox(v, idx, -0.2, 0.9, -0.2, 0.022, 0.16, 0.022, 2.0);
  pushBox(v, idx, -0.2, 0.93, -0.2, 0.12, 0.014, 0.02, 2.0);
  pushBox(v, idx, -0.2, 0.985, -0.2, 0.034, 0.03, 0.034, 3.0);
  return { vertices: new Float32Array(v), indices: new Uint32Array(idx) };
}

/** Repeatable pseudo-random value in [0, 1) for shaping procedural meshes. */
function meshNoise(seed: number): number {
  const s = Math.sin(seed * 127.1 + 311.7) * 43758.5453;
  return s - Math.floor(s);
}

/** Faceted rock: a subdivided icosahedron with knocked-in vertices, filling the unit box from y = 0 to 1. */
export function buildBoulderMesh(): UnitMeshGeometry {
  const t = (1 + Math.sqrt(5)) / 2;
  const corners: Vec3[] = [
    [-1, t, 0], [1, t, 0], [-1, -t, 0], [1, -t, 0], [0, -1, t], [0, 1, t],
    [0, -1, -t], [0, 1, -t], [t, 0, -1], [t, 0, 1], [-t, 0, -1], [-t, 0, 1],
  ];
  const faces = [
    [0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11], [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8],
    [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9], [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1],
  ] as const;

  const points: Vec3[] = [];
  const pointIds = new Map<string, number>();
  const addPoint = (x: number, y: number, z: number): number => {
    const len = Math.hypot(x, y, z);
    const key = [x, y, z].map((c) => Math.round((c / len) * 1000)).join();
    const known = pointIds.get(key);
    if (known !== undefined) return known;
    const r = (0.76 + meshNoise(points.length + 1) * 0.34) / len;
    // The lower half is cut flat, so the rock rests on the ground instead of balancing on a tip
    points.push([x * r, Math.max(y * r, -0.42), z * r * 0.86]);
    pointIds.set(key, points.length - 1);
    return points.length - 1;
  };
  const mid = (a: Vec3, b: Vec3): number => addPoint(a[0] + b[0], a[1] + b[1], a[2] + b[2]);

  const tris: Array<[number, number, number]> = [];
  for (const face of faces) {
    const [a, b, c] = face.map((i) => corners[i]!) as [Vec3, Vec3, Vec3];
    const [ia, ib, ic] = [addPoint(...a), addPoint(...b), addPoint(...c)];
    const [ab, bc, ca] = [mid(a, b), mid(b, c), mid(c, a)];
    tris.push([ia, ab, ca], [ib, bc, ab], [ic, ca, bc], [ab, bc, ca]);
  }

  const lo = [0, 1, 2].map((k) => Math.min(...points.map((p) => p[k]!)));
  const hi = [0, 1, 2].map((k) => Math.max(...points.map((p) => p[k]!)));
  const fit = (p: Vec3): Vec3 => [
    (p[0] - lo[0]!) / (hi[0]! - lo[0]!) - 0.5,
    (p[1] - lo[1]!) / (hi[1]! - lo[1]!),
    (p[2] - lo[2]!) / (hi[2]! - lo[2]!) - 0.5,
  ];
  const fitted = points.map(fit);
  const v: number[] = [];
  const idx: number[] = [];
  for (const tri of tris) {
    const face = tri.map((i) => fitted[i]!);
    // Faces flattened onto the underside can never be seen
    if (face.every((p) => p[1] < 1e-6)) continue;
    pushFace(v, idx, face, 0.0);
  }
  return { vertices: new Float32Array(v), indices: new Uint32Array(idx) };
}

const TUFT_BLADES = 9;

/**
 * Grass and scrub tuft: tapered blades fanned around the centre, y in [0, 1]. Blades are single-sided
 * sheets drawn without culling, and their normals lean upward so both sides catch the light alike.
 */
export function buildFoliageTuftMesh(): UnitMeshGeometry {
  const v: number[] = [];
  const idx: number[] = [];
  for (let i = 0; i < TUFT_BLADES; i++) {
    const angle = ((i + meshNoise(i + 40) * 0.6) / TUFT_BLADES) * Math.PI * 2;
    const [dx, dz] = [Math.cos(angle), Math.sin(angle)];
    const root = 0.05 + meshNoise(i + 50) * 0.1;
    const lean = 0.12 + meshNoise(i + 60) * 0.2;
    const height = i === 0 ? 1.0 : 0.6 + meshNoise(i + 70) * 0.36;
    const width = 0.035 + meshNoise(i + 80) * 0.02;
    const at = (out: number, y: number, side: number): Vec3 => [dx * out - dz * side, y, dz * out + dx * side];
    const normal: Vec3 = [dx * 0.436, 0.9, dz * 0.436];
    const knee = root + lean * 0.35;
    pushFace(v, idx, [
      at(root, 0, -width),
      at(root, 0, width),
      at(knee, height * 0.55, width * 0.75),
      at(root + lean, height, 0),
      at(knee, height * 0.55, -width * 0.75),
    ], 0.0, normal);
  }
  return { vertices: new Float32Array(v), indices: new Uint32Array(idx) };
}

// ============================================================================
// Zero-Dependency glTF 2.0 / GLB Static Mesh Loader
// ============================================================================

interface GltfAccessor {
  bufferView?: number;
  byteOffset?: number;
  componentType: number;
  count: number;
  type: string;
}

interface GltfBufferView {
  buffer: number;
  byteOffset?: number;
  byteLength: number;
  byteStride?: number;
}

interface GltfPrimitive {
  attributes: { POSITION?: number; NORMAL?: number };
  indices?: number;
  mode?: number;
}

interface GltfDocument {
  accessors?: GltfAccessor[];
  bufferViews?: GltfBufferView[];
  meshes?: Array<{ primitives?: GltfPrimitive[] }>;
}

const GLB_MAGIC = 0x46546c67; // "glTF"
const CHUNK_JSON = 0x4e4f534a;
const CHUNK_BIN = 0x004e4942;

function readVec3Accessor(
  doc: GltfDocument,
  bin: DataView,
  accessorIndex: number,
): Float32Array {
  const acc = doc.accessors?.[accessorIndex];
  if (!acc || acc.bufferView === undefined) {
    throw new Error(`glTF accessor ${accessorIndex} has no bufferView.`);
  }
  const bv = doc.bufferViews?.[acc.bufferView];
  if (!bv) throw new Error(`glTF missing bufferView ${acc.bufferView}.`);
  const base = (bv.byteOffset ?? 0) + (acc.byteOffset ?? 0);
  const stride = bv.byteStride ?? 12;
  const out = new Float32Array(acc.count * 3);
  for (let i = 0; i < acc.count; i++) {
    const off = base + i * stride;
    out[i * 3] = bin.getFloat32(off, true);
    out[i * 3 + 1] = bin.getFloat32(off + 4, true);
    out[i * 3 + 2] = bin.getFloat32(off + 8, true);
  }
  return out;
}

function readIndexAccessor(
  doc: GltfDocument,
  bin: DataView,
  accessorIndex: number,
): Uint32Array {
  const acc = doc.accessors?.[accessorIndex];
  if (!acc || acc.bufferView === undefined) {
    throw new Error(`glTF index accessor ${accessorIndex} has no bufferView.`);
  }
  const bv = doc.bufferViews?.[acc.bufferView];
  if (!bv) throw new Error(`glTF missing bufferView ${acc.bufferView}.`);
  const base = (bv.byteOffset ?? 0) + (acc.byteOffset ?? 0);
  const out = new Uint32Array(acc.count);
  for (let i = 0; i < acc.count; i++) {
    if (acc.componentType === 5121) {
      out[i] = bin.getUint8(base + i);
    } else if (acc.componentType === 5123) {
      out[i] = bin.getUint16(base + i * 2, true);
    } else if (acc.componentType === 5125) {
      out[i] = bin.getUint32(base + i * 4, true);
    } else {
      throw new Error(`Unsupported glTF index componentType ${acc.componentType}.`);
    }
  }
  return out;
}

/**
 * Parses a binary glTF 2.0 (`.glb`) static mesh into Bloodfront's normalized
 * `[px, py, pz, nx, ny, nz, u, v, partId]` layout (base at y = 0, unit bounding size).
 */
export function parseGlbStaticMesh(arrayBuffer: ArrayBuffer): UnitMeshGeometry {
  const dv = new DataView(arrayBuffer);
  if (dv.byteLength < 20 || dv.getUint32(0, true) !== GLB_MAGIC) {
    throw new Error('Not a valid GLB 2.0 binary file (invalid magic header).');
  }
  const version = dv.getUint32(4, true);
  if (version !== 2) {
    throw new Error(`Unsupported GLB version ${version} (expected 2).`);
  }

  let jsonDoc: GltfDocument | null = null;
  let binView: DataView | null = null;
  let offset = 12;
  while (offset + 8 <= dv.byteLength) {
    const chunkLen = dv.getUint32(offset, true);
    const chunkType = dv.getUint32(offset + 4, true);
    const dataStart = offset + 8;
    if (dataStart + chunkLen > dv.byteLength) break;
    if (chunkType === CHUNK_JSON) {
      const text = new TextDecoder().decode(new Uint8Array(arrayBuffer, dataStart, chunkLen));
      jsonDoc = JSON.parse(text) as GltfDocument;
    } else if (chunkType === CHUNK_BIN) {
      binView = new DataView(arrayBuffer, dataStart, chunkLen);
    }
    offset = dataStart + chunkLen;
  }

  if (!jsonDoc || !binView || !jsonDoc.meshes || jsonDoc.meshes.length === 0) {
    throw new Error('GLB file contains no mesh data.');
  }

  const rawVerts: number[] = [];
  const rawIndices: number[] = [];
  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  let minZ = Number.POSITIVE_INFINITY;
  let maxZ = Number.NEGATIVE_INFINITY;

  for (const mesh of jsonDoc.meshes) {
    for (const prim of mesh.primitives ?? []) {
      if (prim.attributes.POSITION === undefined) continue;
      if (prim.mode !== undefined && prim.mode !== 4) continue; // TRIANGLES only
      const pos = readVec3Accessor(jsonDoc, binView, prim.attributes.POSITION);
      const norm =
        prim.attributes.NORMAL !== undefined
          ? readVec3Accessor(jsonDoc, binView, prim.attributes.NORMAL)
          : null;
      const vCount = pos.length / 3;
      const baseVertex = rawVerts.length / UNIT_VERTEX_FLOATS;

      for (let i = 0; i < vCount; i++) {
        const px = pos[i * 3]!;
        const py = pos[i * 3 + 1]!;
        const pz = pos[i * 3 + 2]!;
        if (px < minX) minX = px;
        if (px > maxX) maxX = px;
        if (py < minY) minY = py;
        if (py > maxY) maxY = py;
        if (pz < minZ) minZ = pz;
        if (pz > maxZ) maxZ = pz;
        const nx = norm ? norm[i * 3]! : 0;
        const ny = norm ? norm[i * 3 + 1]! : 1;
        const nz = norm ? norm[i * 3 + 2]! : 0;
        rawVerts.push(px, py, pz, nx, ny, nz, 0, 0, 0);
      }

      if (prim.indices !== undefined) {
        const idx = readIndexAccessor(jsonDoc, binView, prim.indices);
        for (let i = 0; i < idx.length; i++) {
          rawIndices.push(baseVertex + idx[i]!);
        }
      } else {
        for (let i = 0; i < vCount; i++) {
          rawIndices.push(baseVertex + i);
        }
      }
    }
  }

  if (rawVerts.length === 0 || rawIndices.length === 0) {
    throw new Error('GLB file contained no triangle primitives.');
  }

  // Normalize so model sits on y = 0, centered in X/Z, within unit bounding box.
  const cx = (minX + maxX) * 0.5;
  const cz = (minZ + maxZ) * 0.5;
  const sx = Math.max(maxX - minX, 1e-4);
  const sy = Math.max(maxY - minY, 1e-4);
  const sz = Math.max(maxZ - minZ, 1e-4);

  const vertices = new Float32Array(rawVerts.length);
  for (let i = 0; i < rawVerts.length; i += UNIT_VERTEX_FLOATS) {
    vertices[i] = (rawVerts[i]! - cx) / sx;
    vertices[i + 1] = (rawVerts[i + 1]! - minY) / sy;
    vertices[i + 2] = (rawVerts[i + 2]! - cz) / sz;
    vertices[i + 3] = rawVerts[i + 3]!;
    vertices[i + 4] = rawVerts[i + 4]!;
    vertices[i + 5] = rawVerts[i + 5]!;
    vertices[i + 6] = rawVerts[i + 6]!;
    vertices[i + 7] = rawVerts[i + 7]!;
    vertices[i + 8] = rawVerts[i + 8]!;
  }

  return { vertices, indices: new Uint32Array(rawIndices) };
}
