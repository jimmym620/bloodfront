// @ts-ignore -- bun:test is provided by the Bun test runner at runtime
import { describe, expect, test } from 'bun:test';

import { type Gait, RUN_LEVELS, StrideOdometer, analyzeGait, groundWeight, legShare } from './gait';
import {
  computeGpuJointMatrices,
  computeNodeWorldMatrices,
  createSkinningScratch,
  parseGlbPbrAsset,
  sampleAnimationClip,
  type PbrMeshAsset,
} from './gltf_pbr';
import { UnitPacker } from './gpu_cull';
import { generateRiggedPresetGlb, type RigPreset } from './rigging';

const FLAG_MOVING = 32;
const WALK = 1;

/** The generated model, with its glTF JSON changed by `edit`. */
function rigged(preset: RigPreset, edit?: (doc: any) => void): PbrMeshAsset {
  let glb = generateRiggedPresetGlb(preset);
  if (edit) {
    const view = new DataView(glb.buffer, glb.byteOffset, glb.byteLength);
    const jsonLength = view.getUint32(12, true);
    const doc = JSON.parse(new TextDecoder().decode(glb.subarray(20, 20 + jsonLength)));
    edit(doc);
    const text = JSON.stringify(doc);
    const json = new TextEncoder().encode(text.padEnd(Math.ceil(text.length / 4) * 4, ' '));
    const rest = glb.subarray(20 + jsonLength);
    const out = new Uint8Array(20 + json.length + rest.length);
    out.set(glb.subarray(0, 20));
    out.set(json, 20);
    out.set(rest, 20 + json.length);
    new DataView(out.buffer).setUint32(8, out.length, true);
    new DataView(out.buffer).setUint32(12, json.length, true);
    glb = out;
  }
  return parseGlbPbrAsset(Uint8Array.from(glb).buffer);
}

function gaitOf(asset: PbrMeshAsset): Gait | null {
  return analyzeGait(asset, createSkinningScratch(asset), WALK);
}

describe('gait of a skinned model', () => {
  test('two legs that walk are found, and fitted to the ground', () => {
    for (const preset of ['humanoid', 'mech'] as const) {
      const asset = rigged(preset);
      const gait = gaitOf(asset)!;
      expect(gait.legJoints.size).toBe(2);
      expect(gait.walkStride).toBeGreaterThan(0.1);
      expect(gait.walkStride).toBeLessThan(1);
      expect(gait.fitsGround).toBe(true);
      // The pelvis, half way up
      expect(gait.hipHeight).toBeCloseTo(preset === 'humanoid' ? 0.5 : 0.44, 2);
      expect(groundWeight(gait, 0, 1)).toBe(1);
      expect(groundWeight(gait, gait.hipHeight, 1)).toBe(0);
      expect(groundWeight(gait, 0, 0)).toBe(0);
    }
  });

  test('a model with no legs that reach the ground has none', () => {
    for (const preset of ['tank', 'ship', 'turret'] as const) expect(gaitOf(rigged(preset))).toBeNull();
  });

  test('extras give the stride and turn ground fitting off', () => {
    const asset = rigged('humanoid', (doc) => {
      doc.animations[WALK].extras = { stride: 1.5 };
      doc.nodes[0].extras = { groundFeet: false };
    });
    const gait = gaitOf(asset)!;
    expect(gait.walkStride).toBeCloseTo(1.5 / Math.max(...asset.normScale!), 5);
    expect(gait.fitsGround).toBe(false);
    expect(groundWeight(gait, 0, 1)).toBe(0);
  });

  test('a faster run clip is blended to', () => {
    const asset = rigged('humanoid', (doc) => {
      const run = structuredClone(doc.animations[WALK]);
      run.name = 'Run';
      run.extras = { stride: 3 };
      doc.animations.push(run);
    });
    const gait = gaitOf(asset)!;
    expect(gait.runClip).toBe(4);
    expect(gait.runStride).toBeGreaterThan(gait.walkStride);

    const odometer = new StrideOdometer();
    odometer.setMesh(7, gait);
    const speed = (gait.runStride / gait.runSeconds) * 1.8;
    let word = 0;
    for (let tick = 0; tick < 60; tick++) {
      odometer.begin(tick / 30);
      word = odometer.step(1, 7, 0, (speed * tick) / 30, 0, 1.8, FLAG_MOVING);
    }
    expect(Math.floor(word)).toBe(RUN_LEVELS);
  });
});

