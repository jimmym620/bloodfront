// General-Purpose Animation State Machine with smooth cross-fade transitions,
// looping vs one-shot clip handling, speed scaling, and zero-alloc pose evaluation.

import {
  type GltfAnimationClip,
  type NodeTrsTransform,
  type PbrMeshAsset,
  type SkinningScratch,
  blendAnimationPoses,
  computeNodeWorldMatrices,
  sampleAnimationClip,
} from './gltf_pbr';

export interface AnimStateConfig {
  loop?: boolean;
  speed?: number;
}

const DEFAULT_ONE_SHOT_CLIPS = new Set(['fire', 'die', 'attack', 'death']);

function findClipByName(asset: PbrMeshAsset, clipName: string): GltfAnimationClip | null {
  if (asset.animations.length === 0) return null;
  const exact = asset.animations.find((c) => c.name === clipName);
  if (exact) return exact;
  const lower = clipName.toLowerCase();
  const insensitive = asset.animations.find((c) => c.name.toLowerCase() === lower);
  return insensitive ?? asset.animations[0] ?? null;
}

function resolveSampleTime(clip: GltfAnimationClip, rawTime: number, loop: boolean): number {
  if (clip.duration <= 1e-6) return 0;
  if (loop) {
    return ((rawTime % clip.duration) + clip.duration) % clip.duration;
  }
  // For one-shot clips, clamp strictly inside [0, duration] without wrapping to 0
  return Math.max(0, Math.min(rawTime, Math.max(0, clip.duration - 1e-4)));
}

export class AnimationStateMachine {
  private currentClip: string;
  private currentTime = 0;

  private previousClip: string | null = null;
  private previousTime = 0;
  private blendElapsed = 0;
  private blendDuration = 0;

  private globalSpeed = 1.0;
  private readonly configs = new Map<string, AnimStateConfig>();

  private readonly prevPoseScratch = new Map<number, NodeTrsTransform>();
  private readonly currPoseScratch = new Map<number, NodeTrsTransform>();
  private readonly outPoseScratch = new Map<number, NodeTrsTransform>();

  constructor(initialClip = 'idle', configs?: Record<string, AnimStateConfig>) {
    this.currentClip = initialClip;
    if (configs) {
      for (const [name, cfg] of Object.entries(configs)) {
        this.configs.set(name.toLowerCase(), { ...cfg });
      }
    }
  }

  configureState(clipName: string, config: AnimStateConfig): void {
    this.configs.set(clipName.toLowerCase(), { ...config });
  }

  setSpeed(speed: number): void {
    this.globalSpeed = Math.max(0, speed);
  }

  getSpeed(): number {
    return this.globalSpeed;
  }

  getCurrentClipName(): string {
    return this.currentClip;
  }

  getPreviousClipName(): string | null {
    return this.previousClip;
  }

  getCurrentTime(): number {
    return this.currentTime;
  }

  isBlending(): boolean {
    return this.previousClip !== null && this.blendDuration > 1e-6 && this.blendElapsed < this.blendDuration;
  }

  getBlendAlpha(): number {
    if (!this.isBlending()) return 1.0;
    const linear = Math.max(0, Math.min(1, this.blendElapsed / this.blendDuration));
    // Smoothstep curve for natural ease-in/ease-out cross-fade
    return linear * linear * (3 - 2 * linear);
  }

  isLooping(clipName: string): boolean {
    const cfg = this.configs.get(clipName.toLowerCase());
    if (cfg?.loop !== undefined) return cfg.loop;
    return !DEFAULT_ONE_SHOT_CLIPS.has(clipName.toLowerCase());
  }

  getClipSpeed(clipName: string): number {
    const cfg = this.configs.get(clipName.toLowerCase());
    return (cfg?.speed ?? 1.0) * this.globalSpeed;
  }

  /**
   * Transitions to `clipName` with a smooth cross-fade over `blendSec` seconds (default 0.22s).
   * Calling `transitionTo` with the already-active looping clip is a no-op; calling it on a
   * one-shot clip (e.g. `fire`) retriggers the clip cleanly.
   */
  transitionTo(clipName: string, blendSec = 0.22): void {
    const sameClip = clipName.toLowerCase() === this.currentClip.toLowerCase();
    if (sameClip && this.isLooping(clipName)) {
      return;
    }

    if (blendSec <= 1e-5) {
      this.previousClip = null;
      this.previousTime = 0;
      this.blendElapsed = 0;
      this.blendDuration = 0;
      this.currentClip = clipName;
      this.currentTime = 0;
      return;
    }

    this.previousClip = this.currentClip;
    this.previousTime = this.currentTime;
    this.currentClip = clipName;
    this.currentTime = 0;
    this.blendElapsed = 0;
    this.blendDuration = blendSec;
  }

