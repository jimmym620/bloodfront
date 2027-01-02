// Feet that grip the ground. A skinned unit's walk and run advance with the distance it really moves,
// and its legs are fitted to the ground under each foot (`ground_offset` in `tactical.wgsl`). This works
// out once per model what both need, and keeps each unit's place in its stride. No DOM or GPU access.

import {
  type PbrMeshAsset,
  type SkinningScratch,
  MAX_SKIN_JOINTS,
  computeGpuJointMatrices,
  computeNodeWorldMatrices,
  sampleAnimationClip,
} from './gltf_pbr';
import { nameWords } from './parts';

/** Fixed poses of a walk or run cycle in the skin palette; `STRIDE_POSES` in `tactical.wgsl`. */
export const STRIDE_POSES = 16;
/** Steps of the walk to run blend, kept in the whole part of a unit's stride word. */
export const RUN_LEVELS = 8;

/** Times a cycle is looked at to measure it. */
const SAMPLES = 64;
/** A vertex this far above the lowest, as a share of the model's height, belongs to a sole. */
const SOLE_BAND = 0.07;
/** Feet closer to the middle than this share of the height have no side. */
const SIDE_MARGIN = 0.02;
/** A cycle that takes the body less than this share of its height is not walking. */
const LEAST_STRIDE = 0.08;
/** Legs are moved fully from this share of the hip's height down, and less above it. */
const FULL_FIT_BELOW = 0.15;
/** Furthest a foot is moved to reach its ground, as a share of the hip's height. */
const MOST_BEND = 0.4;
const RUN_WORDS = /^(run|runs|running|sprint|sprinting|jog|jogging)$/;

/** What one model walks like. Lengths are in the model's skinned space, where its longest side is 1. */
export interface Gait {
  walkClip: number;
  /** A faster clip to blend to, or null. */
  runClip: number | null;
  /** How far one cycle takes the body. */
  walkStride: number;
  runStride: number;
  /** Seconds one cycle of the clip lasts. */
  walkSeconds: number;
  runSeconds: number;
  /** Share of a cycle added to the run, so that both clips set the same foot down together. */
  runShift: number;
  /** How far the feet are from the axis a unit turns about. */
  turnRadius: number;
  /** Skin joints of the legs, from the hip down. */
  legJoints: ReadonlySet<number>;
  /** Height of the top of the legs. */
  hipHeight: number;
  /** Whether the legs are fitted to the ground: two-legged models, unless `extras.groundFeet` says. */
  fitsGround: boolean;
}

/** How far a foot is moved to reach the ground at most; 0 turns fitting off. */
export function footReach(gait: Gait): number {
  return gait.fitsGround ? gait.hipHeight * MOST_BEND : 0;
}

/** How much a vertex at bind height `y` with `legShare` of its weights on the legs follows the ground. */
export function groundWeight(gait: Gait, y: number, legShare: number): number {
  const full = gait.hipHeight * FULL_FIT_BELOW;
  const fade = (gait.hipHeight - y) / Math.max(gait.hipHeight - full, 1e-4);
  return gait.fitsGround ? legShare * Math.min(1, Math.max(0, fade)) : 0;
}

/** The share of vertex `v`'s skin weights that is on the legs. */
export function legShare(gait: Gait, asset: PbrMeshAsset, v: number): number {
  const skinning = asset.skinning;
  if (!skinning) return 0;
  let legs = 0;
  let all = 0;
  for (let k = v * 4; k < v * 4 + 4; k++) {
    const weight = skinning.weights[k]!;
    all += weight;
    if (gait.legJoints.has(skinning.joints[k]!)) legs += weight;
  }
  return all > 0 ? legs / all : 0;
}

function runClipFor(asset: PbrMeshAsset, walkClip: number): number | null {
  const isRun = (index: number): boolean => nameWords(asset.animations[index]!.name).some((w) => RUN_WORDS.test(w));
  if (isRun(walkClip)) return null;
  const found = asset.animations.findIndex((_, i) => i !== walkClip && isRun(i));
  return found < 0 ? null : found;
}

/** The parent of each skin joint among the joints, or -1. */
function jointParents(asset: PbrMeshAsset, joints: readonly number[]): number[] {
  const jointOfNode = new Map(joints.map((node, j) => [node, j]));
  return joints.map((node) => {
    for (let p = asset.hierarchy?.parents[node] ?? -1; p >= 0; p = asset.hierarchy!.parents[p]!) {
      const joint = jointOfNode.get(p);
      if (joint !== undefined) return joint;
    }
    return -1;
  });
}

interface Leg {
  /** Vertices of its sole. */
  soles: number[];
}

