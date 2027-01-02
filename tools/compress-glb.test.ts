/**
 * Round trips through `--compress` and the engine's loader, on meshes and textures made here.
 * Needs the optional encoders: `bun install` in `tools/` and in `hosts/web/`.
 */

import { afterAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NodeIO } from '@gltf-transform/core';
import { KHRTextureTransform } from '@gltf-transform/extensions';
import {
  type PbrMeshAsset,
  createGltfGpuTexture,
  evaluateSkinnedVertices,
  loadGlbPbrAsset,
  parseGlbPbrAsset,
} from '../hosts/web/src/gltf_pbr';
import { isKtx2 } from '../hosts/web/src/ktx2';
import { type TextureSupport, transcodeKtx2 } from '../hosts/web/src/ktx2_transcode';
import { SIDE, type Texel, albedo, bumps, bumpsTwoChannel, fixture, markTwoChannel, pixels, roughness } from './compress-fixtures';
import { compressGlb, encodeKtx2 } from './compress-glb';
import { estimateGraphicsMemory, imageSize } from './glb-memory';
import { importAsset } from './import-glb';

const tmp = mkdtempSync(join(tmpdir(), 'bloodfront-compress-test-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const NONE: TextureSupport = { bc: false, astc: false, etc2: false };

const parse = (bytes: Uint8Array): Promise<PbrMeshAsset> => loadGlbPbrAsset(Uint8Array.from(bytes).buffer);

/** Per triangle, its three corners as position (model space), normal, uv, then joints and weights. */
function triangles(asset: PbrMeshAsset, vertices = asset.vertices): number[][][] {
  const scale = asset.normScale!;
  const offset = asset.normOffset!;
  return Array.from({ length: asset.indices.length / 3 }, (_, t) => [0, 1, 2].map((c) => {
    const v = asset.indices[t * 3 + c]!;
    const vertex = Array.from(vertices.subarray(v * 9, v * 9 + 9));
    for (let k = 0; k < 3; k++) vertex[k] = vertex[k]! * scale[k]! + offset[k]!;
    const bones = new Array<number>(64).fill(0);
    for (let k = 0; asset.skinning && k < 4; k++) bones[asset.skinning.joints[v * 4 + k]!]! += asset.skinning.weights[v * 4 + k]!;
    return [...vertex, ...bones];
  }));
}

/** The largest difference of each kind between the two triangle sets, matched whatever their order. */
function worstError(before: number[][][], after: number[][][]): { position: number; normal: number; uv: number; weight: number } {
  expect(after.length).toBe(before.length);
  const worst = { position: 0, normal: 0, uv: 0, weight: 0 };
  const free = new Set(after.keys());
  const diff = (a: number[], b: number[], from: number, to: number): number =>
    a.slice(from, to).reduce((max, x, i) => Math.max(max, Math.abs(x - b[from + i]!)), 0);
  for (const tri of before) {
    let best = { score: Infinity, index: -1, corners: [] as number[][] };
    for (const index of free) {
      for (let turn = 0; turn < 3; turn++) {
        const corners = [0, 1, 2].map((c) => after[index]![(c + turn) % 3]!);
        const score = corners.reduce((s, corner, c) => s + diff(tri[c]!, corner, 0, 3) * 100 + diff(tri[c]!, corner, 3, 8), 0);
        if (score < best.score) best = { score, index, corners };
      }
    }
    free.delete(best.index);
    best.corners.forEach((corner, c) => {
      worst.position = Math.max(worst.position, diff(tri[c]!, corner, 0, 3));
      worst.normal = Math.max(worst.normal, diff(tri[c]!, corner, 3, 6));
      worst.uv = Math.max(worst.uv, diff(tri[c]!, corner, 6, 8));
      worst.weight = Math.max(worst.weight, diff(tri[c]!, corner, 9, 73));
    });
  }
  return worst;
}

function meanError(a: Uint8Array, b: Uint8Array, channel: number): number {
  let sum = 0;
  for (let i = channel; i < a.length; i += 4) sum += Math.abs(a[i]! - b[i]!);
  return sum / (a.length / 4);
}

describe('compressGlb', () => {
  for (const [name, preset, animated] of [['skinned', 'humanoid', true], ['static', 'tank', false]] as const) {
    test(`keeps a ${name} mesh, its material and its textures`, async () => {
      const plain = await fixture(preset, animated);
      const { bytes } = await compressGlb(plain);
      const json = new TextDecoder().decode(bytes.subarray(20, 20 + new DataView(bytes.buffer, bytes.byteOffset).getUint32(12, true)));
      for (const extension of ['EXT_meshopt_compression', 'KHR_mesh_quantization', 'KHR_texture_basisu']) {
        expect(json).toContain(extension);
      }

      const before = await parse(plain);
      const after = await parse(bytes);
      const size = Math.max(...before.normScale!);
      const rest = worstError(triangles(before), triangles(after));
      expect(rest.position).toBeLessThan(size / 4000);
      expect(rest.normal).toBeLessThan(0.02);
      expect(rest.uv).toBeLessThan(1 / 1000);
      expect(rest.weight).toBeLessThan(1 / 100);
      before.normScale!.forEach((s, k) => expect(after.normScale![k]).toBeCloseTo(s, 2));

      expect(after.skins.length).toBe(before.skins.length);
      expect(after.animations.map((c) => c.name)).toEqual(before.animations.map((c) => c.name));
      for (let clip = 0; clip < before.animations.length; clip++) {
        const t = before.animations[clip]!.duration * 0.37;
        const posed = worstError(
          triangles(before, evaluateSkinnedVertices(before, t, undefined, clip)),
          triangles(after, evaluateSkinnedVertices(after, t, undefined, clip)),
        );
        expect(posed.position).toBeLessThan(size / 200);
      }

      const material = after.material;
      expect(material.teamColor).toBe('alpha');
      expect([material.metallicFactor, material.roughnessFactor]).toEqual([1, 1]);
      for (const [image, texel, limit] of [
        [material.albedoImageBytes!, albedo, 8],
        [material.normalImageBytes!, bumps, 3],
        [material.metallicRoughnessImageBytes!, roughness, 3],
      ] as const) {
        expect(isKtx2(image)).toBe(true);
        const decoded = await transcodeKtx2(image, NONE);
        expect([decoded.format, decoded.width, decoded.height]).toEqual(['rgba8unorm', SIDE, SIDE]);
        expect(decoded.levels.length).toBe(Math.log2(SIDE) + 1);
        for (let channel = 0; channel < 4; channel++) expect(meanError(decoded.levels[0]!, pixels(texel), channel)).toBeLessThan(limit);
      }
      // The mask itself: nothing crosses the middle
      const mask = (await transcodeKtx2(material.albedoImageBytes!, NONE)).levels[0]!;
      for (let x = 0; x < SIDE; x++) expect(mask[x * 4 + 3]! > 127).toBe(x < SIDE / 2);

      const memory = estimateGraphicsMemory(after);
      expect(memory.textures).toBeLessThan(estimateGraphicsMemory(before).textures / 3);
      expect(memory.texturesRgba8).toBe(estimateGraphicsMemory(before).textures);
    }, 60000);
  }

  test('keeps several skinned meshes of one skeleton, each quantized at its own scale', async () => {
    const io = new NodeIO();
    const document = await io.readBinary(await fixture('humanoid', true));
    const root = document.getRoot();
    const node = root.listNodes().find((n) => n.getMesh())!;
    // A second mesh, half as large and off to the side, bound to the same bones
    const mesh = document.createMesh('pack');
    for (const prim of node.getMesh()!.listPrimitives()) {
      const position = prim.getAttribute('POSITION')!;
      const moved = position.clone().setArray(Float32Array.from(position.getArray()!, (v, i) => v * 0.5 + (i % 3 === 0 ? 2 : 0)));
      mesh.addPrimitive(prim.clone().setAttribute('POSITION', moved));
    }
    root.listScenes()[0]!.addChild(document.createNode('pack').setMesh(mesh).setSkin(node.getSkin()));
    const plain = await io.writeBinary(document);

    const { bytes } = await compressGlb(plain);
    const before = await parse(plain);
    const after = await parse(bytes);
    const size = Math.max(...before.normScale!);
    expect(worstError(triangles(before), triangles(after)).position).toBeLessThan(size / 2000);
    const t = before.animations[0]!.duration * 0.6;
    const posed = worstError(triangles(before, evaluateSkinnedVertices(before, t)), triangles(after, evaluateSkinnedVertices(after, t)));
    expect(posed.position).toBeLessThan(size / 200);
  }, 60000);

  // As `gltfpack` writes them: small stored uv, scaled back up on the textures
  test('scales quantized uv by the texture transform', async () => {
    const plain = await fixture('tank', false);
    const io = new NodeIO().registerExtensions([KHRTextureTransform]);
    const document = await io.readBinary(plain);
    const transforms = document.createExtension(KHRTextureTransform);
    const done = new Set<unknown>();
    for (const prim of document.getRoot().listMeshes().flatMap((m) => m.listPrimitives())) {
      const uv = prim.getAttribute('TEXCOORD_0')!;
      if (done.has(uv)) continue;
      done.add(uv);
      uv.setArray(Float32Array.from(uv.getArray()!, (v) => v / 2));
    }
    for (const m of document.getRoot().listMaterials()) {
      for (const info of [m.getBaseColorTextureInfo(), m.getNormalTextureInfo(), m.getMetallicRoughnessTextureInfo()]) {
        info!.setExtension('KHR_texture_transform', transforms.createTransform().setScale([2, 2]));
      }
    }
    const { bytes } = await compressGlb(await io.writeBinary(document));
    const error = worstError(triangles(await parse(plain)), triangles(await parse(bytes)));
    expect(error.uv).toBeLessThan(1 / 1000);
  }, 60000);

  test('a file without compression loads the same through either loader', async () => {
    const plain = await fixture('tank', true);
    expect(await parse(plain)).toEqual(parseGlbPbrAsset(Uint8Array.from(plain).buffer));
  });
});

describe('transcodeKtx2', () => {
  test('picks a format the device has, and RGBA8 without one', async () => {
    const image = await encodeKtx2(pixels(albedo), SIDE, SIDE, { color: true });
    const format = async (support: Partial<TextureSupport>) => (await transcodeKtx2(image, { ...NONE, ...support })).format;
    expect(await format({ bc: true, astc: true, etc2: true })).toBe('bc7-rgba-unorm');
    expect(await format({ astc: true, etc2: true })).toBe('astc-4x4-unorm');
    expect(await format({ etc2: true })).toBe('etc2-rgba8unorm');
    expect(await format({})).toBe('rgba8unorm');
    const bc = await transcodeKtx2(image, { ...NONE, bc: true });
    expect(bc.levels[0]!.length).toBe(SIDE * SIDE);
    expect(bc.levels.at(-1)!.length).toBe(16);
    expect(imageSize(image)).toEqual({ width: SIDE, height: SIDE });
  });

  test('rebuilds Z of a two-channel normal map, or keeps two channels where the GPU has such a format', async () => {
    const image = markTwoChannel(await encodeKtx2(pixels(bumpsTwoChannel), SIDE, SIDE, { color: false, normal: true }));

    const decoded = await transcodeKtx2(image, NONE);
    for (let channel = 0; channel < 3; channel++) expect(meanError(decoded.levels[0]!, pixels(bumps), channel)).toBeLessThan(3);
    expect((await transcodeKtx2(image, { ...NONE, bc: true, astc: true })).format).toBe('bc5-rg-unorm');
    expect((await transcodeKtx2(image, { ...NONE, astc: true, etc2: true })).format).toBe('eac-rg11unorm');
  });

  test('uploads every level of the file, in the colour space of the slot', async () => {
    Object.assign(globalThis, { GPUTextureUsage: { TEXTURE_BINDING: 4, COPY_DST: 2, RENDER_ATTACHMENT: 16 } });
    const image = await encodeKtx2(pixels(albedo), SIDE, SIDE, { color: true });
    for (const [features, format] of [[['texture-compression-bc'], 'bc7-rgba-unorm-srgb'], [[], 'rgba8unorm-srgb']] as const) {
      const made: GPUTextureDescriptor[] = [];
      const writes: number[] = [];
      const device = {
        features: new Set<string>(features),
        createTexture: (d: GPUTextureDescriptor) => { made.push(d); return {}; },
        queue: { writeTexture: (to: { mipLevel: number }) => { writes.push(to.mipLevel); } },
      } as unknown as GPUDevice;
      await createGltfGpuTexture(device, image, 'image/ktx2', 'rgba8unorm-srgb');
      expect([made[0]!.format, made[0]!.mipLevelCount]).toEqual([format, 8]);
      expect(writes).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    }
  });
});

describe('import-glb', () => {
  test('--compress writes all three LODs, and compressed files import again', async () => {
    const input = join(tmp, 'walker.glb');
    writeFileSync(input, await fixture('humanoid', true));
    const first = await importAsset({ input, name: 'walker', outDir: join(tmp, 'out'), compress: true });
    for (const size of first.sizes!) expect(size.compressed).toBeLessThan(size.plain);
    const again = await importAsset({ input: first.lod0, name: 'again', outDir: join(tmp, 'again') });
    expect(again.tris.lod0).toBe(first.tris.lod0);
    const asset = await parse(new Uint8Array(readFileSync(again.lod0)));
    expect(isKtx2(asset.material.normalImageBytes!)).toBe(true);
    expect(asset.material.teamColor).toBe('alpha');
  }, 60000);
});
