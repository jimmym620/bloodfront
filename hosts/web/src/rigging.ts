// Browser & Shared Procedural Rigging, Auto-Skinning, glTF 2.0 Binary (.glb) Export,
// Preset Rigged Mesh Generation, and 3D Skeleton Gizmo Line Builder.

import {
  type GltfAnimationClip,
  type GltfAnimationTrack,
  type GltfNodeHierarchy,
  type GltfSkinData,
  type NodeTrsTransform,
  type PbrMaterialData,
  type PbrMeshAsset,
  type PbrSubmesh,
  computeNodeWorldMatrices,
  sampleAnimationClip,
  writeMat4FromTrs,
} from './gltf_pbr';
import { KTX2_MIME } from './ktx2';
import { markAimedBones, partName, setRecoilTravel } from './parts';

export type RigPreset = 'humanoid' | 'mech' | 'tank' | 'turret' | 'ship';

export const RIG_PRESETS: readonly RigPreset[] = [
  'humanoid',
  'mech',
  'tank',
  'turret',
  'ship',
];

export interface BoneSpec {
  name: string;
  parent: number;
  offset: [number, number, number];
}

export interface BoundingBox3 {
  min: [number, number, number];
  max: [number, number, number];
}

export interface GlbRigSummary {
  vertices: number;
  triangles: number;
  nodeCount: number;
  boneCount: number;
  boneNames: string[];
  skinJoints: number;
  hasSkinning: boolean;
  clips: Array<{ name: string; duration: number; tracks: number }>;
}

const GLB_MAGIC = 0x46546c67;
const GLB_VERSION = 2;
const CHUNK_JSON = 0x4e4f534a;
const CHUNK_BIN = 0x004e4942;

export function getAssetBoneNames(asset: PbrMeshAsset): string[] {
  const names = asset.nodeNames;
  const count = names?.length || (asset.skins[0]?.joints.length ?? asset.nodeCount);
  return Array.from({ length: count }, (_, i) => names?.[i] ?? `bone_${i}`);
}

// ---------------------------------------------------------------------------
// Math & Quaternion Helpers
// ---------------------------------------------------------------------------

function quatFromAxisAngle(
  ax: number,
  ay: number,
  az: number,
  rad: number,
): [number, number, number, number] {
  const len = Math.hypot(ax, ay, az) || 1;
  const half = rad * 0.5;
  const s = Math.sin(half) / len;
  return [ax * s, ay * s, az * s, Math.cos(half)];
}

function quatMul(
  a: [number, number, number, number],
  b: [number, number, number, number],
): [number, number, number, number] {
  const [ax, ay, az, aw] = a;
  const [bx, by, bz, bw] = b;
  const x = aw * bx + ax * bw + ay * bz - az * by;
  const y = aw * by - ax * bz + ay * bw + az * bx;
  const z = aw * bz + ax * by - ay * bx + az * bw;
  const w = aw * bw - ax * bx - ay * by - az * bz;
  const inv = 1 / (Math.hypot(x, y, z, w) || 1);
  return [x * inv, y * inv, z * inv, w * inv];
}

function quatFromEulerXYZ(rx: number, ry: number, rz: number): [number, number, number, number] {
  const qx = quatFromAxisAngle(1, 0, 0, rx);
  const qy = quatFromAxisAngle(0, 1, 0, ry);
  const qz = quatFromAxisAngle(0, 0, 1, rz);
  return quatMul(qz, quatMul(qy, qx));
}

function invertMat4(m: Float32Array, off = 0): Float32Array {
  const a00 = m[off]!, a01 = m[off + 1]!, a02 = m[off + 2]!, a03 = m[off + 3]!;
  const a10 = m[off + 4]!, a11 = m[off + 5]!, a12 = m[off + 6]!, a13 = m[off + 7]!;
  const a20 = m[off + 8]!, a21 = m[off + 9]!, a22 = m[off + 10]!, a23 = m[off + 11]!;
  const a30 = m[off + 12]!, a31 = m[off + 13]!, a32 = m[off + 14]!, a33 = m[off + 15]!;

  const b00 = a00 * a11 - a01 * a10;
  const b01 = a00 * a12 - a02 * a10;
  const b02 = a00 * a13 - a03 * a10;
  const b03 = a01 * a12 - a02 * a11;
  const b04 = a01 * a13 - a03 * a11;
  const b05 = a02 * a13 - a03 * a12;
  const b06 = a20 * a31 - a21 * a30;
  const b07 = a20 * a32 - a22 * a30;
  const b08 = a20 * a33 - a23 * a30;
  const b09 = a21 * a32 - a22 * a31;
  const b10 = a21 * a33 - a23 * a31;
  const b11 = a22 * a33 - a23 * a32;

  let det = b00 * b11 - b01 * b10 + b02 * b09 + b03 * b08 - b04 * b07 + b05 * b06;
  const out = new Float32Array(16);
  if (Math.abs(det) < 1e-12) {
    out[0] = 1; out[5] = 1; out[10] = 1; out[15] = 1;
    return out;
  }
  det = 1 / det;

  out[0] = (a11 * b11 - a12 * b10 + a13 * b09) * det;
  out[1] = (a02 * b10 - a01 * b11 - a03 * b09) * det;
  out[2] = (a31 * b05 - a32 * b04 + a33 * b03) * det;
  out[3] = (a22 * b04 - a21 * b05 - a23 * b03) * det;
  out[4] = (a12 * b08 - a10 * b11 - a13 * b07) * det;
  out[5] = (a00 * b11 - a02 * b08 + a03 * b07) * det;
  out[6] = (a32 * b02 - a30 * b05 - a33 * b01) * det;
  out[7] = (a20 * b05 - a22 * b02 + a23 * b01) * det;
  out[8] = (a10 * b10 - a11 * b08 + a13 * b06) * det;
  out[9] = (a01 * b08 - a00 * b10 - a03 * b06) * det;
  out[10] = (a30 * b04 - a31 * b02 + a33 * b00) * det;
  out[11] = (a21 * b02 - a20 * b04 - a23 * b00) * det;
  out[12] = (a11 * b07 - a10 * b09 - a12 * b06) * det;
  out[13] = (a00 * b09 - a01 * b07 + a02 * b06) * det;
  out[14] = (a31 * b01 - a30 * b03 - a32 * b00) * det;
  out[15] = (a20 * b03 - a21 * b01 + a22 * b00) * det;
  return out;
}

function pointToSegmentDistSq(
  px: number, py: number, pz: number,
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
): number {
  const abx = bx - ax;
  const aby = by - ay;
  const abz = bz - az;
  const apx = px - ax;
  const apy = py - ay;
  const apz = pz - az;
  const abLenSq = abx * abx + aby * aby + abz * abz;
  const t = abLenSq > 1e-8
    ? Math.max(0, Math.min(1, (apx * abx + apy * aby + apz * abz) / abLenSq))
    : 0;
  const dx = apx - abx * t;
  const dy = apy - aby * t;
  const dz = apz - abz * t;
  return dx * dx + dy * dy + dz * dz;
}

// ---------------------------------------------------------------------------
// Preset Skeleton Layout Fitting
// ---------------------------------------------------------------------------

function makeBonesFromWorldPositions(
  defs: Array<{ name: string; parent: number; world: [number, number, number] }>,
): BoneSpec[] {
  return defs.map((d) => {
    if (d.parent < 0) {
      return { name: d.name, parent: -1, offset: [d.world[0], d.world[1], d.world[2]] };
    }
    const p = defs[d.parent]!.world;
    return {
      name: d.name,
      parent: d.parent,
      offset: [d.world[0] - p[0], d.world[1] - p[1], d.world[2] - p[2]],
    };
  });
}

export function getPresetBoneSpecs(preset: RigPreset, bounds: BoundingBox3): BoneSpec[] {
  const [minX, minY, minZ] = bounds.min;
  const [maxX, maxY, maxZ] = bounds.max;
  const cx = (minX + maxX) * 0.5;
  const cz = (minZ + maxZ) * 0.5;
  const sx = Math.max(maxX - minX, 1e-3);
  const sy = Math.max(maxY - minY, 1e-3);
  const sz = Math.max(maxZ - minZ, 1e-3);

  switch (preset) {
    case 'humanoid':
      return makeBonesFromWorldPositions([
        { name: 'root', parent: -1, world: [cx, minY, cz] },
        { name: 'pelvis', parent: 0, world: [cx, minY + 0.50 * sy, cz] },
        { name: 'spine', parent: 1, world: [cx, minY + 0.72 * sy, cz] },
        { name: 'head', parent: 2, world: [cx, minY + 0.88 * sy, cz] },
        { name: 'armL', parent: 2, world: [cx - 0.32 * sx, minY + 0.72 * sy, cz] },
        { name: 'armR', parent: 2, world: [cx + 0.32 * sx, minY + 0.72 * sy, cz] },
        { name: 'legL', parent: 1, world: [cx - 0.16 * sx, minY + 0.25 * sy, cz] },
        { name: 'legR', parent: 1, world: [cx + 0.16 * sx, minY + 0.25 * sy, cz] },
      ]);

    case 'mech':
      return makeBonesFromWorldPositions([
        { name: 'root', parent: -1, world: [cx, minY, cz] },
        { name: 'pelvis', parent: 0, world: [cx, minY + 0.44 * sy, cz] },
        { name: 'torso', parent: 1, world: [cx, minY + 0.72 * sy, cz] },
        { name: 'armL', parent: 2, world: [cx - 0.38 * sx, minY + 0.68 * sy, cz] },
        { name: 'armR', parent: 2, world: [cx + 0.38 * sx, minY + 0.68 * sy, cz] },
        { name: 'legL', parent: 1, world: [cx - 0.22 * sx, minY + 0.22 * sy, cz] },
        { name: 'legR', parent: 1, world: [cx + 0.22 * sx, minY + 0.22 * sy, cz] },
      ]);

    case 'tank':
      return makeBonesFromWorldPositions([
        { name: 'root', parent: -1, world: [cx, minY, cz] },
        { name: 'hull', parent: 0, world: [cx, minY + 0.30 * sy, cz] },
        { name: 'turret', parent: 1, world: [cx, minY + 0.68 * sy, cz] },
        { name: 'barrel', parent: 2, world: [cx, minY + 0.70 * sy, cz + 0.28 * sz] },
      ]);

    case 'turret':
      return makeBonesFromWorldPositions([
        { name: 'root', parent: -1, world: [cx, minY, cz] },
        { name: 'base', parent: 0, world: [cx, minY + 0.24 * sy, cz] },
        { name: 'head', parent: 1, world: [cx, minY + 0.68 * sy, cz] },
        { name: 'barrel', parent: 2, world: [cx, minY + 0.70 * sy, cz + 0.24 * sz] },
      ]);

    case 'ship':
      return makeBonesFromWorldPositions([
        { name: 'root', parent: -1, world: [cx, minY, cz] },
        { name: 'hull', parent: 0, world: [cx, minY + 0.50 * sy, cz] },
        { name: 'wingL', parent: 1, world: [cx - 0.34 * sx, minY + 0.48 * sy, cz - 0.04 * sz] },
        { name: 'wingR', parent: 1, world: [cx + 0.34 * sx, minY + 0.48 * sy, cz - 0.04 * sz] },
        { name: 'engine', parent: 1, world: [cx, minY + 0.48 * sy, cz - 0.40 * sz] },
      ]);
  }
}

