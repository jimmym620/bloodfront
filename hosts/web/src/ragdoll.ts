// Ragdolls for soldiers with a skeleton: a few particles held together by distances and joint limits
// (position based dynamics), starting in the pose the unit died in. Purely visual, no DOM or GPU access:
// `ragdoll_gpu.ts` draws them, and the simulation knows nothing of them.

import { looseBody, thenTurn, throwBody, axesOf, type Blast, type GroundHeight, type LooseBody } from './bodies';
import { MAX_SKIN_JOINTS, computeNodeWorldMatrices, type PbrMeshAsset } from './gltf_pbr';
import { nameWords } from './parts';
import type { Solid, Solids } from './solids';
import { leanToTurn } from './wrecks';

/** The particles of a ragdoll, in the order of `RagdollRig.nodes`. `HEAD_TOP` has no node of its own. */
export const PELVIS = 0, CHEST = 1, HEAD = 2, HEAD_TOP = 3, HIP_L = 4, HIP_R = 5, SHOULDER_L = 6, SHOULDER_R = 7;
export const ELBOW_L = 8, WRIST_L = 9, ELBOW_R = 10, WRIST_R = 11, KNEE_L = 12, ANKLE_L = 13, KNEE_R = 14, ANKLE_R = 15;
export const PARTICLES = 16;
/** Floats of the joint matrices of one ragdoll in the palette. */
export const RAGDOLL_SLOT_FLOATS = MAX_SKIN_JOINTS * 16;

/** Radius of each particle, as a share of the model's height. */
const RADII = [0.075, 0.08, 0.06, 0.05, 0.055, 0.055, 0.05, 0.05, 0.03, 0.025, 0.03, 0.025, 0.032, 0.028, 0.032, 0.028];
/** Inverse mass: the torso is heavy, hands and feet light. */
const GIVE = [0.3, 0.3, 0.7, 0.9, 0.4, 0.4, 0.45, 0.45, 0.8, 1, 0.8, 1, 0.65, 1, 0.65, 1];

/** Which rigid frame moves each node: the index of its segment, see `writeJoints`. */
const FRAMES = 11;
const FRAME_ANCHOR = [PELVIS, CHEST, HEAD, SHOULDER_L, ELBOW_L, SHOULDER_R, ELBOW_R, HIP_L, KNEE_L, HIP_R, KNEE_R];

const GRAVITY = 9.81;
const STEP = 1 / 120;
/** Most substeps a frame, so that a long frame does not make the next one longer. */
const MAX_STEPS = 16;
const ITERATIONS = 4;
/** Share of the tangential speed held back for each metre pushed out of something. */
const FRICTION = 0.9;
const DAMPING_PER_SEC = 0.6;
const MAX_SPEED = 45;
/** Slower than this (m/s, the fastest particle) for `SLEEP_AFTER` seconds and it lies still. */
const SLEEP_SPEED = 0.35;
const SLEEP_AFTER = 0.35;
/** One that twitches on and on is put to rest after this long on the ground. */
const SETTLE_WITHIN = 4;
const WAKE_RISE = 0.06;
/** Limits the death pose does not obey are reached over this long, so that nothing jumps at the handover. */
const SLACK_SECONDS = 0.4;
/** Knees and elbows are kept at least this far past straight, as a share of the limb. */
const LEAST_BEND = 0.015;
/** Most a hinge is corrected in one iteration, in metres. */
const MOST_HINGE_PUSH = 0.03;
/** A thigh goes back no further than this (the sine of 30 degrees). */
const MOST_BACK = 0.5;
/** A unit starting this far under the ground (in a tunnel) gets no ragdoll. */
const BURIED = 1;
/** Seconds a sleeping ragdoll that lies on something goes between looks whether it is still there. */
const SUPPORT_CHECK = 0.5;

/** What a skeleton needs to be a ragdoll: which nodes are its joints. */
export interface RagdollRig {
  /** Node of each particle; `HEAD_TOP` repeats the head. */
  readonly nodes: readonly number[];
  /** For each skin joint, the frame (0..10) that moves it. */
  readonly drivers: Uint8Array;
  /** Takes the model's node positions to the space the joint matrices end in: minus this, over `span`. */
  readonly offset: readonly [number, number, number];
  readonly span: number;
}

/** How a unit was drawn when it died. */
export interface DeathPose {
  rig: RagdollRig;
  /** World matrices of the nodes in the model's own space, as `computeNodeWorldMatrices` writes them. */
  nodeWorlds: Float32Array;
  /** Joint matrices of the same pose, as `computeGpuJointMatrices` writes them. */
  joints: Float32Array;
}

/** The unit that died. `flags`, `hpFrac` and `recoil` are as in the render stream. */
export interface FallenUnit {
  meshId: number;
  tag: number;
  flags: number;
  hpFrac: number;
  recoil: number;
  x: number;
  y: number;
  z: number;
  yaw: number;
  sx: number;
  sy: number;
  sz: number;
  r: number;
  g: number;
  b: number;
  ar: number;
  ag: number;
  ab: number;
  leanX: number;
  leanZ: number;
}

export type PoseSource = (unit: FallenUnit) => DeathPose | null;

type Rig = Pick<PbrMeshAsset, 'hierarchy' | 'skins' | 'nodeNames' | 'nodeCount' | 'normOffset' | 'normScale' | 'rawBindVertices'>;

/**
 * Builds the ragdoll of a humanoid skeleton, or null if it is not one: it needs named hands, feet and a
 * head, each hand and foot two bones below the shoulder or hip it hangs from.
 */