describe('stride odometer', () => {
  const gait = gaitOf(rigged('humanoid'))!;
  const scale = 1.8;
  const stride = gait.walkStride * scale;

  function walk(moves: Array<[x: number, z: number, yaw: number, flags?: number]>): Array<{ word: number; flags: number }> {
    const odometer = new StrideOdometer();
    odometer.setMesh(3, gait);
    return moves.map(([x, z, yaw, flags = 0], tick) => {
      odometer.begin(tick / 30);
      return { word: odometer.step(1, 3, x, z, yaw, scale, flags), flags: odometer.flags };
    });
  }
  const cycles = (a: number, b: number) => (b - a + 1) % 1;

  test('the cycle advances with the distance moved, whatever the time', () => {
    const [a, b, c] = walk([[0, 0, 0], [0, stride / 4, 0], [0, stride / 4, 0]]);
    expect(cycles(a!.word, b!.word)).toBeCloseTo(0.25, 5);
    expect(c!.word).toBe(b!.word);
  });

  test('a unit turning on the spot steps round', () => {
    const [a, b] = walk([[0, 0, 0], [0, 0, 0.2]]);
    expect(b!.flags & FLAG_MOVING).toBe(FLAG_MOVING);
    expect(cycles(a!.word, b!.word)).toBeCloseTo((0.2 * gait.turnRadius * scale) / stride, 5);
    // A turn too slow to see does not start the legs
    expect(walk([[0, 0, 0], [0, 0, 0.01]])[1]!.flags).toBe(0);
  });

  test('a teleport is not walked, and an unknown mesh or no tag counts nothing', () => {
    const [a, b] = walk([[0, 0, 0], [500, 0, 0]]);
    expect(b!.word).toBe(a!.word);
    const odometer = new StrideOdometer();
    expect(odometer.step(1, 3, 0, 0, 0, 1, FLAG_MOVING)).toBe(0);
    expect(odometer.flags).toBe(FLAG_MOVING);
    odometer.setMesh(3, gait);
    expect(odometer.step(0, 3, 0, 0, 0, 1, 0)).toBe(0);
  });

  test('the packer puts the stride in the unit\'s previous pose', () => {
    const packer = new UnitPacker();
    packer.strides.setMesh(3, gait);
    const unit = new Float32Array(22);
    unit.set([0, 0, 0, 0, scale, scale, scale]);
    unit[11] = 3;
    unit[15] = (5 << 8) | FLAG_MOVING;
    const hasMesh = new Uint8Array(64).fill(1);
    packer.seconds = 0;
    packer.packTick(unit, 1, 22, hasMesh);
    const before = packer.prevF32[7]!;
    unit[2] = stride / 2;
    packer.seconds = 1 / 30;
    packer.packTick(unit, 1, 22, hasMesh);
    expect(cycles(before, packer.prevF32[7]!)).toBeCloseTo(0.5, 5);
  });
});

describe('feet on the ground', () => {
  test('a planted foot slides far less than with clips played by the clock', () => {
    const asset = rigged('humanoid');
    const gait = gaitOf(asset)!;
    const scratch = createSkinningScratch(asset);
    const clip = asset.animations[WALK]!;
    const bind = asset.rawBindVertices!;
    // The lowest vertex of each boot
    const feet = [-1, 1].map((side) => {
      let best = -1;
      for (let v = 0; v < asset.vertices.length / 9; v++) {
        if (Math.sign(asset.vertices[v * 9]!) !== side || legShare(gait, asset, v) < 0.9) continue;
        if (best < 0 || asset.vertices[v * 9 + 1]! < asset.vertices[best * 9 + 1]!) best = v;
      }
      return best;
    });
    const matrices = new Float32Array(64 * 16);
    const footZ = (phase: number, v: number): number => {
      sampleAnimationClip(clip, (phase % 1) * clip.duration, scratch.trsPose);
      computeGpuJointMatrices(asset, computeNodeWorldMatrices(asset, scratch.trsPose, scratch.worldMatrices), matrices);
      let z = 0;
      for (let k = v * 4; k < v * 4 + 4; k++) {
        const m = asset.skinning!.joints[k]! * 16;
        z += asset.skinning!.weights[k]! *
          (matrices[m + 2]! * bind[v * 9]! + matrices[m + 6]! * bind[v * 9 + 1]! + matrices[m + 10]! * bind[v * 9 + 2]! + matrices[m + 14]!);
      }
      return z;
    };

    // Metres a planted foot (one moving back under the body) moves over the ground per step
    const slide = (phaseAt: (seconds: number) => number): number => {
      const [speed, scale, dt] = [3.4, 1.8, 1 / 60];
      let total = 0;
      let steps = 0;
      const planted = [false, false];
      for (let t = 0; t < 6; t += dt) {
        feet.forEach((v, f) => {
          const back = footZ(phaseAt(t + dt), v) - footZ(phaseAt(t), v);
          const down = back < -1e-6;
          if (down) total += Math.abs(speed * dt + back * scale);
          if (down && !planted[f]) steps++;
          planted[f] = down;
        });
      }
      return total / steps;
    };
    const byClock = slide((t) => t / clip.duration);
    const byDistance = slide((t) => (3.4 * t) / (gait.walkStride * 1.8));
    expect(byClock).toBeGreaterThan(1);
    expect(byDistance).toBeLessThan(0.1);
  });
});
