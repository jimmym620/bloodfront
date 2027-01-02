#!/usr/bin/env bun
/**
 * Bloodfront glTF 2.0 / GLB Static Asset Ingestion Validator.
 * Checks binary container validity, triangle budget, vertex/normal attributes,
 * finite coordinates, physical scale bounds, Y-up grounding sanity, and the team colour marking, and reports
 * the download size and estimated graphics memory. Compressed files are read through the engine's loader.
 *
 * Usage: bun scripts/validate-asset.ts <file.glb> [--max-tris N] [--json]
 */

import { readFileSync } from 'node:fs';
import { loadGlbPbrAsset, type PbrMeshAsset } from '../hosts/web/src/gltf_pbr';
import { UNIT_VERTEX_FLOATS, parseGlbStaticMesh } from '../hosts/web/src/meshes';
import { type GraphicsMemory, describeMemory, estimateGraphicsMemory, formatBytes } from '../tools/glb-memory';

const GLB_MAGIC = 0x46546c67;
const CHUNK_JSON = 0x4e4f534a;
const CHUNK_BIN = 0x004e4942;

interface ValidationReport {
  path: string;
  ok: boolean;
  vertices: number;
  triangles: number;
  max_tris: number;
  has_normals: boolean;
  download_bytes: number;
  /** Estimates; absent if the file does not load. */
  graphics_memory?: GraphicsMemory;
  bounds: { min: [number, number, number]; max: [number, number, number]; size: [number, number, number] };
  warnings: string[];
  errors: string[];
}

interface MaterialJson {
  name?: string;
  pbrMetallicRoughness?: { baseColorTexture?: { index: number } };
  extras?: { teamColor?: unknown };
}

/** Warns about an `extras.teamColor` that the engine ignores, or that colours the whole material by mistake. */
function teamColorWarnings(doc: Record<string, unknown>): string[] {
  const textures = (doc.textures as Array<{ source?: number }> | undefined) ?? [];
  const images = (doc.images as Array<{ mimeType?: string }> | undefined) ?? [];
  return ((doc.materials as MaterialJson[] | undefined) ?? []).flatMap((material, i) => {
    const mark = material.extras?.teamColor;
    if (mark === undefined || [true, false, 1, 0].includes(mark as never)) return [];
    const name = `Material ${material.name ?? i}`;
    if (mark !== 'alpha') return [`${name}: extras.teamColor is ${JSON.stringify(mark)}; only true and "alpha" do anything`];
    const texture = material.pbrMetallicRoughness?.baseColorTexture;
    if (!texture) return [`${name}: extras.teamColor is "alpha" but there is no base colour texture to read it from`];
    return images[textures[texture.index]?.source ?? -1]?.mimeType === 'image/jpeg'
      ? [`${name}: extras.teamColor is "alpha" but its base colour is a JPEG, which has none: all of it takes the team's colour`]
      : [];
  });
}

/** The box around a loaded asset, in the file's own units. */
function assetBounds(asset: PbrMeshAsset): { min: number[]; max: number[] } {
  const [ox, oy, oz] = asset.normOffset!;
  const [sx, sy, sz] = asset.normScale!;
  return { min: [ox - sx / 2, oy, oz - sz / 2], max: [ox + sx / 2, oy + sy, oz + sz / 2] };
}

