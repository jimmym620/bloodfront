// Full glTF 2.0 / GLB PBR Asset Loader:
// Supports POSITION, NORMAL, TEXCOORD_0, JOINTS_0, WEIGHTS_0, INDICES,
// PBR metallic-roughness + normal + emissive textures & factors,
// skeletal skins (inverseBindMatrices), node hierarchy transforms,
// and keyframe TRS animation clip evaluation (with quaternion slerp).
// Reads `KHR_mesh_quantization`, `EXT_meshopt_compression` and `KHR_texture_basisu` (KTX2) files.

import { inflateMeshopt, loadMeshoptDecoder, MESHOPT } from './gltf_compression';
import { KTX2_MIME, isKtx2, transcodeInWorker } from './ktx2';
import { markAimedBones, partIdForName, setRecoilTravel } from './parts';

export interface PbrMaterialData {
  baseColorFactor: [number, number, number, number];
  metallicFactor: number;
  roughnessFactor: number;
  emissiveFactor: [number, number, number];
  albedoImageBytes?: Uint8Array;
  albedoMimeType?: string;
  normalImageBytes?: Uint8Array;
  normalMimeType?: string;
  metallicRoughnessImageBytes?: Uint8Array;
  metallicRoughnessMimeType?: string;
  /**
   * How strongly the red of the metallic-roughness picture darkens corners in ambient light, 0 to 1. Set for a
   * glTF material whose `occlusionTexture` is that same picture, as exporters pack them; one of its own is not read.
   */
  occlusionStrength?: number;
  emissiveImageBytes?: Uint8Array;
  emissiveMimeType?: string;
  /**
   * What takes the team's colour, from `extras.teamColor` of the glTF material: `true` for all of it,
   * `'alpha'` for where the base colour texture's alpha is high. Left out, a textured material keeps its own.
   */
  teamColor?: true | 'alpha';
}

/** The run of `PbrMeshAsset.indices` drawn with one material. */
export interface PbrSubmesh {
  firstIndex: number;
  /** 0 when decimation left nothing of this material. */
  indexCount: number;
  material: PbrMaterialData;
  /** Index in the glTF `materials` array, or -1 for geometry without a material. */
  materialIndex: number;
}

export interface GltfAnimationTrack {
  nodeIndex: number;
  path: 'translation' | 'rotation' | 'scale';
  times: Float32Array;
  values: Float32Array;
}

export interface GltfAnimationClip {
  name: string;
  duration: number;
  tracks: GltfAnimationTrack[];
  /** From `extras.stride`: how far one cycle takes the body, in the model's own units. */
  stride?: number;
}

export interface NodeTrsTransform {
  translation: [number, number, number];
  rotation: [number, number, number, number];
  scale: [number, number, number];
  matrix: Float32Array;
  hasTranslation?: boolean;
  hasRotation?: boolean;
  hasScale?: boolean;
}

export interface GltfNodeHierarchy {
  /** Parent node index for each node (-1 for root nodes). */
  parents: Int32Array;
  /** Topological order where every parent appears before its children. */
  topoOrder: Int32Array;
  /** Rest local translation per node (nodeCount * 3). */
  restTranslations: Float32Array;
  /** Rest local rotation quaternion per node (nodeCount * 4). */
  restRotations: Float32Array;
  /** Rest local scale per node (nodeCount * 3). */
  restScales: Float32Array;
  /** Optional explicit rest local 4x4 matrix if the glTF node defined `matrix` directly. */
  restMatrices?: Array<Float32Array | null>;
}

export interface GltfSkinData {
  joints: number[];
  inverseBindMatrices: Float32Array;
  skeleton?: number;
}

export interface GltfSkinningAttributes {
  /** 4 joint indices per vertex */
  joints: Uint16Array;
  /** 4 normalized joint weights per vertex */
  weights: Float32Array;
}

export interface SkinningScratch {
  trsPose: Map<number, NodeTrsTransform>;
  worldMatrices: Float32Array;
  jointMatrices: Float32Array;
}

export interface PbrMeshAsset {
  /** Interleaved 9 floats per vertex: [px, py, pz, nx, ny, nz, u, v, partId] */
  vertices: Float32Array;
  indices: Uint32Array;
  /** The first submesh's material. */
  material: PbrMaterialData;
  /** One per material, covering `indices` in order. Absent on procedurally built assets. */
  submeshes?: PbrSubmesh[];
  animations: GltfAnimationClip[];
  hasUvs: boolean;
  skins: GltfSkinData[];
  skinning?: GltfSkinningAttributes;
  /** Source scene node index per vertex (for rigid node TRS animation) */
  vertexNodeIndices?: Int32Array;
  nodeCount: number;
  /** Names of the nodes, where they have one. */
  nodeNames?: (string | undefined)[];
  /** Scene graph hierarchy and rest local TRS for parent->child world matrix propagation. */
  hierarchy?: GltfNodeHierarchy;
  /** Un-normalized mesh-local bind vertices (9 floats/vertex) for exact skinning/TRS before unit-box normalization. */
  rawBindVertices?: Float32Array;
  /** Unit-box normalization offset `[cx, minY, cz]` applied by `parseGlbPbrAsset`. */
  normOffset?: [number, number, number];
  /** Unit-box normalization scale `[sx, sy, sz]` applied by `parseGlbPbrAsset`. */
  normScale?: [number, number, number];
  /** The node of the bone called `turret`, which the engine turns to the unit's aim. */
  turretNode?: number;
  /** How far its barrels recoil, in the model's own units. Absent without barrels. */
  recoilTravel?: number;
  /** From `extras.groundFeet`: fits the legs to the ground, or never does. */
  groundFeet?: boolean;
}

interface GltfAccessor {
  bufferView?: number;
  byteOffset?: number;
  componentType: number;
  normalized?: boolean;
  count: number;
  type: string;
}

interface GltfBufferView {
  buffer: number;
  byteOffset?: number;
  byteLength: number;
  byteStride?: number;
  extensions?: Parameters<typeof inflateMeshopt>[0][number]['extensions'];
}

interface GltfTextureRef {
  index: number;
  extensions?: { KHR_texture_transform?: { offset?: [number, number]; scale?: [number, number]; rotation?: number } };
}

interface GltfMaterial {
  pbrMetallicRoughness?: {
    baseColorFactor?: [number, number, number, number];
    metallicFactor?: number;
    roughnessFactor?: number;
    baseColorTexture?: GltfTextureRef;
    metallicRoughnessTexture?: GltfTextureRef;
  };
  normalTexture?: GltfTextureRef;
  occlusionTexture?: GltfTextureRef & { strength?: number };
  emissiveTexture?: GltfTextureRef;
  emissiveFactor?: [number, number, number];
  extras?: { teamColor?: unknown };
}

interface GltfNode {
  name?: string;
  mesh?: number;
  skin?: number;
  children?: number[];
  translation?: [number, number, number];
  rotation?: [number, number, number, number];
  scale?: [number, number, number];
  matrix?: number[];
  /**
   * `recoil` on any barrel: how far the barrels recoil, in the model's own units. `groundFeet` on any
   * node: whether the legs are fitted to the ground, instead of only on two-legged walkers.
   */
  extras?: { recoil?: number; groundFeet?: boolean | number };
}

interface GltfSkinDef {
  inverseBindMatrices?: number;
  skeleton?: number;
  joints: number[];
}

interface GltfDoc {
  extensionsUsed?: string[];
  extensionsRequired?: string[];
  accessors?: GltfAccessor[];
  bufferViews?: GltfBufferView[];
  materials?: GltfMaterial[];
  textures?: Array<{ source?: number; extensions?: { KHR_texture_basisu?: { source?: number } } }>;
  images?: Array<{ bufferView?: number; mimeType?: string }>;
  nodes?: GltfNode[];
  skins?: GltfSkinDef[];
  scenes?: Array<{ nodes?: number[] }>;
  scene?: number;
  meshes?: Array<{
    name?: string;
    primitives?: Array<{
      attributes: {
        POSITION?: number;
        NORMAL?: number;
        TEXCOORD_0?: number;
        JOINTS_0?: number;
        WEIGHTS_0?: number;
      };
      indices?: number;
      material?: number;
      mode?: number;
    }>;
  }>;
  animations?: Array<{
    name?: string;
    /** `stride`: how far the body travels in one cycle of the clip, in the model's own units. */
    extras?: { stride?: number };
    samplers: Array<{ input: number; output: number }>;
    channels: Array<{ sampler: number; target: { node?: number; path: string } }>;
  }>;
}

const GLB_MAGIC = 0x46546c67;
const CHUNK_JSON = 0x4e4f534a;
const CHUNK_BIN = 0x004e4942;

function mat4Identity(): Float32Array {
  return new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
}

export function writeMat4FromTrs(
  out: Float32Array,
  t: [number, number, number],
  q: [number, number, number, number],
  s: [number, number, number],
): Float32Array {
  const [x, y, z, w] = q;
  const x2 = x + x, y2 = y + y, z2 = z + z;
  const xx = x * x2, xy = x * y2, xz = x * z2;
  const yy = y * y2, yz = y * z2, zz = z * z2;
  const wx = w * x2, wy = w * y2, wz = w * z2;
  out[0] = (1 - (yy + zz)) * s[0];
  out[1] = (xy + wz) * s[0];
  out[2] = (xz - wy) * s[0];
  out[3] = 0;
  out[4] = (xy - wz) * s[1];
  out[5] = (1 - (xx + zz)) * s[1];
  out[6] = (yz + wx) * s[1];
  out[7] = 0;
  out[8] = (xz + wy) * s[2];
  out[9] = (yz - wx) * s[2];
  out[10] = (1 - (xx + yy)) * s[2];
  out[11] = 0;
  out[12] = t[0];
  out[13] = t[1];
  out[14] = t[2];
  out[15] = 1;
  return out;
}

