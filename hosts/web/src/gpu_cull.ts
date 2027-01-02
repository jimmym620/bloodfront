// CPU side of GPU-driven unit drawing: packs units for the GPU and lays out the indirect draws that
// `engine/render/shaders/cull_compute.wgsl` fills in. No DOM or GPU access.

import { StrideOdometer } from './gait';
import { COL_LEAN_X, COL_LEAN_Z, type UnitInterpView, interpolatePose, resolvePrevPose, unitSlotTag } from './unit_interp';

/** Meshes are registered under codes `0..MAX_MESH_SLOTS - 1`. */
export const MAX_MESH_SLOTS = 64;

/** 32-bit words per unit in the GPU storage buffer: 3 x vec4 = 48 bytes (`UnitPacked` in WGSL). */
export const PACKED_UNIT_WORDS = 12;
export const PACKED_UNIT_BYTES = PACKED_UNIT_WORDS * 4;
/** 32-bit words per unit in the GPU previous-pose buffer: 2 x vec4 = 32 bytes (`UnitPrevPose` in WGSL). */
export const PACKED_PREV_WORDS = 8;
export const PACKED_PREV_BYTES = PACKED_PREV_WORDS * 4;
/** CullParams.flags bit 0: skip view 2 (far shadow cascade) on frames where Pass 1B is throttled. */
export const CULL_FLAG_SKIP_FAR = 1;
/** Floats of a unit up to its animation columns. Older layouts stop before them, or right after. */
const UNIT_FLOATS = 20;
/** Word and shift of the unit flags inside a packed unit. */
export const PACKED_FLAGS_WORD = 10;
export const PACKED_FLAGS_SHIFT = 16;

/** Same arguments as `GPUQueue.drawIndexedIndirect` reads: 5 x u32. */
export const INDIRECT_ARGS_WORDS = 5;
export const INDIRECT_ARGS_BYTES = INDIRECT_ARGS_WORDS * 4;

/** What each unit is sorted into buckets for. The order matches the `view` loop of `cull_cs`. */
export const CULL_VIEWS = ['camera', 'near', 'far'] as const;
export type CullView = (typeof CULL_VIEWS)[number];
export type LodTier = 0 | 1 | 2;
const LOD_TIERS: readonly LodTier[] = [0, 1, 2];

/** Table entries per mesh code (view x LOD tier), each a vec4<u32>. */
const TABLE_ENTRIES_PER_MESH = CULL_VIEWS.length * LOD_TIERS.length;
export const TABLE_WORDS_PER_MESH = TABLE_ENTRIES_PER_MESH * 4;
export const BUCKET_TABLE_BYTES = MAX_MESH_SLOTS * TABLE_WORDS_PER_MESH * 4;

/** 18 frustum planes, camera + LOD0 distance, then LOD1 distance and unit count (`CullParams` in WGSL). */
export const CULL_PARAMS_BYTES = 18 * 16 + 16 + 16;

function unorm8(value: number): number {
  return value <= 0 ? 0 : value >= 1 ? 255 : (value * 255 + 0.5) | 0;
}

function unorm8x4(x: number, y: number, z: number, w: number): number {
  return unorm8(x) | (unorm8(y) << 8) | (unorm8(z) << 16) | (unorm8(w) << 24);
}

function snorm12(value: number): number {
  return Math.round(Math.min(1, Math.max(-1, value)) * 2047) & 0xfff;
}

/** `UnitPacked.bits.w` in WGSL. */
function suppressionAndLean(suppression: number, leanX: number, leanZ: number): number {
  return unorm8(suppression) | (snorm12(leanX) << 8) | (snorm12(leanZ) << 20);
}

/** Reused storage for packed units. It only reallocates when a battle outgrows it. */
export class UnitPacker {
  public f32 = new Float32Array(0);
  public u32 = new Uint32Array(0);
  /** Aligned previous-tick poses for GPU-side 144Hz sub-tick interpolation (8 floats / 32 bytes per unit). */
  public prevF32 = new Float32Array(0);
  /** Indices of selected or hovered units found during the last pack, so ring rendering is O(selected). */
  public readonly ringUnitIndices: number[] = [];
  /** Units per mesh code after the last `pack`. */
  public readonly meshCounts = new Uint32Array(MAX_MESH_SLOTS);
  /** How far through its stride each unit is, for the meshes that walk. */
  public readonly strides = new StrideOdometer();
  /** Battle time of the units being packed, which tells how fast they walk. */
  public seconds = 0;

