/**
 * Rewrites a GLB for a smaller download and less graphics memory: `EXT_meshopt_compression` with
 * `KHR_mesh_quantization` for geometry and animation, KTX2 (`KHR_texture_basisu`) with mip levels for
 * textures. The encoders are optional dependencies, installed by `bun install` in `tools/`.
 */

import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { EncodeReply, EncodeRequest } from './encode-worker';

/** What the compressor needs from `tools/node_modules`, loaded on first use. */
async function loadEncoders() {
  // Checked, not caught: without any `node_modules` Bun would fetch unpinned versions by itself
  if (!existsSync(join(import.meta.dir, 'node_modules', 'ktx2-encoder'))) {
    throw new Error(`Compression needs the mesh and texture encoders: run \`bun install\` in ${import.meta.dir}`);
  }
  const [core, extensions, functions, { MeshoptEncoder, MeshoptDecoder }, { NodeBasisEncoder }, { default: sharp }] = await Promise.all([
    import('@gltf-transform/core'),
    import('@gltf-transform/extensions'),
    import('@gltf-transform/functions'),
    import('meshoptimizer'),
    import('ktx2-encoder'),
    import('sharp'),
  ]);
  await MeshoptEncoder.ready;
  const io = new core.NodeIO()
    .registerExtensions(extensions.ALL_EXTENSIONS)
    .registerDependencies({ 'meshopt.encoder': MeshoptEncoder, 'meshopt.decoder': MeshoptDecoder });
  const basis = await new NodeBasisEncoder().init();
  return { core, io, extensions, functions, MeshoptEncoder, basis, sharp };
}

let encoders: ReturnType<typeof loadEncoders> | null = null;

/** Throws a message saying what to install if the encoders are missing. */
export function loadCompressor(): ReturnType<typeof loadEncoders> {
  encoders ??= loadEncoders();
  return encoders;
}

export interface TextureKind {
  /** Colour is sRGB and takes the small ETC1S mode; data (normals, roughness) is linear UASTC. */
  color: boolean;
  normal?: boolean;
}

/** One RGBA8 image, whose sides are multiples of 4, to a KTX2 file with all its mip levels. */
export async function encodeKtx2(rgba: Uint8Array, width: number, height: number, kind: TextureKind): Promise<Uint8Array> {
  const { basis } = await loadCompressor();
  const encoder = new basis.BasisEncoder();
  try {
    encoder.setCreateKTX2File(true);
    encoder.setStatusOutput(false);
    encoder.setUASTC(!kind.color);
    encoder.setPerceptual(kind.color);
    encoder.setKTX2AndBasisSRGBTransferFunc(kind.color);
    encoder.setMipGen(true);
    // Defaults to true, which would brighten the smaller levels of data maps
    encoder.setMipSRGB(kind.color);
    if (kind.color) {
      encoder.setQualityLevel(192);
    } else {
      // Rate-distortion optimisation is what lets Zstandard shrink UASTC
      encoder.setRDOUASTC(true);
      encoder.setRDOUASTCQualityScalar(kind.normal ? 0.5 : 1);
      // A quarter of the default dictionary: a third less time for a few percent more bytes
      encoder.setRDOUASTCDictSize(1024);
      encoder.setKTX2UASTCSupercompression(true);
    }
    encoder.setSliceSourceImage(0, rgba, width, height, 0);
    const out = new Uint8Array(Math.ceil(width * height * 4 * 1.4) + 65536);
    const length = encoder.encode(out);
    if (length === 0) throw new Error(`KTX2 encoding failed for a ${width}x${height} texture (the limit is about 12 megapixels)`);
    return out.slice(0, length);
  } finally {
    encoder.delete();
  }
}

/** How many textures are encoded at once; each takes a few hundred megabytes. */
const ENCODERS = Math.min(4, navigator.hardwareConcurrency);
let running = 0;
const waiting: Array<() => void> = [];

/** `encodeKtx2` on another thread, as one of at most `ENCODERS`. */
async function encodeInWorker(request: EncodeRequest): Promise<Uint8Array> {
  while (running >= ENCODERS) await new Promise<void>((free) => waiting.push(free));
  running++;
  const worker = new Worker(new URL('./encode-worker.ts', import.meta.url).href);
  try {
    const reply = await new Promise<EncodeReply>((resolve, reject) => {
      worker.onmessage = ({ data }: MessageEvent<EncodeReply>) => resolve(data);
      worker.onerror = (event) => reject(new Error(event.message));
      worker.postMessage(request);
    });
    if ('error' in reply) throw new Error(reply.error);
    return reply.bytes;
  } finally {
    worker.terminate();
    running--;
    waiting.shift()?.();
  }
}

