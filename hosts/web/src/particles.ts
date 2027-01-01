// Visual particle spawner & persistent ground decal system.
// Particles live on the GPU: this side only turns sim VFX events into newly spawned particles, and
// `particles_compute.wgsl` moves them from then on. There is no per-particle work per frame here;
// the live count comes from a histogram of expiry times.
// Ground decals (up to 256) are few and static, so they stay on the CPU.
// Purely visual: never mutates Blood simulation state or deterministic state hashes.

import {
  DEFAULT_PARTICLE_EFFECTS,
  VFX_TRACER,
  VFX_MUZZLE,
  VFX_EXPLOSION,
  VFX_SHOCK_RING,
  VFX_DROP_TRAIL,
  VFX_SKY_BEAM,
  VFX_KIND_DECAL,
  VFX_SMOKE,
  type ParticleEffect,
  type ParticleEffects,
  type Range,
} from './particle_effects';
import { VFX_STRIDE_FLOATS } from './wasm';

export {
  VFX_TRACER,
  VFX_MUZZLE,
  VFX_EXPLOSION,
  VFX_SHOCK_RING,
  VFX_SHIELD_RIPPLE,
  VFX_DROP_TRAIL,
  VFX_SKY_BEAM,
  VFX_KIND_DECAL,
  VFX_SMOKE,
  VFX_FIRE,
} from './particle_effects';

/** Slots in the GPU particle ring; once full, new particles replace the oldest. */
export const GPU_MAX_PARTICLES = 32768;
export const MAX_PARTICLES = GPU_MAX_PARTICLES;
export const MAX_DECALS = 256;

// GPU particle layout (16 x 4 bytes), identical to `GpuParticle` in particles_compute.wgsl:
// [0..2]: x, y, z          [3]:  age
// [4..6]: vx, vy, vz       [7]:  life
// [8]:    startSize        [9]:  endSize
// [10]:   gravity          [11]: drag
// [12]:   rgba8unorm color [13]: kind (0 = streak, 1 = spark, 2 = glow, 8 = smoke, 9 = fire)
// [14]:   floorY           [15]: restitution (0 = no ground collision)
export const GPU_PARTICLE_FLOATS = 16;

/** Most particles sim events may spawn per frame, which bounds both CPU time and upload size. */
export const MAX_EVENT_SPAWNS_PER_FRAME = 2048;

// Expiry histogram: 1024 bins of 1/32 s cover the longest allowed particle life.
const EXPIRY_BINS = 1024;
const EXPIRY_BINS_PER_SEC = 32;
const MAX_PARTICLE_LIFE_SEC = 30;

const SPARK_RESTITUTION = 0.35;
const NO_FLOOR = -1e6;

/** An effect has all its particles up to this far from the camera, in metres, and fewer beyond. */
const FULL_DETAIL_DIST = 70;
const LEAST_DETAIL = 0.3;
// Where many explosions go off together, each leaves less smoke, so that the fight stays in view.
const CROWD_CELL_M = 12;
const CROWD_CELLS = 1024;
/** Share of a place's crowding still counted after a second. */
const CROWD_KEPT_PER_SEC = 0.45;
/** Blasts of scale 1 that halve the smoke of the next one. */
const CROWD_HALF = 3;
/** Blast radius in metres of an explosion at effect scale 1. */
const BLAST_RADIUS_AT_SCALE_1 = 3.5;
/** An explosion starts at about this share of its full radius (`RenderState.advance` in frame.blood). */
const EXPLOSION_START_SHARE = 0.35;
// Effects along a lasting beam or trail, per second
const DROP_TRAIL_RATE = 40;
const SKY_BEAM_RATE = 70;
const TRACER_EMBER_RATE = 1.8;

/** What the renderer needs to advance and draw the GPU particles for one frame. */
export interface GpuParticleFrame {
  /** CPU copy of the ring; only the newly spawned slots below need uploading. */
  data: Float32Array;
  /** First new slot. The new slots wrap around the end of the ring. */
  spawnStart: number;
  spawnCount: number;
  /** Slots `0..slotCount` may hold live particles; the rest need no compute or drawing. */
  slotCount: number;
  /** Length of the ring in use, where spawned slots wrap. */
  capacity: number;
  liveCount: number;
  /** Seconds to advance the particles by. */
  dt: number;
}