interface Skeleton {
  legs: Leg[];
  /** Nodes that the legs hang from: the pelvis, or the leg's own top where it has no parent joint. */
  hips: number[];
  legJoints: Set<number>;
  turnRadius: number;
}

/** Finds the legs from the vertices that reach lowest in the bind pose. */
function findLegs(asset: PbrMeshAsset, height: number, widthScale: number, heightScale: number): Skeleton | null {
  const { joints: skinJoints, weights } = asset.skinning!;
  const joints = asset.skins[0]!.joints.slice(0, MAX_SKIN_JOINTS);
  const parents = jointParents(asset, joints);
  const ancestors = (joint: number): number[] => {
    const chain: number[] = [];
    for (let j = joint; j >= 0 && chain.length <= joints.length; j = parents[j]!) chain.push(j);
    return chain;
  };

  const soles: Array<{ vertex: number; joint: number; side: number }> = [];
  let reach = 0;
  for (let v = 0; v < asset.vertices.length / 9; v++) {
    if (asset.vertices[v * 9 + 1]! * heightScale > height * SOLE_BAND) continue;
    let best = v * 4;
    for (let k = best + 1; k < v * 4 + 4; k++) if (weights[k]! > weights[best]!) best = k;
    const joint = skinJoints[best]!;
    if (weights[best]! <= 0 || joint >= joints.length) continue;
    const x = asset.vertices[v * 9]! * widthScale;
    reach += Math.abs(x);
    soles.push({ vertex: v, joint, side: Math.abs(x) < height * SIDE_MARGIN ? 0 : Math.sign(x) });
  }

  // Joints that lead to feet on both sides belong to the body, not to a leg
  const leads = [new Set<number>(), new Set<number>()];
  for (const sole of soles) {
    if (sole.side !== 0) for (const j of ancestors(sole.joint)) leads[sole.side < 0 ? 0 : 1]!.add(j);
  }
  const tops = new Map<number, Leg>();
  for (const sole of soles) {
    if (sole.side === 0) continue;
    const others = leads[sole.side < 0 ? 1 : 0]!;
    if (others.has(sole.joint)) continue;
    let top = sole.joint;
    while (parents[top]! >= 0 && !others.has(parents[top]!)) top = parents[top]!;
    const leg = tops.get(top) ?? { soles: [] };
    leg.soles.push(sole.vertex);
    tops.set(top, leg);
  }
  if (tops.size === 0) return null;
  const legJoints = new Set<number>();
  joints.forEach((_, j) => {
    if (ancestors(j).some((a) => tops.has(a))) legJoints.add(j);
  });
  const hips = [...tops.keys()].map((top) => joints[parents[top]! >= 0 ? parents[top]! : top]!);
  return { legs: [...tops.values()], hips, legJoints, turnRadius: reach / soles.length };
}

/** Where the middle of each sole is through one cycle of a clip, as `[y, z]` per sample and leg. */
function trackFeet(asset: PbrMeshAsset, scratch: SkinningScratch, clipIndex: number, legs: readonly Leg[]): Float32Array[] {
  const clip = asset.animations[clipIndex]!;
  const bind = asset.rawBindVertices ?? asset.vertices;
  const { joints, weights } = asset.skinning!;
  const matrices = new Float32Array(MAX_SKIN_JOINTS * 16);
  const tracks = legs.map(() => new Float32Array(SAMPLES * 2));
  for (let s = 0; s < SAMPLES; s++) {
    sampleAnimationClip(clip, (s / SAMPLES) * clip.duration, scratch.trsPose);
    computeGpuJointMatrices(asset, computeNodeWorldMatrices(asset, scratch.trsPose, scratch.worldMatrices), matrices);
    legs.forEach((leg, l) => {
      let y = 0;
      let z = 0;
      for (const v of leg.soles) {
        const px = bind[v * 9]!, py = bind[v * 9 + 1]!, pz = bind[v * 9 + 2]!;
        let total = 0;
        let vy = 0;
        let vz = 0;
        for (let k = v * 4; k < v * 4 + 4; k++) {
          const w = weights[k]!;
          if (w <= 0) continue;
          const m = Math.min(joints[k]!, MAX_SKIN_JOINTS - 1) * 16;
          total += w;
          vy += w * (matrices[m + 1]! * px + matrices[m + 5]! * py + matrices[m + 9]! * pz + matrices[m + 13]!);
          vz += w * (matrices[m + 2]! * px + matrices[m + 6]! * py + matrices[m + 10]! * pz + matrices[m + 14]!);
        }
        y += vy / (total || 1);
        z += vz / (total || 1);
      }
      tracks[l]![s * 2] = y / leg.soles.length;
      tracks[l]![s * 2 + 1] = z / leg.soles.length;
    });
  }
  return tracks;
}