  /** Advances playback and active cross-fade timers by `dtSec` seconds. */
  update(dtSec: number, asset?: PbrMeshAsset): void {
    const dt = Math.max(0, dtSec);
    if (dt === 0) return;

    this.currentTime += dt * this.getClipSpeed(this.currentClip);
    if (asset && !this.isLooping(this.currentClip)) {
      const clip = findClipByName(asset, this.currentClip);
      if (clip && this.currentTime > clip.duration) {
        this.currentTime = clip.duration;
      }
    }

    if (this.previousClip !== null) {
      this.previousTime += dt * this.getClipSpeed(this.previousClip);
      this.blendElapsed += dt;
      if (this.blendElapsed >= this.blendDuration) {
        this.previousClip = null;
        this.previousTime = 0;
        this.blendElapsed = 0;
        this.blendDuration = 0;
      }
    }
  }

  /** Returns true when a one-shot clip has reached the end of its duration. */
  isFinished(asset: PbrMeshAsset): boolean {
    if (this.isLooping(this.currentClip)) return false;
    const clip = findClipByName(asset, this.currentClip);
    if (!clip) return true;
    return this.currentTime >= clip.duration;
  }

  /**
   * Evaluates the current (or cross-faded) TRS pose using `sampleAnimationClip` and
   * `blendAnimationPoses`. Zero-alloc when `outPose` is omitted or reused.
   */
  evaluatePose(
    asset: PbrMeshAsset,
    outPose: Map<number, NodeTrsTransform> = this.outPoseScratch,
  ): Map<number, NodeTrsTransform> {
    const currClip = findClipByName(asset, this.currentClip);
    if (!currClip) {
      outPose.clear();
      return outPose;
    }

    const currSampleTime = resolveSampleTime(currClip, this.currentTime, this.isLooping(this.currentClip));

    if (!this.isBlending() || this.previousClip === null) {
      return sampleAnimationClip(currClip, currSampleTime, outPose);
    }

    const prevClip = findClipByName(asset, this.previousClip);
    if (!prevClip) {
      return sampleAnimationClip(currClip, currSampleTime, outPose);
    }

    const prevSampleTime = resolveSampleTime(prevClip, this.previousTime, this.isLooping(this.previousClip));
    sampleAnimationClip(prevClip, prevSampleTime, this.prevPoseScratch);
    sampleAnimationClip(currClip, currSampleTime, this.currPoseScratch);
    return blendAnimationPoses(this.prevPoseScratch, this.currPoseScratch, this.getBlendAlpha(), outPose);
  }