function packRgba8(r: number, g: number, b: number): number {
  const to8 = (c: number): number => Math.round(Math.min(1, Math.max(0, c)) * 255);
  return (to8(r) | (to8(g) << 8) | (to8(b) << 16) | (255 << 24)) >>> 0;
}

// Per-decal flat stride (12 floats):
// [0..2]: x, y, z
// [3]:    radius
// [4..6]: r, g, b
// [7]:    baseAlpha
// [8]:    age
// [9]:    life
// [10]:   rotation / variant seed
// [11]:   active (0 or 1)
const D_STRIDE = 12;

export class VisualParticleSystem {
  private readonly ring = new Float32Array(GPU_MAX_PARTICLES * GPU_PARTICLE_FLOATS);
  private readonly ringU32 = new Uint32Array(this.ring.buffer);
  /** Slots of the ring in use: fewer on the lower graphics presets. */
  private capacity = GPU_MAX_PARTICLES;
  private cursor = 0;
  private pendingSpawns = 0;
  private slotCount = 0;
  private pendingDt = 0;
  private readonly gpuFrame: GpuParticleFrame = {
    data: this.ring,
    spawnStart: 0,
    spawnCount: 0,
    slotCount: 0,
    capacity: GPU_MAX_PARTICLES,
    liveCount: 0,
    dt: 0,
  };

  private readonly effects: ParticleEffects;
  // VFX events in the last frame, by `eventKey`: what is not among them has just happened.
  private knownEvents = new Set<number>();
  private nextEvents = new Set<number>();
  /** Recent explosions by place, in a small hashed grid. */
  private readonly crowd = new Float32Array(CROWD_CELLS);
  private readonly keyFloats = new Float32Array(3);
  private readonly keyBits = new Int32Array(this.keyFloats.buffer);

  // Live particles are counted by when they expire, never by visiting them.
  private clockSec = 0;
  private clockBin = 0;
  private liveCount = 0;
  private readonly expiryBins = new Int32Array(EXPIRY_BINS);
  /** Absolute expiry bin of the particle in each slot, to uncount it if it is replaced early. */
  private readonly slotExpiry = new Int32Array(GPU_MAX_PARTICLES);

  private readonly dBuf = new Float32Array(MAX_DECALS * D_STRIDE);
  private dWriteCursor = 0;
  private dActiveCount = 0;

  // Pre-allocated merge output buffer (grows only if the sim's VFX exceed the spare slots)
  private mergedCap = MAX_DECALS + 1024;
  private mergedBuf = new Float32Array(this.mergedCap * VFX_STRIDE_FLOATS);
  private readonly mergedResult: { data: Float32Array; count: number } = { data: this.mergedBuf, count: 0 };

  private rngState = 0x9e3779b9;

  /** `effects` replaces some or all of the engine's own. */
  constructor(effects: Partial<ParticleEffects> = {}) {
    this.effects = { ...DEFAULT_PARTICLE_EFFECTS, ...effects };
  }

  private nextRand(): number {
    let x = this.rngState | 0;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.rngState = x;
    return ((x >>> 0) & 0xffff) / 65536;
  }

