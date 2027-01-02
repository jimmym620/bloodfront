// `EXT_meshopt_compression`: unpacks a GLB's compressed buffer views so that the loader reads them like any
// others. The decoder (MIT, from `meshoptimizer`) is only loaded for files that use it.

import type { MeshoptDecoder as Decoder } from 'meshoptimizer/decoder';

export const MESHOPT = 'EXT_meshopt_compression';

interface CompressedView {
  buffer: number;
  byteOffset?: number;
  byteLength: number;
  byteStride?: number;
  extensions?: {
    EXT_meshopt_compression?: {
      byteOffset?: number;
      byteLength: number;
      byteStride: number;
      count: number;
      mode: 'ATTRIBUTES' | 'TRIANGLES' | 'INDICES';
      filter?: 'NONE' | 'OCTAHEDRAL' | 'QUATERNION' | 'EXPONENTIAL';
    };
  };
}

let decoder: typeof Decoder | null = null;

export async function loadMeshoptDecoder(): Promise<void> {
  const { MeshoptDecoder } = await import('meshoptimizer/decoder');
  await MeshoptDecoder.ready;
  decoder = MeshoptDecoder;
}

/**
 * A new binary chunk with every view of `views` decoded, and the views pointing into it. Views of a
 * compressed file that are not compressed themselves (images, say) are copied over.
 */
export function inflateMeshopt<V extends CompressedView>(views: V[], bin: Uint8Array): { views: V[]; bin: Uint8Array<ArrayBuffer> } {
  if (!decoder) throw new Error(`This GLB uses ${MESHOPT}: load it with loadGlbPbrAsset()`);
  const align = (n: number): number => (n + 3) & ~3;
  const out = new Uint8Array(views.reduce((sum, v) => sum + align(v.byteLength), 0));
  let offset = 0;
  const moved = views.map((view): V => {
    const packed = view.extensions?.EXT_meshopt_compression;
    const target = out.subarray(offset, offset + view.byteLength);
    if (packed) {
      const source = bin.subarray(packed.byteOffset ?? 0, (packed.byteOffset ?? 0) + packed.byteLength);
      decoder!.decodeGltfBuffer(target, packed.count, packed.byteStride, source, packed.mode, packed.filter);
    } else {
      target.set(bin.subarray(view.byteOffset ?? 0, (view.byteOffset ?? 0) + view.byteLength));
    }
    const placed = { ...view, buffer: 0, byteOffset: offset };
    offset += align(view.byteLength);
    return placed;
  });
  return { views: moved, bin: out };
}
