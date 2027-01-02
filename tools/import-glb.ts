#!/usr/bin/env bun
/**
 * Generic glTF 2.0 (`.glb`) -> Bloodfront importer: turns any `.glb` (Blender, Mixamo, asset packs,
 * or 3D generators) into a 3-tier LOD set plus a `manifest.json` entry. See `HELP` below for usage.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import type { AssetManifest } from '../hosts/web/src/assets';
import { MESHOPT, loadMeshoptDecoder } from '../hosts/web/src/gltf_compression';
import { CANONICAL_CLIPS, type CanonicalClip, matchCanonicalClips } from '../hosts/web/src/clips';
import {
  type GltfAnimationClip,
  type GltfNodeHierarchy,
  type PbrMaterialData,
  type PbrMeshAsset,
  computeNodeWorldMatrices,
  evaluateSkinnedVertices,
  invertAffine,
  parseGlbPbrAsset,
} from '../hosts/web/src/gltf_pbr';
import { PART_BARREL } from '../hosts/web/src/parts';
import {
  RIG_PRESETS,
  type RigPreset,
  autoRigAsset,
  exportRiggedGlb,
  inspectGlbRig,
} from '../hosts/web/src/rigging';
import { compressGlb, loadCompressor } from './compress-glb';
import { formatBytes } from './glb-memory';

const HELP = `Usage:
  bloodfront import-glb <input.glb> --name <unit_key> --out-dir <dir>
    [--manifest <manifest.json>]           (default: <out-dir>/manifest.json; merged if it exists)
    [--budget infantry|vehicle|hero]       (LOD0 triangles: 3500 | 10000 | 35000; default vehicle)
    [--max-tris <N>]                       (override the LOD0 budget)
    [--lod1-tris <N>]                      (default: min(1200, 25% of LOD0))
    [--lod2-tris <N>]                      (default: 160)
    [--preset humanoid|mech|tank|turret|ship]  (auto-rig if the input has no skeleton or clips)
    [--strict]                             (exit 1, writing nothing, if LOD0 is over budget)
    [--compress]                           (meshopt geometry and KTX2 textures; needs \`bun install\` in tools/)
    [--json]                               (structured report on stdout)`;

const BUDGETS = { infantry: 3500, vehicle: 10000, hero: 35000 } as const;
type Budget = keyof typeof BUDGETS;

/** Procedural stand-in shown if a mesh fails to load (indices of `buildFallbackMeshGeometry`). */
const BUDGET_FALLBACK_KIND: Record<Budget, number> = { infantry: 1, vehicle: 0, hero: 1 };

const DEFAULT_LOD1_MAX_TRIS = 1200;
const DEFAULT_LOD2_TRIS = 160;
const LOD_DISTANCES: [number, number] = [75, 165];
/** Size of the joint palette in `hosts/web/src/renderer.ts`. */
const MAX_GPU_JOINTS = 64;
const VERTEX_FLOATS = 9;

// ---------------------------------------------------------------------------
// Canonical clip names
// ---------------------------------------------------------------------------

/**
 * Adds `idle`/`walk`/`fire`/`die` aliases for recognised clip names and moves the canonical clips to
 * the front, because clip 0 stands in for any that is missing. Original names are kept.
 */
export function mapCanonicalClips(clips: GltfAnimationClip[]): {
  clips: GltfAnimationClip[];
  mapped: Partial<Record<CanonicalClip, string>>;
} {
  const chosen = matchCanonicalClips(clips);
  const front: GltfAnimationClip[] = [];
  const moved = new Set<number>();
  const mapped: Partial<Record<CanonicalClip, string>> = {};
  for (const canonical of CANONICAL_CLIPS) {
    const index = chosen.get(canonical);
    if (index === undefined) continue;
    const source = clips[index]!;
    mapped[canonical] = source.name;
    // Clip lookup ignores case, so `Idle` needs no second copy.
    if (source.name.toLowerCase() === canonical) {
      front.push(source);
      moved.add(index);
    } else {
      front.push({ ...source, name: canonical });
    }
  }
  return { clips: [...front, ...clips.filter((_, i) => !moved.has(i))], mapped };
}

// ---------------------------------------------------------------------------
// Mesh space helpers
// ---------------------------------------------------------------------------

const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

function isIdentity(m: Float32Array): boolean {
  return IDENTITY.every((v, i) => Math.abs(m[i]! - v) < 1e-5);
}

function mulMat4(a: Float32Array, b: Float32Array): Float32Array {
  const out = new Float32Array(16);
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) {
      let sum = 0;
      for (let k = 0; k < 4; k++) sum += a[k * 4 + r]! * b[c * 4 + k]!;
      out[c * 4 + r] = sum;
    }
  }
  return out;
}