  /**
   * Evaluates the blended TRS pose and applies linear-blend skeletal skinning into `outVerts`.
   */
  evaluateSkinned(
    asset: PbrMeshAsset,
    outVerts?: Float32Array,
    scratch?: SkinningScratch,
  ): Float32Array {
    const out = outVerts && outVerts.length >= asset.vertices.length
      ? outVerts
      : new Float32Array(asset.vertices.length);

    if (asset.animations.length === 0) {
      out.set(asset.vertices);
      return out;
    }

    const pose = this.evaluatePose(asset, scratch?.trsPose);
    const worlds = computeNodeWorldMatrices(asset, pose, scratch?.worldMatrices);
    const nodeCount = Math.max(asset.nodeCount, 1);

    const useRawBind = Boolean(asset.rawBindVertices && asset.normOffset && asset.normScale);
    const src = useRawBind ? asset.rawBindVertices! : asset.vertices;
    const normOx = useRawBind ? asset.normOffset![0] : 0;
    const normOy = useRawBind ? asset.normOffset![1] : 0;
    const normOz = useRawBind ? asset.normOffset![2] : 0;
    const invSx = useRawBind ? 1 / asset.normScale![0] : 1;
    const invSy = useRawBind ? 1 / asset.normScale![1] : 1;
    const invSz = useRawBind ? 1 / asset.normScale![2] : 1;

    const vCount = asset.vertices.length / 9;

    if (asset.skinning && asset.skins.length > 0 && asset.skins[0]!.joints.length > 0) {
      const skin = asset.skins[0]!;
      const jointCount = skin.joints.length;
      const jointMats = scratch && scratch.jointMatrices.length >= jointCount * 16
        ? scratch.jointMatrices
        : new Float32Array(jointCount * 16);
      const ibms = skin.inverseBindMatrices;

      for (let j = 0; j < jointCount; j++) {
        const nodeIdx = skin.joints[j]!;
        const wOff = (nodeIdx >= 0 && nodeIdx < nodeCount ? nodeIdx : 0) * 16;
        const iOff = j * 16;
        const oOff = j * 16;
        for (let c = 0; c < 4; c++) {
          const b0 = ibms[iOff + c * 4]!, b1 = ibms[iOff + c * 4 + 1]!, b2 = ibms[iOff + c * 4 + 2]!, b3 = ibms[iOff + c * 4 + 3]!;
          jointMats[oOff + c * 4] = worlds[wOff]! * b0 + worlds[wOff + 4]! * b1 + worlds[wOff + 8]! * b2 + worlds[wOff + 12]! * b3;
          jointMats[oOff + c * 4 + 1] = worlds[wOff + 1]! * b0 + worlds[wOff + 5]! * b1 + worlds[wOff + 9]! * b2 + worlds[wOff + 13]! * b3;
          jointMats[oOff + c * 4 + 2] = worlds[wOff + 2]! * b0 + worlds[wOff + 6]! * b1 + worlds[wOff + 10]! * b2 + worlds[wOff + 14]! * b3;
          jointMats[oOff + c * 4 + 3] = worlds[wOff + 3]! * b0 + worlds[wOff + 7]! * b1 + worlds[wOff + 11]! * b2 + worlds[wOff + 15]! * b3;
        }
      }

      const joints = asset.skinning.joints;
      const weights = asset.skinning.weights;

      for (let i = 0; i < vCount; i++) {
        const jOff = i * 4;
        const j0 = Math.min(joints[jOff]!, jointCount - 1) * 16;
        const j1 = Math.min(joints[jOff + 1]!, jointCount - 1) * 16;
        const j2 = Math.min(joints[jOff + 2]!, jointCount - 1) * 16;
        const j3 = Math.min(joints[jOff + 3]!, jointCount - 1) * 16;
        const w0 = weights[jOff]!, w1 = weights[jOff + 1]!, w2 = weights[jOff + 2]!, w3 = weights[jOff + 3]!;

        const m0 = w0 * jointMats[j0]! + w1 * jointMats[j1]! + w2 * jointMats[j2]! + w3 * jointMats[j3]!;
        const m1 = w0 * jointMats[j0 + 1]! + w1 * jointMats[j1 + 1]! + w2 * jointMats[j2 + 1]! + w3 * jointMats[j3 + 1]!;
        const m2 = w0 * jointMats[j0 + 2]! + w1 * jointMats[j1 + 2]! + w2 * jointMats[j2 + 2]! + w3 * jointMats[j3 + 2]!;
        const m4 = w0 * jointMats[j0 + 4]! + w1 * jointMats[j1 + 4]! + w2 * jointMats[j2 + 4]! + w3 * jointMats[j3 + 4]!;
        const m5 = w0 * jointMats[j0 + 5]! + w1 * jointMats[j1 + 5]! + w2 * jointMats[j2 + 5]! + w3 * jointMats[j3 + 5]!;
        const m6 = w0 * jointMats[j0 + 6]! + w1 * jointMats[j1 + 6]! + w2 * jointMats[j2 + 6]! + w3 * jointMats[j3 + 6]!;
        const m8 = w0 * jointMats[j0 + 8]! + w1 * jointMats[j1 + 8]! + w2 * jointMats[j2 + 8]! + w3 * jointMats[j3 + 8]!;
        const m9 = w0 * jointMats[j0 + 9]! + w1 * jointMats[j1 + 9]! + w2 * jointMats[j2 + 9]! + w3 * jointMats[j3 + 9]!;
        const m10 = w0 * jointMats[j0 + 10]! + w1 * jointMats[j1 + 10]! + w2 * jointMats[j2 + 10]! + w3 * jointMats[j3 + 10]!;
        const m12 = w0 * jointMats[j0 + 12]! + w1 * jointMats[j1 + 12]! + w2 * jointMats[j2 + 12]! + w3 * jointMats[j3 + 12]!;
        const m13 = w0 * jointMats[j0 + 13]! + w1 * jointMats[j1 + 13]! + w2 * jointMats[j2 + 13]! + w3 * jointMats[j3 + 13]!;
        const m14 = w0 * jointMats[j0 + 14]! + w1 * jointMats[j1 + 14]! + w2 * jointMats[j2 + 14]! + w3 * jointMats[j3 + 14]!;

        const off = i * 9;
        const px = src[off]!, py = src[off + 1]!, pz = src[off + 2]!;
        out[off] = (m0 * px + m4 * py + m8 * pz + m12 - normOx) * invSx;
        out[off + 1] = (m1 * px + m5 * py + m9 * pz + m13 - normOy) * invSy;
        out[off + 2] = (m2 * px + m6 * py + m10 * pz + m14 - normOz) * invSz;

        const nx = src[off + 3]!, ny = src[off + 4]!, nz = src[off + 5]!;
        const rnx = m0 * nx + m4 * ny + m8 * nz;
        const rny = m1 * nx + m5 * ny + m9 * nz;
        const rnz = m2 * nx + m6 * ny + m10 * nz;
        const invL = 1 / (Math.hypot(rnx, rny, rnz) || 1);
        out[off + 3] = rnx * invL;
        out[off + 4] = rny * invL;
        out[off + 5] = rnz * invL;
        out[off + 6] = asset.vertices[off + 6]!;
        out[off + 7] = asset.vertices[off + 7]!;
        out[off + 8] = asset.vertices[off + 8]!;
      }
    } else {
      out.set(asset.vertices);
    }

    return out;
  }
}