// ---------------------------------------------------------------------------
// Procedural Animation Clip Synthesizer (idle, walk, fire, die)
// ---------------------------------------------------------------------------

function makeRotationTrack(
  nodeIndex: number,
  times: number[],
  eulers: Array<[number, number, number]>,
): GltfAnimationTrack {
  const vals = new Float32Array(times.length * 4);
  for (let i = 0; i < times.length; i++) {
    const [rx, ry, rz] = eulers[i]!;
    const q = quatFromEulerXYZ(rx, ry, rz);
    vals[i * 4] = q[0];
    vals[i * 4 + 1] = q[1];
    vals[i * 4 + 2] = q[2];
    vals[i * 4 + 3] = q[3];
  }
  return { nodeIndex, path: 'rotation', times: new Float32Array(times), values: vals };
}

function makeTranslationTrack(
  nodeIndex: number,
  restOffset: [number, number, number],
  times: number[],
  deltas: Array<[number, number, number]>,
): GltfAnimationTrack {
  const vals = new Float32Array(times.length * 3);
  for (let i = 0; i < times.length; i++) {
    const [dx, dy, dz] = deltas[i]!;
    vals[i * 3] = restOffset[0] + dx;
    vals[i * 3 + 1] = restOffset[1] + dy;
    vals[i * 3 + 2] = restOffset[2] + dz;
  }
  return { nodeIndex, path: 'translation', times: new Float32Array(times), values: vals };
}