function mat4FromTrs(
  t: [number, number, number],
  q: [number, number, number, number],
  s: [number, number, number],
): Float32Array {
  return writeMat4FromTrs(new Float32Array(16), t, q, s);
}

function mulMat4Into(
  out: Float32Array,
  outOff: number,
  a: Float32Array,
  aOff: number,
  b: Float32Array,
  bOff: number,
): void {
  const a0 = a[aOff]!, a1 = a[aOff + 1]!, a2 = a[aOff + 2]!, a3 = a[aOff + 3]!;
  const a4 = a[aOff + 4]!, a5 = a[aOff + 5]!, a6 = a[aOff + 6]!, a7 = a[aOff + 7]!;
  const a8 = a[aOff + 8]!, a9 = a[aOff + 9]!, a10 = a[aOff + 10]!, a11 = a[aOff + 11]!;
  const a12 = a[aOff + 12]!, a13 = a[aOff + 13]!, a14 = a[aOff + 14]!, a15 = a[aOff + 15]!;
  for (let c = 0; c < 4; c++) {
    const bc = bOff + c * 4;
    const b0 = b[bc]!, b1 = b[bc + 1]!, b2 = b[bc + 2]!, b3 = b[bc + 3]!;
    const oc = outOff + c * 4;
    out[oc] = a0 * b0 + a4 * b1 + a8 * b2 + a12 * b3;
    out[oc + 1] = a1 * b0 + a5 * b1 + a9 * b2 + a13 * b3;
    out[oc + 2] = a2 * b0 + a6 * b1 + a10 * b2 + a14 * b3;
    out[oc + 3] = a3 * b0 + a7 * b1 + a11 * b2 + a15 * b3;
  }
}

function mulMat4(a: Float32Array, b: Float32Array): Float32Array {
  const out = new Float32Array(16);
  mulMat4Into(out, 0, a, 0, b, 0);
  return out;
}

/** How to read one component of each type, and what a normalized one is divided by. */
const COMPONENTS: Record<number, { bytes: number; max: number; read: (bin: DataView, off: number) => number }> = {
  5120: { bytes: 1, max: 127, read: (bin, off) => bin.getInt8(off) },
  5121: { bytes: 1, max: 255, read: (bin, off) => bin.getUint8(off) },
  5122: { bytes: 2, max: 32767, read: (bin, off) => bin.getInt16(off, true) },
  5123: { bytes: 2, max: 65535, read: (bin, off) => bin.getUint16(off, true) },
  5125: { bytes: 4, max: 4294967295, read: (bin, off) => bin.getUint32(off, true) },
  5126: { bytes: 4, max: 1, read: (bin, off) => bin.getFloat32(off, true) },
};

export function invertAffine(m: Float32Array): Float32Array {
  const [a, b, c, , d, e, f, , g, h, i, , x, y, z] = m as unknown as number[];
  const A = e! * i! - f! * h!, B = f! * g! - d! * i!, C = d! * h! - e! * g!;
  const det = a! * A + b! * B + c! * C;
  if (!Number.isFinite(1 / det)) throw new Error('A node or bone has zero scale in its rest pose');
  const r = [
    A / det, (c! * h! - b! * i!) / det, (b! * f! - c! * e!) / det,
    B / det, (a! * i! - c! * g!) / det, (c! * d! - a! * f!) / det,
    C / det, (b! * g! - a! * h!) / det, (a! * e! - b! * d!) / det,
  ];
  const t = (k: number) => -(r[k]! * x! + r[k + 3]! * y! + r[k + 6]! * z!);
  return new Float32Array([r[0]!, r[1]!, r[2]!, 0, r[3]!, r[4]!, r[5]!, 0, r[6]!, r[7]!, r[8]!, 0, t(0), t(1), t(2), 1]);
}

function readFloats(doc: GltfDoc, bin: DataView, accessorIndex: number, comps: number): Float32Array {
  const acc = doc.accessors?.[accessorIndex];
  if (!acc || acc.bufferView === undefined) throw new Error(`Missing accessor ${accessorIndex}`);
  const bv = doc.bufferViews?.[acc.bufferView];
  if (!bv) throw new Error(`Missing bufferView ${acc.bufferView}`);
  const base = (bv.byteOffset ?? 0) + (acc.byteOffset ?? 0);
  const component = COMPONENTS[acc.componentType];
  if (!component) throw new Error(`Unsupported accessor componentType ${acc.componentType}`);
  const { bytes, max, read } = component;
  const stride = bv.byteStride ?? comps * bytes;
  // Without quantization the only integers are unsigned fractions, with or without the flag
  const quantized = doc.extensionsUsed?.includes('KHR_mesh_quantization') ?? false;
  const normalized = acc.normalized ?? (!quantized && (acc.componentType === 5121 || acc.componentType === 5123));
  const out = new Float32Array(acc.count * comps);
  for (let i = 0; i < acc.count; i++) {
    const off = base + i * stride;
    for (let k = 0; k < comps; k++) {
      const value = read(bin, off + k * bytes);
      out[i * comps + k] = normalized ? Math.max(value / max, -1) : value;
    }
  }
  return out;
}

function readJoints4(doc: GltfDoc, bin: DataView, accessorIndex: number): Uint16Array {
  const acc = doc.accessors?.[accessorIndex];
  if (!acc || acc.bufferView === undefined) throw new Error(`Missing JOINTS_0 accessor ${accessorIndex}`);
  const bv = doc.bufferViews?.[acc.bufferView];
  if (!bv) throw new Error(`Missing JOINTS_0 bufferView ${acc.bufferView}`);
  const base = (bv.byteOffset ?? 0) + (acc.byteOffset ?? 0);
  const compBytes = acc.componentType === 5123 ? 2 : 1;
  const stride = bv.byteStride ?? 4 * compBytes;
  const out = new Uint16Array(acc.count * 4);
  for (let i = 0; i < acc.count; i++) {
    const off = base + i * stride;
    for (let k = 0; k < 4; k++) {
      out[i * 4 + k] = acc.componentType === 5123
        ? bin.getUint16(off + k * 2, true)
        : bin.getUint8(off + k);
    }
  }
  return out;
}

function readIndices(doc: GltfDoc, bin: DataView, accessorIndex: number): Uint32Array {
  const acc = doc.accessors?.[accessorIndex];
  if (!acc || acc.bufferView === undefined) throw new Error(`Missing index accessor ${accessorIndex}`);
  const bv = doc.bufferViews?.[acc.bufferView];
  if (!bv) throw new Error(`Missing index bufferView ${acc.bufferView}`);
  const base = (bv.byteOffset ?? 0) + (acc.byteOffset ?? 0);
  const out = new Uint32Array(acc.count);
  for (let i = 0; i < acc.count; i++) {
    if (acc.componentType === 5121) out[i] = bin.getUint8(base + i);
    else if (acc.componentType === 5123) out[i] = bin.getUint16(base + i * 2, true);
    else if (acc.componentType === 5125) out[i] = bin.getUint32(base + i * 4, true);
    else throw new Error(`Unsupported index componentType ${acc.componentType}`);
  }
  return out;
}

function imageOf(doc: GltfDoc, texIndex: number | undefined): number | undefined {
  const texture = texIndex === undefined ? undefined : doc.textures?.[texIndex];
  return texture?.extensions?.KHR_texture_basisu?.source ?? texture?.source;
}

function extractTextureBytes(
  doc: GltfDoc,
  buffer: ArrayBuffer,
  binOffset: number,
  texIndex: number | undefined,
): { bytes: Uint8Array; mimeType: string } | null {
  const imgIdx = imageOf(doc, texIndex);
  const imgDef = imgIdx !== undefined ? doc.images?.[imgIdx] : undefined;
  if (imgDef?.bufferView === undefined) return null;
  const bv = doc.bufferViews?.[imgDef.bufferView];
  if (!bv) return null;
  return {
    bytes: new Uint8Array(buffer, binOffset + (bv.byteOffset ?? 0), bv.byteLength).slice(),
    mimeType: imgDef.mimeType ?? (doc.textures![texIndex!]!.extensions?.KHR_texture_basisu ? KTX2_MIME : 'image/png'),
  };
}

/**
 * Quantized files (`gltfpack`'s among them) store uv as small integers and scale them back with
 * `KHR_texture_transform` on the textures. There is one uv set here, so it is scaled once, by the first
 * texture's transform; a material's textures share it in such files.
 */
function uvUnpackOf(def: GltfMaterial | undefined): ((u: number, v: number) => [number, number]) | null {
  const pbr = def?.pbrMetallicRoughness;
  const ref = pbr?.baseColorTexture ?? def?.normalTexture ?? pbr?.metallicRoughnessTexture ?? def?.emissiveTexture;
  const transform = ref?.extensions?.KHR_texture_transform;
  if (!transform) return null;
  const { offset = [0, 0], scale = [1, 1], rotation = 0 } = transform;
  const cos = Math.cos(rotation), sin = Math.sin(rotation);
  return (u, v) => [offset[0] + cos * scale[0] * u + sin * scale[1] * v, offset[1] - sin * scale[0] * u + cos * scale[1] * v];
}

