import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  type PbrMeshAsset,
  createSkinningScratch,
  evaluateSkinnedVertices,
  parseGlbPbrAsset,
} from '../hosts/web/src/gltf_pbr';
import {
  RIG_PRESETS,
  type RigPreset,
  autoRigAsset,
  buildSkeletonGizmoLines,
  exportRiggedGlb,
  generateRiggedPresetGlb,
  inspectGlbRig,
} from '../hosts/web/src/rigging';
import { AnimationStateMachine } from '../hosts/web/src/anim_graph';

const EXPECTED_BONE_COUNTS: Record<RigPreset, number> = {
  humanoid: 8,
  mech: 7,
  tank: 4,
  turret: 4,
  ship: 5,
};

const REQUIRED_CLIPS = ['idle', 'walk', 'fire', 'die'] as const;

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

function maxVertexDisplacement(a: Float32Array, b: Float32Array): number {
  let maxDist = 0;
  const vCount = a.length / 9;
  for (let i = 0; i < vCount; i++) {
    const off = i * 9;
    const dx = a[off]! - b[off]!;
    const dy = a[off + 1]! - b[off + 1]!;
    const dz = a[off + 2]! - b[off + 2]!;
    const d = Math.hypot(dx, dy, dz);
    if (d > maxDist) maxDist = d;
  }
  return maxDist;
}