function synthesizePresetClips(
  preset: RigPreset,
  bones: BoneSpec[],
  bounds: BoundingBox3,
): GltfAnimationClip[] {
  const sy = Math.max(bounds.max[1] - bounds.min[1], 1e-3);
  const sz = Math.max(bounds.max[2] - bounds.min[2], 1e-3);
  const byName = new Map<string, number>();
  for (let i = 0; i < bones.length; i++) byName.set(bones[i]!.name, i);

  const idx = (name: string): number => byName.get(name) ?? -1;
  const rest = (i: number): [number, number, number] => bones[i]!.offset;

  const idleTracks: GltfAnimationTrack[] = [];
  const walkTracks: GltfAnimationTrack[] = [];
  const fireTracks: GltfAnimationTrack[] = [];
  const dieTracks: GltfAnimationTrack[] = [];

  const tIdle = [0, 0.5, 1.0, 1.5, 2.0];
  const tWalk = [0, 0.25, 0.5, 0.75, 1.0];
  const tFire = [0, 0.08, 0.22, 0.42, 0.6];
  const tDie = [0, 0.25, 0.6, 1.0];

  if (preset === 'humanoid' || preset === 'mech') {
    const pelvis = idx('pelvis');
    const upper = idx(preset === 'humanoid' ? 'spine' : 'torso');
    const head = idx('head');
    const armL = idx('armL');
    const armR = idx('armR');
    const legL = idx('legL');
    const legR = idx('legR');
    const bob = sy * (preset === 'mech' ? 0.035 : 0.025);

    // idle: breathing bob + subtle torso/head/arm sway
    if (pelvis >= 0) {
      idleTracks.push(makeTranslationTrack(pelvis, rest(pelvis), tIdle, [
        [0, 0, 0], [0, bob, 0], [0, 0, 0], [0, -bob * 0.5, 0], [0, 0, 0],
      ]));
    }
    if (upper >= 0) {
      idleTracks.push(makeRotationTrack(upper, tIdle, [
        [0, 0, 0], [0.05, 0.04, 0], [0, 0, 0], [-0.04, -0.04, 0], [0, 0, 0],
      ]));
    }
    if (head >= 0) {
      idleTracks.push(makeRotationTrack(head, tIdle, [
        [0, 0, 0], [0, 0.12, 0], [0, 0, 0], [0, -0.12, 0], [0, 0, 0],
      ]));
    }
    if (armL >= 0) {
      idleTracks.push(makeRotationTrack(armL, tIdle, [
        [0, 0, 0.04], [0.06, 0, 0.08], [0, 0, 0.04], [-0.05, 0, 0.02], [0, 0, 0.04],
      ]));
    }
    if (armR >= 0) {
      idleTracks.push(makeRotationTrack(armR, tIdle, [
        [0, 0, -0.04], [-0.05, 0, -0.02], [0, 0, -0.04], [0.06, 0, -0.08], [0, 0, -0.04],
      ]));
    }

    // walk: stride legs + counter-swing arms + pelvis bob & upper twist
    if (pelvis >= 0) {
      walkTracks.push(makeTranslationTrack(pelvis, rest(pelvis), tWalk, [
        [0, 0, 0], [0, bob * 1.6, 0], [0, 0, 0], [0, bob * 1.6, 0], [0, 0, 0],
      ]));
      walkTracks.push(makeRotationTrack(pelvis, tWalk, [
        [0, 0, 0], [0, 0.08, 0.03], [0, 0, 0], [0, -0.08, -0.03], [0, 0, 0],
      ]));
    }
    if (upper >= 0) {
      walkTracks.push(makeRotationTrack(upper, tWalk, [
        [0.06, 0, 0], [0.08, -0.10, 0], [0.06, 0, 0], [0.08, 0.10, 0], [0.06, 0, 0],
      ]));
    }
    if (legL >= 0) {
      walkTracks.push(makeRotationTrack(legL, tWalk, [
        [0, 0, 0], [0.48, 0, 0], [0, 0, 0], [-0.48, 0, 0], [0, 0, 0],
      ]));
    }
    if (legR >= 0) {
      walkTracks.push(makeRotationTrack(legR, tWalk, [
        [0, 0, 0], [-0.48, 0, 0], [0, 0, 0], [0.48, 0, 0], [0, 0, 0],
      ]));
    }
    if (armL >= 0) {
      walkTracks.push(makeRotationTrack(armL, tWalk, [
        [0, 0, 0], [-0.36, 0, 0], [0, 0, 0], [0.36, 0, 0], [0, 0, 0],
      ]));
    }
    if (armR >= 0) {
      walkTracks.push(makeRotationTrack(armR, tWalk, [
        [0, 0, 0], [0.36, 0, 0], [0, 0, 0], [-0.36, 0, 0], [0, 0, 0],
      ]));
    }

    // fire: sharp upper-body recoil + weapon arm kickback
    if (upper >= 0) {
      fireTracks.push(makeRotationTrack(upper, tFire, [
        [0, 0, 0], [-0.26, 0, 0], [-0.14, 0, 0], [-0.04, 0, 0], [0, 0, 0],
      ]));
    }
    if (armR >= 0) {
      fireTracks.push(makeRotationTrack(armR, tFire, [
        [-0.35, 0, 0], [-0.85, 0, -0.06], [-0.55, 0, -0.03], [-0.40, 0, 0], [-0.35, 0, 0],
      ]));
    }
    if (armL >= 0) {
      fireTracks.push(makeRotationTrack(armL, tFire, [
        [-0.25, 0, 0], [-0.62, 0, 0.05], [-0.42, 0, 0.02], [-0.30, 0, 0], [-0.25, 0, 0],
      ]));
    }

    // die: collapse forward & slump down
    if (pelvis >= 0) {
      dieTracks.push(makeTranslationTrack(pelvis, rest(pelvis), tDie, [
        [0, 0, 0], [0, -0.08 * sy, 0.05 * sz], [0, -0.32 * sy, 0.14 * sz], [0, -0.40 * sy, 0.18 * sz],
      ]));
      dieTracks.push(makeRotationTrack(pelvis, tDie, [
        [0, 0, 0], [0.35, 0.08, 0.05], [1.15, 0.15, 0.10], [1.45, 0.18, 0.12],
      ]));
    }
    if (upper >= 0) {
      dieTracks.push(makeRotationTrack(upper, tDie, [
        [0, 0, 0], [0.18, 0, 0], [0.28, 0, 0.08], [0.35, 0, 0.12],
      ]));
    }
    if (armL >= 0) {
      dieTracks.push(makeRotationTrack(armL, tDie, [
        [0, 0, 0], [0.2, 0, 0.25], [0.45, 0, 0.55], [0.55, 0, 0.72],
      ]));
    }
    if (armR >= 0) {
      dieTracks.push(makeRotationTrack(armR, tDie, [
        [0, 0, 0], [0.2, 0, -0.25], [0.45, 0, -0.55], [0.55, 0, -0.72],
      ]));
    }
  } else if (preset === 'tank' || preset === 'turret') {
    const base = idx(preset === 'tank' ? 'hull' : 'base');
    const swivel = idx(preset === 'tank' ? 'turret' : 'head');
    const barrel = idx('barrel');

    // The engine turns a bone called `turret` to the aim, so only an emplacement's head scans by itself
    const scans = swivel >= 0 && preset === 'turret';

    // idle: slow sector scan
    if (scans) {
      idleTracks.push(makeRotationTrack(swivel, tIdle, [
        [0, 0, 0], [0, 0.35, 0], [0, 0, 0], [0, -0.35, 0], [0, 0, 0],
      ]));
    }
    if (barrel >= 0) {
      idleTracks.push(makeRotationTrack(barrel, tIdle, [
        [0, 0, 0], [-0.06, 0, 0], [0, 0, 0], [0.04, 0, 0], [0, 0, 0],
      ]));
    }

    // walk: chassis suspension pitch/roll (tank) or active sweep (turret)
    if (base >= 0) {
      walkTracks.push(makeTranslationTrack(base, rest(base), tWalk, [
        [0, 0, 0], [0, 0.03 * sy, 0], [0, 0, 0], [0, -0.02 * sy, 0], [0, 0, 0],
      ]));
      walkTracks.push(makeRotationTrack(base, tWalk, [
        [0, 0, 0], [0.05, 0, 0.03], [0, 0, 0], [-0.04, 0, -0.03], [0, 0, 0],
      ]));
    }
    if (scans) {
      walkTracks.push(makeRotationTrack(swivel, tWalk, [
        [0, 0, 0], [0, 0.55, 0], [0, 0, 0], [0, -0.55, 0], [0, 0, 0],
      ]));
    }

    // fire: crisp barrel recoil along -Z + turret pitch kick
    if (barrel >= 0) {
      fireTracks.push(makeTranslationTrack(barrel, rest(barrel), tFire, [
        [0, 0, 0], [0, 0, -0.22 * sz], [0, 0, -0.12 * sz], [0, 0, -0.03 * sz], [0, 0, 0],
      ]));
      fireTracks.push(makeRotationTrack(barrel, tFire, [
        [0, 0, 0], [-0.14, 0, 0], [-0.06, 0, 0], [-0.02, 0, 0], [0, 0, 0],
      ]));
    }
    if (swivel >= 0) {
      fireTracks.push(makeRotationTrack(swivel, tFire, [
        [0, 0, 0], [-0.08, 0, 0], [-0.03, 0, 0], [0, 0, 0], [0, 0, 0],
      ]));
    }

    // die: turret blows askew, barrel droops, hull lists
    if (base >= 0) {
      dieTracks.push(makeRotationTrack(base, tDie, [
        [0, 0, 0], [0.05, 0, 0.08], [0.08, 0, 0.16], [0.10, 0, 0.18],
      ]));
    }
    if (swivel >= 0) {
      dieTracks.push(makeRotationTrack(swivel, tDie, [
        [0, 0, 0], [0.12, 0.25, 0.15], [0.28, 0.65, 0.35], [0.32, 0.78, 0.42],
      ]));
    }
    if (barrel >= 0) {
      dieTracks.push(makeRotationTrack(barrel, tDie, [
        [0, 0, 0], [0.18, 0, 0], [0.42, 0, 0], [0.52, 0, 0],
      ]));
    }
  } else {
    // ship: hull, wingL, wingR, engine
    const hull = idx('hull');
    const wingL = idx('wingL');
    const wingR = idx('wingR');
    const engine = idx('engine');
    const hover = sy * 0.08;

    // idle: hover bob + gentle roll
    if (hull >= 0) {
      idleTracks.push(makeTranslationTrack(hull, rest(hull), tIdle, [
        [0, 0, 0], [0, hover, 0], [0, 0, 0], [0, -hover, 0], [0, 0, 0],
      ]));
      idleTracks.push(makeRotationTrack(hull, tIdle, [
        [0, 0, 0], [0.04, 0, 0.07], [0, 0, 0], [-0.04, 0, -0.07], [0, 0, 0],
      ]));
    }

    // walk (cruise/bank): dynamic banking roll + wing flex
    if (hull >= 0) {
      walkTracks.push(makeRotationTrack(hull, tWalk, [
        [0, 0, 0], [0.10, 0, 0.32], [0, 0, 0], [0.10, 0, -0.32], [0, 0, 0],
      ]));
    }
    if (wingL >= 0) {
      walkTracks.push(makeRotationTrack(wingL, tWalk, [
        [0, 0, 0], [0, 0, 0.14], [0, 0, 0], [0, 0, -0.10], [0, 0, 0],
      ]));
    }
    if (wingR >= 0) {
      walkTracks.push(makeRotationTrack(wingR, tWalk, [
        [0, 0, 0], [0, 0, -0.14], [0, 0, 0], [0, 0, 0.10], [0, 0, 0],
      ]));
    }

    // fire: weapon kickback + wing flare
    if (hull >= 0) {
      fireTracks.push(makeTranslationTrack(hull, rest(hull), tFire, [
        [0, 0, 0], [0, 0, -0.14 * sz], [0, 0, -0.06 * sz], [0, 0, -0.02 * sz], [0, 0, 0],
      ]));
      fireTracks.push(makeRotationTrack(hull, tFire, [
        [0, 0, 0], [-0.14, 0, 0], [-0.06, 0, 0], [-0.02, 0, 0], [0, 0, 0],
      ]));
    }
    if (engine >= 0) {
      fireTracks.push(makeTranslationTrack(engine, rest(engine), tFire, [
        [0, 0, 0], [0, 0, -0.08 * sz], [0, 0, -0.03 * sz], [0, 0, 0], [0, 0, 0],
      ]));
    }

    // die: spiral roll & nose-dive
    if (hull >= 0) {
      dieTracks.push(makeTranslationTrack(hull, rest(hull), tDie, [
        [0, 0, 0], [0, -0.10 * sy, 0.08 * sz], [0, -0.28 * sy, 0.18 * sz], [0, -0.45 * sy, 0.25 * sz],
      ]));
      dieTracks.push(makeRotationTrack(hull, tDie, [
        [0, 0, 0], [0.22, 0.10, 0.45], [0.55, 0.20, 1.10], [0.78, 0.25, 1.48],
      ]));
    }
  }

  // Fallback for customBones where preset bone names may not exist: animate joint 0/1 so every clip deforms.
  const fallbackJoint = bones.length > 1 ? 1 : 0;
  if (idleTracks.length === 0) {
    idleTracks.push(makeRotationTrack(fallbackJoint, tIdle, [
      [0, 0, 0], [0.06, 0.08, 0], [0, 0, 0], [-0.06, -0.08, 0], [0, 0, 0],
    ]));
  }
  if (walkTracks.length === 0) {
    walkTracks.push(makeRotationTrack(fallbackJoint, tWalk, [
      [0, 0, 0], [0.25, 0, 0.12], [0, 0, 0], [-0.25, 0, -0.12], [0, 0, 0],
    ]));
  }
  if (fireTracks.length === 0) {
    fireTracks.push(makeRotationTrack(fallbackJoint, tFire, [
      [0, 0, 0], [-0.30, 0, 0], [-0.14, 0, 0], [-0.04, 0, 0], [0, 0, 0],
    ]));
  }
  if (dieTracks.length === 0) {
    dieTracks.push(makeRotationTrack(fallbackJoint, tDie, [
      [0, 0, 0], [0.35, 0, 0.15], [1.05, 0, 0.35], [1.45, 0, 0.45],
    ]));
  }

  return [
    { name: 'idle', duration: 2.0, tracks: idleTracks },
    { name: 'walk', duration: 1.0, tracks: walkTracks },
    { name: 'fire', duration: 0.6, tracks: fireTracks },
    { name: 'die', duration: 1.0, tracks: dieTracks },
  ];
}

// ---------------------------------------------------------------------------
// Auto-Rigging & Auto-Skinning Engine
// ---------------------------------------------------------------------------