  private pushParticle(
    x: number, y: number, z: number,
    vx: number, vy: number, vz: number,
    r: number, g: number, b: number,
    startSize: number, endSize: number,
    life: number, gravity: number, kind: number, drag: number,
    floorY = NO_FLOOR, restitution = 0,
  ): void {
    const slot = this.cursor;
    this.cursor = (slot + 1) % this.capacity;
    this.slotCount = Math.max(this.slotCount, slot + 1);
    this.pendingSpawns = Math.min(this.pendingSpawns + 1, this.capacity);

    const replaced = this.slotExpiry[slot]!;
    if (replaced > this.clockBin) {
      this.expiryBins[replaced % EXPIRY_BINS]!--;
      this.liveCount--;
    }
    const lifeSec = Math.min(life, MAX_PARTICLE_LIFE_SEC);
    const expiry = Math.max(this.clockBin + 1, Math.ceil((this.clockSec + lifeSec) * EXPIRY_BINS_PER_SEC));
    this.slotExpiry[slot] = expiry;
    this.expiryBins[expiry % EXPIRY_BINS]!++;
    this.liveCount++;

    const o = slot * GPU_PARTICLE_FLOATS;
    const buf = this.ring;
    buf[o] = x;
    buf[o + 1] = y;
    buf[o + 2] = z;
    buf[o + 3] = 0;
    buf[o + 4] = vx;
    buf[o + 5] = vy;
    buf[o + 6] = vz;
    buf[o + 7] = lifeSec;
    buf[o + 8] = startSize;
    buf[o + 9] = endSize;
    buf[o + 10] = gravity;
    buf[o + 11] = drag;
    this.ringU32[o + 12] = packRgba8(r, g, b);
    buf[o + 13] = kind;
    buf[o + 14] = Math.min(floorY, y);
    buf[o + 15] = restitution;
  }

  /** Moves the particle clock on and uncounts everything that has expired by then. */
  private advanceClock(dt: number): void {
    this.pendingDt += dt;
    this.clockSec += dt;
    const nowBin = Math.floor(this.clockSec * EXPIRY_BINS_PER_SEC);
    const lastBin = Math.min(nowBin, this.clockBin + EXPIRY_BINS);
    for (let bin = this.clockBin + 1; bin <= lastBin; bin++) {
      const i = bin % EXPIRY_BINS;
      this.liveCount -= this.expiryBins[i]!;
      this.expiryBins[i] = 0;
    }
    this.clockBin = nowBin;

    if (this.liveCount === 0) {
      // Restart from slot 0, so a quiet battlefield only processes the slots it uses.
      this.cursor = 0;
      this.slotCount = 0;
      this.pendingSpawns = 0;
      this.pendingDt = 0;
    }
  }

  /** Returns everything the GPU has not seen yet. The result is reused by the next call. */
  public takeGpuFrame(): GpuParticleFrame {
    const frame = this.gpuFrame;
    frame.spawnCount = this.pendingSpawns;
    frame.spawnStart = (this.cursor - this.pendingSpawns + this.capacity) % this.capacity;
    frame.slotCount = this.slotCount;
    frame.capacity = this.capacity;
    frame.liveCount = this.liveCount;
    frame.dt = this.pendingDt;
    this.pendingSpawns = 0;
    this.pendingDt = 0;
    return frame;
  }

  /** Spawns a persistent ground scorch/crater decal into the 256-slot ring buffer. */
  public spawnDecal(
    x: number,
    y: number,
    z: number,
    radius: number,
    r = 0.040,
    g = 0.033,
    b = 0.028,
    alpha = 0.85,
    life = 36.0,
  ): void {
    const slot = this.dWriteCursor;
    this.dWriteCursor = (slot + 1) % MAX_DECALS;
    const o = slot * D_STRIDE;
    const buf = this.dBuf;
    if (buf[o + 11] === 0) {
      this.dActiveCount++;
    }
    buf[o] = x;
    buf[o + 1] = y + 0.06;
    buf[o + 2] = z;
    buf[o + 3] = radius;
    buf[o + 4] = r;
    buf[o + 5] = g;
    buf[o + 6] = b;
    buf[o + 7] = alpha;
    buf[o + 8] = 0;
    buf[o + 9] = life;
    buf[o + 10] = this.nextRand() * 6.283185;
    buf[o + 11] = 1;
  }

  /** Spawns a tracer ribbon particle stretched along its velocity vector. */
  public spawnTracer(
    x: number, y: number, z: number,
    vx: number, vy: number, vz: number,
    r = 1.0, g = 0.82, b = 0.35,
    width = 0.14, life = 0.28,
  ): void {
    this.pushParticle(x, y, z, vx, vy, vz, r, g, b, width, width * 0.4, life, 6.5, 0.0, 0.5);
  }