async function validateGlb(filePath: string, maxTris: number): Promise<ValidationReport> {
  const warnings: string[] = [];
  const errors: string[] = [];
  const raw = readFileSync(filePath);
  const ab = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength);
  const dv = new DataView(ab);

  let hasNormals = false;
  // Only the engine's loader reads compressed and quantized geometry
  let compressed = false;
  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  let minZ = Number.POSITIVE_INFINITY;
  let maxZ = Number.NEGATIVE_INFINITY;

  if (dv.byteLength < 20 || dv.getUint32(0, true) !== GLB_MAGIC) {
    errors.push('Invalid GLB 2.0 magic header');
  } else {
    let jsonDoc: Record<string, unknown> | null = null;
    let binView: DataView | null = null;
    let off = 12;
    while (off + 8 <= dv.byteLength) {
      const len = dv.getUint32(off, true);
      const type = dv.getUint32(off + 4, true);
      if (off + 8 + len > dv.byteLength) {
        errors.push('Truncated GLB chunk');
        break;
      }
      if (type === CHUNK_JSON) {
        jsonDoc = JSON.parse(new TextDecoder().decode(new Uint8Array(ab, off + 8, len))) as Record<string, unknown>;
      } else if (type === CHUNK_BIN) {
        binView = new DataView(ab, off + 8, len);
      }
      off += 8 + len;
    }

    if (!jsonDoc || !binView) {
      errors.push('Missing JSON or BIN chunk');
    } else {
      warnings.push(...teamColorWarnings(jsonDoc));
      const used = (jsonDoc.extensionsUsed as string[] | undefined) ?? [];
      compressed = used.some((e) => ['KHR_mesh_quantization', 'EXT_meshopt_compression', 'KHR_draco_mesh_compression'].includes(e));
      const meshes = (jsonDoc.meshes as Array<{ primitives?: Array<{ attributes?: Record<string, number> }> }>) ?? [];
      const accessors = (jsonDoc.accessors as Array<{ bufferView?: number; byteOffset?: number; count: number }>) ?? [];
      const bufferViews = (jsonDoc.bufferViews as Array<{ byteOffset?: number; byteStride?: number }>) ?? [];
      for (const m of meshes) {
        for (const p of m.primitives ?? []) {
          if (p.attributes?.NORMAL !== undefined) hasNormals = true;
          const posIdx = p.attributes?.POSITION;
          if (posIdx !== undefined && !compressed) {
            const acc = accessors[posIdx];
            const bv = acc?.bufferView !== undefined ? bufferViews[acc.bufferView] : undefined;
            if (acc && bv) {
              const base = (bv.byteOffset ?? 0) + (acc.byteOffset ?? 0);
              const stride = bv.byteStride ?? 12;
              for (let i = 0; i < acc.count; i++) {
                const x = binView.getFloat32(base + i * stride, true);
                const y = binView.getFloat32(base + i * stride + 4, true);
                const z = binView.getFloat32(base + i * stride + 8, true);
                if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
                  errors.push('Non-finite vertex position found');
                  break;
                }
                if (x < minX) minX = x;
                if (x > maxX) maxX = x;
                if (y < minY) minY = y;
                if (y > maxY) maxY = y;
                if (z < minZ) minZ = z;
                if (z > maxZ) maxZ = z;
              }
            }
          }
        }
      }
    }
  }

  let vertices = 0;
  let triangles = 0;
  let memory: GraphicsMemory | undefined;
  if (errors.length === 0) {
    try {
      let asset: PbrMeshAsset | null = null;
      try {
        asset = await loadGlbPbrAsset(ab);
        memory = estimateGraphicsMemory(asset);
      } catch (err) {
        if (compressed) throw err;
      }
      if (compressed) {
        const box = assetBounds(asset!);
        [minX, minY, minZ] = box.min as [number, number, number];
        [maxX, maxY, maxZ] = box.max as [number, number, number];
      }
      const geom = compressed ? asset! : parseGlbStaticMesh(ab);
      vertices = Math.floor(geom.vertices.length / UNIT_VERTEX_FLOATS);
      triangles = Math.floor(geom.indices.length / 3);
      if (triangles > maxTris) {
        errors.push(`Triangle count ${triangles} exceeds budget ${maxTris}`);
      }
      if (!hasNormals) {
        warnings.push('No NORMAL attribute in GLB (host will use fallback normals)');
      }
      const sx = maxX - minX;
      const sy = maxY - minY;
      const sz = maxZ - minZ;
      if (Math.max(sx, sy, sz) > 200) {
        warnings.push(`Raw model span (${sx.toFixed(1)}x${sy.toFixed(1)}x${sz.toFixed(1)}m) is unusually large; check exporter scale`);
      }
      if (Math.abs(minY) > sy * 0.6) {
        warnings.push(`Raw model base minY=${minY.toFixed(2)} is offset from y=0 (host auto-grounds it)`);
      }
    } catch (err) {
      errors.push(err instanceof Error ? err.message : String(err));
    }
  }

  const safe = (v: number) => (Number.isFinite(v) ? Number(v.toFixed(4)) : 0);
  return {
    path: filePath,
    ok: errors.length === 0,
    vertices,
    triangles,
    max_tris: maxTris,
    has_normals: hasNormals,
    download_bytes: raw.byteLength,
    graphics_memory: memory,
    bounds: {
      min: [safe(minX), safe(minY), safe(minZ)],
      max: [safe(maxX), safe(maxY), safe(maxZ)],
      size: [safe(maxX - minX), safe(maxY - minY), safe(maxZ - minZ)],
    },
    warnings,
    errors,
  };
}

const args = process.argv.slice(2);
let file = '';
let maxTris = 12000;
let asJson = false;

for (let i = 0; i < args.length; i++) {
  const a = args[i]!;
  if (a === '--max-tris' && i + 1 < args.length) {
    maxTris = Number(args[++i]);
  } else if (a === '--json') {
    asJson = true;
  } else if (!file) {
    file = a;
  }
}

if (!file) {
  console.error('usage: bloodfront validate-asset <file.glb> [--max-tris N] [--json]');
  process.exit(2);
}

const report = await validateGlb(file, maxTris);
if (asJson) {
  console.log(JSON.stringify(report));
} else {
  console.log(
    `${report.path}: ${report.ok ? 'OK' : 'FAILED'} (${report.vertices} verts, ${report.triangles}/${report.max_tris} tris, size ${report.bounds.size.join('x')})`,
  );
  const gpu = report.graphics_memory;
  console.log(`  download ${formatBytes(report.download_bytes)}${gpu ? `, graphics memory about ${describeMemory(gpu)}` : ''}`);
  for (const w of report.warnings) console.log(`  WARN: ${w}`);
  for (const e of report.errors) console.error(`  ERROR: ${e}`);
}
process.exit(report.ok ? 0 : 1);