/**
 * How far one cycle takes the body: the speed at which the planted feet run backwards under it. A foot
 * is planted while it is about as low as the lowest one and moves backwards.
 */
function measureStride(tracks: readonly Float32Array[]): number {
  let low = Infinity;
  let high = -Infinity;
  for (const track of tracks) {
    for (let s = 0; s < SAMPLES; s++) {
      low = Math.min(low, track[s * 2]!);
      high = Math.max(high, track[s * 2]!);
    }
  }
  const tolerance = Math.max((high - low) * 0.2, 0.004);
  const steps: number[] = [];
  for (let s = 0; s < SAMPLES; s++) {
    const next = (s + 1) % SAMPLES;
    const heights = tracks.map((t) => Math.max(t[s * 2]!, t[next * 2]!));
    const lowest = Math.min(...heights);
    tracks.forEach((t, l) => {
      const back = t[s * 2 + 1]! - t[next * 2 + 1]!;
      if (back > 0 && heights[l]! <= lowest + tolerance) steps.push(back);
    });
  }
  steps.sort((a, b) => a - b);
  return (steps[steps.length >> 1] ?? 0) * SAMPLES;
}

/** The sample at which the first foot is furthest ahead. */
function touchdown(tracks: readonly Float32Array[]): number {
  const first = tracks[0]!;
  let best = 0;
  for (let s = 1; s < SAMPLES; s++) if (first[s * 2 + 1]! > first[best * 2 + 1]!) best = s;
  return best / SAMPLES;
}

/**
 * How `asset` walks with clip `walkClip`, or null when it has no legs that walk with it: no skeleton,
 * nothing that reaches the ground on either side, or feet that go nowhere and no `extras.stride`.
 */
export function analyzeGait(asset: PbrMeshAsset, scratch: SkinningScratch, walkClip: number): Gait | null {
  const clip = asset.animations[walkClip];
  if (!clip || clip.duration <= 0 || !asset.skinning || !asset.skins[0]?.joints.length) return null;
  const spans = asset.normScale ?? [1, 1, 1];
  const longest = Math.max(...spans, 1e-4);
  const height = spans[1] / longest;
  const skeleton = findLegs(asset, height, spans[0] / longest, spans[1] / longest);
  if (!skeleton) return null;

  const strideOf = (index: number, tracks: readonly Float32Array[]): number => {
    const authored = asset.animations[index]!.stride;
    const stride = authored === undefined ? measureStride(tracks) : authored / longest;
    return authored !== undefined || stride >= height * LEAST_STRIDE ? stride : 0;
  };
  const walkTracks = trackFeet(asset, scratch, walkClip, skeleton.legs);
  const walkStride = strideOf(walkClip, walkTracks);
  if (walkStride <= 0) return null;

  let runClip = runClipFor(asset, walkClip);
  let runStride = walkStride;
  let runSeconds = clip.duration;
  let runShift = 0;
  if (runClip !== null) {
    const runTracks = trackFeet(asset, scratch, runClip, skeleton.legs);
    runStride = strideOf(runClip, runTracks);
    runSeconds = asset.animations[runClip]!.duration;
    runShift = (touchdown(runTracks) - touchdown(walkTracks) + 1) % 1;
    // A "run" no faster than the walk has nothing to blend to
    if (runStride / runSeconds <= walkStride / clip.duration) runClip = null;
  }

  const rest = computeNodeWorldMatrices(asset, new Map());
  const hipHeight = Math.max(...skeleton.hips.map((node) => (rest[node * 16 + 13]! - (asset.normOffset?.[1] ?? 0)) / longest));

  return {
    walkClip,
    runClip,
    walkStride,
    runStride,
    walkSeconds: clip.duration,
    runSeconds,
    runShift,
    turnRadius: skeleton.turnRadius,
    legJoints: skeleton.legJoints,
    hipHeight,
    fitsGround: asset.groundFeet ?? skeleton.legs.length === 2,
  };
}

// ---------------------------------------------------------------------------
// Each unit's place in its stride
// ---------------------------------------------------------------------------

/** Flag bit of a unit that walks (`FLAG_MOVING` in `engine/render/frame.blood`). */
const FLAG_MOVING = 32;
const SLOT_TAGS = 1 << 16;
/** Radians a second from which a unit turning on the spot steps round. */
const STEPPING_TURN = 0.6;
/** A unit that went further than this between two packs was teleported. */
const MAX_JUMP = 18;
/** Times a second the walk to run blend closes in on the speed's own. */
const RUN_BLEND_RATE = 6;
/** Per mesh code: walk stride, run stride, turn radius, walk speed, run speed. All per unit of scale. */
const MESH_FIELDS = 5;