  /** Spawns an alpha-blended dark battle smoke or dust puff (rendered in the non-additive smoke pass). */
  public spawnSmokePuff(
    x: number, y: number, z: number,
    vx = 0, vy = 2.2, vz = 0,
    r = 0.20, g = 0.19, b = 0.18,
    startSize = 1.0, endSize = 3.8,
    life = 1.6, gravity = -0.65, drag = 0.9,
  ): void {
    this.pushParticle(x, y, z, vx, vy, vz, r, g, b, startSize, endSize, life, gravity, VFX_SMOKE, drag);
  }

  private pick(range: Range | undefined): number {
    return range ? range[0] + (range[1] - range[0]) * this.nextRand() : 0;
  }

  /**
   * Plays an effect at a point. `dir` is the unit direction of its `forward` speeds, `color` is for
   * layers without one, `groundY` is where particles that bounce do so, and `detail` (0..1) is the
   * share of the particles to spawn. `smoke` (0..1) is the share of the lingering smoke and dust.
   */
  public emit(
    effect: ParticleEffect,
    x: number, y: number, z: number,
    options: {
      scale?: number;
      dir?: readonly [number, number, number];
      color?: readonly [number, number, number];
      groundY?: number;
      detail?: number;
      smoke?: number;
    } = {},
  ): void {
    const { scale = 1, dir, color, groundY, detail = 1, smoke = 1 } = options;
    const slower = Math.sqrt(scale);
    for (const layer of effect) {
      const wanted = Math.min(layer.count * scale, layer.maxCount ?? layer.count) * detail * (layer.kind === VFX_SMOKE ? smoke : 1);
      // A share of a particle is a chance of one
      const count = Math.floor(wanted + this.nextRand());
      const tint = layer.color ?? color ?? [1, 1, 1];
      const puff = layer.kind >= VFX_SMOKE;
      // Fewer puffs are larger ones, so that a distant cloud is as big as a near one
      const size = puff ? scale / Math.sqrt(detail) : slower;
      const isBouncing = layer.bounces === true && groundY !== undefined;
      for (let i = 0; i < count; i++) {
        // Around the middle in even steps, so that a few particles do not all go one way
        const angle = ((i + this.nextRand()) / count) * 6.283185;
        const cos = Math.cos(angle);
        const sin = Math.sin(angle);
        const start = Math.sqrt(this.nextRand()) * (layer.spread ?? 0) * scale;
        const outward = this.pick(layer.outward) * slower;
        const forward = this.pick(layer.forward) * slower;
        const shade = 1 + (this.nextRand() * 2 - 1) * (layer.shade ?? 0);
        this.pushParticle(
          x + cos * start, y + this.pick(layer.height) * scale, z + sin * start,
          cos * outward + (dir?.[0] ?? 0) * forward,
          this.pick(layer.rise) * slower + (dir?.[1] ?? 0) * forward,
          sin * outward + (dir?.[2] ?? 0) * forward,
          tint[0] * shade, tint[1] * shade, tint[2] * shade,
          layer.size[0] * size, layer.size[1] * size,
          this.pick(layer.life) * slower,
          layer.gravity, layer.kind, layer.drag,
          isBouncing ? groundY + 0.05 : NO_FLOOR,
          isBouncing ? SPARK_RESTITUTION : 0,
        );
      }
    }
  }

  /** Plays the explosion effect and, near the ground, leaves a scorch mark. */
  public spawnExplosionBurst(
    x: number, y: number, z: number,
    scale = 1.0,
    spawnGroundDecal = true,
    groundY = y,
    detail = 1,
  ): void {
    if (spawnGroundDecal) {
      this.spawnDecal(x, groundY, z, (1.8 + this.nextRand() * 0.9) * scale, 0.040, 0.033, 0.028, 0.85, 28.0 + this.nextRand() * 18.0);
    }
    const smoke = this.smokeShare(x, z, scale);
    this.emit(this.effects.explosion, x, y, z, { scale, groundY, detail, smoke });
  }