/** Extracts material factors and embedded albedo, normal, metallic-roughness and emissive textures. */
function readMaterial(
  def: GltfMaterial | undefined,
  readTexture: (texIndex: number | undefined) => { bytes: Uint8Array; mimeType: string } | null,
  imageIndex: (texIndex: number | undefined) => number | undefined,
): PbrMaterialData {
  const pbr = def?.pbrMetallicRoughness;
  const material: PbrMaterialData = {
    baseColorFactor: pbr?.baseColorFactor ?? [1, 1, 1, 1],
    // glTF's defaults: a file that says nothing means fully metal and fully rough
    metallicFactor: pbr?.metallicFactor ?? 1,
    roughnessFactor: pbr?.roughnessFactor ?? 1,
    emissiveFactor: def?.emissiveFactor ?? [0, 0, 0],
  };
  const albedoTex = readTexture(pbr?.baseColorTexture?.index);
  if (albedoTex) {
    material.albedoImageBytes = albedoTex.bytes;
    material.albedoMimeType = albedoTex.mimeType;
  }
  const normalTex = readTexture(def?.normalTexture?.index);
  if (normalTex) {
    material.normalImageBytes = normalTex.bytes;
    material.normalMimeType = normalTex.mimeType;
  }
  const mrTex = readTexture(pbr?.metallicRoughnessTexture?.index);
  if (mrTex) {
    material.metallicRoughnessImageBytes = mrTex.bytes;
    material.metallicRoughnessMimeType = mrTex.mimeType;
    const occlusion = def?.occlusionTexture;
    if (occlusion && imageIndex(occlusion.index) === imageIndex(pbr!.metallicRoughnessTexture!.index)) {
      material.occlusionStrength = occlusion.strength ?? 1;
    }
  }
  const emissiveTex = readTexture(def?.emissiveTexture?.index);
  if (emissiveTex) {
    material.emissiveImageBytes = emissiveTex.bytes;
    material.emissiveMimeType = emissiveTex.mimeType;
  }
  const teamColor = def?.extras?.teamColor;
  // Blender writes a ticked box as `true` and a whole number as 1
  if (teamColor === true || teamColor === 1) material.teamColor = true;
  else if (teamColor === 'alpha' && albedoTex) material.teamColor = 'alpha';
  return material;
}

/** The JSON and binary chunks of a GLB. */
function readGlbChunks(buffer: ArrayBuffer): { doc: GltfDoc | null; binView: DataView | null; binOffset: number } {
  const dv = new DataView(buffer);
  if (dv.byteLength < 20 || dv.getUint32(0, true) !== GLB_MAGIC) {
    throw new Error('Invalid GLB 2.0 header');
  }
  let doc: GltfDoc | null = null;
  let binView: DataView | null = null;
  let binOffset = 0;
  let off = 12;
  while (off + 8 <= dv.byteLength) {
    const len = dv.getUint32(off, true);
    const type = dv.getUint32(off + 4, true);
    if (off + 8 + len > dv.byteLength) break;
    if (type === CHUNK_JSON) {
      doc = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, off + 8, len))) as GltfDoc;
    } else if (type === CHUNK_BIN) {
      binOffset = off + 8;
      binView = new DataView(buffer, binOffset, len);
    }
    off += 8 + len;
  }
  return { doc, binView, binOffset };
}

/** `parseGlbPbrAsset` for any file: first loads the decoder that a compressed one needs. */
export async function loadGlbPbrAsset(buffer: ArrayBuffer): Promise<PbrMeshAsset> {
  if (readGlbChunks(buffer).doc?.extensionsUsed?.includes(MESHOPT)) await loadMeshoptDecoder();
  return parseGlbPbrAsset(buffer);
}

/**
 * Parses a full glTF 2.0 `.glb` binary asset including node hierarchy transforms,
 * UV coordinates, PBR material properties & textures (albedo, normal, metallic-roughness, emissive),
 * skeletal skinning (`JOINTS_0`, `WEIGHTS_0`, `inverseBindMatrices`), and keyframe TRS animations.
 */