/**
 * Counts how far through its stride each unit is, from how far it really moved and turned. Units are
 * told apart by slot tag. Nothing is allocated until a mesh with a gait is set.
 */
export class StrideOdometer {
  private meshes: Float32Array | null = null;
  private stamp = new Uint32Array(0);
  private x = new Float32Array(0);
  private z = new Float32Array(0);
  private yaw = new Float32Array(0);
  private cycles = new Float32Array(0);
  private run = new Float32Array(0);
  private pass = 0;
  private time = 0;
  private dt = 0;
  /** What the last `step` found the unit's flags to be. */
  public flags = 0;

  public setMesh(code: number, gait: Gait | null): void {
    if (!this.meshes) {
      if (!gait) return;
      this.meshes = new Float32Array(64 * MESH_FIELDS);
      this.stamp = new Uint32Array(SLOT_TAGS);
      for (const key of ['x', 'z', 'yaw', 'cycles', 'run'] as const) this[key] = new Float32Array(SLOT_TAGS);
    }
    this.meshes.set(
      gait
        ? [
            gait.walkStride,
            gait.runStride,
            gait.turnRadius,
            gait.walkStride / gait.walkSeconds,
            gait.runClip === null ? 0 : gait.runStride / gait.runSeconds,
          ]
        : [0, 0, 0, 0, 0],
      code * MESH_FIELDS,
    );
  }

  /** Starts a pack of units as they stand at battle time `seconds`. */
  public begin(seconds: number): void {
    this.dt = Math.max(0, seconds - this.time);
    this.time = seconds;
    this.pass++;
  }

  /** Where unit `tag` is in its stride, as of the last pack, or null if it has none. */
  public at(tag: number): { cycle: number; run: number } | null {
    return this.meshes && tag > 0 && this.stamp[tag]! >= this.pass - 1 && this.pass > 0
      ? { cycle: this.cycles[tag]!, run: this.run[tag]! }
      : null;
  }

  /**
   * Moves unit `tag` on to where it now is, and returns its stride word for the shader: how far through
   * the cycle it is (0..1) plus its walk to run blend in whole `RUN_LEVELS`ths. 0 for a mesh without a
   * gait. `this.flags` is `flags`, with the moving flag added for a unit that steps round on the spot.
   */
  public step(tag: number, code: number, x: number, z: number, yaw: number, scale: number, flags: number): number {
    this.flags = flags;
    const at = code * MESH_FIELDS;
    const walkStride = this.meshes?.[at] ?? 0;
    if (walkStride <= 0 || tag === 0) return 0;
    const meshes = this.meshes!;
    const seen = this.stamp[tag] === this.pass - 1 || this.stamp[tag] === this.pass;
    let travelled = 0;
    let turned = 0;
    if (seen) {
      travelled = Math.hypot(x - this.x[tag]!, z - this.z[tag]!);
      turned = yaw - this.yaw[tag]!;
      turned = Math.abs(turned - 2 * Math.PI * Math.round(turned / (2 * Math.PI)));
      if (travelled > MAX_JUMP) travelled = turned = 0;
    } else {
      // Units start at different places in the cycle, so a squad does not march in step
      this.cycles[tag] = (tag * 0.618034) % 1;
      this.run[tag] = 0;
    }
    this.stamp[tag] = this.pass;
    this.x[tag] = x;
    this.z[tag] = z;
    this.yaw[tag] = yaw;

    const moved = travelled + turned * meshes[at + 2]! * scale;
    const walkSpeed = meshes[at + 3]! * scale;
    const runSpeed = meshes[at + 4]! * scale;
    if (this.dt > 0 && runSpeed > walkSpeed) {
      const wanted = Math.min(1, Math.max(0, (moved / this.dt - walkSpeed) / (runSpeed - walkSpeed)));
      this.run[tag] = this.run[tag]! + (wanted - this.run[tag]!) * Math.min(1, this.dt * RUN_BLEND_RATE);
    }
    const level = Math.round(this.run[tag]! * RUN_LEVELS);
    const blend = level / RUN_LEVELS;
    const stride = (walkStride + (meshes[at + 1]! - walkStride) * blend) * scale;
    this.cycles[tag] = (this.cycles[tag]! + moved / stride) % 1;

    if (this.dt > 0 && turned / this.dt > STEPPING_TURN) this.flags = flags | FLAG_MOVING;
    // Kept below 1 as a 32-bit float, so that the whole part stays the run level
    return level + Math.min(this.cycles[tag]!, 0.999999);
  }
}