function transformVertex(verts: Float32Array, off: number, m: Float32Array): void {
  const px = verts[off]!, py = verts[off + 1]!, pz = verts[off + 2]!;
  const nx = verts[off + 3]!, ny = verts[off + 4]!, nz = verts[off + 5]!;
  const n = [0, 1, 2].map((r) => m[r]! * nx + m[r + 4]! * ny + m[r + 8]! * nz);
  const len = Math.hypot(n[0]!, n[1]!, n[2]!) || 1;
  for (let r = 0; r < 3; r++) {
    verts[off + r] = m[r]! * px + m[r + 4]! * py + m[r + 8]! * pz + m[r + 12]!;
    verts[off + 3 + r] = n[r]! / len;
  }
}

/** Undoes the parser's unit-box normalization, giving rest-pose positions in model units. */
function toModelSpace(asset: PbrMeshAsset, normalized = asset.vertices): Float32Array {
  const out = normalized.slice();
  const offset = asset.normOffset ?? [0, 0, 0];
  const scale = asset.normScale ?? [1, 1, 1];
  for (let i = 0; i < out.length; i += VERTEX_FLOATS) {
    for (let k = 0; k < 3; k++) out[i + k] = out[i + k]! * scale[k]! + offset[k]!;
  }
  return out;
}

/** Sets model-space vertices and the unit-box normalization `parseGlbPbrAsset` would derive from them. */
function withModelVertices(asset: PbrMeshAsset, verts: Float32Array): PbrMeshAsset {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < verts.length; i += VERTEX_FLOATS) {
    for (let k = 0; k < 3; k++) {
      min[k] = Math.min(min[k]!, verts[i + k]!);
      max[k] = Math.max(max[k]!, verts[i + k]!);
    }
  }
  const normScale = min.map((lo, k) => Math.max(max[k]! - lo, 1e-4)) as [number, number, number];
  const normOffset: [number, number, number] = [(min[0]! + max[0]!) / 2, min[1]!, (min[2]! + max[2]!) / 2];
  const vertices = verts.slice();
  for (let i = 0; i < vertices.length; i += VERTEX_FLOATS) {
    for (let k = 0; k < 3; k++) vertices[i + k] = (vertices[i + k]! - normOffset[k]!) / normScale[k]!;
  }
  return { ...asset, vertices, rawBindVertices: verts, normOffset, normScale };
}

function makeStatic(asset: PbrMeshAsset, modelVertices: Float32Array): PbrMeshAsset {
  return withModelVertices(
    { ...asset, animations: [], skins: [], skinning: undefined, vertexNodeIndices: undefined, hierarchy: undefined, nodeCount: 1, nodeNames: undefined },
    modelVertices,
  );
}

/** Inserts an identity node at index 0. `exportRiggedGlb` puts the mesh on the first node that is not a joint. */
function prependIdentityNode(asset: PbrMeshAsset): PbrMeshAsset {
  const h = asset.hierarchy!;
  const shift = (i: number): number => i + 1;
  const hierarchy: GltfNodeHierarchy = {
    parents: Int32Array.from([-1, ...Array.from(h.parents, (p) => (p < 0 ? -1 : p + 1))]),
    topoOrder: Int32Array.from([0, ...Array.from(h.topoOrder, shift)]),
    restTranslations: Float32Array.from([0, 0, 0, ...h.restTranslations]),
    restRotations: Float32Array.from([0, 0, 0, 1, ...h.restRotations]),
    restScales: Float32Array.from([1, 1, 1, ...h.restScales]),
    restMatrices: h.restMatrices ? [null, ...h.restMatrices] : undefined,
  };
  return {
    ...asset,
    hierarchy,
    nodeCount: asset.nodeCount + 1,
    nodeNames: asset.nodeNames && [undefined, ...asset.nodeNames],
    turretNode: asset.turretNode === undefined ? undefined : asset.turretNode + 1,
    skins: asset.skins.map((s) => ({
      ...s,
      joints: s.joints.map(shift),
      skeleton: s.skeleton === undefined ? undefined : s.skeleton + 1,
    })),
    animations: asset.animations.map((c) => ({
      ...c,
      tracks: c.tracks.map((t) => ({ ...t, nodeIndex: t.nodeIndex + 1 })),
    })),
  };
}

/**
 * Rewrites a parsed GLB as one mesh in rest-pose model space, the only layout `exportRiggedGlb` can
 * write without moving parts. Meshes that hang rigidly on a node (`rigidNodes`: eyes on a head bone,
 * wheels of an animated cart) become skinned to that node, so they still follow the animation.
 */