export function parseGlbPbrAsset(buffer: ArrayBuffer): PbrMeshAsset {
  let { doc, binView, binOffset } = readGlbChunks(buffer);
  if (!doc || !binView || !doc.meshes?.length) {
    throw new Error('GLB contains no mesh primitives');
  }
  const meshes = doc.meshes;
  if (doc.extensionsRequired?.includes('KHR_draco_mesh_compression')) {
    throw new Error(`KHR_draco_mesh_compression is not supported; compress with ${MESHOPT} instead (bloodfront import-glb --compress)`);
  }
  if (doc.extensionsUsed?.includes(MESHOPT)) {
    const inflated = inflateMeshopt(doc.bufferViews ?? [], new Uint8Array(buffer, binOffset, binView.byteLength));
    doc = { ...doc, bufferViews: inflated.views };
    buffer = inflated.bin.buffer;
    binOffset = 0;
    binView = new DataView(buffer);
  }

  // Resolve world matrices & build parent->child hierarchy for every node.
  const nodes = doc.nodes ?? [];
  const nodeCount = Math.max(nodes.length, 1);
  const nodeWorlds: Float32Array[] = [];
  const parents = new Int32Array(nodeCount);
  parents.fill(-1);
  const restTranslations = new Float32Array(nodeCount * 3);
  const restRotations = new Float32Array(nodeCount * 4);
  const restScales = new Float32Array(nodeCount * 3);
  const restMatrices: Array<Float32Array | null> = new Array<Float32Array | null>(nodeCount).fill(null);

  for (let i = 0; i < nodeCount; i++) {
    nodeWorlds.push(mat4Identity());
    const n = nodes[i];
    const t = n?.translation ?? [0, 0, 0];
    const r = n?.rotation ?? [0, 0, 0, 1];
    const s = n?.scale ?? [1, 1, 1];
    restTranslations[i * 3] = t[0];
    restTranslations[i * 3 + 1] = t[1];
    restTranslations[i * 3 + 2] = t[2];
    restRotations[i * 4] = r[0];
    restRotations[i * 4 + 1] = r[1];
    restRotations[i * 4 + 2] = r[2];
    restRotations[i * 4 + 3] = r[3];
    restScales[i * 3] = s[0];
    restScales[i * 3 + 1] = s[1];
    restScales[i * 3 + 2] = s[2];
    if (n?.matrix) {
      restMatrices[i] = new Float32Array(n.matrix);
    }
    for (const c of n?.children ?? []) {
      if (c >= 0 && c < nodeCount) parents[c] = i;
    }
  }

  const visited = new Uint8Array(nodeCount);
  const topoList: number[] = [];

  const visitNode = (idx: number, parentWorld: Float32Array): void => {
    if (idx < 0 || idx >= nodeCount || visited[idx]) return;
    visited[idx] = 1;
    topoList.push(idx);
    const n = nodes[idx];
    const local = n?.matrix
      ? new Float32Array(n.matrix)
      : mat4FromTrs(
          n?.translation ?? [0, 0, 0],
          n?.rotation ?? [0, 0, 0, 1],
          n?.scale ?? [1, 1, 1],
        );
    const world = mulMat4(parentWorld, local);
    nodeWorlds[idx] = world;
    for (const c of n?.children ?? []) visitNode(c, world);
  };

  const sceneRoots = doc.scenes?.[doc.scene ?? 0]?.nodes ?? [];
  for (const r of sceneRoots) visitNode(r, mat4Identity());
  for (let i = 0; i < nodeCount; i++) {
    if (!visited[i] && parents[i] === -1) visitNode(i, mat4Identity());
  }
  for (let i = 0; i < nodeCount; i++) {
    if (!visited[i]) visitNode(i, mat4Identity());
  }
  const hierarchy: GltfNodeHierarchy = {
    parents,
    topoOrder: new Int32Array(topoList),
    restTranslations,
    restRotations,
    restScales,
    restMatrices,
  };

  // Collect mesh instances paired with their node index & transform.
  const meshInstances: Array<{ meshIdx: number; nodeIdx: number; world: Float32Array }> = [];
  for (let i = 0; i < nodes.length; i++) {
    if (nodes[i]?.mesh !== undefined) {
      meshInstances.push({ meshIdx: nodes[i]!.mesh!, nodeIdx: i, world: nodeWorlds[i]! });
    }
  }
  if (meshInstances.length === 0) {
    for (let i = 0; i < meshes.length; i++) {
      meshInstances.push({ meshIdx: i, nodeIdx: 0, world: mat4Identity() });
    }
  }

  const rawVerts: number[] = [];
  const rawBindVerts: number[] = [];
  /** Triangle indices per glTF material index, -1 for primitives without one. */
  const indicesByMaterial = new Map<number, number[]>();
  const rawVertexNodes: number[] = [];
  const rawJoints: number[] = [];
  const rawWeights: number[] = [];
  let hasSkinning = false;

  const inverseBindsOf = (skin: GltfSkinDef): Float32Array => {
    if (skin.inverseBindMatrices !== undefined) return readFloats(doc!, binView!, skin.inverseBindMatrices, 16);
    const identities = new Float32Array(skin.joints.length * 16);
    for (let j = 0; j < skin.joints.length; j++) identities.set(mat4Identity(), j * 16);
    return identities;
  };
  // Quantized files fold the scale that unpacks skinned positions into the inverse bind matrices. This is
  // the way from the stored positions to the rest pose, taken out again so that they read like any others.
  const unpackOf = (skin: GltfSkinDef): Float32Array =>
    mulMat4(nodeWorlds[skin.joints[0]!]!, inverseBindsOf(skin).subarray(0, 16));
  let unpacked = false;

  let minX = Number.POSITIVE_INFINITY, maxX = Number.NEGATIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY, maxY = Number.NEGATIVE_INFINITY;
  let minZ = Number.POSITIVE_INFINITY, maxZ = Number.NEGATIVE_INFINITY;
  let hasUvs = false;

  for (const inst of meshInstances) {
    const mesh = meshes[inst.meshIdx];
    const m = inst.world;
    // Primitives that share their vertex data (one per material, say) also share the parsed vertices.
    const parsedVertices = new Map<string, number>();
    for (const prim of mesh?.primitives ?? []) {
      if (prim.attributes.POSITION === undefined) continue;
      if (prim.mode !== undefined && prim.mode !== 4) continue;

      const pos = readFloats(doc, binView, prim.attributes.POSITION, 3);
      const norm = prim.attributes.NORMAL !== undefined ? readFloats(doc, binView, prim.attributes.NORMAL, 3) : null;
      const uv = prim.attributes.TEXCOORD_0 !== undefined ? readFloats(doc, binView, prim.attributes.TEXCOORD_0, 2) : null;
      const joints = prim.attributes.JOINTS_0 !== undefined ? readJoints4(doc, binView, prim.attributes.JOINTS_0) : null;
      const weights = prim.attributes.WEIGHTS_0 !== undefined ? readFloats(doc, binView, prim.attributes.WEIGHTS_0, 4) : null;
      if (uv) hasUvs = true;
      if (joints && weights) hasSkinning = true;

      const partId = partIdForName(nodes[inst.nodeIdx]?.name, mesh?.name, Boolean(joints && weights));
      const vCount = pos.length / 3;
      const skinIndex = nodes[inst.nodeIdx]?.skin;
      const unpack = joints && skinIndex !== undefined && doc.accessors![prim.attributes.POSITION]!.componentType !== 5126
        ? unpackOf(doc.skins![skinIndex]!)
        : null;
      if (unpack) unpacked = true;
      const toWorld = unpack ? mat4Identity() : m;
      const unpackUv = doc.extensionsUsed?.includes('KHR_mesh_quantization') ? uvUnpackOf(doc.materials?.[prim.material ?? -1]) : null;
      const { POSITION, NORMAL, TEXCOORD_0, JOINTS_0, WEIGHTS_0 } = prim.attributes;
      const vertexKey = [POSITION, NORMAL, TEXCOORD_0, JOINTS_0, WEIGHTS_0, unpackUv && prim.material].join();
      const sharedBase = parsedVertices.get(vertexKey);
      const baseVertex = sharedBase ?? rawVerts.length / 9;
      parsedVertices.set(vertexKey, baseVertex);

      for (let i = 0; sharedBase === undefined && i < vCount; i++) {
        let lx = pos[i * 3]!, ly = pos[i * 3 + 1]!, lz = pos[i * 3 + 2]!;
        let lnx = norm ? norm[i * 3]! : 0;
        let lny = norm ? norm[i * 3 + 1]! : 1;
        let lnz = norm ? norm[i * 3 + 2]! : 0;
        if (unpack) {
          const u = unpack;
          [lx, ly, lz] = [u[0]! * lx + u[4]! * ly + u[8]! * lz + u[12]!, u[1]! * lx + u[5]! * ly + u[9]! * lz + u[13]!, u[2]! * lx + u[6]! * ly + u[10]! * lz + u[14]!];
          const n = [u[0]! * lnx + u[4]! * lny + u[8]! * lnz, u[1]! * lnx + u[5]! * lny + u[9]! * lnz, u[2]! * lnx + u[6]! * lny + u[10]! * lnz];
          const len = Math.hypot(n[0]!, n[1]!, n[2]!) || 1;
          [lnx, lny, lnz] = [n[0]! / len, n[1]! / len, n[2]! / len];
        }
        const px = toWorld[0]! * lx + toWorld[4]! * ly + toWorld[8]! * lz + toWorld[12]!;
        const py = toWorld[1]! * lx + toWorld[5]! * ly + toWorld[9]! * lz + toWorld[13]!;
        const pz = toWorld[2]! * lx + toWorld[6]! * ly + toWorld[10]! * lz + toWorld[14]!;
        if (px < minX) minX = px;
        if (px > maxX) maxX = px;
        if (py < minY) minY = py;
        if (py > maxY) maxY = py;
        if (pz < minZ) minZ = pz;
        if (pz > maxZ) maxZ = pz;

        let nx = toWorld[0]! * lnx + toWorld[4]! * lny + toWorld[8]! * lnz;
        let ny = toWorld[1]! * lnx + toWorld[5]! * lny + toWorld[9]! * lnz;
        let nz = toWorld[2]! * lnx + toWorld[6]! * lny + toWorld[10]! * lnz;
        const nl = Math.hypot(nx, ny, nz) || 1;
        nx /= nl; ny /= nl; nz /= nl;

        let u = uv ? uv[i * 2]! : 0;
        let v = uv ? uv[i * 2 + 1]! : 0;
        if (unpackUv) [u, v] = unpackUv(u, v);
        rawVerts.push(px, py, pz, nx, ny, nz, u, v, partId);
        rawBindVerts.push(lx, ly, lz, lnx, lny, lnz, u, v, partId);
        rawVertexNodes.push(inst.nodeIdx);

        if (joints && weights) {
          rawJoints.push(joints[i * 4]!, joints[i * 4 + 1]!, joints[i * 4 + 2]!, joints[i * 4 + 3]!);
          const w0 = weights[i * 4]!, w1 = weights[i * 4 + 1]!, w2 = weights[i * 4 + 2]!, w3 = weights[i * 4 + 3]!;
          const wSum = w0 + w1 + w2 + w3 || 1;
          rawWeights.push(w0 / wSum, w1 / wSum, w2 / wSum, w3 / wSum);
        } else {
          rawJoints.push(0, 0, 0, 0);
          rawWeights.push(1, 0, 0, 0);
        }
      }

      const materialIndex = prim.material ?? -1;
      const rawIndices = indicesByMaterial.get(materialIndex) ?? [];
      indicesByMaterial.set(materialIndex, rawIndices);
      if (prim.indices !== undefined) {
        const idx = readIndices(doc, binView, prim.indices);
        for (let i = 0; i < idx.length; i++) rawIndices.push(baseVertex + idx[i]!);
      } else {
        for (let i = 0; i < vCount; i++) rawIndices.push(baseVertex + i);
      }
    }
  }

  // Normalize to unit bounds sitting on y = 0.
  const cx = (minX + maxX) * 0.5;
  const cz = (minZ + maxZ) * 0.5;
  const sx = Math.max(maxX - minX, 1e-4);
  const sy = Math.max(maxY - minY, 1e-4);
  const sz = Math.max(maxZ - minZ, 1e-4);
  const vertices = new Float32Array(rawVerts.length);
  for (let i = 0; i < rawVerts.length; i += 9) {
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

  // One submesh per material, in order of first use; geometry without a material comes last.
  const texCache = new Map<number, ReturnType<typeof extractTextureBytes>>();
  const readTexture = (texIndex: number | undefined): ReturnType<typeof extractTextureBytes> => {
    if (texIndex === undefined) return null;
    let tex = texCache.get(texIndex);
    if (tex === undefined) {
      tex = extractTextureBytes(doc!, buffer, binOffset, texIndex);
      texCache.set(texIndex, tex);
    }
    return tex;
  };
  // A file whose primitives name no material at all uses its first one.
  const noneAssigned = indicesByMaterial.size <= 1 && !Array.from(indicesByMaterial.keys()).some((i) => i >= 0);
  const materialAt = (index: number): PbrMaterialData =>
    readMaterial(doc!.materials?.[index < 0 && noneAssigned ? 0 : index], readTexture, (i) => imageOf(doc!, i));

  const groups = Array.from(indicesByMaterial).sort(([a], [b]) => Number(a < 0) - Number(b < 0));
  const indices = new Uint32Array(groups.reduce((sum, [, list]) => sum + list.length, 0));
  const submeshes: PbrSubmesh[] = [];
  let firstIndex = 0;
  for (const [materialIndex, list] of groups) {
    indices.set(list, firstIndex);
    submeshes.push({ firstIndex, indexCount: list.length, material: materialAt(materialIndex), materialIndex });
    firstIndex += list.length;
  }

  // Parse skeletal skins (joints + inverseBindMatrices).
  const skins: GltfSkinData[] = [];
  // Only the first skin is drawn, so its matrices are the ones to take the unpacking back out of
  const repack = unpacked ? invertAffine(unpackOf(doc.skins![0]!)) : null;
  for (const skin of doc.skins ?? []) {
    const inverseBindMatrices = inverseBindsOf(skin);
    if (repack) {
      for (let j = 0; j < skin.joints.length; j++) {
        const ibm = inverseBindMatrices.slice(j * 16, j * 16 + 16);
        mulMat4Into(inverseBindMatrices, j * 16, ibm, 0, repack, 0);
      }
    }
    skins.push({
      joints: skin.joints.slice(),
      inverseBindMatrices,
      skeleton: skin.skeleton,
    });
  }

  // Parse keyframe animation clips if present.
  const animations: GltfAnimationClip[] = [];
  for (const anim of doc.animations ?? []) {
    const tracks: GltfAnimationTrack[] = [];
    let duration = 0;
    for (const ch of anim.channels) {
      const sampler = anim.samplers[ch.sampler];
      if (!sampler || ch.target.node === undefined) continue;
      if (ch.target.path !== 'translation' && ch.target.path !== 'rotation' && ch.target.path !== 'scale') continue;
      const times = readFloats(doc, binView, sampler.input, 1);
      const comps = ch.target.path === 'rotation' ? 4 : 3;
      const values = readFloats(doc, binView, sampler.output, comps);
      if (times.length > 0) duration = Math.max(duration, times[times.length - 1]!);
      tracks.push({ nodeIndex: ch.target.node, path: ch.target.path, times, values });
    }
    const stride = anim.extras?.stride;
    animations.push({
      name: anim.name ?? `clip_${animations.length}`,
      duration,
      tracks,
      ...(typeof stride === 'number' && stride > 0 ? { stride } : {}),
    });
  }

  const asset: PbrMeshAsset = {
    vertices,
    indices,
    material: submeshes[0]?.material ?? materialAt(-1),
    submeshes,
    animations,
    hasUvs,
    skins,
    skinning: hasSkinning
      ? { joints: new Uint16Array(rawJoints), weights: new Float32Array(rawWeights) }
      : undefined,
    vertexNodeIndices: new Int32Array(rawVertexNodes),
    nodeCount,
    nodeNames: nodes.map((n) => n.name),
    hierarchy,
    rawBindVertices: new Float32Array(rawBindVerts),
    normOffset: [cx, minY, cz],
    normScale: [sx, sy, sz],
  };
  const groundFeet = nodes.find((n) => n.extras?.groundFeet !== undefined)?.extras?.groundFeet;
  // Blender writes a ticked box as `true` and a whole number as 1 or 0
  if (groundFeet !== undefined) asset.groundFeet = Boolean(groundFeet);
  markAimedBones(asset, nodes.map((n) => n.name));
  setRecoilTravel(asset, nodes.find((n) => typeof n.extras?.recoil === 'number')?.extras?.recoil);
  return asset;
}

function findKeyframePair(times: Float32Array, t: number): { i0: number; i1: number; alpha: number } {
  const n = times.length;
  if (n <= 1 || t <= times[0]!) return { i0: 0, i1: 0, alpha: 0 };
  if (t >= times[n - 1]!) return { i0: n - 1, i1: n - 1, alpha: 0 };
  let lo = 0;
  let hi = n - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >>> 1;
    if (times[mid]! <= t) lo = mid;
    else hi = mid;
  }
  const t0 = times[lo]!;
  const t1 = times[hi]!;
  const span = t1 - t0;
  return { i0: lo, i1: hi, alpha: span > 1e-6 ? (t - t0) / span : 0 };
}