describe('Bloodfront Rigging & Auto-Skinning Pipeline', () => {
  for (const preset of RIG_PRESETS) {
    test(`preset "${preset}" generates valid GLB, round-trips cleanly, and deforms across all 4 clips`, () => {
      const glb = generateRiggedPresetGlb(preset);
      expect(glb.byteLength).toBeGreaterThan(20);
      expect(glb.byteLength % 4).toBe(0);

      // Verify GLB 2.0 header
      const dv = new DataView(glb.buffer, glb.byteOffset, glb.byteLength);
      expect(dv.getUint32(0, true)).toBe(0x46546c67);
      expect(dv.getUint32(4, true)).toBe(2);
      expect(dv.getUint32(8, true)).toBe(glb.byteLength);

      // Round-trip through parseGlbPbrAsset
      const ab = toArrayBuffer(glb);
      const parsed = parseGlbPbrAsset(ab);
      const summary = inspectGlbRig(ab, parsed);

      const expectedBones = EXPECTED_BONE_COUNTS[preset];
      expect(summary.boneCount).toBe(expectedBones);
      expect(summary.hasSkinning).toBe(true);
      expect(parsed.skins.length).toBe(1);
      expect(parsed.skins[0]!.joints.length).toBe(expectedBones);
      expect(parsed.skinning).toBeDefined();

      // Verify all inverseBindMatrices are finite
      const ibms = parsed.skins[0]!.inverseBindMatrices;
      expect(ibms.length).toBe(expectedBones * 16);
      for (let i = 0; i < ibms.length; i++) {
        expect(Number.isFinite(ibms[i]!)).toBe(true);
      }

      // Verify every vertex has normalized 4-bone weights summing to 1.0 and valid joint indices
      const vCount = parsed.vertices.length / 9;
      expect(vCount).toBeGreaterThan(24);
      const { joints, weights } = parsed.skinning!;
      expect(joints.length).toBe(vCount * 4);
      expect(weights.length).toBe(vCount * 4);
      for (let i = 0; i < vCount; i++) {
        const wSum =
          weights[i * 4]! +
          weights[i * 4 + 1]! +
          weights[i * 4 + 2]! +
          weights[i * 4 + 3]!;
        expect(Math.abs(wSum - 1.0)).toBeLessThan(1e-4);
        for (let k = 0; k < 4; k++) {
          const j = joints[i * 4 + k]!;
          expect(j).toBeGreaterThanOrEqual(0);
          expect(j).toBeLessThan(expectedBones);
        }
      }

      // Rigid part-aware check for tank & turret: every vertex has 100% weight on one bone
      if (preset === 'tank' || preset === 'turret') {
        const usedJoints = new Set<number>();
        for (let i = 0; i < vCount; i++) {
          expect(weights[i * 4]!).toBeCloseTo(1.0, 5);
          expect(weights[i * 4 + 1]!).toBeCloseTo(0.0, 5);
          usedJoints.add(joints[i * 4]!);
        }
        // Must cleanly separate base/hull (1), turret/head (2), and barrel (3)
        expect(usedJoints.has(1)).toBe(true);
        expect(usedJoints.has(2)).toBe(true);
        expect(usedJoints.has(3)).toBe(true);
      }

      // Verify all 4 clips exist and visibly deform vertices over time
      const clipNames = parsed.animations.map((c) => c.name);
      for (const required of REQUIRED_CLIPS) {
        expect(clipNames).toContain(required);
      }

      const scratch = createSkinningScratch(parsed);
      for (let clipIdx = 0; clipIdx < parsed.animations.length; clipIdx++) {
        const clip = parsed.animations[clipIdx]!;
        expect(clip.duration).toBeGreaterThan(0);
        expect(clip.tracks.length).toBeGreaterThan(0);

        const pose0 = evaluateSkinnedVertices(parsed, 0, undefined, clipIdx, scratch);
        const poseMid = evaluateSkinnedVertices(parsed, clip.duration * 0.25, undefined, clipIdx, scratch);
        const poseLate = evaluateSkinnedVertices(parsed, clip.duration * 0.65, undefined, clipIdx, scratch);

        const maxDelta = Math.max(
          maxVertexDisplacement(pose0, poseMid),
          maxVertexDisplacement(pose0, poseLate),
        );
        expect(maxDelta).toBeGreaterThan(0.01);

        // Ensure all deformed coordinates are finite
        for (let i = 0; i < poseMid.length; i++) {
          expect(Number.isFinite(poseMid[i]!)).toBe(true);
        }
      }

      // Verify 3D skeleton gizmo line builder
      const gizmo = buildSkeletonGizmoLines(parsed, 0.25, [10, 2, -5], 1.5, 'walk');
      expect(gizmo.length).toBeGreaterThan(0);
      expect(gizmo.length % 14).toBe(0); // 2 vertices * 7 floats per line segment
      for (let i = 0; i < gizmo.length; i++) {
        expect(Number.isFinite(gizmo[i]!)).toBe(true);
      }
    });
  }

  test('autoRigAsset + exportRiggedGlb rigs a static unrigged mesh and preserves round-trip fidelity', () => {
    // Build a simple static unrigged box mesh
    const staticAsset: PbrMeshAsset = {
      vertices: new Float32Array([
        -0.5, 0, -0.5, 0, 0, -1, 0, 0, 0,
        0.5, 0, -0.5, 0, 0, -1, 1, 0, 0,
        0.5, 2, -0.5, 0, 0, -1, 1, 1, 0,
        -0.5, 2, -0.5, 0, 0, -1, 0, 1, 0,
        -0.5, 0, 0.5, 0, 0, 1, 0, 0, 0,
        0.5, 0, 0.5, 0, 0, 1, 1, 0, 0,
        0.5, 2, 0.5, 0, 0, 1, 1, 1, 0,
        -0.5, 2, 0.5, 0, 0, 1, 0, 1, 0,
      ]),
      indices: new Uint32Array([0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7]),
      material: {
        baseColorFactor: [0.8, 0.7, 0.6, 1],
        metallicFactor: 0.4,
        roughnessFactor: 0.5,
        emissiveFactor: [0, 0, 0],
      },
      animations: [],
      hasUvs: true,
      skins: [],
      nodeCount: 1,
    };

    const rigged = autoRigAsset(staticAsset, 'humanoid');
    const glb = exportRiggedGlb(rigged);
    const parsed = parseGlbPbrAsset(toArrayBuffer(glb));

    expect(parsed.skins.length).toBe(1);
    expect(parsed.skins[0]!.joints.length).toBe(8);
    expect(parsed.animations.map((a) => a.name)).toEqual(['idle', 'walk', 'fire', 'die']);
    expect(parsed.skinning).toBeDefined();
  });

  test('AnimationStateMachine performs smooth cross-fade transitions and one-shot clamping', () => {
    const glb = generateRiggedPresetGlb('humanoid');
    const asset = parseGlbPbrAsset(toArrayBuffer(glb));
    const sm = new AnimationStateMachine('idle');

    expect(sm.getCurrentClipName()).toBe('idle');
    expect(sm.isBlending()).toBe(false);

    sm.update(0.35, asset);
    const idlePoseVerts = sm.evaluateSkinned(asset);

    // Transition idle -> walk over 0.24s
    sm.transitionTo('walk', 0.24);
    expect(sm.isBlending()).toBe(true);
    expect(sm.getCurrentClipName()).toBe('walk');

    sm.update(0.06, asset);
    const alpha1 = sm.getBlendAlpha();
    const blendEarly = sm.evaluateSkinned(asset);

    sm.update(0.06, asset);
    const alpha2 = sm.getBlendAlpha();
    const blendMid = sm.evaluateSkinned(asset);

    expect(alpha1).toBeGreaterThan(0);
    expect(alpha2).toBeGreaterThan(alpha1);
    expect(alpha2).toBeLessThan(1);
    expect(maxVertexDisplacement(idlePoseVerts, blendMid)).toBeGreaterThan(0.005);
    expect(maxVertexDisplacement(blendEarly, blendMid)).toBeGreaterThan(0.002);

    // Finish cross-fade
    sm.update(0.20, asset);
    expect(sm.isBlending()).toBe(false);
    expect(sm.getBlendAlpha()).toBe(1.0);

    // One-shot clip (`die`) clamps at end without looping
    sm.transitionTo('die', 0.1);
    sm.update(2.5, asset);
    expect(sm.isFinished(asset)).toBe(true);
    const dead1 = sm.evaluateSkinned(asset);
    sm.update(1.0, asset);
    const dead2 = sm.evaluateSkinned(asset);
    expect(maxVertexDisplacement(dead1, dead2)).toBeLessThan(1e-5);
  });

  test('CLI tools/rig-asset.ts supports --generate, --inspect, and rigging static GLBs', () => {
    const dir = mkdtempSync(join(tmpdir(), 'bloodfront-rig-test-'));
    try {
      const genPath = join(dir, 'mech.glb');
      const genRes = Bun.spawnSync(['bun', 'tools/rig-asset.ts', '--generate', 'mech', '--out', genPath, '--json'], {
        cwd: process.cwd(),
      });
      expect(genRes.exitCode).toBe(0);
      const genJson = JSON.parse(genRes.stdout.toString());
      expect(genJson.ok).toBe(true);
      expect(genJson.mode).toBe('generate');
      expect(genJson.boneCount).toBe(7);
      expect(genJson.clips.length).toBe(4);

      const inspectRes = Bun.spawnSync(['bun', 'tools/rig-asset.ts', genPath, '--inspect', '--json'], {
        cwd: process.cwd(),
      });
      expect(inspectRes.exitCode).toBe(0);
      const inspectJson = JSON.parse(inspectRes.stdout.toString());
      expect(inspectJson.ok).toBe(true);
      expect(inspectJson.hasSkinning).toBe(true);
      expect(inspectJson.boneNames).toContain('torso');

      // Write an unrigged GLB and rig it via CLI
      const rawGlbPath = join(dir, 'raw.glb');
      const riggedOutPath = join(dir, 'rigged_tank.glb');
      const unriggedGlb = exportRiggedGlb({
        vertices: new Float32Array([
          -1, 0, -1, 0, 1, 0, 0, 0, 0,
          1, 0, -1, 0, 1, 0, 1, 0, 0,
          1, 1, 1, 0, 1, 0, 1, 1, 0,
          -1, 1, 1, 0, 1, 0, 0, 1, 0,
        ]),
        indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
        material: {
          baseColorFactor: [1, 1, 1, 1],
          metallicFactor: 0.3,
          roughnessFactor: 0.5,
          emissiveFactor: [0, 0, 0],
        },
        animations: [],
        hasUvs: true,
        skins: [],
        nodeCount: 1,
      });
      writeFileSync(rawGlbPath, unriggedGlb);

      const rigRes = Bun.spawnSync(
        ['bun', 'tools/rig-asset.ts', rawGlbPath, '--preset', 'tank', '--out', riggedOutPath, '--json'],
        { cwd: process.cwd() },
      );
      expect(rigRes.exitCode).toBe(0);
      const rigJson = JSON.parse(rigRes.stdout.toString());
      expect(rigJson.ok).toBe(true);
      expect(rigJson.mode).toBe('rig');
      expect(rigJson.boneCount).toBe(4);
      expect(rigJson.boneNames).toEqual(['root', 'hull', 'turret', 'barrel']);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