function flattenAsset(asset: PbrMeshAsset, rigidNodes: ReadonlySet<number>): PbrMeshAsset {
  const hasSkin = Boolean(asset.skinning && asset.skins[0]?.joints.length);
  if (!asset.hierarchy || (!hasSkin && asset.animations.length === 0)) {
    return makeStatic(asset, toModelSpace(asset));
  }

  const vCount = asset.vertices.length / VERTEX_FLOATS;
  const worlds = computeNodeWorldMatrices(asset, new Map());
  const worldOf = (node: number): Float32Array => worlds.slice(node * 16, node * 16 + 16);
  const verts: Float32Array = asset.rawBindVertices!.slice();
  const jointIds = hasSkin ? Uint16Array.from(asset.skinning!.joints) : new Uint16Array(vCount * 4);
  const weights = hasSkin ? asset.skinning!.weights.slice() : new Float32Array(vCount * 4);
  const joints = hasSkin ? asset.skins[0]!.joints.slice() : [];
  const ibms: Float32Array[] = joints.map((_, j) => asset.skins[0]!.inverseBindMatrices.slice(j * 16, j * 16 + 16));
  const isRigid = (v: number): boolean => !hasSkin || rigidNodes.has(asset.vertexNodeIndices![v]!);

  // `world * inverseBind` takes skinned vertices to their rest pose. Folding it into both sides keeps
  // every pose identical while putting the vertices in model space.
  const firstSkinned = Array.from({ length: vCount }, (_, v) => v).find((v) => !isRigid(v));
  if (firstSkinned !== undefined) {
    const j = jointIds[firstSkinned * 4]!;
    const toRest = mulMat4(worldOf(joints[j]!), ibms[j]!);
    if (!isIdentity(toRest)) {
      const fromRest = invertAffine(toRest);
      ibms.forEach((m, k) => { ibms[k] = mulMat4(m, fromRest); });
      for (let v = 0; v < vCount; v++) {
        if (!isRigid(v)) transformVertex(verts, v * VERTEX_FLOATS, toRest);
      }
    }
  }

  const rigidJoint = new Map<number, number>();
  for (let v = 0; v < vCount; v++) {
    if (!isRigid(v)) continue;
    const node = asset.vertexNodeIndices![v]!;
    const world = worldOf(node);
    if (!rigidJoint.has(node)) {
      rigidJoint.set(node, joints.length);
      joints.push(node);
      ibms.push(invertAffine(world));
    }
    transformVertex(verts, v * VERTEX_FLOATS, world);
    jointIds.set([rigidJoint.get(node)!, 0, 0, 0], v * 4);
    weights.set([1, 0, 0, 0], v * 4);
  }

  // Over the GPU palette size, drop joints no vertex uses (finger tips, helpers). Their nodes stay.
  let keep = joints.map((_, j) => j);
  if (keep.length > MAX_GPU_JOINTS) {
    const used = new Set<number>();
    for (let k = 0; k < jointIds.length; k++) if (weights[k]! > 0) used.add(jointIds[k]!);
    keep = keep.filter((j) => used.has(j));
    const slot = new Map(keep.map((j, s) => [j, s]));
    for (let k = 0; k < jointIds.length; k++) jointIds[k] = slot.get(jointIds[k]!) ?? 0;
  }

  const inverseBindMatrices = new Float32Array(keep.length * 16);
  keep.forEach((j, s) => inverseBindMatrices.set(ibms[j]!, s * 16));
  const flat = withModelVertices({
    ...asset,
    vertexNodeIndices: undefined,
    skins: [{ joints: keep.map((j) => joints[j]!), inverseBindMatrices, skeleton: asset.skins[0]?.skeleton }],
    skinning: { joints: jointIds, weights },
  }, verts);

  const jointNodes = new Set(flat.skins[0]!.joints);
  const meshNode = Array.from({ length: flat.nodeCount }, (_, i) => i).find((i) => !jointNodes.has(i));
  return meshNode === undefined || isIdentity(worldOf(meshNode)) ? flat : prependIdentityNode(flat);
}

/** Freezes a skinned asset in the first frame of its first clip (`idle`), so far units do not stand in a T-pose. */
function poseAsStatic(asset: PbrMeshAsset): PbrMeshAsset {
  return makeStatic(asset, toModelSpace(asset, evaluateSkinnedVertices(asset, 0)));
}

// ---------------------------------------------------------------------------
// Vertex-clustering decimator
// ---------------------------------------------------------------------------

export function triangleCount(asset: PbrMeshAsset): number {
  return Math.floor(asset.indices.length / 3);
}

/** Labels vertices by connected piece. Pieces split at UV seams, so merging inside one never smears a texture. */
function connectedPieces(indices: Uint32Array, vCount: number): Uint32Array {
  const parent = Uint32Array.from({ length: vCount }, (_, i) => i);
  const find = (i: number): number => {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]!]!;
      i = parent[i]!;
    }
    return i;
  };
  for (let i = 0; i + 2 < indices.length; i += 3) {
    const a = find(indices[i]!);
    parent[find(indices[i + 1]!)] = a;
    parent[find(indices[i + 2]!)] = a;
  }
  return parent.map((_, i) => find(i));
}