function slerpQuat(
  out: [number, number, number, number],
  ax: number, ay: number, az: number, aw: number,
  bx: number, by: number, bz: number, bw: number,
  t: number,
): void {
  let dot = ax * bx + ay * by + az * bz + aw * bw;
  if (dot < 0) {
    dot = -dot;
    bx = -bx; by = -by; bz = -bz; bw = -bw;
  }
  let s0: number;
  let s1: number;
  if (dot > 0.9995) {
    s0 = 1 - t;
    s1 = t;
  } else {
    const omega = Math.acos(Math.min(1, Math.max(-1, dot)));
    const sinOmega = Math.sin(omega);
    s0 = Math.sin((1 - t) * omega) / sinOmega;
    s1 = Math.sin(t * omega) / sinOmega;
  }
  const rx = s0 * ax + s1 * bx;
  const ry = s0 * ay + s1 * by;
  const rz = s0 * az + s1 * bz;
  const rw = s0 * aw + s1 * bw;
  const invLen = 1 / (Math.hypot(rx, ry, rz, rw) || 1);
  out[0] = rx * invLen;
  out[1] = ry * invLen;
  out[2] = rz * invLen;
  out[3] = rw * invLen;
}

/**
 * Evaluates a `GltfAnimationClip` at `timeSec` (looping over `clip.duration`) and writes
 * per-node TRS + composed 4x4 matrices into `out` (reusing existing entries to avoid per-frame allocations).
 */
export function sampleAnimationClip(
  clip: GltfAnimationClip,
  timeSec: number,
  out: Map<number, NodeTrsTransform> = new Map(),
): Map<number, NodeTrsTransform> {
  const t = clip.duration > 1e-6 ? ((timeSec % clip.duration) + clip.duration) % clip.duration : 0;

  // Reset existing entries to identity TRS without allocating new objects
  for (const entry of out.values()) {
    entry.translation[0] = 0; entry.translation[1] = 0; entry.translation[2] = 0;
    entry.rotation[0] = 0; entry.rotation[1] = 0; entry.rotation[2] = 0; entry.rotation[3] = 1;
    entry.scale[0] = 1; entry.scale[1] = 1; entry.scale[2] = 1;
    entry.hasTranslation = false;
    entry.hasRotation = false;
    entry.hasScale = false;
  }

  for (let i = 0; i < clip.tracks.length; i++) {
    const track = clip.tracks[i]!;
    if (track.times.length === 0) continue;
    let node = out.get(track.nodeIndex);
    if (!node) {
      node = {
        translation: [0, 0, 0],
        rotation: [0, 0, 0, 1],
        scale: [1, 1, 1],
        matrix: mat4Identity(),
        hasTranslation: false,
        hasRotation: false,
        hasScale: false,
      };
      out.set(track.nodeIndex, node);
    }

    const { i0, i1, alpha } = findKeyframePair(track.times, t);
    const v = track.values;
    if (track.path === 'translation') {
      const o0 = i0 * 3, o1 = i1 * 3;
      node.translation[0] = v[o0]! + (v[o1]! - v[o0]!) * alpha;
      node.translation[1] = v[o0 + 1]! + (v[o1 + 1]! - v[o0 + 1]!) * alpha;
      node.translation[2] = v[o0 + 2]! + (v[o1 + 2]! - v[o0 + 2]!) * alpha;
      node.hasTranslation = true;
    } else if (track.path === 'scale') {
      const o0 = i0 * 3, o1 = i1 * 3;
      node.scale[0] = v[o0]! + (v[o1]! - v[o0]!) * alpha;
      node.scale[1] = v[o0 + 1]! + (v[o1 + 1]! - v[o0 + 1]!) * alpha;
      node.scale[2] = v[o0 + 2]! + (v[o1 + 2]! - v[o0 + 2]!) * alpha;
      node.hasScale = true;
    } else if (track.path === 'rotation') {
      const o0 = i0 * 4, o1 = i1 * 4;
      slerpQuat(
        node.rotation,
        v[o0]!, v[o0 + 1]!, v[o0 + 2]!, v[o0 + 3]!,
        v[o1]!, v[o1 + 1]!, v[o1 + 2]!, v[o1 + 3]!,
        alpha,
      );
      node.hasRotation = true;
    }
  }

  for (const node of out.values()) {
    writeMat4FromTrs(node.matrix, node.translation, node.rotation, node.scale);
  }
  return out;
}

/**
 * Smoothly cross-fades between two sampled TRS animation poses (`poseA` at `alpha = 0`,
 * `poseB` at `alpha = 1`) using linear interpolation for translation/scale and shortest-arc
 * quaternion slerp for rotation. Zero-alloc when `out` is reused across frames.
 */