  /** Share of its smoke an explosion may leave here, and counts it for the next ones. */
  private smokeShare(x: number, z: number, scale: number): number {
    const cell = Math.imul(Math.floor(x / CROWD_CELL_M), 73856093) ^ Math.imul(Math.floor(z / CROWD_CELL_M), 19349663);
    const i = (cell >>> 0) % CROWD_CELLS;
    const share = CROWD_HALF / (CROWD_HALF + this.crowd[i]!);
    this.crowd[i] = this.crowd[i]! + scale;
    return share;
  }

  /** How often something that happens `rate` times a second happens in `dt` seconds. */
  private times(rate: number, dt: number): number {
    return Math.floor(rate * dt + this.nextRand());
  }

  /** Tells events apart by kind and by where they point, which stays put while they last. */
  private eventKey(x: number, y: number, z: number, kind: number): number {
    this.keyFloats[0] = x;
    this.keyFloats[1] = y;
    this.keyFloats[2] = z;
    let h = kind | 0;
    for (let i = 0; i < 3; i++) h = Math.imul(h ^ this.keyBits[i]!, 0x9e3779b1) ^ (h >>> 15);
    return h;
  }

  /**
   * Watches Blood's VFX array for fresh muzzle flashes, explosions, shock rings, drop trails & beams,
   * emits their particle bursts, and ages the particle clock & persistent ground decals. Each event
   * plays its effect once, however many frames show it. Effects far from `viewer` have fewer particles.
   */
  public reactToSimVfx(
    vfxData: Float32Array,
    vfxCount: number,
    dt: number,
    sampleGroundHeight?: (x: number, z: number) => number,
    viewer?: ArrayLike<number>,
  ): void {
    this.advanceClock(dt);
    const crowdKept = CROWD_KEPT_PER_SEC ** dt;
    for (let i = 0; i < CROWD_CELLS; i++) this.crowd[i] = this.crowd[i]! * crowdKept;

    // Age persistent decals in-place
    const dBuf = this.dBuf;
    let activeDecals = 0;
    for (let i = 0; i < MAX_DECALS; i++) {
      const o = i * D_STRIDE;
      if (dBuf[o + 11] === 0) continue;
      const age = dBuf[o + 8]! + dt;
      if (age >= dBuf[o + 9]!) {
        dBuf[o + 11] = 0;
      } else {
        dBuf[o + 8] = age;
        activeDecals++;
      }
    }
    this.dActiveCount = activeDecals;

    const nearGroundAt = (y: number, gy: number): boolean =>
      sampleGroundHeight ? Number.isFinite(gy) && Math.abs(y - gy) <= 2.5 : y >= -3.0 && y <= 24.0;
    const spawnLimit = Math.min(this.capacity, this.pendingSpawns + MAX_EVENT_SPAWNS_PER_FRAME);
    const { knownEvents, nextEvents, effects } = this;
    nextEvents.clear();

    for (let i = 0; i < vfxCount; i++) {
      const b = i * VFX_STRIDE_FLOATS;
      const kind = Math.round(vfxData[b + 11] ?? 0);
      const ax = vfxData[b]!;
      const ay = vfxData[b + 1]!;
      const az = vfxData[b + 2]!;
      const bx = vfxData[b + 3]!;
      const by = vfxData[b + 4]!;
      const bz = vfxData[b + 5]!;
      const alpha = vfxData[b + 9] ?? 0;
      const radius = vfxData[b + 10] ?? 1;

      if (kind === VFX_EXPLOSION || kind === VFX_SHOCK_RING || kind === VFX_MUZZLE) {
        const key = this.eventKey(bx, by, bz, kind);
        nextEvents.add(key);
        // Faint ones were missed, while the page was hidden for instance
        if (knownEvents.has(key) || alpha < 0.5) continue;
      }
      // Out of room: whatever is new waits for the next frame
      if (this.pendingSpawns >= spawnLimit) {
        nextEvents.delete(this.eventKey(bx, by, bz, kind));
        continue;
      }

      const color = [vfxData[b + 6] ?? 1.0, vfxData[b + 7] ?? 0.7, vfxData[b + 8] ?? 0.3] as const;
      const dist = viewer ? Math.hypot(ax - viewer[0]!, ay - viewer[1]!, az - viewer[2]!) : 0;
      const detail = Math.max(LEAST_DETAIL, Math.min(1, FULL_DETAIL_DIST / Math.max(dist, 1)));

      if (kind === VFX_EXPLOSION) {
        const groundY = sampleGroundHeight ? sampleGroundHeight(ax, az) : ay;
        const blast = radius / EXPLOSION_START_SHARE;
        const scale = Math.min(2.6, Math.max(0.35, blast / BLAST_RADIUS_AT_SCALE_1));
        this.spawnExplosionBurst(ax, ay, az, scale, nearGroundAt(ay, groundY), groundY, detail);
      } else if (kind === VFX_SHOCK_RING) {
        const groundY = sampleGroundHeight ? sampleGroundHeight(ax, az) : ay;
        if (this.nextRand() < 0.4 && nearGroundAt(ay, groundY)) {
          this.spawnDecal(ax, groundY, az, Math.max(1.8, Math.min(4.5, radius * 0.55)), 0.045, 0.037, 0.030, 0.8, 30.0 + this.nextRand() * 14.0);
        }
      } else if (kind === VFX_MUZZLE) {
        const length = Math.hypot(bx - ax, by - ay, bz - az) || 1;
        const dir = [(bx - ax) / length, (by - ay) / length, (bz - az) / length] as const;
        const groundY = sampleGroundHeight?.(ax, az);
        this.emit(effects.muzzle, ax, ay, az, { dir, groundY, detail, color });
        if (radius > 1.0) this.emit(effects.heavyMuzzle, ax, ay, az, { dir, groundY, detail, color });
      } else if (kind === VFX_DROP_TRAIL && alpha > 0.25) {
        for (let n = this.times(DROP_TRAIL_RATE, dt); n > 0; n--) {
          const t = this.nextRand() * 0.45;
          this.emit(effects.dropTrail, ax + (bx - ax) * t, ay + (by - ay) * t, az + (bz - az) * t, { scale: Math.max(0.5, radius), color, detail });
        }
      } else if (kind === VFX_SKY_BEAM && alpha > 0.2) {
        const height = Math.max(4.0, Math.min(36.0, by - ay));
        for (let n = this.times(SKY_BEAM_RATE, dt); n > 0; n--) {
          const t = this.nextRand() * 0.35;
          const pale = [color[0] * 0.75 + 0.35, color[1] * 0.75 + 0.35, color[2] * 0.75 + 0.45] as const;
          this.emit(effects.skyBeam, ax + (bx - ax) * t, ay + height * t + 0.35, az + (bz - az) * t, { scale: Math.max(0.8, radius), color: pale, detail });
        }
      } else if (kind === VFX_TRACER && alpha > 0.5) {
        for (let n = this.times(TRACER_EMBER_RATE, dt); n > 0; n--) this.emit(effects.tracer, bx, by, bz, { color, detail });
      }
    }
    this.knownEvents = nextEvents;
    this.nextEvents = knownEvents;
  }