export function buildRagdollRig(asset: Rig): RagdollRig | null {
  const skin = asset.skins[0];
  const parents = asset.hierarchy?.parents;
  if (!skin || !parents || !asset.nodeNames || !skin.joints.length || skin.joints.length > MAX_SKIN_JOINTS) return null;

  const worlds = computeNodeWorldMatrices(asset as PbrMeshAsset, new Map());
  const x = (n: number): number => worlds[n * 16 + 12]!;
  const y = (n: number): number => worlds[n * 16 + 13]!;
  const chainUp = (n: number): number[] => {
    const chain: number[] = [];
    for (let at = n; at >= 0 && chain.length <= asset.nodeCount; at = parents[at]!) chain.push(at);
    return chain;
  };
  const named = (words: readonly string[]): number[] => skin.joints
    .filter((n) => {
      const name = nameWords(asset.nodeNames![n] ?? '');
      return words.some((w) => name.includes(w)) && !name.some((w) => w === 'ik' || w === 'pole' || w === 'target' || w === 'weapon');
    })
    .sort((a, b) => chainUp(a).length - chainUp(b).length);

  const head = named(['head'])[0];
  if (head === undefined) return null;
  // The one further to +x is the left one: a model faces +z
  const pair = (found: number[]): [number, number] | null => {
    const left = found.find((n) => x(n) > x(head));
    const right = found.find((n) => x(n) < x(head));
    return left === undefined || right === undefined ? null : [left, right];
  };
  const hands = pair(named(['hand', 'wrist']));
  const feet = pair(named(['foot', 'ankle']));
  if (!hands || !feet) return null;

  const limb = (end: number): [number, number, number] | null => {
    const [, middle, top] = chainUp(end);
    return middle === undefined || top === undefined ? null : [top, middle, end];
  };
  const limbs = [limb(hands[0]), limb(hands[1]), limb(feet[0]), limb(feet[1])];
  if (limbs.some((l) => l === null)) return null;
  const [armL, armR, legL, legR] = limbs as [number, number, number][];

  const common = (...of: number[]): number => {
    const chains = of.map(chainUp);
    return chains[0]!.find((n) => !of.includes(n) && chains.every((c) => c.includes(n))) ?? -1;
  };
  const pelvis = common(legL![0], legR![0]);
  const chest = common(head, armL![0], armR![0]);
  const nodes = [pelvis, chest, head, head, legL![0], legR![0], armL![0], armR![0], armL![1], armL![2], armR![1], armR![2], legL![1], legL![2], legR![1], legR![2]];
  if (pelvis < 0 || chest < 0 || chest === pelvis || !chainUp(chest).includes(pelvis)) return null;
  if (new Set(nodes).size !== PARTICLES - 1) return null;
  if (!(y(chest) > y(pelvis)) || !(y(head) > y(chest)) || !(y(feet[0]) < y(pelvis)) || !(y(feet[1]) < y(pelvis))) return null;

  const frameOf = new Map<number, number>([
    [pelvis, 0], [chest, 1], [head, 2],
    [armL![0], 3], [armL![1], 4], [armR![0], 5], [armR![1], 6],
    [legL![0], 7], [legL![1], 8], [legR![0], 9], [legR![1], 10],
  ]);
  const drivers = new Uint8Array(skin.joints.length);
  skin.joints.forEach((node, j) => {
    // Hands, feet, fingers and clavicles go with the nearest bone above them, and what is above the pelvis with it
    const at = chainUp(node).find((n) => frameOf.has(n));
    drivers[j] = at === undefined ? 0 : frameOf.get(at)!;
  });
  const raw = asset.rawBindVertices && asset.normOffset && asset.normScale;
  return {
    nodes,
    drivers,
    offset: raw ? asset.normOffset! : [0, 0, 0],
    span: raw ? Math.max(...asset.normScale!, 1e-4) : 1,
  };
}

interface Link {
  a: number;
  b: number;
  lo: number;
  hi: number;
  /** Bounds that the death pose obeys, which close in on `lo` and `hi`. */
  lo0: number;
  hi0: number;
}

const around: Solid[] = [];

/** One fallen soldier. */
export class Ragdoll {
  /** World positions, three numbers a particle, and those a substep ago. */
  public readonly pos = new Float64Array(PARTICLES * 3);
  private readonly prev = new Float64Array(PARTICLES * 3);
  private readonly start = new Float64Array(PARTICLES * 3);
  public readonly radius = new Float64Array(PARTICLES);
  private readonly links: Link[] = [];
  /** Joint matrices of the death pose in the world. */
  private readonly bind: Float64Array;
  private readonly rest = new Float64Array(9 * 3);
  /** How far each hinge was from its limit at the start, in the order of `HINGES`. */
  private readonly bent = new Float64Array(4);
  private readonly drivers: Uint8Array;
  private readonly joints: number;
  private readonly torso: number;
  private readonly torsoSlack = new Float64Array(PARTICLES);
  private readonly pushed = new Float64Array(PARTICLES);
  private readonly normals = new Float64Array(PARTICLES * 3);
  private readonly probes = new Float64Array(4);
  private h = STEP;
  private age = 0;
  private still = 0;
  private grounded = 0;
  private onSolid = false;
  private sinceLook = 0;
  private fitted = false;
  public resting = false;