export function blendAnimationPoses(
  poseA: Map<number, NodeTrsTransform>,
  poseB: Map<number, NodeTrsTransform>,
  alpha: number,
  out: Map<number, NodeTrsTransform> = new Map(),
): Map<number, NodeTrsTransform> {
  const t = Math.max(0, Math.min(1, alpha));
  const invT = 1 - t;

  // Remove stale keys from reused `out` that are in neither source pose
  for (const key of out.keys()) {
    if (!poseA.has(key) && !poseB.has(key)) {
      out.delete(key);
    }
  }

  const blendNode = (
    nodeIndex: number,
    a: NodeTrsTransform | undefined,
    b: NodeTrsTransform | undefined,
  ): void => {
    let dst = out.get(nodeIndex);
    if (!dst) {
      dst = {
        translation: [0, 0, 0],
        rotation: [0, 0, 0, 1],
        scale: [1, 1, 1],
        matrix: mat4Identity(),
        hasTranslation: false,
        hasRotation: false,
        hasScale: false,
      };
      out.set(nodeIndex, dst);
    }

    const aHasT = a ? a.hasTranslation !== false : false;
    const bHasT = b ? b.hasTranslation !== false : false;
    const aHasR = a ? a.hasRotation !== false : false;
    const bHasR = b ? b.hasRotation !== false : false;
    const aHasS = a ? a.hasScale !== false : false;
    const bHasS = b ? b.hasScale !== false : false;

    // Translation
    if (a && b && aHasT && bHasT) {
      const ax = a.translation[0], ay = a.translation[1], az = a.translation[2];
      dst.translation[0] = ax + (b.translation[0] - ax) * t;
      dst.translation[1] = ay + (b.translation[1] - ay) * t;
      dst.translation[2] = az + (b.translation[2] - az) * t;
      dst.hasTranslation = true;
    } else if (a && aHasT) {
      dst.translation[0] = a.translation[0] * invT;
      dst.translation[1] = a.translation[1] * invT;
      dst.translation[2] = a.translation[2] * invT;
      dst.hasTranslation = true;
    } else if (b && bHasT) {
      dst.translation[0] = b.translation[0] * t;
      dst.translation[1] = b.translation[1] * t;
      dst.translation[2] = b.translation[2] * t;
      dst.hasTranslation = true;
    } else {
      dst.translation[0] = 0; dst.translation[1] = 0; dst.translation[2] = 0;
      dst.hasTranslation = false;
    }

    // Rotation (shortest-arc quaternion slerp)
    if (a && b && aHasR && bHasR) {
      slerpQuat(
        dst.rotation,
        a.rotation[0], a.rotation[1], a.rotation[2], a.rotation[3],
        b.rotation[0], b.rotation[1], b.rotation[2], b.rotation[3],
        t,
      );
      dst.hasRotation = true;
    } else if (a && aHasR) {
      slerpQuat(
        dst.rotation,
        a.rotation[0], a.rotation[1], a.rotation[2], a.rotation[3],
        0, 0, 0, 1,
        t,
      );
      dst.hasRotation = true;
    } else if (b && bHasR) {
      slerpQuat(
        dst.rotation,
        0, 0, 0, 1,
        b.rotation[0], b.rotation[1], b.rotation[2], b.rotation[3],
        t,
      );
      dst.hasRotation = true;
    } else {
      dst.rotation[0] = 0; dst.rotation[1] = 0; dst.rotation[2] = 0; dst.rotation[3] = 1;
      dst.hasRotation = false;
    }

    // Scale
    if (a && b && aHasS && bHasS) {
      const ax = a.scale[0], ay = a.scale[1], az = a.scale[2];
      dst.scale[0] = ax + (b.scale[0] - ax) * t;
      dst.scale[1] = ay + (b.scale[1] - ay) * t;
      dst.scale[2] = az + (b.scale[2] - az) * t;
      dst.hasScale = true;
    } else if (a && aHasS) {
      dst.scale[0] = a.scale[0] + (1 - a.scale[0]) * t;
      dst.scale[1] = a.scale[1] + (1 - a.scale[1]) * t;
      dst.scale[2] = a.scale[2] + (1 - a.scale[2]) * t;
      dst.hasScale = true;
    } else if (b && bHasS) {
      dst.scale[0] = 1 + (b.scale[0] - 1) * t;
      dst.scale[1] = 1 + (b.scale[1] - 1) * t;
      dst.scale[2] = 1 + (b.scale[2] - 1) * t;
      dst.hasScale = true;
    } else {
      dst.scale[0] = 1; dst.scale[1] = 1; dst.scale[2] = 1;
      dst.hasScale = false;
    }

    writeMat4FromTrs(dst.matrix, dst.translation, dst.rotation, dst.scale);
  };

  for (const [nodeIndex, a] of poseA) {
    blendNode(nodeIndex, a, poseB.get(nodeIndex));
  }
  for (const [nodeIndex, b] of poseB) {
    if (!poseA.has(nodeIndex)) {
      blendNode(nodeIndex, undefined, b);
    }
  }

  return out;
}

const SCRATCH_LOCAL_MAT = new Float32Array(16);
const SCRATCH_T: [number, number, number] = [0, 0, 0];
const SCRATCH_R: [number, number, number, number] = [0, 0, 0, 1];
const SCRATCH_S: [number, number, number] = [1, 1, 1];

/**
 * Propagates parent->child scene hierarchy (`world = parentWorld * localTRS`) into a flat
 * `Float32Array` of `nodeCount * 16` floats. Zero-alloc when `outWorlds` is pre-allocated.
 */
export function computeNodeWorldMatrices(
  asset: PbrMeshAsset,
  trsPose: Map<number, NodeTrsTransform>,
  outWorlds?: Float32Array,
): Float32Array {
  const nodeCount = Math.max(asset.nodeCount, 1);
  const worlds = outWorlds && outWorlds.length >= nodeCount * 16
    ? outWorlds
    : new Float32Array(nodeCount * 16);
  const hierarchy = asset.hierarchy;
  const orderLen = hierarchy ? hierarchy.topoOrder.length : nodeCount;

  for (let k = 0; k < orderLen; k++) {
    const idx = hierarchy ? hierarchy.topoOrder[k]! : k;
    if (idx < 0 || idx >= nodeCount) continue;

    const pose = trsPose.get(idx);
    let localMat: Float32Array = SCRATCH_LOCAL_MAT;

    if (pose) {
      // If `sampleAnimationClip` populated channel flags and we have rest TRS, preserve un-animated channels!
      if (
        hierarchy &&
        (pose.hasTranslation !== undefined || pose.hasRotation !== undefined || pose.hasScale !== undefined)
      ) {
        if (pose.hasTranslation) {
          SCRATCH_T[0] = pose.translation[0];
          SCRATCH_T[1] = pose.translation[1];
          SCRATCH_T[2] = pose.translation[2];
        } else {
          SCRATCH_T[0] = hierarchy.restTranslations[idx * 3]!;
          SCRATCH_T[1] = hierarchy.restTranslations[idx * 3 + 1]!;
          SCRATCH_T[2] = hierarchy.restTranslations[idx * 3 + 2]!;
        }
        if (pose.hasRotation) {
          SCRATCH_R[0] = pose.rotation[0];
          SCRATCH_R[1] = pose.rotation[1];
          SCRATCH_R[2] = pose.rotation[2];
          SCRATCH_R[3] = pose.rotation[3];
        } else {
          SCRATCH_R[0] = hierarchy.restRotations[idx * 4]!;
          SCRATCH_R[1] = hierarchy.restRotations[idx * 4 + 1]!;
          SCRATCH_R[2] = hierarchy.restRotations[idx * 4 + 2]!;
          SCRATCH_R[3] = hierarchy.restRotations[idx * 4 + 3]!;
        }
        if (pose.hasScale) {
          SCRATCH_S[0] = pose.scale[0];
          SCRATCH_S[1] = pose.scale[1];
          SCRATCH_S[2] = pose.scale[2];
        } else {
          SCRATCH_S[0] = hierarchy.restScales[idx * 3]!;
          SCRATCH_S[1] = hierarchy.restScales[idx * 3 + 1]!;
          SCRATCH_S[2] = hierarchy.restScales[idx * 3 + 2]!;
        }
        writeMat4FromTrs(SCRATCH_LOCAL_MAT, SCRATCH_T, SCRATCH_R, SCRATCH_S);
      } else {
        localMat = pose.matrix;
      }
    } else if (hierarchy) {
      const restMat = hierarchy.restMatrices?.[idx];
      if (restMat) {
        localMat = restMat;
      } else {
        SCRATCH_T[0] = hierarchy.restTranslations[idx * 3]!;
        SCRATCH_T[1] = hierarchy.restTranslations[idx * 3 + 1]!;
        SCRATCH_T[2] = hierarchy.restTranslations[idx * 3 + 2]!;
        SCRATCH_R[0] = hierarchy.restRotations[idx * 4]!;
        SCRATCH_R[1] = hierarchy.restRotations[idx * 4 + 1]!;
        SCRATCH_R[2] = hierarchy.restRotations[idx * 4 + 2]!;
        SCRATCH_R[3] = hierarchy.restRotations[idx * 4 + 3]!;
        SCRATCH_S[0] = hierarchy.restScales[idx * 3]!;
        SCRATCH_S[1] = hierarchy.restScales[idx * 3 + 1]!;
        SCRATCH_S[2] = hierarchy.restScales[idx * 3 + 2]!;
        writeMat4FromTrs(SCRATCH_LOCAL_MAT, SCRATCH_T, SCRATCH_R, SCRATCH_S);
      }
    } else {
      SCRATCH_LOCAL_MAT.fill(0);
      SCRATCH_LOCAL_MAT[0] = 1;
      SCRATCH_LOCAL_MAT[5] = 1;
      SCRATCH_LOCAL_MAT[10] = 1;
      SCRATCH_LOCAL_MAT[15] = 1;
    }

    const parentIdx = hierarchy ? hierarchy.parents[idx]! : -1;
    const dstOff = idx * 16;
    if (parentIdx >= 0 && parentIdx < nodeCount) {
      mulMat4Into(worlds, dstOff, worlds, parentIdx * 16, localMat, 0);
    } else {
      for (let m = 0; m < 16; m++) worlds[dstOff + m] = localMat[m]!;
    }
  }

  return worlds;
}

/** Creates reusable zero-allocation scratch buffers for per-frame `evaluateSkinnedVertices`. */
export function createSkinningScratch(asset: PbrMeshAsset): SkinningScratch {
  const nodeCount = Math.max(asset.nodeCount, 1);
  const maxJoints = asset.skins.reduce((acc, s) => Math.max(acc, s.joints.length), 1);
  return {
    trsPose: new Map<number, NodeTrsTransform>(),
    worldMatrices: new Float32Array(nodeCount * 16),
    jointMatrices: new Float32Array(maxJoints * 16),
  };
}

