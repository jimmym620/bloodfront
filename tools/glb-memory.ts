/** What a parsed GLB takes on the GPU, for `validate-asset` and `import-glb --compress`. */

import type { PbrMeshAsset } from '../hosts/web/src/gltf_pbr';
import { isKtx2, ktx2Size } from '../hosts/web/src/ktx2';
import { UNIT_VERTEX_FLOATS } from '../hosts/web/src/meshes';
import { SKINNED_UNIT_VERTEX_FLOATS, isGpuSkinnable } from '../hosts/web/src/parts';

export interface GraphicsMemory {
  /** Vertex and index buffers, which compression does not change. */
  geometry: number;
  /** Textures on a device with block compression (BC, ASTC or ETC2). */
  textures: number;
  /** Textures on a device with none of them. */
  texturesRgba8: number;
}

/** The size of a PNG, JPEG, WebP or KTX2 image, from its header. */
export function imageSize(bytes: Uint8Array): { width: number; height: number } | null {
  if (isKtx2(bytes)) return ktx2Size(bytes);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const text = (at: number): string => String.fromCharCode(...bytes.subarray(at, at + 4));
  if (text(1) === 'PNG\r') return { width: view.getUint32(16), height: view.getUint32(20) };
  if (text(0) === 'RIFF' && text(8) === 'WEBP') {
    const u24 = (at: number): number => view.getUint16(at, true) + bytes[at + 2]! * 65536;
    if (text(12) === 'VP8X') return { width: u24(24) + 1, height: u24(27) + 1 };
    if (text(12) === 'VP8L') {
      const bits = view.getUint32(21, true);
      return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
    }
    return { width: view.getUint16(26, true) & 0x3fff, height: view.getUint16(28, true) & 0x3fff };
  }
  if (view.getUint16(0) !== 0xffd8) return null;
  for (let at = 2; at + 9 < bytes.length; at += 2 + view.getUint16(at + 2)) {
    const marker = view.getUint16(at);
    // Every start-of-frame marker, but not the tables that share its range
    if (marker >= 0xffc0 && marker <= 0xffcf && ![0xffc4, 0xffc8, 0xffcc].includes(marker)) {
      return { width: view.getUint16(at + 7), height: view.getUint16(at + 5) };
    }
  }
  return null;
}

/** All mip levels: 4 bytes per texel, or 16 per 4x4 block. */
function chainBytes(width: number, height: number, compressed: boolean): number {
  let total = 0;
  for (let w = width, h = height; ; w = Math.max(w >> 1, 1), h = Math.max(h >> 1, 1)) {
    total += compressed ? Math.ceil(w / 4) * Math.ceil(h / 4) * 16 : w * h * 4;
    if (w === 1 && h === 1) return total;
  }
}

export function estimateGraphicsMemory(asset: PbrMeshAsset): GraphicsMemory {
  const stride = (isGpuSkinnable(asset) ? SKINNED_UNIT_VERTEX_FLOATS : UNIT_VERTEX_FLOATS) * 4;
  const geometry = (asset.vertices.length / UNIT_VERTEX_FLOATS) * stride + asset.indices.byteLength;
  let textures = 0;
  let texturesRgba8 = 0;
  // Materials often share images, which are uploaded once
  const images = new Set((asset.submeshes?.map((s) => s.material) ?? [asset.material]).flatMap((m) =>
    [m.albedoImageBytes, m.normalImageBytes, m.metallicRoughnessImageBytes, m.emissiveImageBytes]));
  for (const image of images) {
    const size = image && imageSize(image);
    if (!size) continue;
    const compressed = isKtx2(image!) && size.width % 4 === 0 && size.height % 4 === 0;
    textures += chainBytes(size.width, size.height, compressed);
    texturesRgba8 += chainBytes(size.width, size.height, false);
  }
  return { geometry, textures, texturesRgba8 };
}

export function formatBytes(bytes: number): string {
  return bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(1)} KiB` : `${(bytes / 1048576).toFixed(2)} MiB`;
}

export function describeMemory(memory: GraphicsMemory): string {
  const rgba = memory.texturesRgba8 === memory.textures ? '' : ` (${formatBytes(memory.texturesRgba8)} without block compression)`;
  return `${formatBytes(memory.geometry)} geometry, ${formatBytes(memory.textures)} textures${rgba}`;
}
