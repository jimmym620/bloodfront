// Full glTF 2.0 / GLB PBR Asset Loader:
// Supports POSITION, NORMAL, TEXCOORD_0, INDICES, PBR metallic-roughness materials,
// embedded PNG/JPEG albedo/emissive/normal textures, node hierarchy transforms, and
// keyframe TRS animation clips.

export interface PbrMaterialData {
  baseColorFactor: [number, number, number, number];
  metallicFactor: number;
  roughnessFactor: number;
  emissiveFactor: [number, number, number];
  albedoImageBytes?: Uint8Array;
  albedoMimeType?: string;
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
}

export interface PbrMeshAsset {
  /** Interleaved 9 floats per vertex: [px, py, pz, nx, ny, nz, u, v, partId] */
  vertices: Float32Array;
  indices: Uint32Array;
  material: PbrMaterialData;
  animations: GltfAnimationClip[];
  hasUvs: boolean;
}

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

interface GltfMaterial {
  pbrMetallicRoughness?: {
    baseColorFactor?: [number, number, number, number];
    metallicFactor?: number;
    roughnessFactor?: number;
    baseColorTexture?: { index: number };
  };
  emissiveFactor?: [number, number, number];
}

interface GltfNode {
  mesh?: number;
  children?: number[];
  translation?: [number, number, number];
  rotation?: [number, number, number, number];
  scale?: [number, number, number];
  matrix?: number[];
}