function dominantInfluence(weights: Float32Array, v: number): number {
  let best = 0;
  for (let k = 1; k < 4; k++) if (weights[v * 4 + k]! > weights[v * 4 + best]!) best = k;
  return best;
}

/** Copies one vertex's weights, rounded to 1/65536 so that the four sum to exactly 1 in float32. */
function copyExactWeights(src: Float32Array, v: number, dst: Float32Array, at: number): void {
  let sum = 0;
  for (let k = 0; k < 4; k++) sum += src[v * 4 + k]!;
  const top = dominantInfluence(src, v);
  let rest = 1;
  for (let k = 0; k < 4; k++) {
    if (k === top) continue;
    const w = sum > 0 ? Math.round((src[v * 4 + k]! / sum) * 65536) / 65536 : 0;
    dst[at * 4 + k] = w;
    rest -= w;
  }
  dst[at * 4 + top] = rest;
}

function withoutTextures(m: PbrMaterialData): PbrMaterialData {
  return {
    baseColorFactor: m.baseColorFactor,
    metallicFactor: m.metallicFactor,
    roughnessFactor: m.roughnessFactor,
    emissiveFactor: m.emissiveFactor,
  };
}

/**
 * Deterministic vertex-clustering decimation to at most `targetTris` triangles (or as near as the
 * shape allows). Vertices sharing a grid cell, and a dominant bone when skinned or a part (hull, turret,
 * barrel) when not, collapse onto the outermost of them. The bounding box, UVs, materials, skeleton and clips are preserved. `silhouette` drops
 * skinning, clips and textures.
 */