  /**
   * `place` is a column-major 4x4 that takes the space the joint matrices end in to the world.
   * `push` is the velocity and spin about its middle it starts with.
   */
  constructor(pose: DeathPose, place: Float64Array, push: Pick<LooseBody, 'x' | 'y' | 'z' | 'vx' | 'vy' | 'vz' | 'wx' | 'wy' | 'wz'>) {
    const { rig, nodeWorlds } = pose;
    const { pos, prev } = this;
    this.drivers = rig.drivers;
    this.joints = Math.min(rig.drivers.length, MAX_SKIN_JOINTS);
    for (let i = 0; i < PARTICLES; i++) {
      const n = rig.nodes[i]! * 16;
      const lx = (nodeWorlds[n + 12]! - rig.offset[0]) / rig.span;
      const ly = (nodeWorlds[n + 13]! - rig.offset[1]) / rig.span;
      const lz = (nodeWorlds[n + 14]! - rig.offset[2]) / rig.span;
      for (let k = 0; k < 3; k++) pos[i * 3 + k] = place[k]! * lx + place[4 + k]! * ly + place[8 + k]! * lz + place[12 + k]!;
    }
    // The top of the head, past the head joint as the neck goes
    const crown = 0.6 * this.distance(CHEST, HEAD);
    const neck = this.distance(CHEST, HEAD) || 1;
    for (let k = 0; k < 3; k++) {
      pos[HEAD_TOP * 3 + k] = pos[HEAD * 3 + k]! + ((pos[HEAD * 3 + k]! - pos[CHEST * 3 + k]!) / neck) * crown;
    }
    this.start.set(pos);

    const height = Math.hypot(place[4]!, place[5]!, place[6]!);
    for (let i = 0; i < PARTICLES; i++) this.radius[i] = RADII[i]! * height;

    for (let i = 0; i < PARTICLES; i++) {
      const p = i * 3;
      const rx = pos[p]! - push.x, ry = pos[p + 1]! - push.y, rz = pos[p + 2]! - push.z;
      prev[p] = pos[p]! - (push.vx + push.wy * rz - push.wz * ry) * STEP;
      prev[p + 1] = pos[p + 1]! - (push.vy + push.wz * rx - push.wx * rz) * STEP;
      prev[p + 2] = pos[p + 2]! - (push.vz + push.wx * ry - push.wy * rx) * STEP;
    }

    this.bind = new Float64Array(this.joints * 16);
    for (let j = 0; j < this.joints; j++) {
      const m = j * 16;
      for (let c = 0; c < 4; c++) {
        for (let r = 0; r < 4; r++) {
          this.bind[m + c * 4 + r] = place[r]! * pose.joints[m + c * 4]! + place[4 + r]! * pose.joints[m + c * 4 + 1]!
            + place[8 + r]! * pose.joints[m + c * 4 + 2]! + place[12 + r]! * pose.joints[m + c * 4 + 3]!;
        }
      }
    }

    // The torso holds its shape, with a little give between hips and shoulders
    for (const [a, b] of [[PELVIS, HIP_L], [PELVIS, HIP_R], [HIP_L, HIP_R], [CHEST, SHOULDER_L], [CHEST, SHOULDER_R], [SHOULDER_L, SHOULDER_R],
      [CHEST, HEAD], [SHOULDER_L, HEAD], [SHOULDER_R, HEAD], [PELVIS, CHEST], [HEAD, HEAD_TOP]] as const) this.link(a, b, 1, 1);
    for (const [a, b] of [[HIP_L, CHEST], [HIP_R, CHEST], [HIP_L, SHOULDER_L], [HIP_R, SHOULDER_R], [HIP_L, SHOULDER_R], [HIP_R, SHOULDER_L],
      [PELVIS, SHOULDER_L], [PELVIS, SHOULDER_R]] as const) this.link(a, b, 0.94, 1.03);
    // The neck bends, not folds
    this.link(CHEST, HEAD_TOP, 0.85, 1);
    this.link(SHOULDER_L, HEAD_TOP, 0.75, 1.2);
    this.link(SHOULDER_R, HEAD_TOP, 0.75, 1.2);
    for (const [top, middle, end, least] of [[SHOULDER_L, ELBOW_L, WRIST_L, 0.3], [SHOULDER_R, ELBOW_R, WRIST_R, 0.3],
      [HIP_L, KNEE_L, ANKLE_L, 0.35], [HIP_R, KNEE_R, ANKLE_R, 0.35]] as const) {
      this.link(top, middle, 1, 1);
      this.link(middle, end, 1, 1);
      // Folds no further than this
      const whole = this.distance(top, middle) + this.distance(middle, end);
      const now = this.distance(top, end);
      this.links.push({ a: top, b: end, lo: least * whole, hi: whole, lo0: Math.min(least * whole, now), hi0: Math.max(whole, now) });
    }
    // Legs do not go through one another
    const hips = this.distance(HIP_L, HIP_R);
    for (const [a, b] of [[KNEE_L, KNEE_R], [ANKLE_L, ANKLE_R]] as const) {
      const apart = Math.min(hips * 0.5, this.distance(a, b));
      this.links.push({ a, b, lo: apart, hi: Infinity, lo0: apart, hi0: Infinity });
    }

    this.torso = 0.32 * this.distance(SHOULDER_L, SHOULDER_R);
    for (const i of OUTSIDE_TORSO) this.torsoSlack[i] = Math.min(this.torso + this.radius[i]! * 0.5, this.fromSpine(i));
    for (let k = 0; k < HINGES.length; k++) this.bent[k] = Math.min(0, this.bendOf(HINGES[k]!));
    this.frames(this.rest);
  }

  private link(a: number, b: number, least: number, most: number): void {
    const d = this.distance(a, b);
    this.links.push({ a, b, lo: d * least, hi: d * most, lo0: d * least, hi0: d * most });
  }

  private distance(a: number, b: number): number {
    const p = this.pos;
    return Math.hypot(p[a * 3]! - p[b * 3]!, p[a * 3 + 1]! - p[b * 3 + 1]!, p[a * 3 + 2]! - p[b * 3 + 2]!);
  }

  /** Middle of the particles. */
  public centre(out: Float64Array): Float64Array {
    out.fill(0);
    for (let i = 0; i < PARTICLES; i++) for (let k = 0; k < 3; k++) out[k] = out[k]! + this.pos[i * 3 + k]! / PARTICLES;
    return out;
  }

  /**
   * How far past straight a hinge is bent the way it should, in metres: below zero it bends backwards.
   * Counted for less, down to nothing, where the limb points so that there is no such way to speak of.
   */
  public bendOf(hinge: Hinge): number {
    const weight = this.hinge(hinge);
    return dot(off, pole) * weight;
  }