/** Encoding a large texture takes seconds, and the LODs of a model share theirs. */
const encoded = new Map<string, Promise<{ bytes: Uint8Array; warning?: string }>>();

/** A PNG, JPEG or WebP file to KTX2, resized if its sides are not multiples of 4. */
async function toKtx2(image: Uint8Array, kind: TextureKind): Promise<{ bytes: Uint8Array; warning?: string }> {
  const { sharp } = await loadCompressor();
  const source = sharp(image, { ignoreIcc: true });
  const { width, height } = await source.metadata();
  const blocks = (n: number): number => Math.max(4, Math.round(n / 4) * 4);
  const size = { width: blocks(width), height: blocks(height) };
  const rgba = await source.resize({ ...size, fit: 'fill' }).toColourspace('srgb').ensureAlpha().raw().toBuffer();
  const warning = size.width === width && size.height === height
    ? undefined
    : `Texture resized from ${width}x${height} to ${size.width}x${size.height}: compressed textures need multiples of 4.`;
  return { bytes: await encodeInWorker({ rgba: new Uint8Array(rgba), width: size.width, height: size.height, kind }), warning };
}

/** The material factors a file spells out; `writeBinary` leaves out those equal to 1, which the loader needs. */
function restoreMaterialFactors(source: Uint8Array, out: Uint8Array): Uint8Array {
  interface Doc { materials?: Array<{ name?: string; pbrMetallicRoughness?: Record<string, unknown> }> }
  const read = (glb: Uint8Array): { doc: Doc; end: number } => {
    const length = new DataView(glb.buffer, glb.byteOffset).getUint32(12, true);
    return { doc: JSON.parse(new TextDecoder().decode(glb.subarray(20, 20 + length))) as Doc, end: 20 + length };
  };
  const before = read(source).doc;
  const { doc, end } = read(out);
  doc.materials?.forEach((material, i) => {
    for (const factor of ['metallicFactor', 'roughnessFactor']) {
      const value = before.materials?.[i]?.pbrMetallicRoughness?.[factor];
      if (value !== undefined) (material.pbrMetallicRoughness ??= {})[factor] = value;
    }
  });
  const json = new TextEncoder().encode(JSON.stringify(doc));
  const padded = (json.length + 3) & ~3;
  const result = new Uint8Array(20 + padded + (out.length - end));
  result.set(out.subarray(0, 20));
  result.fill(0x20, 20, 20 + padded);
  result.set(json, 20);
  result.set(out.subarray(end), 20 + padded);
  const view = new DataView(result.buffer);
  view.setUint32(8, result.length, true);
  view.setUint32(12, padded, true);
  return result;
}

export async function compressGlb(input: Uint8Array): Promise<{ bytes: Uint8Array; warnings: string[] }> {
  const { core, io, extensions, functions, MeshoptEncoder } = await loadCompressor();
  const document = (await io.readBinary(input)).setLogger(new core.Logger(core.Logger.Verbosity.WARN));
  const warnings: string[] = [];

  const textures = document.getRoot().listTextures().filter((t) => t.getMimeType() !== 'image/ktx2');
  await Promise.all(textures.map(async (texture) => {
    const slots = functions.listTextureSlots(texture);
    const normal = slots.some((s) => /normal/i.test(s));
    const kind = { color: !normal && !slots.some((s) => /metallicRoughness|occlusion/i.test(s)), normal };
    const image = texture.getImage()!;
    const key = `${Bun.hash(image)}:${kind.color}:${kind.normal}`;
    let result = encoded.get(key);
    if (!result) encoded.set(key, result = toKtx2(image, kind));
    const { bytes, warning } = await result;
    if (warning) warnings.push(warning);
    texture.setImage(bytes).setMimeType('image/ktx2');
  }));
  if (textures.length > 0) {
    document.createExtension(extensions.KHRTextureBasisu).setRequired(true);
  }

  await document.transform(functions.meshopt({ encoder: MeshoptEncoder, level: 'high' }));
  return { bytes: restoreMaterialFactors(input, await io.writeBinary(document)), warnings };
}