export function autoRigAsset(
  asset: PbrMeshAsset,
  preset: RigPreset,
  customBones?: BoneSpec[],
): PbrMeshAsset {
  const vCount = asset.vertices.length / 9;

  // Reconstruct unified bind-pose vertices in the asset's world-scale coordinate space.
  const bindVerts = new Float32Array(asset.vertices.length);
  const hasNorm = Boolean(asset.normOffset && asset.normScale);
  const ox = hasNorm ? asset.normOffset![0] : 0;
  const oy = hasNorm ? asset.normOffset![1] : 0;
  const oz = hasNorm ? asset.normOffset![2] : 0;
  const sxNorm = hasNorm ? asset.normScale![0] : 1;
  const syNorm = hasNorm ? asset.normScale![1] : 1;
  const szNorm = hasNorm ? asset.normScale![2] : 1;

  let minX = Number.POSITIVE_INFINITY, maxX = Number.NEGATIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY, maxY = Number.NEGATIVE_INFINITY;
  let minZ = Number.POSITIVE_INFINITY, maxZ = Number.NEGATIVE_INFINITY;

  for (let i = 0; i < vCount; i++) {
    const off = i * 9;
    const px = asset.vertices[off]! * sxNorm + ox;
    const py = asset.vertices[off + 1]! * syNorm + oy;
    const pz = asset.vertices[off + 2]! * szNorm + oz;
    if (px < minX) minX = px;
    if (px > maxX) maxX = px;
    if (py < minY) minY = py;
    if (py > maxY) maxY = py;
    if (pz < minZ) minZ = pz;
    if (pz > maxZ) maxZ = pz;

    bindVerts[off] = px;
    bindVerts[off + 1] = py;
    bindVerts[off + 2] = pz;
    bindVerts[off + 3] = asset.vertices[off + 3]!;
    bindVerts[off + 4] = asset.vertices[off + 4]!;
    bindVerts[off + 5] = asset.vertices[off + 5]!;
    bindVerts[off + 6] = asset.vertices[off + 6]!;
    bindVerts[off + 7] = asset.vertices[off + 7]!;
    bindVerts[off + 8] = asset.vertices[off + 8]!;
  }

  if (!Number.isFinite(minX)) {
    minX = -0.5; maxX = 0.5;
    minY = 0; maxY = 1;
    minZ = -0.5; maxZ = 0.5;
  }

  const bounds: BoundingBox3 = {
    min: [minX, minY, minZ],
    max: [maxX, maxY, maxZ],
  };
  const cx = (minX + maxX) * 0.5;
  const cz = (minZ + maxZ) * 0.5;
  const spanX = Math.max(maxX - minX, 1e-4);
  const spanY = Math.max(maxY - minY, 1e-4);
  const spanZ = Math.max(maxZ - minZ, 1e-4);

  const bones = customBones && customBones.length > 0
    ? customBones
    : getPresetBoneSpecs(preset, bounds);
  const jointCount = bones.length;
  // Nodes 0..jointCount-1 are skeleton joints; node `jointCount` is the skinned mesh root node.
  const meshNodeIdx = jointCount;
  const nodeCount = jointCount + 1;

  const parents = new Int32Array(nodeCount);
  parents.fill(-1);
  const restTranslations = new Float32Array(nodeCount * 3);
  const restRotations = new Float32Array(nodeCount * 4);
  const restScales = new Float32Array(nodeCount * 3);

  for (let i = 0; i < nodeCount; i++) {
    restRotations[i * 4 + 3] = 1;
    restScales[i * 3] = 1;
    restScales[i * 3 + 1] = 1;
    restScales[i * 3 + 2] = 1;
  }

  for (let j = 0; j < jointCount; j++) {
    const b = bones[j]!;
    parents[j] = b.parent >= 0 && b.parent < jointCount ? b.parent : -1;
    restTranslations[j * 3] = b.offset[0];
    restTranslations[j * 3 + 1] = b.offset[1];
    restTranslations[j * 3 + 2] = b.offset[2];
  }

  // Topological sort (parents always before children)
  const visited = new Uint8Array(nodeCount);
  const topoList: number[] = [];
  const visitTopo = (i: number): void => {
    if (visited[i]) return;
    const p = parents[i]!;
    if (p >= 0 && !visited[p]) visitTopo(p);
    visited[i] = 1;
    topoList.push(i);
  };
  for (let i = 0; i < nodeCount; i++) visitTopo(i);

  const hierarchy: GltfNodeHierarchy = {
    parents,
    topoOrder: new Int32Array(topoList),
    restTranslations,
    restRotations,
    restScales,
  };

  // Compute rest world matrices and exact inverse bind matrices.
  const restWorlds = new Float32Array(nodeCount * 16);
  const localMat = new Float32Array(16);
  for (let k = 0; k < topoList.length; k++) {
    const idx = topoList[k]!;
    writeMat4FromTrs(
      localMat,
      [restTranslations[idx * 3]!, restTranslations[idx * 3 + 1]!, restTranslations[idx * 3 + 2]!],
      [restRotations[idx * 4]!, restRotations[idx * 4 + 1]!, restRotations[idx * 4 + 2]!, restRotations[idx * 4 + 3]!],
      [restScales[idx * 3]!, restScales[idx * 3 + 1]!, restScales[idx * 3 + 2]!],
    );
    const p = parents[idx]!;
    if (p >= 0) {
      const pOff = p * 16;
      const oOff = idx * 16;
      for (let c = 0; c < 4; c++) {
        const l0 = localMat[c * 4]!, l1 = localMat[c * 4 + 1]!, l2 = localMat[c * 4 + 2]!, l3 = localMat[c * 4 + 3]!;
        restWorlds[oOff + c * 4] = restWorlds[pOff]! * l0 + restWorlds[pOff + 4]! * l1 + restWorlds[pOff + 8]! * l2 + restWorlds[pOff + 12]! * l3;
        restWorlds[oOff + c * 4 + 1] = restWorlds[pOff + 1]! * l0 + restWorlds[pOff + 5]! * l1 + restWorlds[pOff + 9]! * l2 + restWorlds[pOff + 13]! * l3;
        restWorlds[oOff + c * 4 + 2] = restWorlds[pOff + 2]! * l0 + restWorlds[pOff + 6]! * l1 + restWorlds[pOff + 10]! * l2 + restWorlds[pOff + 14]! * l3;
        restWorlds[oOff + c * 4 + 3] = restWorlds[pOff + 3]! * l0 + restWorlds[pOff + 7]! * l1 + restWorlds[pOff + 11]! * l2 + restWorlds[pOff + 15]! * l3;
      }
    } else {
      restWorlds.set(localMat, idx * 16);
    }
  }

  const inverseBindMatrices = new Float32Array(jointCount * 16);
  const jointWorldPos: Array<[number, number, number]> = [];
  for (let j = 0; j < jointCount; j++) {
    const inv = invertMat4(restWorlds, j * 16);
    inverseBindMatrices.set(inv, j * 16);
    jointWorldPos.push([restWorlds[j * 16 + 12]!, restWorlds[j * 16 + 13]!, restWorlds[j * 16 + 14]!]);
  }

  // Build capsule segments [A, B] per joint for smooth capsule-falloff skinning.
  const childLists: number[][] = Array.from({ length: jointCount }, () => []);
  for (let j = 0; j < jointCount; j++) {
    const p = parents[j]!;
    if (p >= 0 && p < jointCount) childLists[p]!.push(j);
  }
  const segA: Array<[number, number, number]> = [];
  const segB: Array<[number, number, number]> = [];
  for (let j = 0; j < jointCount; j++) {
    const a = jointWorldPos[j]!;
    const name = bones[j]!.name;
    const kids = childLists[j]!;
    let b: [number, number, number];
    if (kids.length > 0) {
      let kx = 0, ky = 0, kz = 0;
      for (const c of kids) {
        kx += jointWorldPos[c]![0];
        ky += jointWorldPos[c]![1];
        kz += jointWorldPos[c]![2];
      }
      b = [kx / kids.length, ky / kids.length, kz / kids.length];
    } else if (name === 'head') {
      b = [a[0], maxY, a[2]];
    } else if (name === 'legL' || name === 'legR') {
      b = [a[0], minY, a[2]];
    } else if (name === 'armL' || name === 'armR') {
      const side = name === 'armL' ? -0.08 * spanX : 0.08 * spanX;
      b = [a[0] + side, Math.max(minY + 0.35 * spanY, a[1] - 0.28 * spanY), a[2]];
    } else if (name === 'wingL') {
      b = [minX, a[1], a[2]];
    } else if (name === 'wingR') {
      b = [maxX, a[1], a[2]];
    } else if (name === 'engine') {
      b = [a[0], a[1], minZ];
    } else {
      const p = parents[j]!;
      if (p >= 0) {
        const pw = jointWorldPos[p]!;
        b = [a[0] + (a[0] - pw[0]) * 0.5, a[1] + (a[1] - pw[1]) * 0.5, a[2] + (a[2] - pw[2]) * 0.5];
      } else {
        b = [a[0], a[1] + 0.2 * spanY, a[2]];
      }
    }
    segA.push(a);
    segB.push(b);
  }

  // Compute normalized 4-bone skinning weights per vertex.
  const skinJoints = new Uint16Array(vCount * 4);
  const skinWeights = new Float32Array(vCount * 4);
  const useRigidParts = !customBones && (preset === 'tank' || preset === 'turret') && jointCount >= 4;
  const startJoint = jointCount > 1 ? 1 : 0; // exclude root when children exist so limbs own weights
  const diag = Math.hypot(spanX, spanY, spanZ) || 1;
  const eps = diag * 0.03;

  const scores = new Float64Array(jointCount);
  const topIdx = new Int32Array(4);
  const topVal = new Float64Array(4);

  for (let i = 0; i < vCount; i++) {
    const off = i * 9;
    const px = bindVerts[off]!;
    const py = bindVerts[off + 1]!;
    const pz = bindVerts[off + 2]!;
    const jOff = i * 4;

    if (useRigidParts) {
      const nx = (px - cx) / spanX;
      const ny = (py - minY) / spanY;
      const nz = (pz - cz) / spanZ;
      let assigned = 1; // hull / base
      if (preset === 'tank') {
        if (ny >= 0.56 && nz > 0.04 && Math.abs(nx) < 0.18) assigned = 3; // barrel
        else if (ny >= 0.53) assigned = 2; // turret
      } else {
        if (ny >= 0.52 && nz > 0.16 && Math.abs(nx) < 0.20) assigned = 3; // barrel
        else if (ny >= 0.46) assigned = 2; // head
      }
      skinJoints[jOff] = assigned;
      skinJoints[jOff + 1] = 0;
      skinJoints[jOff + 2] = 0;
      skinJoints[jOff + 3] = 0;
      skinWeights[jOff] = 1.0;
      skinWeights[jOff + 1] = 0.0;
      skinWeights[jOff + 2] = 0.0;
      skinWeights[jOff + 3] = 0.0;
      continue;
    }

    // Capsule distance falloff across active bones
    for (let j = 0; j < jointCount; j++) scores[j] = 0;
    for (let j = startJoint; j < jointCount; j++) {
      const a = segA[j]!;
      const b = segB[j]!;
      const d2 = pointToSegmentDistSq(px, py, pz, a[0], a[1], a[2], b[0], b[1], b[2]);
      const d = Math.sqrt(d2) + eps;
      scores[j] = 1.0 / (d * d * d * d);
    }

    topIdx.fill(startJoint);
    topVal.fill(0);
    for (let j = startJoint; j < jointCount; j++) {
      const s = scores[j]!;
      if (s <= topVal[3]!) continue;
      let pos = 3;
      while (pos > 0 && s > topVal[pos - 1]!) {
        topVal[pos] = topVal[pos - 1]!;
        topIdx[pos] = topIdx[pos - 1]!;
        pos--;
      }
      topVal[pos] = s;
      topIdx[pos] = j;
    }

    const sum = topVal[0]! + topVal[1]! + topVal[2]! + topVal[3]!;
    if (sum > 0) {
      const w1 = topVal[1]! / sum;
      const w2 = topVal[2]! / sum;
      const w3 = topVal[3]! / sum;
      // Ensure exact 1.0 sum in Float32
      const f1 = Math.fround(w1);
      const f2 = Math.fround(w2);
      const f3 = Math.fround(w3);
      const f0 = Math.fround(1.0 - (f1 + f2 + f3));
      skinJoints[jOff] = topIdx[0]!;
      skinJoints[jOff + 1] = topIdx[1]!;
      skinJoints[jOff + 2] = topIdx[2]!;
      skinJoints[jOff + 3] = topIdx[3]!;
      skinWeights[jOff] = f0;
      skinWeights[jOff + 1] = f1;
      skinWeights[jOff + 2] = f2;
      skinWeights[jOff + 3] = f3;
    } else {
      skinJoints[jOff] = startJoint;
      skinJoints[jOff + 1] = 0;
      skinJoints[jOff + 2] = 0;
      skinJoints[jOff + 3] = 0;
      skinWeights[jOff] = 1.0;
      skinWeights[jOff + 1] = 0.0;
      skinWeights[jOff + 2] = 0.0;
      skinWeights[jOff + 3] = 0.0;
    }
  }

  // Normalized vertices sitting on y=0 in unit box (matching `parseGlbPbrAsset`).
  const normVerts = new Float32Array(vCount * 9);
  for (let i = 0; i < vCount; i++) {
    const off = i * 9;
    normVerts[off] = (bindVerts[off]! - cx) / spanX;
    normVerts[off + 1] = (bindVerts[off + 1]! - minY) / spanY;
    normVerts[off + 2] = (bindVerts[off + 2]! - cz) / spanZ;
    normVerts[off + 3] = bindVerts[off + 3]!;
    normVerts[off + 4] = bindVerts[off + 4]!;
    normVerts[off + 5] = bindVerts[off + 5]!;
    normVerts[off + 6] = bindVerts[off + 6]!;
    normVerts[off + 7] = bindVerts[off + 7]!;
    normVerts[off + 8] = bindVerts[off + 8]!;
  }

  const skin: GltfSkinData = {
    joints: Array.from({ length: jointCount }, (_, i) => i),
    inverseBindMatrices,
    skeleton: 0,
  };

  const animations = synthesizePresetClips(preset, bones, bounds);
  const vertexNodeIndices = new Int32Array(vCount);
  vertexNodeIndices.fill(meshNodeIdx);

  const rigged: PbrMeshAsset = {
    vertices: normVerts,
    indices: asset.indices.slice(),
    material: { ...asset.material },
    submeshes: asset.submeshes?.map((s) => ({ ...s })),
    animations,
    hasUvs: asset.hasUvs,
    skins: [skin],
    skinning: { joints: skinJoints, weights: skinWeights },
    vertexNodeIndices,
    nodeCount,
    hierarchy,
    rawBindVertices: bindVerts,
    normOffset: [cx, minY, cz],
    normScale: [spanX, spanY, spanZ],
  };

  const nodeNames = [...bones.map((b) => b.name), 'SkinnedMesh'];
  rigged.nodeNames = nodeNames;
  markAimedBones(rigged, nodeNames);
  setRecoilTravel(rigged, undefined);
  return rigged;
}