/**
 * Evaluates hierarchical TRS animation at `timeSec` AND applies linear-blend skeletal skinning
 * (`JOINTS_0`, `WEIGHTS_0`, `inverseBindMatrices`) to vertex positions & normals, falling back
 * to rigid hierarchical node transforms when unskinned.
 */
export function evaluateSkinnedVertices(
  asset: PbrMeshAsset,
  timeSec: number,
  outVerts?: Float32Array,
  clipIndex = 0,
  scratch?: SkinningScratch,
): Float32Array {
  const out = outVerts && outVerts.length >= asset.vertices.length
    ? outVerts
    : new Float32Array(asset.vertices.length);

  if (asset.animations.length === 0) {
    out.set(asset.vertices);
    return out;
  }

  const clip = asset.animations[((clipIndex % asset.animations.length) + asset.animations.length) % asset.animations.length]!;
  const trsPose = scratch ? scratch.trsPose : new Map<number, NodeTrsTransform>();
  sampleAnimationClip(clip, timeSec, trsPose);

  const nodeCount = Math.max(asset.nodeCount, 1);
  const worlds = computeNodeWorldMatrices(asset, trsPose, scratch?.worldMatrices);

  const useRawBind = Boolean(asset.rawBindVertices && asset.normOffset && asset.normScale);
  const src = useRawBind ? asset.rawBindVertices! : asset.vertices;
  const normOx = useRawBind ? asset.normOffset![0] : 0;
  const normOy = useRawBind ? asset.normOffset![1] : 0;
  const normOz = useRawBind ? asset.normOffset![2] : 0;
  const invSx = useRawBind ? 1 / asset.normScale![0] : 1;
  const invSy = useRawBind ? 1 / asset.normScale![1] : 1;
  const invSz = useRawBind ? 1 / asset.normScale![2] : 1;

  const vCount = asset.vertices.length / 9;

  if (asset.skinning && asset.skins.length > 0 && asset.skins[0]!.joints.length > 0) {
    // Linear-Blend Skeletal Skinning: J[j] = world[skin.joints[j]] * inverseBindMatrices[j]
    const skin = asset.skins[0]!;
    const jointCount = skin.joints.length;
    const jointMats = scratch && scratch.jointMatrices.length >= jointCount * 16
      ? scratch.jointMatrices
      : new Float32Array(jointCount * 16);
    const ibms = skin.inverseBindMatrices;

    for (let j = 0; j < jointCount; j++) {
      const nodeIdx = skin.joints[j]!;
      const clampedNode = nodeIdx >= 0 && nodeIdx < nodeCount ? nodeIdx : 0;
      mulMat4Into(jointMats, j * 16, worlds, clampedNode * 16, ibms, j * 16);
    }

    const joints = asset.skinning.joints;
    const weights = asset.skinning.weights;

    for (let i = 0; i < vCount; i++) {
      const jOff = i * 4;
      const j0 = Math.min(joints[jOff]!, jointCount - 1) * 16;
      const j1 = Math.min(joints[jOff + 1]!, jointCount - 1) * 16;
      const j2 = Math.min(joints[jOff + 2]!, jointCount - 1) * 16;
      const j3 = Math.min(joints[jOff + 3]!, jointCount - 1) * 16;
      const w0 = weights[jOff]!;
      const w1 = weights[jOff + 1]!;
      const w2 = weights[jOff + 2]!;
      const w3 = weights[jOff + 3]!;

      const m0 = w0 * jointMats[j0]! + w1 * jointMats[j1]! + w2 * jointMats[j2]! + w3 * jointMats[j3]!;
      const m1 = w0 * jointMats[j0 + 1]! + w1 * jointMats[j1 + 1]! + w2 * jointMats[j2 + 1]! + w3 * jointMats[j3 + 1]!;
      const m2 = w0 * jointMats[j0 + 2]! + w1 * jointMats[j1 + 2]! + w2 * jointMats[j2 + 2]! + w3 * jointMats[j3 + 2]!;
      const m4 = w0 * jointMats[j0 + 4]! + w1 * jointMats[j1 + 4]! + w2 * jointMats[j2 + 4]! + w3 * jointMats[j3 + 4]!;
      const m5 = w0 * jointMats[j0 + 5]! + w1 * jointMats[j1 + 5]! + w2 * jointMats[j2 + 5]! + w3 * jointMats[j3 + 5]!;
      const m6 = w0 * jointMats[j0 + 6]! + w1 * jointMats[j1 + 6]! + w2 * jointMats[j2 + 6]! + w3 * jointMats[j3 + 6]!;
      const m8 = w0 * jointMats[j0 + 8]! + w1 * jointMats[j1 + 8]! + w2 * jointMats[j2 + 8]! + w3 * jointMats[j3 + 8]!;
      const m9 = w0 * jointMats[j0 + 9]! + w1 * jointMats[j1 + 9]! + w2 * jointMats[j2 + 9]! + w3 * jointMats[j3 + 9]!;
      const m10 = w0 * jointMats[j0 + 10]! + w1 * jointMats[j1 + 10]! + w2 * jointMats[j2 + 10]! + w3 * jointMats[j3 + 10]!;
      const m12 = w0 * jointMats[j0 + 12]! + w1 * jointMats[j1 + 12]! + w2 * jointMats[j2 + 12]! + w3 * jointMats[j3 + 12]!;
      const m13 = w0 * jointMats[j0 + 13]! + w1 * jointMats[j1 + 13]! + w2 * jointMats[j2 + 13]! + w3 * jointMats[j3 + 13]!;
      const m14 = w0 * jointMats[j0 + 14]! + w1 * jointMats[j1 + 14]! + w2 * jointMats[j2 + 14]! + w3 * jointMats[j3 + 14]!;

      const off = i * 9;
      const px = src[off]!;
      const py = src[off + 1]!;
      const pz = src[off + 2]!;
      const wx = m0 * px + m4 * py + m8 * pz + m12;
      const wy = m1 * px + m5 * py + m9 * pz + m13;
      const wz = m2 * px + m6 * py + m10 * pz + m14;

      out[off] = (wx - normOx) * invSx;
      out[off + 1] = (wy - normOy) * invSy;
      out[off + 2] = (wz - normOz) * invSz;

      const nx = src[off + 3]!;
      const ny = src[off + 4]!;
      const nz = src[off + 5]!;
      const rnx = m0 * nx + m4 * ny + m8 * nz;
      const rny = m1 * nx + m5 * ny + m9 * nz;
      const rnz = m2 * nx + m6 * ny + m10 * nz;
      const invL = 1 / (Math.hypot(rnx, rny, rnz) || 1);
      out[off + 3] = rnx * invL;
      out[off + 4] = rny * invL;
      out[off + 5] = rnz * invL;
      out[off + 6] = asset.vertices[off + 6]!;
      out[off + 7] = asset.vertices[off + 7]!;
      out[off + 8] = asset.vertices[off + 8]!;
    }
  } else {
    // Unskinned fallback: rigid hierarchical node world transforms
    const nodeIds = asset.vertexNodeIndices;
    for (let i = 0; i < vCount; i++) {
      const rawNode = nodeIds ? nodeIds[i]! : 0;
      const mOff = (rawNode >= 0 && rawNode < nodeCount ? rawNode : 0) * 16;
      const m0 = worlds[mOff]!, m1 = worlds[mOff + 1]!, m2 = worlds[mOff + 2]!;
      const m4 = worlds[mOff + 4]!, m5 = worlds[mOff + 5]!, m6 = worlds[mOff + 6]!;
      const m8 = worlds[mOff + 8]!, m9 = worlds[mOff + 9]!, m10 = worlds[mOff + 10]!;
      const m12 = worlds[mOff + 12]!, m13 = worlds[mOff + 13]!, m14 = worlds[mOff + 14]!;

      const off = i * 9;
      const px = src[off]!;
      const py = src[off + 1]!;
      const pz = src[off + 2]!;
      const wx = m0 * px + m4 * py + m8 * pz + m12;
      const wy = m1 * px + m5 * py + m9 * pz + m13;
      const wz = m2 * px + m6 * py + m10 * pz + m14;

      out[off] = (wx - normOx) * invSx;
      out[off + 1] = (wy - normOy) * invSy;
      out[off + 2] = (wz - normOz) * invSz;

      const nx = src[off + 3]!;
      const ny = src[off + 4]!;
      const nz = src[off + 5]!;
      const rnx = m0 * nx + m4 * ny + m8 * nz;
      const rny = m1 * nx + m5 * ny + m9 * nz;
      const rnz = m2 * nx + m6 * ny + m10 * nz;
      const invL = 1 / (Math.hypot(rnx, rny, rnz) || 1);
      out[off + 3] = rnx * invL;
      out[off + 4] = rny * invL;
      out[off + 5] = rnz * invL;
      out[off + 6] = asset.vertices[off + 6]!;
      out[off + 7] = asset.vertices[off + 7]!;
      out[off + 8] = asset.vertices[off + 8]!;
    }
  }

  return out;
}