export function decimatePbrAsset(
  asset: PbrMeshAsset,
  targetTris: number,
  options: { silhouette?: boolean } = {},
): PbrMeshAsset {
  const source: PbrMeshAsset = options.silhouette
    ? {
        ...makeStatic(asset, toModelSpace(asset)),
        material: withoutTextures(asset.material),
        submeshes: asset.submeshes?.map((s) => ({ ...s, material: withoutTextures(s.material) })),
      }
    : asset;
  const sourceTris = triangleCount(source);
  if (sourceTris <= targetTris) return source;

  const { indices, skinning } = source;
  const model = toModelSpace(source);
  const vCount = model.length / VERTEX_FLOATS;
  const piece = connectedPieces(indices, vCount);
  const scale = source.normScale ?? [1, 1, 1];
  const span = Math.max(...scale);
  const bounds = withModelVertices(source, model);
  const min = bounds.normOffset!.map((o, k) => (k === 1 ? o : o - bounds.normScale![k]! / 2));
  const center = min.map((lo, k) => lo + bounds.normScale![k]! / 2);

  const reach = new Float64Array(vCount);
  const bone = new Uint16Array(vCount);
  for (let v = 0; v < vCount; v++) {
    const o = v * VERTEX_FLOATS;
    reach[v] = Math.hypot(model[o]! - center[0]!, model[o + 1]! - center[1]!, model[o + 2]! - center[2]!);
    // Hull, turret and barrel stay apart. Part ids differ by a quarter at least, except barrels, which are one part
    if (!skinning) bone[v] = Math.min(model[o + 8]!, PART_BARREL) * 4;
    else bone[v] = skinning.joints[v * 4 + dominantInfluence(skinning.weights, v)]!;
  }

  interface Clustering {
    cluster: Uint32Array;
    /** Outermost source vertex of each cluster. */
    anchor: number[];
    /** Source indices of the surviving triangles, in source order. */
    tris: number[];
    /** Where each surviving triangle starts in the source indices. */
    origins: number[];
  }

  const clusterAt = (resolution: number): Clustering => {
    const ids = new Map<number, number>();
    const cluster = new Uint32Array(vCount);
    const anchor: number[] = [];
    for (let v = 0; v < vCount; v++) {
      let key = bone[v]!;
      for (let k = 0; k < 3; k++) {
        const cell = Math.floor(((model[v * VERTEX_FLOATS + k]! - min[k]!) / span) * resolution);
        key = key * resolution + Math.min(resolution - 1, Math.max(0, cell));
      }
      let id = ids.get(key);
      if (id === undefined) {
        id = anchor.length;
        ids.set(key, id);
        anchor.push(v);
      } else if (reach[v]! > reach[anchor[id]!]!) {
        anchor[id] = v;
      }
      cluster[v] = id;
    }

    const edges = new Map<number, number>();
    const seen = new Set<number>();
    const tris: number[] = [];
    const origins: number[] = [];
    for (let i = 0; i + 2 < indices.length; i += 3) {
      let a = cluster[indices[i]!]!, b = cluster[indices[i + 1]!]!, c = cluster[indices[i + 2]!]!;
      if (a === b || b === c || a === c) continue;
      // Rotate the smallest id first: equal triangles match, opposite windings do not.
      while (a > b || a > c) [a, b, c] = [b, c, a];
      const edgeKey = a * anchor.length + b;
      let edge = edges.get(edgeKey);
      if (edge === undefined) {
        edge = edges.size;
        edges.set(edgeKey, edge);
      }
      const triKey = edge * anchor.length + c;
      if (seen.has(triKey)) continue;
      seen.add(triKey);
      tris.push(indices[i]!, indices[i + 1]!, indices[i + 2]!);
      origins.push(i);
    }
    return { cluster, anchor, tris, origins };
  };

  // Take the finest grid that fits; failing that, the smallest mesh any grid gave.
  let best: Clustering | null = null;
  const consider = (resolution: number): boolean => {
    const next = clusterAt(resolution);
    const count = next.tris.length / 3;
    const fits = count <= targetTris;
    if (count > 0 && count < sourceTris) {
      const held = best ? best.tris.length / 3 : Infinity;
      if (fits ? held > targetTris || count > held : count < held) best = next;
    }
    return fits;
  };
  let lo = 1;
  let hi = 1024;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (consider(mid)) lo = mid;
    else hi = mid;
  }
  // Triangle counts are not strictly monotonic in resolution, so look just past the boundary too.
  for (let r = lo; r < hi + 3; r++) consider(r);

  if (!best) {
    // Already as coarse as any grid (a plain box): give up its smallest triangle.
    const area = (i: number): number => {
      const [a, b, c] = [0, 1, 2].map((k) => model.subarray(indices[i + k]! * VERTEX_FLOATS)) as [Float32Array, Float32Array, Float32Array];
      const u = [0, 1, 2].map((k) => b[k]! - a[k]!), w = [0, 1, 2].map((k) => c[k]! - a[k]!);
      return Math.hypot(u[1]! * w[2]! - u[2]! * w[1]!, u[2]! * w[0]! - u[0]! * w[2]!, u[0]! * w[1]! - u[1]! * w[0]!);
    };
    let drop = 0;
    for (let i = 3; i + 2 < indices.length; i += 3) if (area(i) < area(drop)) drop = i;
    const all = Array.from({ length: vCount }, (_, v) => v);
    const origins = Array.from({ length: sourceTris }, (_, t) => t * 3).filter((i) => i !== drop);
    best = { cluster: Uint32Array.from(all), anchor: all, tris: origins.flatMap((i) => [indices[i]!, indices[i + 1]!, indices[i + 2]!]), origins };
  }
  const { cluster, anchor, tris, origins } = best as Clustering;
  let firstIndex = 0;
  const submeshes = source.submeshes?.map((s) => {
    const kept = origins.filter((i) => i >= s.firstIndex && i < s.firstIndex + s.indexCount).length;
    const range = { ...s, firstIndex, indexCount: kept * 3 };
    firstIndex += range.indexCount;
    return range;
  });

  // One output vertex per (cluster, piece): position and bones come from the cluster, UV from the piece.
  const slots = new Map<number, number>();
  const shape: number[] = [];
  const surface: number[] = [];
  const addVertex = (key: number, shapeVertex: number, surfaceVertex: number): number => {
    const slot = shape.length;
    slots.set(key, slot);
    shape.push(shapeVertex);
    surface.push(surfaceVertex);
    return slot;
  };
  const slotKey = (v: number): number => cluster[v]! * vCount + piece[v]!;
  const outIndices = Uint32Array.from(tris, (v) => slots.get(slotKey(v)) ?? addVertex(slotKey(v), anchor[cluster[v]!]!, v));
  const outTriVertices = shape.length;

  // Extremes lost with a collapsed spike stay as unindexed vertices, so LODs keep one bounding box.
  for (let k = 0; k < 3; k++) {
    for (const sign of [-1, 1]) {
      const at = (v: number): number => sign * model[v * VERTEX_FLOATS + k]!;
      let extreme = 0;
      for (let v = 1; v < vCount; v++) if (at(v) > at(extreme)) extreme = v;
      if (!shape.some((v) => at(v) === at(extreme))) addVertex(-1 - shape.length, extreme, extreme);
    }
  }

  // Average the merged normals of each output vertex.
  const normals = new Float64Array(shape.length * 3);
  const raw = source.rawBindVertices ?? source.vertices;
  const rawNormals = new Float64Array(shape.length * 3);
  for (let v = 0; v < vCount; v++) {
    const slot = slots.get(slotKey(v));
    if (slot === undefined) continue;
    for (let k = 0; k < 3; k++) {
      normals[slot * 3 + k]! += source.vertices[v * VERTEX_FLOATS + 3 + k]!;
      rawNormals[slot * 3 + k]! += raw[v * VERTEX_FLOATS + 3 + k]!;
    }
  }

  const gather = (from: Float32Array, normalSums: Float64Array): Float32Array => {
    const out = new Float32Array(shape.length * VERTEX_FLOATS);
    for (let s = 0; s < shape.length; s++) {
      const o = s * VERTEX_FLOATS;
      const p = shape[s]! * VERTEX_FLOATS;
      const q = surface[s]! * VERTEX_FLOATS;
      out.set(from.subarray(p, p + 3), o);
      out.set(from.subarray(q + 3, q + VERTEX_FLOATS), o + 3);
      const len = Math.hypot(normalSums[s * 3]!, normalSums[s * 3 + 1]!, normalSums[s * 3 + 2]!);
      if (s < outTriVertices && len > 1e-3) {
        for (let k = 0; k < 3; k++) out[o + 3 + k] = normalSums[s * 3 + k]! / len;
      }
    }
    return out;
  };

  let outSkinning: PbrMeshAsset['skinning'];
  if (skinning) {
    outSkinning = { joints: new Uint16Array(shape.length * 4), weights: new Float32Array(shape.length * 4) };
    for (let s = 0; s < shape.length; s++) {
      outSkinning.joints.set(skinning.joints.subarray(shape[s]! * 4, shape[s]! * 4 + 4), s * 4);
      copyExactWeights(skinning.weights, shape[s]!, outSkinning.weights, s);
    }
  }

  return {
    ...source,
    vertices: gather(source.vertices, normals),
    indices: outIndices,
    submeshes,
    skinning: outSkinning,
    vertexNodeIndices: source.vertexNodeIndices && Int32Array.from(shape, (v) => source.vertexNodeIndices![v]!),
    rawBindVertices: source.rawBindVertices && gather(raw, rawNormals),
  };
}