// ---------------------------------------------------------------------------
// Standards-Compliant glTF 2.0 Binary (.glb) Exporter
// ---------------------------------------------------------------------------

interface BufferBuilder {
  chunks: Uint8Array[];
  byteLength: number;
  bufferViews: Array<{ buffer: number; byteOffset: number; byteLength: number; target?: number }>;
  accessors: Array<{
    bufferView: number;
    componentType: number;
    count: number;
    type: string;
    min?: number[];
    max?: number[];
  }>;
}

function appendBufferView(b: BufferBuilder, bytes: Uint8Array, target?: number): number {
  // Align to 4 bytes
  const pad = (4 - (b.byteLength % 4)) % 4;
  if (pad > 0) {
    b.chunks.push(new Uint8Array(pad));
    b.byteLength += pad;
  }
  const byteOffset = b.byteLength;
  b.chunks.push(bytes);
  b.byteLength += bytes.byteLength;
  const view: { buffer: number; byteOffset: number; byteLength: number; target?: number } = {
    buffer: 0,
    byteOffset,
    byteLength: bytes.byteLength,
  };
  if (target !== undefined) view.target = target;
  b.bufferViews.push(view);
  return b.bufferViews.length - 1;
}

function appendFloatAccessor(
  b: BufferBuilder,
  data: Float32Array,
  type: 'SCALAR' | 'VEC2' | 'VEC3' | 'VEC4' | 'MAT4',
  comps: number,
  includeMinMax: boolean,
  target?: number,
): number {
  const raw = new Uint8Array(data.buffer, data.byteOffset, data.byteLength).slice();
  const bv = appendBufferView(b, raw, target);
  const count = data.length / comps;
  const acc: BufferBuilder['accessors'][number] = {
    bufferView: bv,
    componentType: 5126, // FLOAT
    count,
    type,
  };
  if (includeMinMax && count > 0) {
    const min = new Array<number>(comps).fill(Number.POSITIVE_INFINITY);
    const max = new Array<number>(comps).fill(Number.NEGATIVE_INFINITY);
    for (let i = 0; i < count; i++) {
      for (let k = 0; k < comps; k++) {
        const v = data[i * comps + k]!;
        if (v < min[k]!) min[k] = v;
        if (v > max[k]!) max[k] = v;
      }
    }
    acc.min = min;
    acc.max = max;
  }
  b.accessors.push(acc);
  return b.accessors.length - 1;
}

function appendUint16Vec4Accessor(b: BufferBuilder, data: Uint16Array): number {
  const raw = new Uint8Array(data.buffer, data.byteOffset, data.byteLength).slice();
  const bv = appendBufferView(b, raw, 34962);
  b.accessors.push({
    bufferView: bv,
    componentType: 5123, // UNSIGNED_SHORT
    count: data.length / 4,
    type: 'VEC4',
  });
  return b.accessors.length - 1;
}

function appendUint32IndexAccessor(b: BufferBuilder, data: Uint32Array): number {
  const raw = new Uint8Array(data.buffer, data.byteOffset, data.byteLength).slice();
  const bv = appendBufferView(b, raw, 34963);
  b.accessors.push({
    bufferView: bv,
    componentType: 5125, // UNSIGNED_INT
    count: data.length,
    type: 'SCALAR',
  });
  return b.accessors.length - 1;
}

/**
 * The parts of a model without a skeleton, each with the triangles and vertices of its own: what turns
 * with the aim is told by the names of objects, so each part has to be one. Null if it is all hull, or
 * has bones or moving nodes.
 */
function aimedParts(asset: PbrMeshAsset): { name: string; asset: PbrMeshAsset }[] | null {
  if (asset.skins.length > 0 || asset.animations.length > 0 || asset.hierarchy) return null;
  const nameOf = (v: number): string => partName(asset.vertices[v * 9 + 8]!);
  const vCount = asset.vertices.length / 9;
  const names = [...new Set(Array.from(asset.indices, nameOf))].sort();
  if (names.length === 0 || (names.length === 1 && names[0] === partName(0))) return null;
  return names.map((name, n) => {
    // A vertex no triangle uses keeps the bounds of the model; the first part takes those without one
    const own = Array.from({ length: vCount }, (_, v) => v).filter((v) => nameOf(v) === name || (n === 0 && !names.includes(nameOf(v))));
    const slot = new Map(own.map((v, i) => [v, i]));
    const pick = (from: Float32Array): Float32Array => {
      const out = new Float32Array(own.length * 9);
      own.forEach((v, i) => out.set(from.subarray(v * 9, v * 9 + 9), i * 9));
      return out;
    };
    const indices: number[] = [];
    const submeshes = (asset.submeshes ?? [{ firstIndex: 0, indexCount: asset.indices.length, material: asset.material, materialIndex: 0 }]).map((s) => {
      const firstIndex = indices.length;
      for (let i = s.firstIndex; i < s.firstIndex + s.indexCount; i += 3) {
        if (slot.has(asset.indices[i]!)) for (let k = 0; k < 3; k++) indices.push(slot.get(asset.indices[i + k]!)!);
      }
      return { ...s, firstIndex, indexCount: indices.length - firstIndex };
    });
    return {
      name,
      asset: { ...asset, vertices: pick(asset.vertices), rawBindVertices: asset.rawBindVertices && pick(asset.rawBindVertices), indices: Uint32Array.from(indices), submeshes },
    };
  });
}