  /** The last word of `UnitPrevPose`; leaves the unit's flags in `strides.flags`. */
  private strideWord(src: Float32Array, s: number, code: number): number {
    const flags = Math.round(src[s + 15]!);
    const scale = Math.max(src[s + 4]!, src[s + 5]!, src[s + 6]!);
    return this.strides.step(unitSlotTag(flags), code, src[s]!, src[s + 2]!, src[s + 3]!, scale, flags & 0xff);
  }

  private ensureCapacity(count: number): void {
    if (this.f32.length < count * PACKED_UNIT_WORDS) {
      const cap = Math.max(count * 2, 256);
      const buffer = new ArrayBuffer(cap * PACKED_UNIT_BYTES);
      this.f32 = new Float32Array(buffer);
      this.u32 = new Uint32Array(buffer);
      this.prevF32 = new Float32Array(cap * PACKED_PREV_WORDS);
    }
  }

  /**
   * Packs `count` units of `stride` floats, `[x, y, z, yaw, sx, sy, sz, hp, r, g, b, mesh, ar, ag, ab,
   * flags, turretYaw, recoil, vet, suppression, leanX, leanZ]` each; a stride of 20 lacks the last two
   * and one of 16 the last six. Codes for
   * which `hasMesh` is 0 draw as mesh 0. With `interp`, units are placed between their last two ticks.
   */
  public pack(
    src: Float32Array,
    count: number,
    stride: number,
    hasMesh: Uint8Array,
    interp: UnitInterpView | null = null,
  ): void {
    this.ensureCapacity(count);
    const { f32, u32, prevF32, meshCounts, ringUnitIndices } = this;
    const hasAnim = stride >= UNIT_FLOATS;
    const hasLean = stride > COL_LEAN_Z;
    meshCounts.fill(0);
    ringUnitIndices.length = 0;
    this.strides.begin(this.seconds);
    for (let i = 0; i < count; i++) {
      const s = i * stride;
      const d = i * PACKED_UNIT_WORDS;
      const p = i * PACKED_PREV_WORDS;
      const rawCode = Math.round(src[s + 11]!);
      const code = hasMesh[rawCode] ? rawCode : 0;
      meshCounts[code]!++;

      const x = src[s]!;
      const y = src[s + 1]!;
      const z = src[s + 2]!;
      const yaw = src[s + 3]!;
      const turretYaw = hasAnim ? src[s + 16]! : yaw;
      f32[d] = x;
      f32[d + 1] = y;
      f32[d + 2] = z;
      f32[d + 3] = yaw;
      f32[d + 4] = src[s + 4]!;
      f32[d + 5] = src[s + 5]!;
      f32[d + 6] = src[s + 6]!;
      f32[d + 7] = turretYaw;
      if (interp) interpolatePose(interp, unitSlotTag(src[s + 15]!), rawCode, f32, d);
      prevF32[p] = f32[d]!;
      prevF32[p + 1] = f32[d + 1]!;
      prevF32[p + 2] = f32[d + 2]!;
      prevF32[p + 3] = f32[d + 3]!;
      prevF32[p + 4] = f32[d + 7]!;
      prevF32[p + 5] = hasLean ? src[s + COL_LEAN_X]! : 0;
      prevF32[p + 6] = hasLean ? src[s + COL_LEAN_Z]! : 0;
      u32[d + 8] = unorm8x4(src[s + 8]!, src[s + 9]!, src[s + 10]!, src[s + 7]!);
      u32[d + 9] = unorm8x4(src[s + 12]!, src[s + 13]!, src[s + 14]!, hasAnim ? src[s + 17]! : 0);
      prevF32[p + 7] = this.strideWord(src, s, code);
      const flags = this.strides.flags;
      if ((flags & 3) !== 0) ringUnitIndices.push(i);
      const vet = hasAnim ? Math.min(255, Math.max(0, Math.round(src[s + 18]!))) : 0;
      u32[d + PACKED_FLAGS_WORD] = code | (flags << PACKED_FLAGS_SHIFT) | (vet << 24);
      u32[d + 11] = suppressionAndLean(hasAnim ? src[s + 19]! : 0, hasLean ? src[s + COL_LEAN_X]! : 0, hasLean ? src[s + COL_LEAN_Z]! : 0);
    }
  }