  /**
   * Leaves the way a knee or elbow may point in `pole` (unit) and how far it is off the line from root to
   * end in `off`, and returns how much the limit holds, 0..1.
   */
  private hinge({ root, middle, end, elbow }: Hinge): number {
    const p = this.pos;
    // Across the body, to its left, and along the spine
    sub(p, SHOULDER_L * 3, p, SHOULDER_R * 3, side);
    if (!elbow) sub(p, HIP_L * 3, p, HIP_R * 3, side);
    unit(side);
    sub(p, CHEST * 3, p, PELVIS * 3, up);
    unit(up);
    cross(side, up, ahead);
    unit(ahead);
    sub(p, end * 3, p, root * 3, along);
    unit(along);
    if (elbow) {
      // Elbows point back, and down as the arm is raised
      cross(side, along, pole);
      const out = Math.abs(dot(along, side));
      for (let k = 0; k < 3; k++) pole[k] = pole[k]! - ahead[k]! * out;
    } else {
      // Knees point forward, and up as the leg is raised
      cross(along, side, pole);
      const out = Math.abs(dot(along, side));
      for (let k = 0; k < 3; k++) pole[k] = pole[k]! + ahead[k]! * out;
    }
    // The two parts can cancel out, as for an arm raised up and out, and the way would flip from one step to the next
    const clear = Math.min(1, Math.max(0, (Math.hypot(pole[0]!, pole[1]!, pole[2]!) - 0.35) / 0.35));
    unit(pole);
    sub(p, middle * 3, p, root * 3, off);
    const on = dot(off, along);
    for (let k = 0; k < 3; k++) off[k] = off[k]! - along[k]! * on;
    return clear;
  }

  private fromSpine(i: number): number {
    const p = this.pos;
    sub(p, CHEST * 3, p, PELVIS * 3, up);
    sub(p, i * 3, p, PELVIS * 3, off);
    const length = dot(up, up);
    const t = length > 1e-12 ? Math.min(1, Math.max(0, dot(off, up) / length)) : 0;
    for (let k = 0; k < 3; k++) near[k] = off[k]! - up[k]! * t;
    return Math.hypot(near[0]!, near[1]!, near[2]!);
  }

  /** Moves particle `i` by a correction, and for a limit that is not a collision. */
  private shift(i: number, dx: number, dy: number, dz: number): void {
    const p = this.pos;
    p[i * 3] = p[i * 3]! + dx;
    p[i * 3 + 1] = p[i * 3 + 1]! + dy;
    p[i * 3 + 2] = p[i * 3 + 2]! + dz;
  }

  private solveLinks(close: number): void {
    const p = this.pos;
    for (const link of this.links) {
      const a = link.a * 3, b = link.b * 3;
      const dx = p[b]! - p[a]!, dy = p[b + 1]! - p[a + 1]!, dz = p[b + 2]! - p[a + 2]!;
      const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
      const lo = link.lo0 + (link.lo - link.lo0) * close;
      const hi = link.hi0 === Infinity ? Infinity : link.hi0 + (link.hi - link.hi0) * close;
      const want = d < lo ? lo : d > hi ? hi : d;
      if (want === d || d < 1e-9) continue;
      const wa = GIVE[link.a]!, wb = GIVE[link.b]!;
      const f = (d - want) / (d * (wa + wb));
      this.shift(link.a, dx * f * wa, dy * f * wa, dz * f * wa);
      this.shift(link.b, -dx * f * wb, -dy * f * wb, -dz * f * wb);
    }
  }

  private solveHinges(close: number): void {
    for (let k = 0; k < HINGES.length; k++) {
      const hinge = HINGES[k]!;
      const holds = this.hinge(hinge);
      const limb = this.distance(hinge.root, hinge.middle) + this.distance(hinge.middle, hinge.end);
      const least = this.bent[k]! * (1 - close) + LEAST_BEND * limb * close;
      const short = least - dot(off, pole);
      if (!(short > 0) || holds <= 0) continue;
      const push = Math.min(short, MOST_HINGE_PUSH) * holds;
      const way = pole;
      this.shift(hinge.middle, way[0]! * push * 0.7, way[1]! * push * 0.7, way[2]! * push * 0.7);
      this.shift(hinge.root, -way[0]! * push * 0.15, -way[1]! * push * 0.15, -way[2]! * push * 0.15);
      this.shift(hinge.end, -way[0]! * push * 0.15, -way[1]! * push * 0.15, -way[2]! * push * 0.15);
    }
    // Thighs do not swing far back
    for (const [hip, knee] of [[HIP_L, KNEE_L], [HIP_R, KNEE_R]] as const) {
      const p = this.pos;
      sub(p, HIP_L * 3, p, HIP_R * 3, side);
      unit(side);
      sub(p, CHEST * 3, p, PELVIS * 3, up);
      unit(up);
      cross(side, up, ahead);
      unit(ahead);
      sub(p, knee * 3, p, hip * 3, off);
      const over = -dot(off, ahead) - MOST_BACK * Math.hypot(off[0]!, off[1]!, off[2]!);
      if (!(over > 0)) continue;
      const push = Math.min(over, MOST_HINGE_PUSH) * close;
      this.shift(knee, ahead[0]! * push * 0.8, ahead[1]! * push * 0.8, ahead[2]! * push * 0.8);
      this.shift(hip, -ahead[0]! * push * 0.2, -ahead[1]! * push * 0.2, -ahead[2]! * push * 0.2);
    }
  }

  private solveTorso(close: number): void {
    for (const i of OUTSIDE_TORSO) {
      const full = this.torso + this.radius[i]! * 0.5;
      const keep = this.torsoSlack[i]! + (full - this.torsoSlack[i]!) * close;
      const d = this.fromSpine(i);
      if (d >= keep || d < 1e-9) continue;
      const push = (keep - d) / d;
      this.shift(i, near[0]! * push * 0.9, near[1]! * push * 0.9, near[2]! * push * 0.9);
      const back = near[0]! * push * -0.05, backY = near[1]! * push * -0.05, backZ = near[2]! * push * -0.05;
      this.shift(PELVIS, back, backY, backZ);
      this.shift(CHEST, back, backY, backZ);
    }
  }