  /**
   * Merges Blood VFX + persistent ground decals into a pre-allocated
   * contiguous Float32Array (ZERO per-frame allocations). Particles are not included: the GPU
   * draws those from its own buffer (see `takeGpuFrame`).
   */
  public mergeWithSimVfx(
    simVfx: Float32Array,
    simCount: number,
    tracerInterpAlpha = 1.0,
  ): { data: Float32Array; count: number } {
    const total = simCount + this.dActiveCount;
    const needAdvect = simCount > 0 && tracerInterpAlpha < 0.999;
    if (this.dActiveCount === 0 && !needAdvect) {
      this.mergedResult.data = simVfx;
      this.mergedResult.count = simCount;
      return this.mergedResult;
    }

    if (total > this.mergedCap) {
      this.mergedCap = total * 2;
      this.mergedBuf = new Float32Array(this.mergedCap * VFX_STRIDE_FLOATS);
    }

    const out = this.mergedBuf;
    let cursor = 0;

    if (simCount > 0) {
      const simFloats = simCount * VFX_STRIDE_FLOATS;
      for (let i = 0; i < simFloats; i++) {
        out[i] = simVfx[i]!;
      }
      // Sub-tick 144 Hz glide for tracers & drop-pod trails: slide from previous-tick position up to curr.
      if (needAdvect) {
        const backFrac = 1.0 - Math.max(0, tracerInterpAlpha);
        for (let i = 0; i < simCount; i++) {
          const off = i * VFX_STRIDE_FLOATS;
          const kind = Math.round(out[off + 11] ?? 0);
          if (kind !== VFX_TRACER && kind !== VFX_DROP_TRAIL) continue;
          const dx = out[off + 3]! - out[off]!;
          const dy = out[off + 4]! - out[off + 1]!;
          const dz = out[off + 5]! - out[off + 2]!;
          const len = Math.hypot(dx, dy, dz);
          if (len > 0.05) {
            const dist = (kind === VFX_DROP_TRAIL ? 3.8 : 7.8) * backFrac;
            const scale = dist / len;
            const sx = dx * scale;
            const sy = dy * scale;
            const sz = dz * scale;
            out[off] = out[off]! - sx;
            out[off + 1] = out[off + 1]! - sy;
            out[off + 2] = out[off + 2]! - sz;
            out[off + 3] = out[off + 3]! - sx;
            out[off + 4] = out[off + 4]! - sy;
            out[off + 5] = out[off + 5]! - sz;
          }
        }
      }
      cursor = simCount;
    }

    // Write active persistent ground decals (kind == VFX_KIND_DECAL = 7)
    const dBuf = this.dBuf;
    for (let i = 0; i < MAX_DECALS; i++) {
      const doff = i * D_STRIDE;
      if (dBuf[doff + 11] === 0) continue;
      const age = dBuf[doff + 8]!;
      const life = dBuf[doff + 9]!;
      const lifeFrac = age / Math.max(0.01, life);
      // Stay crisp for 80% of lifetime, then fade smoothly
      const fade = lifeFrac < 0.8 ? 1.0 : Math.max(0, 1.0 - (lifeFrac - 0.8) / 0.2);
      // Fresh blast glow intensity encoded in b-point x for hot crater rim
      const emberHeat = Math.max(0, 1.0 - age / 1.6) ** 2;
      const off = cursor * VFX_STRIDE_FLOATS;
      out[off] = dBuf[doff]!;
      out[off + 1] = dBuf[doff + 1]!;
      out[off + 2] = dBuf[doff + 2]!;
      out[off + 3] = emberHeat;
      out[off + 4] = dBuf[doff + 10]!; // rotation seed
      out[off + 5] = 0;
      out[off + 6] = dBuf[doff + 4]!;
      out[off + 7] = dBuf[doff + 5]!;
      out[off + 8] = dBuf[doff + 6]!;
      out[off + 9] = dBuf[doff + 7]! * fade;
      out[off + 10] = dBuf[doff + 3]!;
      out[off + 11] = VFX_KIND_DECAL;
      cursor++;
    }

    this.mergedResult.data = out;
    this.mergedResult.count = cursor;
    return this.mergedResult;
  }

  public getCounts(): { particles: number; decals: number } {
    return { particles: this.liveCount, decals: this.dActiveCount };
  }

  /** Limits how many particles can be alive. Changing the limit drops the live ones, not the decals. */
  public setCapacity(maxParticles: number): void {
    const capacity = Math.max(1, Math.min(GPU_MAX_PARTICLES, Math.floor(maxParticles)));
    if (capacity === this.capacity) return;
    this.capacity = capacity;
    this.clearParticles();
  }

  private clearParticles(): void {
    this.cursor = 0;
    this.slotCount = 0;
    this.pendingSpawns = 0;
    this.pendingDt = 0;
    this.clockSec = 0;
    this.clockBin = 0;
    this.liveCount = 0;
    this.expiryBins.fill(0);
    this.slotExpiry.fill(0);
    this.crowd.fill(0);
  }

  public clear(): void {
    this.clearParticles();
    this.knownEvents.clear();
    this.dWriteCursor = 0;
    this.dActiveCount = 0;
    for (let i = 0; i < MAX_DECALS; i++) {
      this.dBuf[i * D_STRIDE + 11] = 0;
    }
  }
}