/** Writes the geometry of `asset` and returns its glTF primitives. */
function appendPrimitives(builder: BufferBuilder, asset: PbrMeshAsset, multiMaterial: readonly PbrSubmesh[] | null): Array<Record<string, unknown>> {
  const vCount = asset.vertices.length / 9;
  const src = asset.rawBindVertices ?? asset.vertices;

  const positions = new Float32Array(vCount * 3);
  const normals = new Float32Array(vCount * 3);
  const uvs = new Float32Array(vCount * 2);

  for (let i = 0; i < vCount; i++) {
    const off = i * 9;
    positions[i * 3] = src[off]!;
    positions[i * 3 + 1] = src[off + 1]!;
    positions[i * 3 + 2] = src[off + 2]!;
    normals[i * 3] = src[off + 3]!;
    normals[i * 3 + 1] = src[off + 4]!;
    normals[i * 3 + 2] = src[off + 5]!;
    uvs[i * 2] = src[off + 6]!;
    uvs[i * 2 + 1] = src[off + 7]!;
  }

  const posAcc = appendFloatAccessor(builder, positions, 'VEC3', 3, true, 34962);
  const normAcc = appendFloatAccessor(builder, normals, 'VEC3', 3, false, 34962);
  const uvAcc = appendFloatAccessor(builder, uvs, 'VEC2', 2, false, 34962);

  const attributes: Record<string, number> = {
    POSITION: posAcc,
    NORMAL: normAcc,
    TEXCOORD_0: uvAcc,
  };

  if (asset.skinning && asset.skinning.joints.length >= vCount * 4 && asset.skinning.weights.length >= vCount * 4) {
    attributes.JOINTS_0 = appendUint16Vec4Accessor(builder, asset.skinning.joints.subarray(0, vCount * 4));
    attributes.WEIGHTS_0 = appendFloatAccessor(builder, asset.skinning.weights.subarray(0, vCount * 4), 'VEC4', 4, false, 34962);
  }

  // Every submesh writes its material, so material indices agree between the LODs of one unit, but
  // one with no triangles left writes no primitive. The primitives share one set of vertices.
  return multiMaterial
    ? multiMaterial.flatMap((s, material) => {
        if (s.indexCount === 0) return [];
        const range = asset.indices.subarray(s.firstIndex, s.firstIndex + s.indexCount);
        return [{ attributes, indices: appendUint32IndexAccessor(builder, range), material, mode: 4 }];
      })
    : [{ attributes, indices: appendUint32IndexAccessor(builder, asset.indices), material: 0, mode: 4 }];
}

export function exportRiggedGlb(asset: PbrMeshAsset): Uint8Array {
  const builder: BufferBuilder = {
    chunks: [],
    byteLength: 0,
    bufferViews: [],
    accessors: [],
  };

  const multiMaterial = asset.submeshes && asset.submeshes.length > 1 ? asset.submeshes : null;
  const parts = aimedParts(asset);
  const meshes = parts
    ? parts.map((part) => ({ name: part.name, primitives: appendPrimitives(builder, part.asset, multiMaterial && part.asset.submeshes!) }))
    : [{ name: 'RiggedMesh', primitives: appendPrimitives(builder, asset, multiMaterial) }];

  // Materials & optional embedded PBR textures
  const images: Array<{ bufferView: number; mimeType: string }> = [];
  const textures: Array<{ source?: number; extensions?: { KHR_texture_basisu: { source: number } } }> = [];
  const textureByBytes = new Map<Uint8Array, number>();
  const addTex = (bytes?: Uint8Array, mimeType = 'image/png'): { index: number } | undefined => {
    if (!bytes || bytes.byteLength === 0) return undefined;
    const known = textureByBytes.get(bytes);
    if (known !== undefined) return { index: known };
    const bv = appendBufferView(builder, bytes.slice());
    const imgIdx = images.length;
    images.push({ bufferView: bv, mimeType });
    const texIdx = textures.length;
    textures.push(mimeType === KTX2_MIME ? { extensions: { KHR_texture_basisu: { source: imgIdx } } } : { source: imgIdx });
    textureByBytes.set(bytes, texIdx);
    return { index: texIdx };
  };

  const buildMaterial = (mat: PbrMaterialData, name: string): Record<string, unknown> => {
    const pbrMr: Record<string, unknown> = {
      baseColorFactor: [...mat.baseColorFactor],
      metallicFactor: mat.metallicFactor,
      roughnessFactor: mat.roughnessFactor,
    };
    const albedoRef = addTex(mat.albedoImageBytes, mat.albedoMimeType);
    if (albedoRef) pbrMr.baseColorTexture = albedoRef;
    const mrRef = addTex(mat.metallicRoughnessImageBytes, mat.metallicRoughnessMimeType);
    if (mrRef) pbrMr.metallicRoughnessTexture = mrRef;

    const matObj: Record<string, unknown> = { name, pbrMetallicRoughness: pbrMr };
    if (mrRef && mat.occlusionStrength) matObj.occlusionTexture = { ...mrRef, strength: mat.occlusionStrength };
    const normRef = addTex(mat.normalImageBytes, mat.normalMimeType);
    if (normRef) matObj.normalTexture = normRef;
    const emisRef = addTex(mat.emissiveImageBytes, mat.emissiveMimeType);
    if (emisRef) matObj.emissiveTexture = emisRef;
    if (mat.emissiveFactor.some((v) => v !== 0)) matObj.emissiveFactor = [...mat.emissiveFactor];
    if (mat.teamColor) matObj.extras = { teamColor: mat.teamColor };
    return matObj;
  };
  const materials = multiMaterial
    ? multiMaterial.map((s, i) => buildMaterial(s.material, `BloodfrontPBR_${i}`))
    : [buildMaterial(asset.material, 'BloodfrontPBR')];

  // Build glTF nodes from hierarchy (ensuring a dedicated mesh node if skinned)
  const hasSkin = asset.skins.length > 0 && asset.skins[0]!.joints.length > 0;
  const jointSet = new Set<number>(hasSkin ? asset.skins[0]!.joints : []);
  const baseNodeCount = Math.max(asset.nodeCount, hasSkin ? Math.max(...asset.skins[0]!.joints) + 1 : 1);

  // Pick a mesh node that is not a skeleton joint if possible
  let meshNodeIdx = -1;
  for (let i = 0; i < baseNodeCount; i++) {
    if (!jointSet.has(i)) {
      meshNodeIdx = i;
      break;
    }
  }
  const totalNodes = meshNodeIdx >= 0 ? baseNodeCount : baseNodeCount + 1;
  if (meshNodeIdx < 0) meshNodeIdx = baseNodeCount;

  const childMap: number[][] = Array.from({ length: totalNodes }, () => []);
  const rootNodes: number[] = [];
  for (let i = 0; i < totalNodes; i++) {
    const p = asset.hierarchy && i < asset.hierarchy.parents.length ? asset.hierarchy.parents[i]! : -1;
    if (p >= 0 && p < totalNodes && p !== i) {
      childMap[p]!.push(i);
    } else {
      rootNodes.push(i);
    }
  }

  const gltfNodes: Array<Record<string, unknown>> = [];
  for (let i = 0; i < totalNodes; i++) {
    const node: Record<string, unknown> = {
      name: asset.nodeNames?.[i] ?? (i === meshNodeIdx ? 'SkinnedMesh' : `bone_${i}`),
    };
    if (asset.hierarchy && i < asset.hierarchy.parents.length) {
      const restMat = asset.hierarchy.restMatrices?.[i];
      if (restMat) {
        node.matrix = Array.from(restMat);
      } else {
        const tx = asset.hierarchy.restTranslations[i * 3]!;
        const ty = asset.hierarchy.restTranslations[i * 3 + 1]!;
        const tz = asset.hierarchy.restTranslations[i * 3 + 2]!;
        if (tx !== 0 || ty !== 0 || tz !== 0) node.translation = [tx, ty, tz];

        const rx = asset.hierarchy.restRotations[i * 4]!;
        const ry = asset.hierarchy.restRotations[i * 4 + 1]!;
        const rz = asset.hierarchy.restRotations[i * 4 + 2]!;
        const rw = asset.hierarchy.restRotations[i * 4 + 3]!;
        if (rx !== 0 || ry !== 0 || rz !== 0 || rw !== 1) node.rotation = [rx, ry, rz, rw];

        const sx = asset.hierarchy.restScales[i * 3]!;
        const sy = asset.hierarchy.restScales[i * 3 + 1]!;
        const sz = asset.hierarchy.restScales[i * 3 + 2]!;
        if (sx !== 1 || sy !== 1 || sz !== 1) node.scale = [sx, sy, sz];
      }
    }
    if (childMap[i]!.length > 0) {
      node.children = childMap[i]!;
    }
    if (i === meshNodeIdx) {
      node.mesh = 0;
      if (hasSkin) node.skin = 0;
      const extras = {
        ...(asset.recoilTravel !== undefined ? { recoil: asset.recoilTravel } : {}),
        ...(asset.groundFeet !== undefined ? { groundFeet: asset.groundFeet } : {}),
      };
      if (Object.keys(extras).length > 0) node.extras = extras;
      if (parts) Object.assign(node, { name: parts[0]!.name });
    }
    gltfNodes.push(node);
  }
  parts?.slice(1).forEach((part, i) => {
    rootNodes.push(gltfNodes.length);
    gltfNodes.push({ name: part.name, mesh: i + 1 });
  });

  // Skins
  const gltfSkins: Array<Record<string, unknown>> = [];
  for (const skin of asset.skins) {
    const ibmAcc = appendFloatAccessor(builder, skin.inverseBindMatrices, 'MAT4', 16, false);
    const skinObj: Record<string, unknown> = {
      name: 'Armature',
      joints: skin.joints.slice(),
      inverseBindMatrices: ibmAcc,
    };
    if (skin.skeleton !== undefined) skinObj.skeleton = skin.skeleton;
    gltfSkins.push(skinObj);
  }

  // Animations
  const gltfAnimations: Array<Record<string, unknown>> = [];
  for (const clip of asset.animations) {
    const samplers: Array<{ input: number; interpolation: string; output: number }> = [];
    const channels: Array<{ sampler: number; target: { node: number; path: string } }> = [];
    for (const track of clip.tracks) {
      if (track.times.length === 0) continue;
      const inputAcc = appendFloatAccessor(builder, track.times, 'SCALAR', 1, true);
      const isRot = track.path === 'rotation';
      const outputAcc = appendFloatAccessor(
        builder,
        track.values,
        isRot ? 'VEC4' : 'VEC3',
        isRot ? 4 : 3,
        false,
      );
      const samplerIdx = samplers.length;
      samplers.push({ input: inputAcc, interpolation: 'LINEAR', output: outputAcc });
      channels.push({ sampler: samplerIdx, target: { node: track.nodeIndex, path: track.path } });
    }
    if (channels.length > 0) {
      gltfAnimations.push({ name: clip.name, samplers, channels, ...(clip.stride === undefined ? {} : { extras: { stride: clip.stride } }) });
    }
  }

  // Pad BIN buffer to 4-byte boundary
  const binPad = (4 - (builder.byteLength % 4)) % 4;
  if (binPad > 0) {
    builder.chunks.push(new Uint8Array(binPad));
    builder.byteLength += binPad;
  }

  const gltfDoc: Record<string, unknown> = {
    asset: { version: '2.0', generator: 'Bloodfront Rigging Pipeline' },
    scene: 0,
    scenes: [{ name: 'Scene', nodes: rootNodes }],
    nodes: gltfNodes,
    meshes,
    materials,
    accessors: builder.accessors,
    bufferViews: builder.bufferViews,
    buffers: [{ byteLength: builder.byteLength }],
  };

  if (images.length > 0) gltfDoc.images = images;
  if (textures.length > 0) gltfDoc.textures = textures;
  if (images.some((i) => i.mimeType === KTX2_MIME)) {
    gltfDoc.extensionsUsed = ['KHR_texture_basisu'];
    gltfDoc.extensionsRequired = ['KHR_texture_basisu'];
  }
  if (gltfSkins.length > 0) gltfDoc.skins = gltfSkins;
  if (gltfAnimations.length > 0) gltfDoc.animations = gltfAnimations;

  const jsonBytes = new TextEncoder().encode(JSON.stringify(gltfDoc));
  const jsonPad = (4 - (jsonBytes.byteLength % 4)) % 4;
  const jsonChunkLen = jsonBytes.byteLength + jsonPad;
  const binChunkLen = builder.byteLength;
  const totalLen = 12 + 8 + jsonChunkLen + 8 + binChunkLen;

  const out = new Uint8Array(totalLen);
  const dv = new DataView(out.buffer);

  // GLB Header
  dv.setUint32(0, GLB_MAGIC, true);
  dv.setUint32(4, GLB_VERSION, true);
  dv.setUint32(8, totalLen, true);

  // JSON Chunk
  dv.setUint32(12, jsonChunkLen, true);
  dv.setUint32(16, CHUNK_JSON, true);
  out.set(jsonBytes, 20);
  for (let i = 0; i < jsonPad; i++) out[20 + jsonBytes.byteLength + i] = 0x20;

  // BIN Chunk
  const binHeaderOff = 20 + jsonChunkLen;
  dv.setUint32(binHeaderOff, binChunkLen, true);
  dv.setUint32(binHeaderOff + 4, CHUNK_BIN, true);
  let writeOff = binHeaderOff + 8;
  for (const chunk of builder.chunks) {
    out.set(chunk, writeOff);
    writeOff += chunk.byteLength;
  }

  return out;
}

