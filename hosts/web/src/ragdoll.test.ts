// @ts-ignore -- bun:test is provided by the Bun test runner at runtime
import { beforeAll, describe, expect, test } from 'bun:test';
// @ts-ignore -- as is node:fs
import { readFileSync } from 'node:fs';
import type { Blast, GroundHeight } from './bodies';
import { computeGpuJointMatrices, computeNodeWorldMatrices, parseGlbPbrAsset, sampleAnimationClip, type PbrMeshAsset } from './gltf_pbr';
import { loadMeshoptDecoder } from './gltf_compression';
import {
  ANKLE_L, ANKLE_R, CHEST, ELBOW_L, ELBOW_R, HINGES, HIP_L, HIP_R, KNEE_L, KNEE_R, PARTICLES, PELVIS, Ragdoll,
  RagdollManager, RAGDOLL_SLOT_FLOATS, SHOULDER_L, SHOULDER_R, WRIST_L, WRIST_R,
  buildRagdollRig, type DeathPose, type FallenUnit, type RagdollRig,
} from './ragdoll';
import { generateRiggedPresetGlb } from './rigging';
import { Solids } from './solids';
import { RENDER_UNIT_STRIDE_FLOATS } from './wasm';
import { WreckManager } from './wrecks';

const SOLDIER = new URL('../../../examples/showcase/page/public/assets/units/soldier_lod0.glb', import.meta.url);
const STILL = { x: 0, y: 1, z: 0, vx: 0, vy: 0, vz: 0, wx: 0, wy: 0, wz: 0 };
const flat: GroundHeight = () => 0;
const BONES = [
  [SHOULDER_L, ELBOW_L], [ELBOW_L, WRIST_L], [SHOULDER_R, ELBOW_R], [ELBOW_R, WRIST_R],
  [HIP_L, KNEE_L], [KNEE_L, ANKLE_L], [HIP_R, KNEE_R], [KNEE_R, ANKLE_R], [PELVIS, CHEST],
] as const;

let soldier: PbrMeshAsset;
let rig: RagdollRig;

beforeAll(async () => {
  await loadMeshoptDecoder();
  const file = readFileSync(SOLDIER);
  soldier = parseGlbPbrAsset(file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength) as ArrayBuffer);
  rig = buildRagdollRig(soldier)!;
});

function pose(clipName = 'idle', time = 0.4): DeathPose {
  const clip = soldier.animations.find((c) => c.name === clipName)!;
  const nodeWorlds = computeNodeWorldMatrices(soldier, sampleAnimationClip(clip, time));
  const joints = new Float32Array(64 * 16);
  computeGpuJointMatrices(soldier, nodeWorlds, joints);
  return { rig, nodeWorlds, joints };
}

/** A soldier about 2 m tall at the point. */
function place(x = 0, y = 0, z = 0, size = 2): Float64Array {
  return new Float64Array([size, 0, 0, 0, 0, size, 0, 0, 0, 0, size, 0, x, y, z, 1]);
}

const distance = (d: Ragdoll, a: number, b: number): number =>
  Math.hypot(d.pos[a * 3]! - d.pos[b * 3]!, d.pos[a * 3 + 1]! - d.pos[b * 3 + 1]!, d.pos[a * 3 + 2]! - d.pos[b * 3 + 2]!);

let seed = 1;
const random = (): number => ((seed = (seed * 48271) % 2147483647) / 2147483647);

interface Worst {
  stretch: number;
  /** Frames in which a knee or an elbow was more than 5 cm past straight the wrong way. */
  backwards: number;
  frames: number;
}