// ---------------------------------------------------------------------------
// Input inspection
// ---------------------------------------------------------------------------

interface GlbJson {
  extensionsRequired?: string[];
  nodes?: Array<{ mesh?: number; skin?: number }>;
  skins?: Array<{ joints: number[] }>;
  meshes?: Array<{ primitives?: Array<{ material?: number }> }>;
  animations?: Array<{ samplers?: Array<{ interpolation?: string }> }>;
}

const READ_EXTENSIONS = [MESHOPT, 'KHR_mesh_quantization', 'KHR_texture_basisu', 'KHR_texture_transform'];

/** Finds what `parseGlbPbrAsset` would silently get wrong, and which mesh nodes have no skin. */
function inspectInput(buffer: ArrayBuffer): { rigidNodes: Set<number>; warnings: string[] } {
  const length = new DataView(buffer).getUint32(12, true);
  const doc = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 20, length))) as GlbJson;
  const warnings: string[] = [];

  const ignored = (doc.extensionsRequired ?? []).filter((e) => !READ_EXTENSIONS.includes(e));
  if (ignored.length > 0) warnings.push(`Ignoring required glTF extensions: ${ignored.join(', ')}`);

  const materials = new Set((doc.meshes ?? []).flatMap((m) => (m.primitives ?? []).map((p) => p.material)));
  if (materials.size > 1) {
    warnings.push(`Input uses ${materials.size} materials. Multi-material LOD0 is supported natively, at one extra draw call per material; bake them into one atlas to save those.`);
  }
  if (new Set((doc.skins ?? []).map((s) => s.joints.join())).size > 1) {
    warnings.push('Input has several different skeletons; only the first is used.');
  }
  if ((doc.animations ?? []).some((a) => a.samplers?.some((s) => s.interpolation === 'CUBICSPLINE'))) {
    warnings.push('CUBICSPLINE animation is not supported and will play wrong; export with linear sampling.');
  }

  const rigidNodes = new Set<number>();
  doc.nodes?.forEach((n, i) => { if (n.mesh !== undefined && n.skin === undefined) rigidNodes.add(i); });
  return { rigidNodes, warnings };
}

// ---------------------------------------------------------------------------
// Manifest & import
// ---------------------------------------------------------------------------

/** Creates `manifestPath` or merges one unit into it, leaving every other entry and field as it was. */
export function updateAssetManifest(
  manifestPath: string,
  name: string,
  files: { lod0: string; lod1: string; lod2: string },
  fallbackKind: number,
): AssetManifest {
  let manifest: AssetManifest = { version: 1, assets: {} };
  if (existsSync(manifestPath)) {
    const existing = JSON.parse(readFileSync(manifestPath, 'utf8')) as AssetManifest | null;
    if (!existing || typeof existing !== 'object' || Array.isArray(existing)) {
      throw new Error(`${manifestPath} is not an asset manifest`);
    }
    manifest = { ...existing, version: existing.version ?? 1, assets: { ...existing.assets } };
  }
  const uri = (file: string): string => relative(dirname(manifestPath), file).split(sep).join('/');
  const lod0 = uri(files.lod0);
  manifest.assets[name] = {
    uri: lod0,
    kind: 'mesh',
    lod: { lod0, lod1: uri(files.lod1), lod2: uri(files.lod2), distances: LOD_DISTANCES },
    fallbackKind,
  };
  mkdirSync(dirname(manifestPath), { recursive: true });
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  return manifest;
}