  private collide(ground: GroundHeight, solids: readonly Solid[]): void {
    const p = this.pos;
    for (let i = 0; i < PARTICLES; i++) {
      const o = i * 3;
      const r = this.radius[i]!;
      let x = p[o]!, y = p[o + 1]!, z = p[o + 2]!;
      const top = ground(x, z);
      if (y - r < top) {
        const sx = (ground(x + 0.3, z) - top) / 0.3;
        const sz = (ground(x, z + 0.3) - top) / 0.3;
        const length = Math.hypot(sx, 1, sz);
        const deep = (top + r - y) / length;
        this.out(i, -sx / length, 1 / length, -sz / length, deep);
        x = p[o]!;
        y = p[o + 1]!;
        z = p[o + 2]!;
      }
      for (const solid of solids) {
        const dx = x - solid.x, dy = y - solid.y, dz = z - solid.z;
        const reach = solid.radius + r;
        if (dx * dx + dy * dy + dz * dz >= reach * reach) continue;
        const a = solid.axes;
        let least = Infinity, axis = 0, sign = 1, inside = true;
        const was = this.prev;
        for (let s = 0; s < 3; s++) {
          const half = (s === 0 ? solid.hx : s === 1 ? solid.hy : solid.hz) + r;
          const ax = a[s * 3]!, ay = a[s * 3 + 1]!, az = a[s * 3 + 2]!;
          const at = ax * dx + ay * dy + az * dz;
          if (Math.abs(at) >= half) {
            inside = false;
            break;
          }
          const before = ax * (was[o]! - solid.x) + ay * (was[o + 1]! - solid.y) + az * (was[o + 2]! - solid.z);
          let way = at < 0 ? -1 : 1;
          // Out by the side it came in through, and never down, where the ground is
          const entered = Math.abs(before) >= half;
          if (entered) way = before < 0 ? -1 : 1;
          if (ay * way < -0.3) way = -way;
          const depth = (entered ? -1e3 : 0) + half - at * way;
          if (depth < least) {
            least = depth;
            axis = s * 3;
            sign = way;
          }
        }
        if (!inside) continue;
        const depth = least < 0 ? least + 1e3 : least;
        this.out(i, a[axis]! * sign, a[axis + 1]! * sign, a[axis + 2]! * sign, depth);
        this.onSolid = true;
        x = p[o]!;
        y = p[o + 1]!;
        z = p[o + 2]!;
      }
    }
  }

  private out(i: number, nx: number, ny: number, nz: number, deep: number): void {
    this.shift(i, nx * deep, ny * deep, nz * deep);
    this.pushed[i] = this.pushed[i]! + deep;
    this.normals[i * 3] = nx;
    this.normals[i * 3 + 1] = ny;
    this.normals[i * 3 + 2] = nz;
  }

  private substep(h: number, ground: GroundHeight, solids: readonly Solid[]): void {
    const { pos: p, prev, pushed, normals } = this;
    const keep = (DAMPING_PER_SEC ** h) * (h / this.h);
    for (let i = 0; i < PARTICLES; i++) {
      const o = i * 3;
      let vx = (p[o]! - prev[o]!) * keep, vy = (p[o + 1]! - prev[o + 1]!) * keep, vz = (p[o + 2]! - prev[o + 2]!) * keep;
      const speed = Math.hypot(vx, vy, vz);
      if (speed > MAX_SPEED * h) {
        const slow = (MAX_SPEED * h) / speed;
        vx *= slow;
        vy *= slow;
        vz *= slow;
      }
      prev[o] = p[o]!;
      prev[o + 1] = p[o + 1]!;
      prev[o + 2] = p[o + 2]!;
      p[o] = p[o]! + vx;
      p[o + 1] = p[o + 1]! + vy - GRAVITY * h * h;
      p[o + 2] = p[o + 2]! + vz;
      pushed[i] = 0;
    }
    this.h = h;
    this.age += h;
    const close = Math.min(1, this.age / SLACK_SECONDS);
    for (let it = 0; it < ITERATIONS; it++) {
      this.solveHinges(close);
      this.solveTorso(close);
      this.solveLinks(close);
      this.collide(ground, solids);
    }
    // Lengths once more, as the ground has the last word on them otherwise
    this.solveLinks(close);

    let fastest = 0;
    let touching = false;
    for (let i = 0; i < PARTICLES; i++) {
      const o = i * 3;
      if (pushed[i]! > 0) {
        touching = true;
        const nx = normals[o]!, ny = normals[o + 1]!, nz = normals[o + 2]!;
        let vx = p[o]! - prev[o]!, vy = p[o + 1]! - prev[o + 1]!, vz = p[o + 2]! - prev[o + 2]!;
        // It does not bounce, and friction holds back what slides, as hard as it is pressed on
        const into = vx * nx + vy * ny + vz * nz;
        vx -= nx * into;
        vy -= ny * into;
        vz -= nz * into;
        const sliding = Math.hypot(vx, vy, vz);
        const kept = sliding > 1e-9 ? Math.max(0, 1 - (FRICTION * pushed[i]!) / sliding) : 0;
        prev[o] = p[o]! - vx * kept;
        prev[o + 1] = p[o + 1]! - vy * kept;
        prev[o + 2] = p[o + 2]! - vz * kept;
      }
      fastest = Math.max(fastest, Math.hypot(p[o]! - prev[o]!, p[o + 1]! - prev[o + 1]!, p[o + 2]! - prev[o + 2]!) / h);
    }
    if (!touching) {
      this.still = 0;
      return;
    }
    this.grounded += h;
    this.still = fastest < SLEEP_SPEED ? this.still + h : 0;
    if (this.still >= SLEEP_AFTER || this.grounded >= SETTLE_WITHIN) this.rest_(ground);
  }

  private rest_(ground: GroundHeight): void {
    this.resting = true;
    this.prev.set(this.pos);
    for (let k = 0; k < 4; k++) {
      const p = PROBED[k]! * 3;
      this.probes[k] = ground(this.pos[p]!, this.pos[p + 2]!);
    }
  }

  /** Sets one at rest moving again. */
  public wake(): void {
    this.resting = false;
    this.still = 0;
    this.grounded = 0;
  }