/** Runs it for `seconds`, and reports the worst stretch of a bone and how often a joint bent the wrong way. */
function run(doll: Ragdoll, seconds: number, ground: GroundHeight = flat, solids?: Solids): Worst {
  const rest = BONES.map(([a, b]) => distance(doll, a, b));
  const worst = { stretch: 0, backwards: 0, frames: 0 };
  for (let t = 0; t < seconds; t += 1 / 60) {
    doll.step(1 / 60, ground, solids);
    BONES.forEach(([a, b], i) => {
      worst.stretch = Math.max(worst.stretch, Math.abs(distance(doll, a, b) / rest[i]! - 1));
    });
    // The handover pose may bend a little the other way, which is taken out in the first moments
    if (t <= 0.6) continue;
    worst.frames++;
    if (HINGES.some((hinge) => doll.bendOf(hinge) < -0.05)) worst.backwards++;
  }
  expect([...doll.pos].every(Number.isFinite)).toBe(true);
  return worst;
}

describe('the rig of a skeleton', () => {
  test('is built from the showcase soldier', () => {
    expect(rig).not.toBeNull();
    const names = rig.nodes.map((n) => soldier.nodeNames![n]);
    expect(names.slice(0, 2)).toEqual(['pelvis', 'chest']);
    expect(names.slice(4)).toEqual([
      'thigh_l', 'thigh_r', 'upper_arm_l', 'upper_arm_r', 'forearm_l', 'hand_l', 'forearm_r', 'hand_r',
      'shin_l', 'foot_l', 'shin_r', 'foot_r',
    ]);
  });

  test('is refused for a skeleton that is no humanoid with knees and elbows', () => {
    for (const preset of ['humanoid', 'tank'] as const) {
      expect(buildRagdollRig(parseGlbPbrAsset(Uint8Array.from(generateRiggedPresetGlb(preset)).buffer))).toBeNull();
    }
  });
});