export interface ImportOptions {
  input: string;
  name: string;
  outDir: string;
  manifest?: string;
  budget?: Budget;
  maxTris?: number;
  lod1Tris?: number;
  lod2Tris?: number;
  preset?: RigPreset;
  strict?: boolean;
  /** For `importAsset`: compress the three files. */
  compress?: boolean;
}

export interface ImportReport {
  name: string;
  lod0: string;
  lod1: string;
  lod2: string;
  tris: { lod0: number; lod1: number; lod2: number };
  bones: number;
  clipsMapped: Partial<Record<CanonicalClip, string>>;
  warnings: string[];
  manifestPath: string;
  /** Bytes of LOD0, LOD1 and LOD2 before and after `--compress`. */
  sizes?: Array<{ plain: number; compressed: number }>;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return Uint8Array.from(bytes).buffer;
}

export function importGlb(options: ImportOptions): ImportReport {
  const budget = options.budget ?? 'vehicle';
  const buffer = toArrayBuffer(readFileSync(options.input));
  const parsed = parseGlbPbrAsset(buffer);
  if (parsed.indices.length < 3) throw new Error('Input has no triangles');
  const { rigidNodes, warnings } = inspectInput(buffer);

  let lod0 = flattenAsset(parsed, rigidNodes);
  const animated = lod0.skins.length > 0 && lod0.animations.length > 0;
  if (options.preset && animated) {
    warnings.push(`--preset ${options.preset} ignored: the input already has a skeleton and clips.`);
  } else if (options.preset) {
    lod0 = autoRigAsset(makeStatic(lod0, toModelSpace(lod0)), options.preset);
  } else if (!animated) {
    warnings.push(`No skeleton with clips: the unit will not animate. Add --preset ${RIG_PRESETS.join('|')} to auto-rig it.`);
  }

  const { clips, mapped } = mapCanonicalClips(lod0.animations);
  // Assigned, not spread: bone names are stored per asset object.
  lod0.animations = clips;
  if (clips.length > 0) {
    const missing = CANONICAL_CLIPS.filter((c) => mapped[c] === undefined);
    if (missing.length > 0) warnings.push(`No clip matches ${missing.join(', ')}; the first clip plays instead.`);
  }

  const bones = lod0.skins[0]?.joints.length ?? 0;
  if (bones > MAX_GPU_JOINTS) {
    warnings.push(`${bones} bones carry weights but the renderer supports ${MAX_GPU_JOINTS}; the rest will not move correctly.`);
  }

  const lod0Tris = triangleCount(lod0);
  const maxTris = options.maxTris ?? BUDGETS[budget];
  if (lod0Tris > maxTris) {
    const message = `LOD0 has ${lod0Tris} triangles, over the limit of ${maxTris}`;
    if (options.strict) throw new Error(message);
    warnings.push(message);
  }

  const lod1Target = options.lod1Tris ?? Math.max(1, Math.min(DEFAULT_LOD1_MAX_TRIS, Math.round(lod0Tris * 0.25)));
  const lod2Target = options.lod2Tris ?? DEFAULT_LOD2_TRIS;
  const lod1 = decimatePbrAsset(lod0, lod1Target);
  const lod2 = decimatePbrAsset(bones > 0 && clips.length > 0 ? poseAsStatic(lod0) : lod0, lod2Target, { silhouette: true });
  for (const [tier, mesh, target] of [['LOD1', lod1, lod1Target], ['LOD2', lod2, lod2Target]] as const) {
    if (triangleCount(mesh) > target) warnings.push(`${tier} could only be reduced to ${triangleCount(mesh)} triangles (target ${target}).`);
  }

  const outDir = resolve(options.outDir);
  const files = {
    lod0: join(outDir, `${options.name}_lod0.glb`),
    lod1: join(outDir, `${options.name}_lod1.glb`),
    lod2: join(outDir, `${options.name}_lod2.glb`),
  };
  mkdirSync(outDir, { recursive: true });
  const tris = { lod0: 0, lod1: 0, lod2: 0 };
  for (const [tier, mesh] of [['lod0', lod0], ['lod1', lod1], ['lod2', lod2]] as const) {
    const glb = exportRiggedGlb(mesh);
    writeFileSync(files[tier], glb);
    const written = toArrayBuffer(glb);
    tris[tier] = inspectGlbRig(written, parseGlbPbrAsset(written)).triangles;
  }

  const manifestPath = resolve(options.manifest ?? join(outDir, 'manifest.json'));
  updateAssetManifest(manifestPath, options.name, files, BUDGET_FALLBACK_KIND[budget]);
  return { name: options.name, ...files, tris, bones, clipsMapped: mapped, warnings, manifestPath };
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

class UsageError extends Error {}

/** `importGlb` for any input, with `--compress` if asked: both need loading what the synchronous one cannot. */
export async function importAsset(options: ImportOptions): Promise<ImportReport> {
  // Before any work, so that a missing encoder writes nothing
  if (options.compress) await loadCompressor();
  if (readFileSync(options.input).includes(MESHOPT)) await loadMeshoptDecoder();
  const report = importGlb(options);
  if (!options.compress) return report;
  const warnings = new Set(report.warnings);
  for (const file of [report.lod0, report.lod1, report.lod2]) {
    const plain = readFileSync(file);
    const packed = await compressGlb(plain);
    writeFileSync(file, packed.bytes);
    for (const w of packed.warnings) warnings.add(w);
    report.sizes = [...(report.sizes ?? []), { plain: plain.byteLength, compressed: packed.bytes.byteLength }];
  }
  return { ...report, warnings: [...warnings] };
}

function parseArgs(args: string[]): ImportOptions {
  const values = new Map<string, string>();
  let input: string | undefined;
  let strict = false;
  let compress = false;
  const valued = ['--name', '--out-dir', '--manifest', '--budget', '--max-tris', '--lod1-tris', '--lod2-tris', '--preset'];
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === '--strict') strict = true;
    else if (a === '--compress') compress = true;
    else if (a === '--json') continue;
    else if (valued.includes(a)) {
      const value = args[++i];
      if (value === undefined || value.startsWith('--')) throw new UsageError(`${a} needs a value`);
      values.set(a, value);
    } else if (!a.startsWith('-') && input === undefined) input = a;
    else throw new UsageError(`Unknown argument: ${a}`);
  }

  const count = (flag: string): number | undefined => {
    const text = values.get(flag);
    if (text === undefined) return undefined;
    const n = Number(text);
    if (!Number.isInteger(n) || n < 1) throw new UsageError(`${flag} must be a positive whole number`);
    return n;
  };
  const choice = <T extends string>(flag: string, allowed: readonly T[]): T | undefined => {
    const text = values.get(flag);
    if (text !== undefined && !(allowed as readonly string[]).includes(text)) {
      throw new UsageError(`${flag} must be one of: ${allowed.join(', ')}`);
    }
    return text as T | undefined;
  };

  const name = values.get('--name');
  const outDir = values.get('--out-dir');
  if (!input || !name || !outDir) throw new UsageError('<input.glb>, --name and --out-dir are required');
  if (!/^[A-Za-z0-9][\w.-]*$/.test(name)) throw new UsageError('--name may only use letters, digits, "_", "-" and "."');
  return {
    input,
    name,
    outDir,
    manifest: values.get('--manifest'),
    budget: choice('--budget', Object.keys(BUDGETS) as Budget[]),
    maxTris: count('--max-tris'),
    lod1Tris: count('--lod1-tris'),
    lod2Tris: count('--lod2-tris'),
    preset: choice('--preset', RIG_PRESETS),
    strict,
    compress,
  };
}