  /** Moves it on by `dt` seconds. True if it moved. */
  public step(dt: number, ground: GroundHeight, solids?: Solids): boolean {
    if (!(dt > 0)) return false;
    if (!this.fitted) {
      // A joint that starts closer to the ground than its radius keeps that, and does not pop up
      this.fitted = true;
      for (let i = 0; i < PARTICLES; i++) {
        const o = i * 3;
        const above = this.pos[o + 1]! - ground(this.pos[o]!, this.pos[o + 2]!);
        this.radius[i] = Math.min(this.radius[i]!, Math.max(above, this.radius[i]! * 0.4));
      }
    }
    if (this.resting && !this.disturbed(dt, ground, solids)) return false;
    const c = this.centre(middle);
    around.length = 0;
    solids?.near(c[0]!, c[2]!, 2.5, around);
    this.onSolid = false;
    const steps = Math.min(MAX_STEPS, Math.ceil(dt / STEP - 1e-6));
    const h = Math.min(STEP, dt / steps);
    for (let s = 0; s < steps && !this.resting; s++) this.substep(h, ground, around);
    return true;
  }

  private disturbed(dt: number, ground: GroundHeight, solids?: Solids): boolean {
    for (let k = 0; k < 4; k++) {
      const p = PROBED[k]! * 3;
      if (Math.abs(ground(this.pos[p]!, this.pos[p + 2]!) - this.probes[k]!) >= WAKE_RISE) {
        this.wake();
        return true;
      }
    }
    this.sinceLook += dt;
    if (!this.onSolid || this.sinceLook < SUPPORT_CHECK) return false;
    this.sinceLook = 0;
    // Still held up if any solid is within a hand of any particle
    const c = this.centre(middle);
    around.length = 0;
    solids?.near(c[0]!, c[2]!, 2.5, around);
    const p = this.pos;
    const held = around.some((s) => {
      for (let i = 0; i < PARTICLES; i++) {
        const dx = p[i * 3]! - s.x, dy = p[i * 3 + 1]! - s.y, dz = p[i * 3 + 2]! - s.z;
        const a = s.axes, room = this.radius[i]! + 0.1;
        if (Math.abs(a[0]! * dx + a[1]! * dy + a[2]! * dz) < s.hx + room
          && Math.abs(a[3]! * dx + a[4]! * dy + a[5]! * dz) < s.hy + room
          && Math.abs(a[6]! * dx + a[7]! * dy + a[8]! * dz) < s.hz + room) return true;
      }
      return false;
    });
    if (held) return false;
    this.wake();
    return true;
  }

  /** Throws it as a loose body its size would be thrown by the blast. `random` gives numbers from 0 to 1. */
  public throwBy(blast: Blast, size: readonly [number, number, number], random: () => number): void {
    const c = this.centre(middle);
    const body = looseBody(c[0]!, c[1]!, c[2]!, size[0], size[1], size[2], [0, 0, 0, 1]);
    body.resting = true;
    throwBody(body, blast, random);
    if (body.resting) return;
    this.wake();
    const { pos: p, prev } = this;
    for (let i = 0; i < PARTICLES; i++) {
      const o = i * 3;
      const rx = p[o]! - body.x, ry = p[o + 1]! - body.y, rz = p[o + 2]! - body.z;
      prev[o] = prev[o]! - (body.vx + body.wy * rz - body.wz * ry) * this.h;
      prev[o + 1] = prev[o + 1]! - (body.vy + body.wz * rx - body.wx * rz) * this.h;
      prev[o + 2] = prev[o + 2]! - (body.vz + body.wx * ry - body.wy * rx) * this.h;
    }
  }

  /** The frames of the segments, as 3x3 column-major rotations with an axis along each. */
  private frames(out: Float64Array): void {
    const p = this.pos;
    // Pelvis and chest: across by along the spine. Each is three columns of three
    for (const [k, left, right] of [[0, HIP_L, HIP_R], [1, SHOULDER_L, SHOULDER_R]] as const) {
      sub(p, left * 3, p, right * 3, side);
      unit(side);
      sub(p, CHEST * 3, p, PELVIS * 3, up);
      const on = dot(up, side);
      for (let i = 0; i < 3; i++) up[i] = up[i]! - side[i]! * on;
      unit(up);
      cross(side, up, ahead);
      out.set(side, k * 9);
      out.set(up, k * 9 + 3);
      out.set(ahead, k * 9 + 6);
    }
  }

  /**
   * Writes the joint matrices of the ragdoll as it lies now into `out` from float `at`, which take the
   * bind pose to the world. `sink` metres lower, as a corpse goes.
   */
  public writeJoints(out: Float32Array, at: number, sink = 0): void {
    this.frames(now);
    for (let k = 0; k < 2; k++) {
      // Now times the transpose of the start
      for (let c = 0; c < 3; c++) {
        for (let r = 0; r < 3; r++) {
          let sum = 0;
          for (let i = 0; i < 3; i++) sum += now[k * 9 + i * 3 + r]! * this.rest[k * 9 + i * 3 + c]!;
          turns[k * 9 + c * 3 + r] = sum;
        }
      }
    }
    // Each further segment follows the one it hangs from, swung the shortest way to where it points
    for (const [frame, parent, a, b] of SEGMENTS) {
      sub(this.start, b * 3, this.start, a * 3, off);
      turn(turns, parent * 9, off, along);
      sub(this.pos, b * 3, this.pos, a * 3, up);
      swing(along, up, turns, parent * 9, turns, frame * 9);
    }

    for (let j = 0; j < this.joints; j++) {
      const f = this.drivers[j]!;
      const anchor = FRAME_ANCHOR[f]! * 3;
      const t = f * 9;
      const m = j * 16;
      const o = at + m;
      for (let c = 0; c < 4; c++) {
        // Points turn about where the anchor started, and go to where it is
        const column = c === 3;
        const x = this.bind[m + c * 4]! - (column ? this.start[anchor]! : 0);
        const y = this.bind[m + c * 4 + 1]! - (column ? this.start[anchor + 1]! : 0);
        const z = this.bind[m + c * 4 + 2]! - (column ? this.start[anchor + 2]! : 0);
        out[o + c * 4] = turns[t]! * x + turns[t + 3]! * y + turns[t + 6]! * z + (column ? this.pos[anchor]! : 0);
        out[o + c * 4 + 1] = turns[t + 1]! * x + turns[t + 4]! * y + turns[t + 7]! * z + (column ? this.pos[anchor + 1]! - sink : 0);
        out[o + c * 4 + 2] = turns[t + 2]! * x + turns[t + 5]! * y + turns[t + 8]! * z + (column ? this.pos[anchor + 2]! : 0);
        out[o + c * 4 + 3] = column ? 1 : 0;
      }
    }
  }
}