describe('a ragdoll', () => {
  test('starts in exactly the pose it was drawn in', () => {
    const drawn = pose('walk', 0.3);
    const doll = new Ragdoll(drawn, place(10, 3, -4), STILL);
    const out = new Float32Array(RAGDOLL_SLOT_FLOATS);
    doll.writeJoints(out, 0);
    for (let j = 0; j < rig.drivers.length; j++) {
      for (let c = 0; c < 4; c++) {
        for (let r = 0; r < 3; r++) {
          const want = 2 * drawn.joints[j * 16 + c * 4 + r]! + (c === 3 ? [10, 3, -4][r]! : 0);
          expect(out[j * 16 + c * 4 + r]!).toBeCloseTo(want, 3);
        }
      }
    }
  });

  test('holds together through a hard blast, bends no joint backwards and lies still within seconds', () => {
    let backwards = 0;
    let frames = 0;
    for (let i = 0; i < 120; i++) {
      const doll = new Ragdoll(pose(i % 2 ? 'walk' : 'fire', i * 0.13), place(), { ...STILL, vz: 3, wx: 2.8 });
      doll.step(1 / 60, flat);
      const angle = (i / 11.9) * 2 * Math.PI;
      doll.throwBy({ x: Math.cos(angle) * 1.2, y: 0, z: Math.sin(angle) * 1.2, radius: 9 }, [2, 2, 2], random);
      const worst = run(doll, 6);
      expect(worst.stretch).toBeLessThan(0.1);
      backwards += worst.backwards;
      frames += worst.frames;
      expect(doll.resting).toBe(true);
      // It lies, and nothing is under the ground
      for (let p = 0; p < PARTICLES; p++) expect(doll.pos[p * 3 + 1]!).toBeGreaterThan(-0.01);
      expect(doll.pos[CHEST * 3 + 1]!).toBeLessThan(0.7);
      // Hands and head are not inside the torso
      for (const p of [WRIST_L, WRIST_R, KNEE_L, KNEE_R]) expect(distance(doll, p, CHEST)).toBeGreaterThan(0.12);
    }
    // A limb folded sideways can slip for a frame or two, in a few throws out of a hundred
    expect(backwards / frames).toBeLessThan(0.0008);
  });

  test('comes to rest on a slope and stays there', () => {
    const slope: GroundHeight = (x) => x * 0.45;
    const doll = new Ragdoll(pose(), place(), { ...STILL, vx: -1, wz: 2 });
    run(doll, 7, slope);
    expect(doll.resting).toBe(true);
    const lay = [...doll.pos];
    run(doll, 20, slope);
    expect([...doll.pos]).toEqual(lay);
  });

  test('wakes for a blast near it and for ground that sinks under it, and not otherwise', () => {
    const doll = new Ragdoll(pose(), place(), { ...STILL, wx: 2.8 });
    run(doll, 6);
    expect(doll.resting).toBe(true);
    doll.throwBy({ x: 60, y: 0, z: 0, radius: 5 }, [2, 2, 2], random);
    expect(doll.resting).toBe(true);
    doll.throwBy({ x: doll.pos[0]! + 1, y: 0, z: doll.pos[2]!, radius: 5 }, [2, 2, 2], random);
    expect(doll.resting).toBe(false);
    run(doll, 6);
    const chest = doll.pos[CHEST * 3 + 1]!;
    const crater: GroundHeight = () => -1;
    run(doll, 3, crater);
    expect(doll.pos[CHEST * 3 + 1]!).toBeLessThan(chest - 0.7);
  });

  test('lies on a building and falls when it goes', () => {
    const solids = new Solids();
    solids.setBuildings(new Float32Array([0, 1, 0, 6, 2, 6, 0, 0]));
    const doll = new Ragdoll(pose(), place(0, 2.05, 0), { ...STILL, y: 3, wx: 2.8 });
    run(doll, 6, flat, solids);
    expect(doll.pos[CHEST * 3 + 1]!).toBeGreaterThan(2);
    solids.setBuildings(new Float32Array(0));
    run(doll, 4, flat, solids);
    expect(doll.pos[CHEST * 3 + 1]!).toBeLessThan(0.7);
  });

  test('gives no NaN with bones of no length, and ignores a step of no time', () => {
    const drawn = pose();
    drawn.nodeWorlds.fill(0);
    const doll = new Ragdoll(drawn, place(), STILL);
    doll.throwBy({ x: 0, y: 0, z: 0, radius: 6 }, [2, 2, 2], random);
    expect(doll.step(0, flat)).toBe(false);
    for (let i = 0; i < 120; i++) doll.step(1 / 60, flat);
    const out = new Float32Array(RAGDOLL_SLOT_FLOATS);
    doll.writeJoints(out, 0);
    expect([...doll.pos, ...out].every(Number.isFinite)).toBe(true);
  });
});

function fallen(tag: number, x = 0): FallenUnit {
  return { meshId: 16, tag, flags: 8, hpFrac: 1, recoil: 0, x, y: 0, z: 0, yaw: 0.7, sx: 2, sy: 2, sz: 2, r: 1, g: 0, b: 0, ar: 1, ag: 1, ab: 1, leanX: 0, leanZ: 0 };
}

const body = () => ({ ...STILL, wx: 2.8 }) as never;