const MIP_SHADER = /* wgsl */ `
@group(0) @binding(0) var source: texture_2d<f32>;
@group(0) @binding(1) var linearClamp: sampler;
struct VsOut { @builtin(position) pos: vec4<f32>, @location(0) uv: vec2<f32> }
@vertex fn vs(@builtin(vertex_index) i: u32) -> VsOut {
  let p = vec2<f32>(f32((i << 1u) & 2u), f32(i & 2u));
  return VsOut(vec4<f32>(p.x * 2.0 - 1.0, 1.0 - p.y * 2.0, 0.0, 1.0), p);
}
@fragment fn fs(in: VsOut) -> @location(0) vec4<f32> {
  return textureSampleLevel(source, linearClamp, in.uv, 0.0);
}`;

const mipPipelines = new WeakMap<GPUDevice, Map<GPUTextureFormat, GPURenderPipeline>>();

function mipPipeline(device: GPUDevice, format: GPUTextureFormat): GPURenderPipeline {
  const byFormat = mipPipelines.get(device) ?? new Map<GPUTextureFormat, GPURenderPipeline>();
  mipPipelines.set(device, byFormat);
  let pipeline = byFormat.get(format);
  if (!pipeline) {
    const module = device.createShaderModule({ label: 'glTF mip chain', code: MIP_SHADER });
    pipeline = device.createRenderPipeline({
      label: `glTF mip chain (${format})`,
      layout: 'auto',
      vertex: { module, entryPoint: 'vs' },
      fragment: { module, entryPoint: 'fs', targets: [{ format }] },
    });
    byFormat.set(format, pipeline);
  }
  return pipeline;
}

/**
 * Fills every mip level below the first by averaging the one above. Normals are left as short as the
 * average makes them: `unit_fs` reads from their length how rough the surface looks from far away.
 */
export function fillMipLevels(device: GPUDevice, texture: GPUTexture, layer = 0): void {
  const pipeline = mipPipeline(device, texture.format);
  const sampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear' });
  const level = (baseMipLevel: number): GPUTextureView =>
    texture.createView({ dimension: '2d', baseArrayLayer: layer, arrayLayerCount: 1, baseMipLevel, mipLevelCount: 1 });
  const encoder = device.createCommandEncoder({ label: 'glTF mip chain' });
  for (let i = 1; i < texture.mipLevelCount; i++) {
    const pass = encoder.beginRenderPass({ colorAttachments: [{ view: level(i), loadOp: 'clear', storeOp: 'store' }] });
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, device.createBindGroup({
      layout: pipeline.getBindGroupLayout(0),
      entries: [{ binding: 0, resource: level(i - 1) }, { binding: 1, resource: sampler }],
    }));
    pass.draw(3);
    pass.end();
  }
  device.queue.submit([encoder.finish()]);
}

/**
 * A KTX2 file brings its own mip levels, as the GPU cannot draw into a compressed texture to make them.
 * Transcoded to whatever `device` can sample, RGBA8 if nothing better.
 */
async function createKtx2GpuTexture(device: GPUDevice, bytes: Uint8Array, format: GPUTextureFormat): Promise<GPUTexture> {
  const { format: linear, width, height, levels } = await transcodeInWorker(bytes, device.features);
  // EAC and BC5 hold two channels of plain data and have no sRGB form
  const srgb = format.endsWith('-srgb') && linear !== 'bc5-rg-unorm' && linear !== 'eac-rg11unorm';
  const gpuFormat: GPUTextureFormat = srgb ? `${linear}-srgb` as GPUTextureFormat : linear;
  const isPlain = linear === 'rgba8unorm';
  // A file without mip levels can still have them made where the format allows it
  const fill = isPlain && levels.length === 1 && Math.max(width, height) > 1;
  const tex = device.createTexture({
    label: `KTX2 PBR Texture (${gpuFormat})`,
    size: { width, height },
    format: gpuFormat,
    mipLevelCount: fill ? Math.floor(Math.log2(Math.max(width, height))) + 1 : levels.length,
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | (fill ? GPUTextureUsage.RENDER_ATTACHMENT : 0),
  });
  const block = isPlain ? 1 : 4;
  const blockBytes = isPlain ? 4 : 16;
  levels.forEach((data, mipLevel) => {
    const across = Math.ceil(Math.max(width >> mipLevel, 1) / block);
    const down = Math.ceil(Math.max(height >> mipLevel, 1) / block);
    device.queue.writeTexture(
      { texture: tex, mipLevel },
      data,
      { bytesPerRow: across * blockBytes, rowsPerImage: down },
      { width: across * block, height: down * block },
    );
  });
  if (fill) fillMipLevels(device, tex);
  return tex;
}

/** Decodes embedded GLB image bytes into a GPU texture with all its mip levels, ready for PBR sampling. */
export async function createGltfGpuTexture(
  device: GPUDevice,
  bytes: Uint8Array,
  mimeType = 'image/png',
  format: GPUTextureFormat = 'rgba8unorm-srgb',
): Promise<GPUTexture> {
  if (isKtx2(bytes)) return createKtx2GpuTexture(device, bytes, format);
  const blob = new Blob([bytes as unknown as BlobPart], { type: mimeType });
  // glTF maps are plain data: a colour profile or alpha channel must not change their values
  const bitmap = await createImageBitmap(blob, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
  const size = { width: bitmap.width, height: bitmap.height };
  const mipLevelCount = Math.floor(Math.log2(Math.max(size.width, size.height))) + 1;
  const tex = device.createTexture({
    label: `glTF PBR Texture (${format})`,
    size,
    format,
    mipLevelCount,
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT,
  });
  device.queue.copyExternalImageToTexture({ source: bitmap }, { texture: tex }, size);
  bitmap.close();
  if (mipLevelCount > 1) fillMipLevels(device, tex);
  return tex;
}

/** Most joints a skinned vertex can name: a pose bank in `tactical.wgsl` holds this many. */
export const MAX_SKIN_JOINTS = 64;

/**
 * Computes `J[j] = Norm * worlds[skin.joints[j]] * inverseBindMatrices[j]` for GPU skinning,
 * writing from float `outBase` on.
 * Returns the number of populated joints (`<= MAX_SKIN_JOINTS`).
 */
export function computeGpuJointMatrices(
  asset: PbrMeshAsset,
  worlds: Float32Array,
  outJointMats: Float32Array,
  outBase = 0,
): number {
  const skin = asset.skins[0];
  if (!skin || skin.joints.length === 0) return 0;

  const nodeCount = Math.max(asset.nodeCount, 1);
  const jointCount = Math.min(skin.joints.length, MAX_SKIN_JOINTS);
  const ibms = skin.inverseBindMatrices;
  const useNorm = Boolean(asset.rawBindVertices && asset.normOffset && asset.normScale);
  // Uniform aspect-preserving normalization so rigged humanoids/mechs/ships keep exact 3D proportions
  const uniformSpan = useNorm
    ? Math.max(asset.normScale![0], asset.normScale![1], asset.normScale![2], 1e-4)
    : 1;
  const invSpan = useNorm ? 1 / uniformSpan : 1;
  const tx = useNorm ? -asset.normOffset![0] * invSpan : 0;
  const ty = useNorm ? -asset.normOffset![1] * invSpan : 0;
  const tz = useNorm ? -asset.normOffset![2] * invSpan : 0;

  for (let j = 0; j < jointCount; j++) {
    const nodeIdx = skin.joints[j]!;
    const clampedNode = nodeIdx >= 0 && nodeIdx < nodeCount ? nodeIdx : 0;
    const aOff = clampedNode * 16;
    const bOff = j * 16;
    const oOff = outBase + j * 16;

    const a0 = worlds[aOff]!, a1 = worlds[aOff + 1]!, a2 = worlds[aOff + 2]!, a3 = worlds[aOff + 3]!;
    const a4 = worlds[aOff + 4]!, a5 = worlds[aOff + 5]!, a6 = worlds[aOff + 6]!, a7 = worlds[aOff + 7]!;
    const a8 = worlds[aOff + 8]!, a9 = worlds[aOff + 9]!, a10 = worlds[aOff + 10]!, a11 = worlds[aOff + 11]!;
    const a12 = worlds[aOff + 12]!, a13 = worlds[aOff + 13]!, a14 = worlds[aOff + 14]!, a15 = worlds[aOff + 15]!;

    for (let c = 0; c < 4; c++) {
      const bc = bOff + c * 4;
      const b0 = ibms[bc]!, b1 = ibms[bc + 1]!, b2 = ibms[bc + 2]!, b3 = ibms[bc + 3]!;
      const m0 = a0 * b0 + a4 * b1 + a8 * b2 + a12 * b3;
      const m1 = a1 * b0 + a5 * b1 + a9 * b2 + a13 * b3;
      const m2 = a2 * b0 + a6 * b1 + a10 * b2 + a14 * b3;
      const m3 = a3 * b0 + a7 * b1 + a11 * b2 + a15 * b3;
      const oc = oOff + c * 4;
      if (useNorm) {
        outJointMats[oc] = m0 * invSpan + tx * m3;
        outJointMats[oc + 1] = m1 * invSpan + ty * m3;
        outJointMats[oc + 2] = m2 * invSpan + tz * m3;
        outJointMats[oc + 3] = m3;
      } else {
        outJointMats[oc] = m0;
        outJointMats[oc + 1] = m1;
        outJointMats[oc + 2] = m2;
        outJointMats[oc + 3] = m3;
      }
    }
  }
  return jointCount;
}