/** A knee or elbow: which particles it joins. */
export interface Hinge {
  root: number;
  middle: number;
  end: number;
  elbow: boolean;
}

export const HINGES: readonly Hinge[] = [
  { root: SHOULDER_L, middle: ELBOW_L, end: WRIST_L, elbow: true },
  { root: SHOULDER_R, middle: ELBOW_R, end: WRIST_R, elbow: true },
  { root: HIP_L, middle: KNEE_L, end: ANKLE_L, elbow: false },
  { root: HIP_R, middle: KNEE_R, end: ANKLE_R, elbow: false },
];

/** Segment frames past the torso's two: frame, the one it hangs from, and the particles it runs between. */
const SEGMENTS = [
  [2, 1, HEAD, HEAD_TOP],
  [3, 1, SHOULDER_L, ELBOW_L], [4, 3, ELBOW_L, WRIST_L],
  [5, 1, SHOULDER_R, ELBOW_R], [6, 5, ELBOW_R, WRIST_R],
  [7, 0, HIP_L, KNEE_L], [8, 7, KNEE_L, ANKLE_L],
  [9, 0, HIP_R, KNEE_R], [10, 9, KNEE_R, ANKLE_R],
] as const;
const OUTSIDE_TORSO = [HEAD_TOP, ELBOW_L, WRIST_L, ELBOW_R, WRIST_R, KNEE_L, ANKLE_L, KNEE_R, ANKLE_R];
const PROBED = [PELVIS, HEAD, ANKLE_L, ANKLE_R];

const side = new Float64Array(3), up = new Float64Array(3), ahead = new Float64Array(3), along = new Float64Array(3);
const pole = new Float64Array(3), off = new Float64Array(3), near = new Float64Array(3), middle = new Float64Array(3);
const now = new Float64Array(9 * 3);
const turns = new Float64Array(9 * FRAMES);

function sub(a: ArrayLike<number>, i: number, b: ArrayLike<number>, j: number, out: Float64Array): void {
  out[0] = a[i]! - b[j]!;
  out[1] = a[i + 1]! - b[j + 1]!;
  out[2] = a[i + 2]! - b[j + 2]!;
}

function dot(a: Float64Array, b: Float64Array): number {
  return a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!;
}

function cross(a: Float64Array, b: Float64Array, out: Float64Array): void {
  const x = a[1]! * b[2]! - a[2]! * b[1]!;
  const y = a[2]! * b[0]! - a[0]! * b[2]!;
  out[2] = a[0]! * b[1]! - a[1]! * b[0]!;
  out[0] = x;
  out[1] = y;
}

/** Makes `v` a unit vector, or leaves it zero if it has no length. */
function unit(v: Float64Array): void {
  const length = Math.hypot(v[0]!, v[1]!, v[2]!);
  const by = length > 1e-9 ? 1 / length : 0;
  v[0] = v[0]! * by;
  v[1] = v[1]! * by;
  v[2] = v[2]! * by;
}

function turn(m: Float64Array, at: number, v: Float64Array, out: Float64Array): void {
  for (let r = 0; r < 3; r++) out[r] = m[at + r]! * v[0]! + m[at + 3 + r]! * v[1]! + m[at + 6 + r]! * v[2]!;
}

const axis = new Float64Array(3), column = new Float64Array(3), spun = new Float64Array(3);

/** `out` = the shortest turn from direction `from` to `to`, after the turn in `base`. */
function swing(from: Float64Array, to: Float64Array, base: Float64Array, at: number, out: Float64Array, into: number): void {
  unit(from);
  unit(to);
  cross(from, to, axis);
  let c = dot(from, to);
  if (!Number.isFinite(c)) c = 1;
  // Pointing the other way, any axis across it will do, and half a turn about it
  const opposite = c < -0.9999;
  if (opposite) {
    axis[0] = Math.abs(from[0]!) < 0.9 ? 0 : -from[2]!;
    axis[1] = Math.abs(from[0]!) < 0.9 ? from[2]! : 0;
    axis[2] = Math.abs(from[0]!) < 0.9 ? -from[1]! : from[0]!;
    unit(axis);
  }
  for (let k = 0; k < 3; k++) {
    column[0] = base[at + k * 3]!;
    column[1] = base[at + k * 3 + 1]!;
    column[2] = base[at + k * 3 + 2]!;
    if (opposite) {
      const on = 2 * dot(axis, column);
      for (let r = 0; r < 3; r++) out[into + k * 3 + r] = axis[r]! * on - column[r]!;
      continue;
    }
    cross(axis, column, spun);
    const x = spun[0]!, y = spun[1]!, z = spun[2]!;
    cross(axis, spun, spun);
    out[into + k * 3] = column[0]! + x + spun[0]! / (1 + c);
    out[into + k * 3 + 1] = column[1]! + y + spun[1]! / (1 + c);
    out[into + k * 3 + 2] = column[2]! + z + spun[2]! / (1 + c);
  }
}

/** One ragdoll to draw: its joint matrices are slot `slot` of the palette. */
export interface RagdollInstance {
  slot: number;
  meshId: number;
  primary: [number, number, number];
  accent: [number, number, number];
  hpFrac: number;
  /** World position of it, for the distance to the camera. */
  x: number;
  y: number;
  z: number;
}