  /**
   * Packs the latest simulation tick into `f32`/`u32` AND its aligned start-of-glide pose into
   * `prevF32` once per sim tick (30 Hz). Intermediate 144 Hz display frames then interpolate on the
   * GPU by updating only the 4-byte `interpAlpha` uniform with zero per-unit CPU work or uploads.
   */
  public packTick(
    src: Float32Array,
    count: number,
    stride: number,
    hasMesh: Uint8Array,
    interp: UnitInterpView | null = null,
  ): void {
    this.ensureCapacity(count);
    const { f32, u32, prevF32, meshCounts, ringUnitIndices } = this;
    const hasAnim = stride >= UNIT_FLOATS;
    const hasLean = stride > COL_LEAN_Z;
    meshCounts.fill(0);
    ringUnitIndices.length = 0;
    this.strides.begin(this.seconds);
    for (let i = 0; i < count; i++) {
      const s = i * stride;
      const d = i * PACKED_UNIT_WORDS;
      const p = i * PACKED_PREV_WORDS;
      const rawCode = Math.round(src[s + 11]!);
      const code = hasMesh[rawCode] ? rawCode : 0;
      meshCounts[code]!++;

      const x = src[s]!;
      const y = src[s + 1]!;
      const z = src[s + 2]!;
      const yaw = src[s + 3]!;
      const turretYaw = hasAnim ? src[s + 16]! : yaw;
      f32[d] = x;
      f32[d + 1] = y;
      f32[d + 2] = z;
      f32[d + 3] = yaw;
      f32[d + 4] = src[s + 4]!;
      f32[d + 5] = src[s + 5]!;
      f32[d + 6] = src[s + 6]!;
      f32[d + 7] = turretYaw;

      const leanX = hasLean ? src[s + COL_LEAN_X]! : 0;
      const leanZ = hasLean ? src[s + COL_LEAN_Z]! : 0;

      const rawFlags = src[s + 15]!;
      resolvePrevPose(interp, unitSlotTag(rawFlags), rawCode, x, y, z, yaw, turretYaw, leanX, leanZ, prevF32, p);

      prevF32[p + 7] = this.strideWord(src, s, code);
      u32[d + 8] = unorm8x4(src[s + 8]!, src[s + 9]!, src[s + 10]!, src[s + 7]!);
      u32[d + 9] = unorm8x4(src[s + 12]!, src[s + 13]!, src[s + 14]!, hasAnim ? src[s + 17]! : 0);
      const flags = this.strides.flags;
      if ((flags & 3) !== 0) ringUnitIndices.push(i);
      const vet = hasAnim ? Math.min(255, Math.max(0, Math.round(src[s + 18]!))) : 0;
      u32[d + PACKED_FLAGS_WORD] = code | (flags << PACKED_FLAGS_SHIFT) | (vet << 24);
      u32[d + 11] = suppressionAndLean(hasAnim ? src[s + 19]! : 0, leanX, leanZ);
    }
  }
}

/** Near-cascade casters with more indices than this (2000 triangles) use their LOD1 instead. */
const SHADOW_PROXY_MIN_INDICES = 6000;

/**
 * Picks the LOD that casts a unit's shadow; never finer than the one drawn. The far cascade uses the
 * coarsest mesh with the unit's real shape. The near one only swaps heavy LOD0s for a lighter LOD1.
 */
export function selectShadowLodTier(
  cascade: 'near' | 'far',
  drawnTier: LodTier,
  lod0Indices: number,
  lod1Indices: number,
  hasAuthoredLod2: boolean,
): LodTier {
  if (cascade === 'far') return hasAuthoredLod2 ? 2 : drawnTier === 0 ? 1 : drawnTier;
  const swap = drawnTier === 0 && lod0Indices > SHADOW_PROXY_MIN_INDICES && lod1Indices < lod0Indices;
  return swap ? 1 : drawnTier;
}

interface IndexRange {
  firstIndex: number;
  indexCount: number;
}

/** What the planner needs to know about a registered mesh. */
export interface PlannedMesh {
  lods: readonly { indexCount: number; submeshes?: readonly IndexRange[] }[];
  hasAuthoredLod2?: boolean;
}