// ---------------------------------------------------------------------------
// Procedural Rigged Preset Mesh Generator
// ---------------------------------------------------------------------------

interface MeshBuilder {
  verts: number[];
  indices: number[];
}

function addBox(
  mb: MeshBuilder,
  cx: number, cy: number, cz: number,
  hx: number, hy: number, hz: number,
  partId = 0,
): void {
  const faces: Array<{ n: [number, number, number]; corners: Array<[number, number, number]> }> = [
    { n: [0, 0, 1], corners: [[-hx, -hy, hz], [hx, -hy, hz], [hx, hy, hz], [-hx, hy, hz]] },
    { n: [0, 0, -1], corners: [[hx, -hy, -hz], [-hx, -hy, -hz], [-hx, hy, -hz], [hx, hy, -hz]] },
    { n: [1, 0, 0], corners: [[hx, -hy, hz], [hx, -hy, -hz], [hx, hy, -hz], [hx, hy, hz]] },
    { n: [-1, 0, 0], corners: [[-hx, -hy, -hz], [-hx, -hy, hz], [-hx, hy, hz], [-hx, hy, -hz]] },
    { n: [0, 1, 0], corners: [[-hx, hy, hz], [hx, hy, hz], [hx, hy, -hz], [-hx, hy, -hz]] },
    { n: [0, -1, 0], corners: [[-hx, -hy, -hz], [hx, -hy, -hz], [hx, -hy, hz], [-hx, -hy, hz]] },
  ];
  const uvs: Array<[number, number]> = [[0, 0], [1, 0], [1, 1], [0, 1]];

  for (const f of faces) {
    const base = mb.verts.length / 9;
    for (let i = 0; i < 4; i++) {
      const [dx, dy, dz] = f.corners[i]!;
      const [u, v] = uvs[i]!;
      mb.verts.push(cx + dx, cy + dy, cz + dz, f.n[0], f.n[1], f.n[2], u, v, partId);
    }
    mb.indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
}

function addCylinderZ(
  mb: MeshBuilder,
  cx: number, cy: number, z0: number, z1: number,
  radius: number,
  segments = 10,
  partId = 0,
): void {
  const base = mb.verts.length / 9;
  for (let i = 0; i <= segments; i++) {
    const a = (i / segments) * Math.PI * 2;
    const nx = Math.cos(a);
    const ny = Math.sin(a);
    const u = i / segments;
    mb.verts.push(cx + nx * radius, cy + ny * radius, z0, nx, ny, 0, u, 0, partId);
    mb.verts.push(cx + nx * radius, cy + ny * radius, z1, nx, ny, 0, u, 1, partId);
  }
  for (let i = 0; i < segments; i++) {
    const i0 = base + i * 2;
    mb.indices.push(i0, i0 + 1, i0 + 3, i0, i0 + 3, i0 + 2);
  }
}

function buildPresetRawMesh(preset: RigPreset): PbrMeshAsset {
  const mb: MeshBuilder = { verts: [], indices: [] };
  let baseColor: [number, number, number, number] = [0.68, 0.72, 0.76, 1.0];
  let metallic = 0.45;
  let roughness = 0.48;

  switch (preset) {
    case 'humanoid': {
      baseColor = [0.58, 0.64, 0.70, 1.0];
      // Legs & boots
      addBox(mb, -0.14, 0.24, 0, 0.08, 0.24, 0.09);
      addBox(mb, 0.14, 0.24, 0, 0.08, 0.24, 0.09);
      addBox(mb, -0.14, 0.04, 0.04, 0.09, 0.04, 0.13);
      addBox(mb, 0.14, 0.04, 0.04, 0.09, 0.04, 0.13);
      // Pelvis & torso
      addBox(mb, 0, 0.54, 0, 0.20, 0.09, 0.12);
      addBox(mb, 0, 0.80, 0, 0.23, 0.18, 0.14);
      // Backpack
      addBox(mb, 0, 0.82, -0.17, 0.15, 0.14, 0.06);
      // Arms & shoulders
      addBox(mb, -0.32, 0.88, 0, 0.10, 0.09, 0.10);
      addBox(mb, 0.32, 0.88, 0, 0.10, 0.09, 0.10);
      addBox(mb, -0.33, 0.66, 0.02, 0.07, 0.17, 0.08);
      addBox(mb, 0.33, 0.66, 0.06, 0.07, 0.17, 0.08);
      // Head & visor
      addBox(mb, 0, 1.12, 0, 0.12, 0.13, 0.13);
      addBox(mb, 0, 1.13, 0.11, 0.09, 0.04, 0.04);
      break;
    }

    case 'mech': {
      baseColor = [0.54, 0.58, 0.62, 1.0];
      metallic = 0.65;
      roughness = 0.38;
      // Heavy stomper feet & legs
      addBox(mb, -0.34, 0.07, 0.05, 0.16, 0.07, 0.24);
      addBox(mb, 0.34, 0.07, 0.05, 0.16, 0.07, 0.24);
      addBox(mb, -0.34, 0.42, 0, 0.12, 0.30, 0.14);
      addBox(mb, 0.34, 0.42, 0, 0.12, 0.30, 0.14);
      // Pelvis
      addBox(mb, 0, 0.78, 0, 0.34, 0.12, 0.22);
      // Armored cockpit torso
      addBox(mb, 0, 1.24, 0.02, 0.42, 0.34, 0.34);
      addBox(mb, 0, 1.30, 0.34, 0.24, 0.14, 0.08);
      // Weapon arms
      addBox(mb, -0.62, 1.18, 0.06, 0.16, 0.22, 0.20);
      addBox(mb, 0.62, 1.18, 0.06, 0.16, 0.22, 0.20);
      addCylinderZ(mb, -0.62, 1.12, 0.24, 0.72, 0.055, 8);
      addCylinderZ(mb, 0.62, 1.12, 0.24, 0.72, 0.055, 8);
      break;
    }

    case 'tank': {
      baseColor = [0.46, 0.52, 0.44, 1.0];
      metallic = 0.55;
      roughness = 0.45;
      // Tracks & lower hull (ny < 0.53)
      addBox(mb, -0.58, 0.18, 0, 0.18, 0.18, 0.92);
      addBox(mb, 0.58, 0.18, 0, 0.18, 0.18, 0.92);
      addBox(mb, 0, 0.28, 0, 0.48, 0.20, 0.86);
      // Turret (ny >= 0.53)
      addBox(mb, 0, 0.68, -0.04, 0.38, 0.18, 0.42);
      addBox(mb, 0, 0.88, -0.08, 0.14, 0.05, 0.14);
      // Main cannon barrel (ny >= 0.56 && nz > 0.04 && |nx| < 0.18)
      addCylinderZ(mb, 0, 0.70, 0.36, 1.28, 0.06, 10);
      addBox(mb, 0, 0.70, 1.28, 0.09, 0.08, 0.08);
      break;
    }

    case 'turret': {
      baseColor = [0.56, 0.60, 0.66, 1.0];
      metallic = 0.62;
      roughness = 0.40;
      // Armored base pedestal (ny < 0.46)
      addBox(mb, 0, 0.12, 0, 0.52, 0.12, 0.52);
      addBox(mb, 0, 0.32, 0, 0.34, 0.12, 0.34);
      // Rotating sensor/gun head (ny >= 0.46)
      addBox(mb, 0, 0.68, -0.02, 0.32, 0.22, 0.34);
      addBox(mb, 0, 0.92, -0.06, 0.14, 0.06, 0.14);
      // Twin cannon barrels (ny >= 0.52 && nz > 0.16 && |nx| < 0.20)
      addCylinderZ(mb, -0.10, 0.70, 0.28, 0.98, 0.045, 8);
      addCylinderZ(mb, 0.10, 0.70, 0.28, 0.98, 0.045, 8);
      break;
    }

    case 'ship': {
      baseColor = [0.62, 0.66, 0.74, 1.0];
      metallic = 0.70;
      roughness = 0.32;
      // Fuselage hull & cockpit
      addBox(mb, 0, 0.26, 0.06, 0.22, 0.14, 0.78);
      addBox(mb, 0, 0.24, 0.88, 0.12, 0.08, 0.24);
      addBox(mb, 0, 0.42, 0.22, 0.13, 0.07, 0.24);
      // Port & starboard swept wings
      addBox(mb, -0.64, 0.24, -0.08, 0.44, 0.04, 0.30);
      addBox(mb, 0.64, 0.24, -0.08, 0.44, 0.04, 0.30);
      addBox(mb, -1.04, 0.30, -0.14, 0.04, 0.12, 0.22);
      addBox(mb, 1.04, 0.30, -0.14, 0.04, 0.12, 0.22);
      // Rear thruster engine nacelles
      addCylinderZ(mb, -0.14, 0.24, -0.88, -0.66, 0.09, 10);
      addCylinderZ(mb, 0.14, 0.24, -0.88, -0.66, 0.09, 10);
      break;
    }
  }

  return {
    vertices: new Float32Array(mb.verts),
    indices: new Uint32Array(mb.indices),
    material: {
      baseColorFactor: baseColor,
      metallicFactor: metallic,
      roughnessFactor: roughness,
      emissiveFactor: [0, 0, 0],
    },
    animations: [],
    hasUvs: true,
    skins: [],
    nodeCount: 1,
  };
}

export function generateRiggedPresetGlb(preset: RigPreset): Uint8Array {
  const rawMesh = buildPresetRawMesh(preset);
  const rigged = autoRigAsset(rawMesh, preset);
  return exportRiggedGlb(rigged);
}

// ---------------------------------------------------------------------------
// 3D Skeleton Gizmo Line Builder (7 floats/vert: [x, y, z, r, g, b, a])
// ---------------------------------------------------------------------------

function pushOverlayLine(
  out: number[],
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
  r: number, g: number, b: number, a: number,
): void {
  out.push(ax, ay, az, r, g, b, a, bx, by, bz, r, g, b, a);
}

export function buildSkeletonGizmoLines(
  asset: PbrMeshAsset,
  timeSec: number,
  worldPos: [number, number, number],
  scale: number,
  clipName?: string,
  yaw = 0,
): Float32Array {
  const trsPose = new Map<number, NodeTrsTransform>();
  if (asset.animations.length > 0) {
    let clip = asset.animations[0]!;
    if (clipName) {
      const target = clipName.toLowerCase();
      const found = asset.animations.find((c) => c.name.toLowerCase() === target);
      if (found) clip = found;
    }
    sampleAnimationClip(clip, timeSec, trsPose);
  }

  const worlds = computeNodeWorldMatrices(asset, trsPose);
  const jointIndices = asset.skins[0]?.joints.length
    ? asset.skins[0]!.joints
    : Array.from({ length: Math.max(asset.nodeCount, 1) }, (_, i) => i);
  const jointSet = new Set<number>(jointIndices);

  const hasNorm = Boolean(asset.normOffset && asset.normScale);
  const ox = hasNorm ? asset.normOffset![0] : 0;
  const oy = hasNorm ? asset.normOffset![1] : 0;
  const oz = hasNorm ? asset.normOffset![2] : 0;
  const uniformSpan = hasNorm
    ? Math.max(asset.normScale![0], asset.normScale![1], asset.normScale![2], 1e-4)
    : 1;
  const invSpan = 1 / uniformSpan;
  const cy = Math.cos(yaw);
  const sy = Math.sin(yaw);

  const toScene = (nodeIdx: number): [number, number, number] => {
    const mOff = nodeIdx * 16;
    const lx = (worlds[mOff + 12]! - ox) * invSpan * scale;
    const ly = (worlds[mOff + 13]! - oy) * invSpan * scale;
    const lz = (worlds[mOff + 14]! - oz) * invSpan * scale;
    return [
      worldPos[0] + lx * cy + lz * sy,
      worldPos[1] + ly,
      worldPos[2] - lx * sy + lz * cy,
    ];
  };

  const verts: number[] = [];
  const scenePositions = new Map<number, [number, number, number]>();
  for (const j of jointIndices) {
    scenePositions.set(j, toScene(j));
  }

  // Cyan bone links from every child joint to its parent joint
  const hierarchy = asset.hierarchy;
  if (hierarchy) {
    for (const j of jointIndices) {
      const p = j < hierarchy.parents.length ? hierarchy.parents[j]! : -1;
      if (p >= 0 && jointSet.has(p)) {
        const a = scenePositions.get(p)!;
        const b = scenePositions.get(j)!;
        pushOverlayLine(verts, a[0], a[1], a[2], b[0], b[1], b[2], 0.15, 0.92, 1.0, 0.95);
      }
    }
  }

  // Amber 3D octahedron diamond markers at each joint
  const r = Math.max(0.032 * scale, 0.015);
  for (const j of jointIndices) {
    const [x, y, z] = scenePositions.get(j)!;
    // Equatorial diamond
    pushOverlayLine(verts, x + r, y, z, x, y, z + r, 1.0, 0.72, 0.15, 1.0);
    pushOverlayLine(verts, x, y, z + r, x - r, y, z, 1.0, 0.72, 0.15, 1.0);
    pushOverlayLine(verts, x - r, y, z, x, y, z - r, 1.0, 0.72, 0.15, 1.0);
    pushOverlayLine(verts, x, y, z - r, x + r, y, z, 1.0, 0.72, 0.15, 1.0);
    // Upper pyramid edges
    pushOverlayLine(verts, x, y + r, z, x + r, y, z, 1.0, 0.72, 0.15, 1.0);
    pushOverlayLine(verts, x, y + r, z, x - r, y, z, 1.0, 0.72, 0.15, 1.0);
    pushOverlayLine(verts, x, y + r, z, x, y, z + r, 1.0, 0.72, 0.15, 1.0);
    pushOverlayLine(verts, x, y + r, z, x, y, z - r, 1.0, 0.72, 0.15, 1.0);
    // Lower pyramid edges
    pushOverlayLine(verts, x, y - r, z, x + r, y, z, 1.0, 0.72, 0.15, 1.0);
    pushOverlayLine(verts, x, y - r, z, x - r, y, z, 1.0, 0.72, 0.15, 1.0);
    pushOverlayLine(verts, x, y - r, z, x, y, z + r, 1.0, 0.72, 0.15, 1.0);
    pushOverlayLine(verts, x, y - r, z, x, y, z - r, 1.0, 0.72, 0.15, 1.0);
  }

  return new Float32Array(verts);
}

// ---------------------------------------------------------------------------
// GLB Rig Inspection Helper
// ---------------------------------------------------------------------------

export function inspectGlbRig(buffer: ArrayBuffer, parsed: PbrMeshAsset): GlbRigSummary {
  const dv = new DataView(buffer);
  const boneNames: string[] = [];
  if (dv.byteLength >= 20 && dv.getUint32(0, true) === GLB_MAGIC) {
    let off = 12;
    while (off + 8 <= dv.byteLength) {
      const len = dv.getUint32(off, true);
      const type = dv.getUint32(off + 4, true);
      if (off + 8 + len > dv.byteLength) break;
      if (type === CHUNK_JSON) {
        const doc = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, off + 8, len))) as {
          nodes?: Array<{ name?: string }>;
          skins?: Array<{ joints?: number[] }>;
        };
        const joints = doc.skins?.[0]?.joints ?? [];
        if (joints.length > 0 && doc.nodes) {
          for (const j of joints) {
            boneNames.push(doc.nodes[j]?.name ?? `bone_${j}`);
          }
        } else if (doc.nodes) {
          for (let i = 0; i < doc.nodes.length; i++) {
            boneNames.push(doc.nodes[i]?.name ?? `node_${i}`);
          }
        }
        break;
      }
      off += 8 + len;
    }
  }

  const skinJoints = parsed.skins[0]?.joints.length ?? 0;
  return {
    vertices: parsed.vertices.length / 9,
    triangles: Math.floor(parsed.indices.length / 3),
    nodeCount: parsed.nodeCount,
    boneCount: skinJoints,
    boneNames: boneNames.length > 0 ? boneNames : getAssetBoneNames(parsed),
    skinJoints,
    hasSkinning: Boolean(parsed.skinning && skinJoints > 0),
    clips: parsed.animations.map((c) => ({
      name: c.name,
      duration: c.duration,
      tracks: c.tracks.length,
    })),
  };
}