interface Fallen {
  doll: Ragdoll;
  instance: RagdollInstance;
  size: [number, number, number];
  age: number;
  life: number;
  sinkWindow: number;
  /** A still corpse: no longer moves, and no longer counts against the limit. */
  still: boolean;
}

/**
 * The ragdolls of a battlefield. It takes the deaths `WreckManager` offers it (`setRagdolls`), moves them,
 * and holds their joint matrices for drawing. Beyond its limits it turns a death down, which leaves it to
 * the wreck as before.
 */
export class RagdollManager {
  private limit = 0;
  private distance = 0;
  private readonly fallen: Fallen[] = [];
  private readonly free: number[] = [];
  private eye: readonly [number, number, number] = [0, 0, 0];
  private ground: GroundHeight | undefined;
  /** Joint matrices, `RAGDOLL_SLOT_FLOATS` a slot. */
  public palette = new Float32Array(0);
  /** Slots whose matrices changed since the drawing last took them. */
  public readonly dirty = new Set<number>();
  public readonly instances: RagdollInstance[] = [];

  /** `pose` gives how a unit was drawn when it died, or null if it cannot be a ragdoll. */
  constructor(private readonly pose: PoseSource) {}

  /**
   * At most `moving` ragdolls move at once, each within `distance` metres of the camera when it dies. As
   * many still corpses are kept again. 0 turns ragdolls off. A change drops those there are.
   */
  public setLimits(moving: number, distance: number): void {
    this.distance = distance;
    if (moving === this.limit) return;
    this.clear();
    this.limit = Math.max(0, Math.floor(moving));
    this.palette = new Float32Array(this.limit * 2 * RAGDOLL_SLOT_FLOATS);
    this.free.length = 0;
    for (let slot = this.limit * 2 - 1; slot >= 0; slot--) this.free.push(slot);
  }

  /** Where the camera is. */
  public setViewpoint(eye: ArrayLike<number>): void {
    this.eye = [eye[0]!, eye[1]!, eye[2]!];
  }

  public get count(): number {
    return this.fallen.length;
  }

  /** How many still move or may move. */
  public get moving(): number {
    return this.fallen.reduce((n, f) => n + (f.still ? 0 : 1), 0);
  }

  public clear(): void {
    for (const f of this.fallen) this.free.push(f.instance.slot);
    this.fallen.length = 0;
    this.instances.length = 0;
    this.dirty.clear();
  }

  /**
   * Makes a ragdoll of a unit that died, with the speed and spin of `push`. False if it cannot be one or
   * the limits are reached. It lives `life` seconds, sinking in the last `sinkWindow`.
   */
  public spawn(unit: FallenUnit, push: LooseBody, life: number, sinkWindow: number): boolean {
    const ground = this.ground;
    if (this.limit === 0 || !ground) return false;
    if (Math.hypot(unit.x - this.eye[0], unit.y - this.eye[1], unit.z - this.eye[2]) > this.distance) return false;
    if (unit.y < ground(unit.x, unit.z) - BURIED) return false;
    const pose = this.pose(unit);
    if (!pose) return false;

    if (this.moving >= this.limit) {
      const settled = this.fallen.find((f) => !f.still && f.doll.resting);
      if (!settled) return false;
      settled.still = true;
    }
    if (this.free.length === 0) {
      const oldest = this.fallen.findIndex((f) => f.still);
      if (oldest < 0) return false;
      this.drop(oldest);
    }

    const scale = Math.max(unit.sx, unit.sy, unit.sz);
    const lean = thenTurn([0, Math.sin(unit.yaw / 2), 0, Math.cos(unit.yaw / 2)], leanToTurn(unit.leanX, unit.leanZ));
    const axes = axesOf(lean, new Float64Array(9));
    const place = new Float64Array(16);
    for (let c = 0; c < 3; c++) for (let r = 0; r < 3; r++) place[c * 4 + r] = axes[c * 3 + r]! * scale;
    place[12] = unit.x;
    place[13] = unit.y;
    place[14] = unit.z;
    place[15] = 1;

    const doll = new Ragdoll(pose, place, push);
    const slot = this.free.pop()!;
    const instance: RagdollInstance = {
      slot, meshId: unit.meshId, hpFrac: unit.hpFrac,
      primary: [unit.r, unit.g, unit.b], accent: [unit.ar, unit.ag, unit.ab],
      x: unit.x, y: unit.y, z: unit.z,
    };
    this.fallen.push({ doll, instance, size: [unit.sx, unit.sy, unit.sz], age: 0, life, sinkWindow, still: false });
    this.instances.push(instance);
    // Drawn this frame in the pose it had, before it has moved
    this.write(this.fallen[this.fallen.length - 1]!, 0);
    return true;
  }

  private drop(index: number): void {
    const [gone] = this.fallen.splice(index, 1);
    this.instances.splice(index, 1);
    this.free.push(gone!.instance.slot);
    this.dirty.delete(gone!.instance.slot);
  }

  private write(f: Fallen, sink: number): void {
    const { slot } = f.instance;
    f.doll.writeJoints(this.palette, slot * RAGDOLL_SLOT_FLOATS, sink);
    const c = f.doll.centre(middle);
    f.instance.x = c[0]!;
    f.instance.y = c[1]!;
    f.instance.z = c[2]!;
    this.dirty.add(slot);
  }

  public throwBy(blast: Blast, random: () => number): void {
    for (const f of this.fallen) if (!f.still) f.doll.throwBy(blast, f.size, random);
  }

  public step(dt: number, ground?: GroundHeight, solids?: Solids): void {
    this.ground = ground;
    if (!ground || !(dt > 0)) return;
    for (let i = 0; i < this.fallen.length; i++) {
      const f = this.fallen[i]!;
      f.age += dt;
      if (f.age >= f.life) {
        this.drop(i--);
        continue;
      }
      const moved = !f.still && f.doll.step(dt, ground, solids);
      const left = f.life - f.age;
      const sunk = left < f.sinkWindow ? 1 - left / f.sinkWindow : 0;
      if (moved || sunk > 0) this.write(f, sunk * sunk * 0.8);
    }
  }
}