async function main(args: string[]): Promise<number> {
  if (args.includes('--help') || args.includes('-h')) {
    console.log(HELP);
    return 0;
  }
  try {
    const report = await importAsset(parseArgs(args));
    if (args.includes('--json')) {
      console.log(JSON.stringify(report, null, 2));
      return 0;
    }
    const clips = Object.entries(report.clipsMapped).map(([to, from]) => `${from} -> ${to}`);
    console.log(`bloodfront import-glb: ${report.name} OK`);
    console.log(`  triangles: ${report.tris.lod0} / ${report.tris.lod1} / ${report.tris.lod2} (LOD0 / LOD1 / LOD2)`);
    console.log(`  bones:     ${report.bones}`);
    console.log(`  clips:     ${clips.join(', ') || 'none'}`);
    console.log(`  files:     ${report.lod0}\n             ${report.lod1}\n             ${report.lod2}`);
    console.log(`  manifest:  ${report.manifestPath}`);
    if (report.sizes) console.log(`  sizes:     ${report.sizes.map((s) => `${formatBytes(s.plain)} -> ${formatBytes(s.compressed)}`).join(', ')}`);
    for (const w of report.warnings) console.log(`  WARN: ${w}`);
    return 0;
  } catch (err) {
    console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
    if (!(err instanceof UsageError)) return 1;
    console.error(HELP);
    return 2;
  }
}

if (import.meta.main) process.exit(await main(process.argv.slice(2)));