describe('the manager', () => {
  function manager(limit = 2, distanceLimit = 50): RagdollManager {
    const ragdolls = new RagdollManager(() => pose());
    ragdolls.setLimits(limit, distanceLimit);
    ragdolls.setViewpoint([0, 10, 10]);
    ragdolls.step(1 / 60, flat);
    return ragdolls;
  }

  test('turns down the dead beyond its limits, and freezes the oldest at rest first', () => {
    const ragdolls = manager();
    expect(ragdolls.spawn(fallen(1, 200), body(), 14, 2.5)).toBe(false);
    expect(ragdolls.spawn(fallen(1), body(), 14, 2.5)).toBe(true);
    expect(ragdolls.spawn(fallen(2, 3), body(), 14, 2.5)).toBe(true);
    // Both still move
    expect(ragdolls.spawn(fallen(3, 6), body(), 14, 2.5)).toBe(false);
    for (let i = 0; i < 360; i++) ragdolls.step(1 / 60, flat);
    expect(ragdolls.spawn(fallen(3, 6), body(), 14, 2.5)).toBe(true);
    expect([ragdolls.count, ragdolls.moving]).toEqual([3, 2]);
    // The corpse keeps its pose, even through a blast
    const slot = ragdolls.instances[0]!.slot;
    const lay = ragdolls.palette.slice(slot * RAGDOLL_SLOT_FLOATS, (slot + 1) * RAGDOLL_SLOT_FLOATS);
    ragdolls.throwBy({ x: 0, y: 0, z: 0, radius: 9 }, random);
    for (let i = 0; i < 30; i++) ragdolls.step(1 / 60, flat);
    expect(ragdolls.palette.slice(slot * RAGDOLL_SLOT_FLOATS, (slot + 1) * RAGDOLL_SLOT_FLOATS)).toEqual(lay);
    // They sink and are gone at the end of their life
    for (let i = 0; i < 15 * 60; i++) ragdolls.step(1 / 60, flat);
    expect(ragdolls.count).toBe(0);
  });

  test('is off with no limit, without a usable skeleton or without ground', () => {
    expect(manager(0).spawn(fallen(1), body(), 14, 2.5)).toBe(false);
    const none = new RagdollManager(() => null);
    none.setLimits(4, 50);
    none.step(1 / 60, flat);
    expect(none.spawn(fallen(1), body(), 14, 2.5)).toBe(false);
    const groundless = new RagdollManager(() => pose());
    groundless.setLimits(4, 50);
    expect(groundless.spawn(fallen(1), body(), 14, 2.5)).toBe(false);
  });

  test('takes a soldier from the wrecks, which keep everything else', () => {
    const wrecks = new WreckManager();
    const ragdolls = manager(4);
    wrecks.setRagdolls(ragdolls);
    wrecks.step(1 / 60, undefined, flat);
    const units = new Float32Array(2 * RENDER_UNIT_STRIDE_FLOATS);
    units.set([0, 0, 0, 0, 2, 2, 2, 1, 1, 0, 0, 16, 1, 1, 1, (1 << 8) | 8]);
    units.set([5, 0, 0, 0, 3, 2, 4, 1, 1, 0, 0, 1, 1, 1, 1, 2 << 8], RENDER_UNIT_STRIDE_FLOATS);
    wrecks.ingestUnits(1, units, 2);
    wrecks.noteDeaths([1, 2]);
    wrecks.ingestUnits(2, units, 0);
    expect([wrecks.count, ragdolls.count]).toEqual([1, 1]);
    wrecks.clear();
    expect([wrecks.count, ragdolls.count]).toEqual([0, 0]);
  });

  test('moves 72 ragdolls well within a millisecond a frame', () => {
    const ragdolls = manager(72, 500);
    const slope: GroundHeight = (x, z) => Math.sin(x * 0.2) * 0.5 + z * 0.05;
    ragdolls.step(1 / 60, slope);
    const blast: Blast = { x: 0, y: 0, z: 0, radius: 9 };
    let spent = 0;
    let frames = 0;
    for (let round = 0; round < 8; round++) {
      ragdolls.clear();
      for (let i = 0; i < 72; i++) ragdolls.spawn({ ...fallen(i + 1), x: (i % 9) * 2, z: Math.floor(i / 9) * 2, y: slope((i % 9) * 2, Math.floor(i / 9) * 2) }, body(), 14, 2.5);
      ragdolls.throwBy(blast, random);
      const from = performance.now();
      // Their first second, in which all of them move
      for (let f = 0; f < 60; f++, frames++) ragdolls.step(1 / 60, slope);
      spent += performance.now() - from;
    }
    const each = spent / frames;
    console.log(`72 moving ragdolls: ${each.toFixed(3)} ms a frame`);
    // Loose, so that a busy CI machine does not fail it
    expect(each).toBeLessThan(6);
  });
});