/** All units of one mesh at one LOD in one view. */
export interface UnitBucket {
  meshCode: number;
  tier: LodTier;
  /** First entry of the bucket's slice of `visibleIndices`. */
  visibleBase: number;
  /** First of its indirect draws: one per material for the camera, one in all for a shadow. */
  firstDraw: number;
  drawCount: number;
}

/**
 * Assigns every mesh code in use its slices of `visibleIndices` and its indirect draws. A slice holds
 * all units of its mesh, so `cull_cs` cannot overflow one however the units turn out to be split.
 */
export class UnitDrawPlan {
  /** `(visibleBase, firstDraw, drawCount, 0)` by mesh code, view and the LOD its distance calls for. */
  public readonly table = new Uint32Array(BUCKET_TABLE_BYTES / 4);
  /** Words of `table` in use. */
  public tableWords = 0;
  /** Draw arguments with zero instances; `cull_cs` counts the instances. */
  public args = new Uint32Array(64 * INDIRECT_ARGS_WORDS);
  public drawCount = 0;
  /** Length `visibleIndices` has to have. */
  public visibleSlots = 0;
  public readonly buckets: Readonly<Record<CullView, UnitBucket[]>> = { camera: [], near: [], far: [] };

  public build(meshCounts: Uint32Array, meshes: ReadonlyMap<number, PlannedMesh>): void {
    this.tableWords = 0;
    this.drawCount = 0;
    this.visibleSlots = 0;
    for (const view of CULL_VIEWS) this.buckets[view].length = 0;

    for (let code = 0; code < MAX_MESH_SLOTS; code++) {
      const count = meshCounts[code]!;
      const mesh = count > 0 ? meshes.get(code) : undefined;
      if (!mesh) continue;
      this.tableWords = (code + 1) * TABLE_WORDS_PER_MESH;
      for (const [viewIndex, view] of CULL_VIEWS.entries()) {
        const viewStart = this.buckets[view].length;
        for (const drawnTier of LOD_TIERS) {
          const tier = view === 'camera'
            ? drawnTier
            : selectShadowLodTier(view, drawnTier, mesh.lods[0]!.indexCount, mesh.lods[1]!.indexCount, Boolean(mesh.hasAuthoredLod2));
          let bucket: UnitBucket | undefined;
          for (let b = viewStart; b < this.buckets[view].length; b++) {
            if (this.buckets[view][b]!.tier === tier) bucket = this.buckets[view][b];
          }
          bucket ??= this.addBucket(view, code, tier, count, mesh);
          const at = code * TABLE_WORDS_PER_MESH + (viewIndex * LOD_TIERS.length + drawnTier) * 4;
          this.table[at] = bucket.visibleBase;
          this.table[at + 1] = bucket.firstDraw;
          this.table[at + 2] = bucket.drawCount;
        }
      }
    }
  }

  private addBucket(view: CullView, meshCode: number, tier: LodTier, count: number, mesh: PlannedMesh): UnitBucket {
    const lod = mesh.lods[tier]!;
    const firstDraw = this.drawCount;
    if (view === 'camera' && lod.submeshes) {
      for (const range of lod.submeshes) this.addDraw(range.indexCount, range.firstIndex);
    } else {
      this.addDraw(lod.indexCount, 0);
    }
    const bucket = { meshCode, tier, visibleBase: this.visibleSlots, firstDraw, drawCount: this.drawCount - firstDraw };
    this.visibleSlots += count;
    this.buckets[view].push(bucket);
    return bucket;
  }

  private addDraw(indexCount: number, firstIndex: number): void {
    const at = this.drawCount * INDIRECT_ARGS_WORDS;
    if (at + INDIRECT_ARGS_WORDS > this.args.length) {
      const grown = new Uint32Array(this.args.length * 2);
      grown.set(this.args);
      this.args = grown;
    }
    this.args[at] = indexCount;
    this.args[at + 1] = 0;
    this.args[at + 2] = firstIndex;
    this.args[at + 3] = 0;
    // Always 0: an indirect draw with another `firstInstance` is skipped unless the optional
    // `indirect-first-instance` feature is on. Slices are bound by vertex buffer offset instead.
    this.args[at + 4] = 0;
    this.drawCount++;
  }
}