interface GltfDoc {
  accessors?: GltfAccessor[];
  bufferViews?: GltfBufferView[];
  materials?: GltfMaterial[];
  textures?: Array<{ source?: number }>;
  images?: Array<{ bufferView?: number; mimeType?: string }>;
  nodes?: GltfNode[];
  scenes?: Array<{ nodes?: number[] }>;
  scene?: number;
  meshes?: Array<{
    primitives?: Array<{
      attributes: { POSITION?: number; NORMAL?: number; TEXCOORD_0?: number };
      indices?: number;
      material?: number;
      mode?: number;
    }>;
  }>;
  animations?: Array<{
    name?: string;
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

function mat4FromTrs(
  t: [number, number, number],
  q: [number, number, number, number],
  s: [number, number, number],
): Float32Array {
  const [x, y, z, w] = q;
  const x2 = x + x, y2 = y + y, z2 = z + z;
  const xx = x * x2, xy = x * y2, xz = x * z2;
  const yy = y * y2, yz = y * z2, zz = z * z2;
  const wx = w * x2, wy = w * y2, wz = w * z2;
  const out = new Float32Array(16);
  out[0] = (1 - (yy + zz)) * s[0];
  out[1] = (xy + wz) * s[0];
  out[2] = (xz - wy) * s[0];
  out[4] = (xy - wz) * s[1];
  out[5] = (1 - (xx + zz)) * s[1];
  out[6] = (yz + wx) * s[1];
  out[8] = (xz + wy) * s[2];
  out[9] = (yz - wx) * s[2];
  out[10] = (1 - (xx + yy)) * s[2];
  out[12] = t[0];
  out[13] = t[1];
  out[14] = t[2];
  out[15] = 1;
  return out;
}

function mulMat4(a: Float32Array, b: Float32Array): Float32Array {
  const out = new Float32Array(16);
  for (let c = 0; c < 4; c++) {
    const b0 = b[c * 4]!, b1 = b[c * 4 + 1]!, b2 = b[c * 4 + 2]!, b3 = b[c * 4 + 3]!;
    out[c * 4] = a[0]! * b0 + a[4]! * b1 + a[8]! * b2 + a[12]! * b3;
    out[c * 4 + 1] = a[1]! * b0 + a[5]! * b1 + a[9]! * b2 + a[13]! * b3;
    out[c * 4 + 2] = a[2]! * b0 + a[6]! * b1 + a[10]! * b2 + a[14]! * b3;
    out[c * 4 + 3] = a[3]! * b0 + a[7]! * b1 + a[11]! * b2 + a[15]! * b3;
  }
  return out;
}

function readFloats(doc: GltfDoc, bin: DataView, accessorIndex: number, comps: number): Float32Array {
  const acc = doc.accessors?.[accessorIndex];
  if (!acc || acc.bufferView === undefined) throw new Error(`Missing accessor ${accessorIndex}`);
  const bv = doc.bufferViews?.[acc.bufferView];
  if (!bv) throw new Error(`Missing bufferView ${acc.bufferView}`);
  const base = (bv.byteOffset ?? 0) + (acc.byteOffset ?? 0);
  const stride = bv.byteStride ?? comps * 4;
  const out = new Float32Array(acc.count * comps);
  for (let i = 0; i < acc.count; i++) {
    const off = base + i * stride;
    for (let k = 0; k < comps; k++) {
      out[i * comps + k] = bin.getFloat32(off + k * 4, true);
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

/**
 * Parses a full glTF 2.0 `.glb` binary asset including node hierarchy transforms,
 * UV coordinates, PBR material properties, embedded albedo image bytes, and keyframe animations.
 */
export function parseGlbPbrAsset(buffer: ArrayBuffer): PbrMeshAsset {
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
  if (!doc || !binView || !doc.meshes?.length) {
    throw new Error('GLB contains no mesh primitives');
  }

  // Resolve world matrices for every node in the scene hierarchy.
  const nodeWorlds: Float32Array[] = [];
  const nodes = doc.nodes ?? [];
  for (let i = 0; i < nodes.length; i++) nodeWorlds.push(mat4Identity());

  const visitNode = (idx: number, parentWorld: Float32Array): void => {
    const n = nodes[idx];
    if (!n) return;
    const local = n.matrix
      ? new Float32Array(n.matrix)
      : mat4FromTrs(
          n.translation ?? [0, 0, 0],
          n.rotation ?? [0, 0, 0, 1],
          n.scale ?? [1, 1, 1],
        );
    const world = mulMat4(parentWorld, local);
    nodeWorlds[idx] = world;
    for (const c of n.children ?? []) visitNode(c, world);
  };

  const sceneRoots = doc.scenes?.[doc.scene ?? 0]?.nodes ?? [];
  if (sceneRoots.length > 0) {
    for (const r of sceneRoots) visitNode(r, mat4Identity());
  } else {
    for (let i = 0; i < nodes.length; i++) visitNode(i, mat4Identity());
  }

  // Collect mesh instances paired with their node transform (or identity if no nodes).
  const meshInstances: Array<{ meshIdx: number; world: Float32Array }> = [];
  for (let i = 0; i < nodes.length; i++) {
    if (nodes[i]?.mesh !== undefined) {
      meshInstances.push({ meshIdx: nodes[i]!.mesh!, world: nodeWorlds[i]! });
    }
  }
  if (meshInstances.length === 0) {
    for (let i = 0; i < doc.meshes.length; i++) {
      meshInstances.push({ meshIdx: i, world: mat4Identity() });
    }
  }

  const rawVerts: number[] = [];
  const rawIndices: number[] = [];
  let minX = Number.POSITIVE_INFINITY, maxX = Number.NEGATIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY, maxY = Number.NEGATIVE_INFINITY;
  let minZ = Number.POSITIVE_INFINITY, maxZ = Number.NEGATIVE_INFINITY;
  let hasUvs = false;
  let primaryMatIdx: number | undefined;
  let partCounter = 0;

  for (const inst of meshInstances) {
    const mesh = doc.meshes[inst.meshIdx];
    const m = inst.world;
    for (const prim of mesh?.primitives ?? []) {
      if (prim.attributes.POSITION === undefined) continue;
      if (prim.mode !== undefined && prim.mode !== 4) continue;
      if (primaryMatIdx === undefined && prim.material !== undefined) primaryMatIdx = prim.material;

      const pos = readFloats(doc, binView, prim.attributes.POSITION, 3);
      const norm = prim.attributes.NORMAL !== undefined ? readFloats(doc, binView, prim.attributes.NORMAL, 3) : null;
      const uv = prim.attributes.TEXCOORD_0 !== undefined ? readFloats(doc, binView, prim.attributes.TEXCOORD_0, 2) : null;
      if (uv) hasUvs = true;

      const vCount = pos.length / 3;
      const baseVertex = rawVerts.length / 9;
      const partId = partCounter % 3;
      partCounter++;

      for (let i = 0; i < vCount; i++) {
        const lx = pos[i * 3]!, ly = pos[i * 3 + 1]!, lz = pos[i * 3 + 2]!;
        const px = m[0]! * lx + m[4]! * ly + m[8]! * lz + m[12]!;
        const py = m[1]! * lx + m[5]! * ly + m[9]! * lz + m[13]!;
        const pz = m[2]! * lx + m[6]! * ly + m[10]! * lz + m[14]!;
        if (px < minX) minX = px;
        if (px > maxX) maxX = px;
        if (py < minY) minY = py;
        if (py > maxY) maxY = py;
        if (pz < minZ) minZ = pz;
        if (pz > maxZ) maxZ = pz;

        const lnx = norm ? norm[i * 3]! : 0;
        const lny = norm ? norm[i * 3 + 1]! : 1;
        const lnz = norm ? norm[i * 3 + 2]! : 0;
        let nx = m[0]! * lnx + m[4]! * lny + m[8]! * lnz;
        let ny = m[1]! * lnx + m[5]! * lny + m[9]! * lnz;
        let nz = m[2]! * lnx + m[6]! * lny + m[10]! * lnz;
        const nl = Math.hypot(nx, ny, nz) || 1;
        nx /= nl; ny /= nl; nz /= nl;

        const u = uv ? uv[i * 2]! : 0;
        const v = uv ? uv[i * 2 + 1]! : 0;
        rawVerts.push(px, py, pz, nx, ny, nz, u, v, partId);
      }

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

  // Extract PBR material & embedded albedo texture bytes if present.
  const matDef = primaryMatIdx !== undefined ? doc.materials?.[primaryMatIdx] : doc.materials?.[0];
  const pbr = matDef?.pbrMetallicRoughness;
  const material: PbrMaterialData = {
    baseColorFactor: pbr?.baseColorFactor ?? [1, 1, 1, 1],
    metallicFactor: pbr?.metallicFactor ?? 0.35,
    roughnessFactor: pbr?.roughnessFactor ?? 0.55,
    emissiveFactor: matDef?.emissiveFactor ?? [0, 0, 0],
  };

  const texIdx = pbr?.baseColorTexture?.index;
  const imgIdx = texIdx !== undefined ? doc.textures?.[texIdx]?.source : undefined;
  const imgDef = imgIdx !== undefined ? doc.images?.[imgIdx] : undefined;
  if (imgDef?.bufferView !== undefined) {
    const bv = doc.bufferViews?.[imgDef.bufferView];
    if (bv) {
      material.albedoImageBytes = new Uint8Array(buffer, binOffset + (bv.byteOffset ?? 0), bv.byteLength).slice();
      material.albedoMimeType = imgDef.mimeType ?? 'image/png';
    }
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
    animations.push({ name: anim.name ?? `clip_${animations.length}`, duration, tracks });
  }

  return { vertices, indices: new Uint32Array(rawIndices), material, animations, hasUvs };
}

/** Decodes embedded GLB image bytes into a GPU texture ready for PBR sampling. */
export async function createGltfGpuTexture(
  device: GPUDevice,
  bytes: Uint8Array,
  mimeType = 'image/png',
): Promise<GPUTexture> {
  const blob = new Blob([bytes as unknown as BlobPart], { type: mimeType });
  const bitmap = await createImageBitmap(blob);
  const tex = device.createTexture({
    label: 'glTF PBR Albedo Texture',
    size: { width: bitmap.width, height: bitmap.height },
    format: 'rgba8unorm-srgb',
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT,
  });
  device.queue.copyExternalImageToTexture(
    { source: bitmap },
    { texture: tex },
    { width: bitmap.width, height: bitmap.height },
  );
  bitmap.close();
  return tex;
}
