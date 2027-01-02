import { afterAll, describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { AnimationStateMachine } from '../hosts/web/src/anim_graph';
import { AssetManager, type AssetManifest } from '../hosts/web/src/assets';
import {
  type GltfAnimationClip,
  type PbrMeshAsset,
  evaluateSkinnedVertices,
  parseGlbPbrAsset,
} from '../hosts/web/src/gltf_pbr';
import { autoRigAsset, exportRiggedGlb, generateRiggedPresetGlb } from '../hosts/web/src/rigging';
import { decimatePbrAsset, mapCanonicalClips, triangleCount } from './import-glb';

const TOOL = resolve(import.meta.dir, 'import-glb.ts');
const tmp = mkdtempSync(join(tmpdir(), 'bloodfront-import-glb-test-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

function parse(bytes: Uint8Array): PbrMeshAsset {
  return parseGlbPbrAsset(Uint8Array.from(bytes).buffer);
}

/** Splits every triangle into four, `levels` times, with each face keeping its own vertices. */
function subdivide(asset: PbrMeshAsset, levels: number): PbrMeshAsset {
  let tris: number[][][] = [];
  const src = asset.rawBindVertices ?? asset.vertices;
  for (let i = 0; i < asset.indices.length; i += 3) {
    tris.push([0, 1, 2].map((k) => Array.from(src.subarray(asset.indices[i + k]! * 9, asset.indices[i + k]! * 9 + 9))));
  }
  const mid = (a: number[], b: number[]): number[] => a.map((v, k) => (v + b[k]!) / 2);
  for (let l = 0; l < levels; l++) {
    tris = tris.flatMap(([a, b, c]) => {
      const ab = mid(a!, b!), bc = mid(b!, c!), ca = mid(c!, a!);
      return [[a!, ab, ca], [ab, b!, bc], [ca, bc, c!], [ab, bc, ca]];
    });
  }
  const verts = new Float32Array(tris.flat(2));
  return {
    vertices: verts,
    indices: Uint32Array.from({ length: verts.length / 9 }, (_, i) => i),
    material: { ...asset.material, albedoImageBytes: new Uint8Array([1, 2, 3, 4]), albedoMimeType: 'image/png' },
    animations: [],
    hasUvs: true,
    skins: [],
    nodeCount: 1,
  };
}

function highPoly(preset: 'humanoid' | 'mech'): PbrMeshAsset {
  return autoRigAsset(subdivide(parse(generateRiggedPresetGlb(preset)), 3), preset);
}

function bounds(asset: PbrMeshAsset): number[] {
  const out = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  for (let i = 0; i < asset.vertices.length; i += 9) {
    for (let k = 0; k < 3; k++) {
      const v = asset.vertices[i + k]! * (asset.normScale?.[k] ?? 1) + (asset.normOffset?.[k] ?? 0);
      out[k] = Math.min(out[k]!, v);
      out[k + 3] = Math.max(out[k + 3]!, v);
    }
  }
  return out;
}

function expectClose(actual: ArrayLike<number>, expected: ArrayLike<number>, digits = 4): void {
  expect(actual.length).toBe(expected.length);
  for (let i = 0; i < actual.length; i++) expect(actual[i]!).toBeCloseTo(expected[i]!, digits);
}

function maxDelta(a: Float32Array, b: Float32Array): number {
  return a.reduce((m, v, i) => Math.max(m, Math.abs(v - b[i]!)), 0);
}

function runTool(...args: string[]): { code: number; out: string; err: string } {
  const r = Bun.spawnSync(['bun', TOOL, ...args]);
  return { code: r.exitCode, out: r.stdout.toString(), err: r.stderr.toString() };
}

function clip(name: string): GltfAnimationClip {
  return { name, duration: 1, tracks: [] };
}

/** A GLB with arbitrary nodes that all draw the same one-triangle mesh, and an optional skin. */
function buildGlb(doc: {
  nodes: object[];
  roots: number[];
  joints?: number[];
  ibms?: number[][];
  track?: { node: number; values: number[] };
  extra?: object;
}): Uint8Array {
  const chunks: number[][] = [
    [0, 0, 0, 1, 0, 0, 0, 1, 0],
    [0, 0, 1, 0, 0, 1, 0, 0, 1],
  ];
  const accessors: object[] = [
    { bufferView: 0, componentType: 5126, count: 3, type: 'VEC3' },
    { bufferView: 1, componentType: 5126, count: 3, type: 'VEC3' },
  ];
  const add = (data: number[], count: number, type: string): number => {
    accessors.push({ bufferView: chunks.length, componentType: 5126, count, type });
    return chunks.push(data) - 1;
  };
  const attributes: Record<string, number> = { POSITION: 0, NORMAL: 1 };
  const meshes: object[] = [{ primitives: [{ attributes }] }];
  const gltf: Record<string, unknown> = { asset: { version: '2.0' }, scenes: [{ nodes: doc.roots }], nodes: doc.nodes, meshes, accessors, ...doc.extra };
  if (doc.joints) {
    const weights = add([1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0], 3, 'VEC4');
    accessors.push({ bufferView: chunks.length, componentType: 5123, count: 3, type: 'VEC4' });
    chunks.push([0, 0, 0, 0, 0, 0]);
    meshes.push({ primitives: [{ attributes: { ...attributes, WEIGHTS_0: weights, JOINTS_0: accessors.length - 1 } }] });
    gltf.skins = [{ joints: doc.joints, inverseBindMatrices: add(doc.ibms!.flat(), doc.joints.length, 'MAT4') }];
  }
  if (doc.track) {
    const input = add([0, 1], 2, 'SCALAR');
    const output = add(doc.track.values, 2, 'VEC3');
    gltf.animations = [{ name: 'Walk_Loop', samplers: [{ input, output }], channels: [{ sampler: 0, target: { node: doc.track.node, path: 'translation' } }] }];
  }
  let byteOffset = 0;
  gltf.bufferViews = chunks.map((c) => {
    const view = { buffer: 0, byteOffset, byteLength: c.length * 4 };
    byteOffset += view.byteLength;
    return view;
  });
  gltf.buffers = [{ byteLength: byteOffset }];
  const text = JSON.stringify(gltf);
  const json = new TextEncoder().encode(text.padEnd(Math.ceil(text.length / 4) * 4));
  const out = new Uint8Array(28 + json.length + byteOffset);
  new Uint32Array(out.buffer, 0, 5).set([0x46546c67, 2, out.length, json.length, 0x4e4f534a]);
  out.set(json, 20);
  new Uint32Array(out.buffer, 20 + json.length, 2).set([byteOffset, 0x004e4942]);
  new Float32Array(out.buffer, 28 + json.length).set(chunks.flat());
  return out;
}

/** Model-space vertex positions of `asset` at `time` in its first clip. */
function posed(asset: PbrMeshAsset, time: number): number[] {
  const v = evaluateSkinnedVertices(asset, time);
  return Array.from({ length: v.length / 9 }, (_, i) =>
    [0, 1, 2].map((k) => v[i * 9 + k]! * asset.normScale![k]! + asset.normOffset![k]!)).flat();
}

describe('decimatePbrAsset', () => {
  for (const preset of ['humanoid', 'mech'] as const) {
    test(`${preset}: skinned LOD1 keeps the rig, static LOD2 keeps the shape`, () => {
      const lod0 = highPoly(preset);
      expect(triangleCount(lod0)).toBeGreaterThan(2000);

      const lod1 = decimatePbrAsset(lod0, 600);
      expect(triangleCount(lod1)).toBeLessThanOrEqual(600);
      expect(triangleCount(lod1)).toBeGreaterThan(200);
      expect(decimatePbrAsset(lod0, 600)).toEqual(lod1);

      const back = parse(exportRiggedGlb(lod1));
      expectClose(bounds(back), bounds(lod0));
      expect(back.skins[0]!.joints).toEqual(lod0.skins[0]!.joints);
      expect(back.skins[0]!.inverseBindMatrices).toEqual(lod0.skins[0]!.inverseBindMatrices);
      expect(back.skins[0]!.inverseBindMatrices.every(Number.isFinite)).toBe(true);
      expect(back.hierarchy!.parents).toEqual(lod0.hierarchy!.parents);
      expect(back.animations.map((a) => a.name)).toEqual(['idle', 'walk', 'fire', 'die']);
      expect(back.material.albedoImageBytes).toEqual(new Uint8Array([1, 2, 3, 4]));

      const { weights } = back.skinning!;
      for (let i = 0; i < weights.length; i += 4) {
        expect(weights[i]! + weights[i + 1]! + weights[i + 2]! + weights[i + 3]!).toBe(1);
      }
      for (let i = 0; i < back.vertices.length; i += 9) {
        expect(Math.hypot(back.vertices[i + 3]!, back.vertices[i + 4]!, back.vertices[i + 5]!)).toBeCloseTo(1, 4);
      }
      for (let i = 0; i < back.indices.length; i += 3) {
        expect(new Set(back.indices.subarray(i, i + 3)).size).toBe(3);
      }
      const walk = back.animations[1]!;
      expect(maxDelta(evaluateSkinnedVertices(back, 0, undefined, 1), evaluateSkinnedVertices(back, walk.duration * 0.25, undefined, 1))).toBeGreaterThan(0.01);

      const lod2 = parse(exportRiggedGlb(decimatePbrAsset(lod0, 160, { silhouette: true })));
      expect(triangleCount(lod2)).toBeLessThanOrEqual(160);
      expect(triangleCount(lod2)).toBeGreaterThan(12);
      expect([lod2.skins.length, lod2.animations.length]).toEqual([0, 0]);
      expect(lod2.skinning).toBeUndefined();
      expect(lod2.material.albedoImageBytes).toBeUndefined();
      expectClose(bounds(lod2), bounds(lod0));
    });
  }

  test('keeps the materials apart, in the LODs too', () => {
    const src = highPoly('humanoid');
    const half = Math.floor(src.indices.length / 6) * 3;
    const red = { ...src.material, baseColorFactor: [1, 0, 0, 1] as [number, number, number, number] };
    const lod0: PbrMeshAsset = {
      ...src,
      submeshes: [
        { firstIndex: 0, indexCount: half, material: src.material, materialIndex: 0 },
        { firstIndex: half, indexCount: src.indices.length - half, material: red, materialIndex: 1 },
      ],
    };
    for (const lod of [decimatePbrAsset(lod0, 600), decimatePbrAsset(lod0, 160, { silhouette: true })]) {
      const subs = parse(exportRiggedGlb(lod)).submeshes!;
      expect(subs.map((s) => s.materialIndex)).toEqual([0, 1]);
      expect(subs[1]!.material.baseColorFactor).toEqual([1, 0, 0, 1]);
      expect(subs.every((s) => s.indexCount > 0)).toBe(true);
      expect(subs[0]!.indexCount + subs[1]!.indexCount).toBe(lod.indices.length);
      expect(subs[1]!.firstIndex).toBe(subs[0]!.indexCount);
    }
  });

  test('always goes below the source when it is over target, even for a plain box', () => {
    const box = parse(generateRiggedPresetGlb('tank'));
    for (const target of [1, 10, triangleCount(box) - 1]) {
      const out = decimatePbrAsset(box, target);
      expect(triangleCount(out)).toBeLessThan(triangleCount(box));
      expect(triangleCount(out)).toBeGreaterThan(0);
    }
    expect(decimatePbrAsset(box, 5000)).toBe(box);
  });
});

describe('mapCanonicalClips', () => {
  const names = (...input: string[]) => mapCanonicalClips(input.map(clip)).clips.map((c) => c.name);
  const mapped = (...input: string[]) => mapCanonicalClips(input.map(clip)).mapped;

  test('aliases common names, keeps the originals and puts idle first', () => {
    expect(names('Attack', 'Collapse', 'Run', 'Stand')).toEqual(
      ['idle', 'walk', 'fire', 'die', 'Attack', 'Collapse', 'Run', 'Stand']);
    expect(mapped('Stand', 'Run', 'Attack', 'Collapse')).toEqual({ idle: 'Stand', walk: 'Run', fire: 'Attack', die: 'Collapse' });
  });

  test('adds no copy of a name that already matches, whatever its case', () => {
    expect(names('die', 'fire', 'walk', 'idle')).toEqual(['idle', 'walk', 'fire', 'die']);
    expect(names('Walk', 'Idle')).toEqual(['Idle', 'Walk']);
  });

  test('matches whole words and prefers the plainest clip', () => {
    expect(mapped('Sword_Idle', 'Idle_Loop', 'Walk_Loop', 'Sword_Attack', 'Death01'))
      .toEqual({ idle: 'Sword_Idle', walk: 'Walk_Loop', fire: 'Sword_Attack', die: 'Death01' });
    expect(mapped('Armature|Soldier_Running', 'Armature|Soldier_Breathing')).toEqual({ walk: 'Armature|Soldier_Running', idle: 'Armature|Soldier_Breathing' });
    expect(mapped('Run_Attack', 'Run')).toEqual({ walk: 'Run', fire: 'Run_Attack' });
    expect(mapped('Dance', 'Firefly')).toEqual({});
  });
});

describe('import-glb CLI', () => {
  test('writes three LODs and a manifest the web host can load', async () => {
    const lod0 = highPoly('humanoid');
    lod0.animations = lod0.animations.map((c, i) => ({ ...c, name: ['Stand', 'Run', 'Attack', 'Collapse'][i]! }));
    const input = join(tmp, 'turtle.glb');
    writeFileSync(input, exportRiggedGlb(lod0));
    const outDir = join(tmp, 'turtle');

    const run = runTool(input, '--name', 'turtle_gladiator', '--out-dir', outDir, '--json');
    expect(run.err).toBe('');
    expect(run.code).toBe(0);
    const report = JSON.parse(run.out);
    expect(report.name).toBe('turtle_gladiator');
    expect(report.bones).toBe(8);
    expect(report.clipsMapped).toEqual({ idle: 'Stand', walk: 'Run', fire: 'Attack', die: 'Collapse' });
    expect(report.warnings).toEqual([]);
    expect(report.manifestPath).toBe(join(outDir, 'manifest.json'));

    const tiers = ['lod0', 'lod1', 'lod2'] as const;
    const meshes = tiers.map((t) => parse(readFileSync(report[t])));
    expect(meshes.map(triangleCount)).toEqual(tiers.map((t) => report.tris[t]));
    expect(report.tris.lod0).toBe(triangleCount(lod0));
    expect(report.tris.lod1).toBeLessThanOrEqual(Math.min(1200, Math.round(report.tris.lod0 / 4)));
    expect(report.tris.lod2).toBeLessThanOrEqual(160);
    expect(meshes.map((m) => m.skins.length)).toEqual([1, 1, 0]);
    for (const m of meshes.slice(0, 2)) {
      expect(m.animations.map((a) => a.name)).toEqual(['idle', 'walk', 'fire', 'die', 'Stand', 'Run', 'Attack', 'Collapse']);
      // The state machine finds `walk` by name and plays what the input called `Run`.
      const walk = new AnimationStateMachine('walk');
      walk.update(0.2, m);
      expect(maxDelta(walk.evaluateSkinned(m), evaluateSkinnedVertices(m, 0.2, undefined, 5))).toBeLessThan(1e-4);
      expect(maxDelta(walk.evaluateSkinned(m), evaluateSkinnedVertices(m, 0.2, undefined, 0))).toBeGreaterThan(0.01);
    }

    const manifest = JSON.parse(readFileSync(report.manifestPath, 'utf8')) as AssetManifest;
    const file = (t: string) => `turtle_gladiator_${t}.glb`;
    expect(manifest).toEqual({
      version: 1,
      assets: {
        turtle_gladiator: {
          uri: file('lod0'),
          kind: 'mesh',
          lod: { lod0: file('lod0'), lod1: file('lod1'), lod2: file('lod2'), distances: [75, 165] },
          fallbackKind: 0,
        },
      },
    });
    const assets = new AssetManager();
    await assets.loadManifest({ ...manifest, baseUrl: '/units' });
    expect(assets.resolveUri('turtle_gladiator', 1).uri).toBe('/units/turtle_gladiator_lod1.glb');

    // LOD2 is frozen in idle's first frame, in the same model space as LOD0.
    const idle = posed(meshes[0]!, 0);
    const top = (v: number[]) => v.filter((_, i) => i % 3 === 1).reduce((a, b) => Math.max(a, b));
    expect(bounds(meshes[2]!)[4]).toBeCloseTo(top(idle), 3);
  });

  test('merges into an existing manifest and refuses a broken one', () => {
    const input = join(tmp, 'mech.glb');
    writeFileSync(input, generateRiggedPresetGlb('mech'));
    const manifest = join(tmp, 'merge', 'manifest.json');
    const outDir = join(tmp, 'merge', 'units');
    expect(runTool(input, '--name', 'a', '--out-dir', outDir, '--manifest', manifest, '--budget', 'infantry').code).toBe(0);
    const first = JSON.parse(readFileSync(manifest, 'utf8'));
    first.assets.boom = 'boom.wav';
    first.note = 'keep me';
    writeFileSync(manifest, JSON.stringify(first));
    expect(runTool(input, '--name', 'b', '--out-dir', outDir, '--manifest', manifest).code).toBe(0);
    const merged = JSON.parse(readFileSync(manifest, 'utf8'));
    expect(Object.keys(merged.assets)).toEqual(['a', 'boom', 'b']);
    expect(merged.note).toBe('keep me');
    expect(merged.assets.a.fallbackKind).toBe(1);
    expect(merged.assets.b.uri).toBe('units/b_lod0.glb');

    writeFileSync(manifest, '{ broken');
    expect(runTool(input, '--name', 'c', '--out-dir', outDir, '--manifest', manifest).code).toBe(1);
    expect(readFileSync(manifest, 'utf8')).toBe('{ broken');
  });

  test('--preset rigs a static mesh, --strict enforces the budget, bad usage exits 2', () => {
    const input = join(tmp, 'static.glb');
    writeFileSync(input, exportRiggedGlb(subdivide(parse(generateRiggedPresetGlb('humanoid')), 3)));
    const rigged = JSON.parse(runTool(input, '--name', 'r', '--out-dir', join(tmp, 'r'), '--preset', 'humanoid', '--json').out);
    expect(rigged.bones).toBe(8);
    expect(Object.keys(rigged.clipsMapped)).toEqual(['idle', 'walk', 'fire', 'die']);

    const plain = JSON.parse(runTool(input, '--name', 'p', '--out-dir', join(tmp, 'p'), '--max-tris', '100', '--json').out);
    expect(plain.bones).toBe(0);
    expect(plain.warnings.join()).toContain('will not animate');
    expect(plain.warnings.join()).toContain('over the limit of 100');

    const strict = runTool(input, '--name', 's', '--out-dir', join(tmp, 's'), '--max-tris', '100', '--strict');
    expect(strict.code).toBe(1);
    expect(existsSync(join(tmp, 's'))).toBe(false);

    expect(runTool('--help').code).toBe(0);
    expect(runTool(input, '--name', '../x', '--out-dir', tmp).code).toBe(2);
    expect(runTool(input, '--name', 'x', '--out-dir', tmp, '--lod1-tris', 'lots').code).toBe(2);
  });
});

describe('real-world scene layouts', () => {
  const importGlb = (name: string, glb: Uint8Array) => {
    const input = join(tmp, `${name}.glb`);
    writeFileSync(input, glb);
    const run = runTool(input, '--name', name, '--out-dir', join(tmp, name), '--json');
    expect(run.err).toBe('');
    const report = JSON.parse(run.out);
    return { report, lod0: parse(readFileSync(report.lod0)) };
  };

  test('static parts on separate nodes stay where they were', () => {
    const { lod0 } = importGlb('parts', buildGlb({
      nodes: [{ mesh: 0 }, { mesh: 0, translation: [5, 2, 0], scale: [2, 2, 2] }],
      roots: [0, 1],
    }));
    expectClose(bounds(lod0), [0, 0, 0, 7, 4, 0], 3);
  });

  test('turret and barrel stay parts that aim and recoil, in every LOD', () => {
    const { report } = importGlb('tank_parts', buildGlb({
      nodes: [
        { name: 'tank_part_hull', mesh: 0, scale: [4, 1, 6] },
        { name: 'tank_part_turret', mesh: 0, translation: [0, 1, 0] },
        { name: 'part_weapon.001', mesh: 0, translation: [0, 1.5, 1], extras: { recoil: 0.5 } },
      ],
      roots: [0, 1, 2],
    }));
    for (const tier of ['lod0', 'lod1', 'lod2'] as const) {
      const lod = parse(readFileSync(report[tier]));
      const at = (part: number) => Array.from(lod.indices).filter((v) => Math.floor(lod.vertices[v * 9 + 8]!) === part).length;
      // One triangle each; LOD1 and LOD2 of a model this small may drop some, but never join two parts
      if (tier === 'lod0') expect([at(0), at(2), at(3), lod.recoilTravel]).toEqual([3, 3, 3, 0.5]);
      else expect(at(0) + at(2) + at(3)).toBe(lod.indices.length);
      expectClose(bounds(lod), [0, 0, 0, 4, 2.5, 1], 3);
    }
  });

  test('bones keep their names, so that a turret bone still aims', () => {
    const { lod0 } = importGlb('tank_bones', buildGlb({
      nodes: [{ name: 'root', children: [1] }, { name: 'turret' }, { name: 'body', mesh: 1, skin: 0 }],
      roots: [0, 2],
      joints: [1],
      ibms: [[1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]],
      track: { node: 0, values: [0, 0, 0, 1, 0, 0] },
    }));
    expect(lod0.nodeNames).toContain('turret');
    expect(lod0.nodeNames![lod0.turretNode!]).toBe('turret');
  });

  test('parts moved by node animation become skinned and still move', () => {
    const { report, lod0 } = importGlb('cart', buildGlb({
      nodes: [{ mesh: 0 }, { mesh: 0, translation: [5, 0, 0] }],
      roots: [0, 1],
      track: { node: 1, values: [5, 0, 0, 9, 0, 0] },
    }));
    expect(report.bones).toBe(2);
    expect(report.clipsMapped).toEqual({ walk: 'Walk_Loop' });
    expectClose(posed(lod0, 0.5), [0, 0, 0, 1, 0, 0, 0, 1, 0, 7, 0, 0, 8, 0, 0, 7, 1, 0]);
  });

  test('a scaled armature, and eyes parented to a bone, survive in every pose', () => {
    // Centimetre mesh under a 0.01 armature, as Mixamo and Blender write it, plus an unskinned mesh on the bone.
    const { report, lod0 } = importGlb('armature', buildGlb({
      nodes: [
        { scale: [0.01, 0.01, 0.01], children: [1, 3] },
        { translation: [0, 100, 0], children: [2] },
        { mesh: 0, translation: [0, 50, 0], scale: [100, 100, 100] },
        { mesh: 1, skin: 0 },
      ],
      roots: [0],
      joints: [1],
      ibms: [[100, 0, 0, 0, 0, 100, 0, 0, 0, 0, 100, 0, 0, -100, 0, 1]],
      track: { node: 1, values: [0, 100, 0, 200, 100, 0] },
    }));
    expect(report.bones).toBe(2);
    // First the eye (1.5 m up, riding the bone), then the body; both slide 1 m along X by half time.
    expectClose(posed(lod0, 0), [0, 1.5, 0, 1, 1.5, 0, 0, 2.5, 0, 0, 0, 0, 1, 0, 0, 0, 1, 0]);
    expectClose(posed(lod0, 0.5), [1, 1.5, 0, 2, 1.5, 0, 1, 2.5, 0, 1, 0, 0, 2, 0, 0, 1, 1, 0]);
    expectClose(bounds(lod0), [0, 0, 0, 1, 2.5, 0], 3);
  });

  test('65 bones shrink to the ones that carry weight', () => {
    const count = 65;
    const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
    const { report } = importGlb('bones', buildGlb({
      nodes: [...Array.from({ length: count }, () => ({})), { mesh: 1, skin: 0 }],
      roots: Array.from({ length: count + 1 }, (_, i) => i),
      joints: Array.from({ length: count }, (_, i) => i),
      ibms: Array.from({ length: count }, () => identity),
      track: { node: 0, values: [0, 0, 0, 1, 0, 0] },
    }));
    expect(report.bones).toBe(1);
  });

  test('warns about several materials and rejects Draco meshes', () => {
    const glb = (extra: object) => buildGlb({ nodes: [{ mesh: 0 }, { mesh: 1 }], roots: [0, 1], extra });
    const primitive = (material: number) => ({ primitives: [{ attributes: { POSITION: 0, NORMAL: 1 }, material }] });
    const two = importGlb('materials', glb({ meshes: [primitive(0), primitive(1)], materials: [{}, {}] }));
    expect(two.report.warnings.join()).toContain('2 materials');

    const input = join(tmp, 'draco.glb');
    writeFileSync(input, buildGlb({ nodes: [{ mesh: 0 }], roots: [0], extra: { extensionsRequired: ['KHR_draco_mesh_compression'] } }));
    const run = runTool(input, '--name', 'draco', '--out-dir', join(tmp, 'draco'));
    expect(run.code).toBe(1);
    expect(run.err).toContain('KHR_draco_mesh_compression is not supported');
  });
});
