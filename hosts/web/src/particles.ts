// Visual particle spawner & persistent ground decal system.
// Particles live on the GPU: this side only turns sim VFX events into newly spawned particles, and
// `particles_compute.wgsl` moves them from then on. There is no per-particle work per frame here;
// the live count comes from a histogram of expiry times.
// Ground decals (up to 256) are few and static, so they stay on the CPU.
// Purely visual: never mutates Blood simulation state or deterministic state hashes.

import { VFX_STRIDE_FLOATS } from './wasm';

/** Slots in the GPU particle ring; once full, new particles replace the oldest. */
export const GPU_MAX_PARTICLES = 32768;
export const MAX_PARTICLES = GPU_MAX_PARTICLES;
export const MAX_DECALS = 256;

// Canonical VFX primitive kinds matching `engine/render/frame.blood` verbatim:
export const VFX_TRACER = 0;
export const VFX_MUZZLE = 1;
export const VFX_EXPLOSION = 2;
export const VFX_SHOCK_RING = 3;
export const VFX_SHIELD_RIPPLE = 4;
export const VFX_DROP_TRAIL = 5;
export const VFX_SKY_BEAM = 6;
export const VFX_KIND_DECAL = 7;
/** Alpha-blended dark battle smoke & dust (drawn by `gpu_smoke_vs` + `smoke_fs`, never additive). */
export const VFX_SMOKE = 8;

// GPU particle layout (16 x 4 bytes), identical to `GpuParticle` in particles_compute.wgsl:
// [0..2]: x, y, z          [3]:  age
// [4..6]: vx, vy, vz       [7]:  life
// [8]:    startSize        [9]:  endSize
// [10]:   gravity          [11]: drag
// [12]:   rgba8unorm color [13]: kind (0 = tracer, 1 = spark, 2 = fire/glow, 8 = alpha-blended smoke)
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
    r = 0.08,
    g = 0.05,
    b = 0.04,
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

  /** Spawns sparks, rising embers, billowing dark smoke, tracer shrapnel, and an optional ground scorch decal. */
  public spawnExplosionBurst(
    x: number,
    y: number,
    z: number,
    scale = 1.0,
    spawnGroundDecal = true,
    groundY = y,
  ): void {
    // Persistent crater scorch decal on the ground (only when near terrain)
    if (spawnGroundDecal) {
      this.spawnDecal(
        x,
        groundY,
        z,
        (1.8 + this.nextRand() * 0.9) * scale,
        0.10,
        0.06,
        0.04,
        0.88,
        28.0 + this.nextRand() * 18.0,
      );
    }

    // High-velocity ballistic sparks & shrapnel tracer ribbons
    const sparkCount = Math.min(18, Math.round(10 * scale));
    for (let i = 0; i < sparkCount; i++) {
      const ang = this.nextRand() * 6.283185;
      const spd = (5.0 + this.nextRand() * 13.0) * scale;
      const isRibbon = (i & 3) === 0;
      this.pushParticle(
        x, y + 0.45, z,
        Math.cos(ang) * spd,
        (6.0 + this.nextRand() * 11.0) * scale,
        Math.sin(ang) * spd,
        1.0,
        0.65 + this.nextRand() * 0.28,
        0.18 + this.nextRand() * 0.12,
        (isRibbon ? 0.12 : 0.32) * scale,
        0.04,
        0.38 + this.nextRand() * 0.48,
        18.0,
        isRibbon ? 0.0 : 1.0,
        isRibbon ? 1.2 : 0.6,
        groundY + 0.05,
        SPARK_RESTITUTION,
      );
    }

    // Slow floating glowing embers
    const emberCount = Math.min(8, Math.round(5 * scale));
    for (let i = 0; i < emberCount; i++) {
      const ang = this.nextRand() * 6.283185;
      const drift = (1.0 + this.nextRand() * 3.0) * scale;
      this.pushParticle(
        x + Math.cos(ang) * 0.5 * scale,
        y + 0.6,
        z + Math.sin(ang) * 0.5 * scale,
        Math.cos(ang) * drift,
        (2.8 + this.nextRand() * 3.6) * scale,
        Math.sin(ang) * drift,
        1.0, 0.42, 0.10,
        0.22 * scale,
        0.05,
        1.1 + this.nextRand() * 1.1,
        -0.4,
        1.0,
        1.4,
      );
    }

    // Inner fireball flash (additive) + billowing dark battle smoke (alpha-blended VFX_SMOKE)
    this.pushParticle(
      x, y + 0.55, z,
      0, 1.4 * scale, 0,
      1.0, 0.52, 0.16,
      0.95 * scale,
      2.1 * scale,
      0.34 + this.nextRand() * 0.18,
      -0.4,
      VFX_EXPLOSION,
      1.2,
    );
    const smokeCount = Math.min(8, Math.round(5 * scale));
    for (let i = 0; i < smokeCount; i++) {
      const ang = this.nextRand() * 6.283185;
      const drift = (0.7 + this.nextRand() * 2.2) * scale;
      const tone = 0.16 + this.nextRand() * 0.10;
      this.pushParticle(
        x + Math.cos(ang) * 0.6 * scale,
        y + 0.65,
        z + Math.sin(ang) * 0.6 * scale,
        Math.cos(ang) * drift,
        (2.0 + this.nextRand() * 2.8) * scale,
        Math.sin(ang) * drift,
        tone + 0.03,
        tone + 0.01,
        tone,
        1.1 * scale,
        4.0 * scale,
        1.2 + this.nextRand() * 1.1,
        -0.75,
        VFX_SMOKE,
        0.9,
      );
    }
  }

  /** Spawns rising ion sparks & plasma spires along an active orbital sky beam (never decals). */
  private spawnIonSparks(
    ax: number, ay: number, az: number,
    bx: number, by: number, bz: number,
    r: number, g: number, b: number,
    radius: number,
  ): void {
    const count = 4;
    const beamH = Math.max(4.0, Math.min(36.0, by - ay));
    const spread = Math.max(0.8, radius * 1.15);
    for (let i = 0; i < count; i++) {
      const ang = this.nextRand() * 6.283185;
      const dist = (0.25 + this.nextRand() * 0.85) * spread;
      const hFrac = this.nextRand() * 0.35;
      const isSpire = (i & 1) === 0;
      const px = ax + (bx - ax) * hFrac + Math.cos(ang) * dist;
      const py = ay + beamH * hFrac + 0.35;
      const pz = az + (bz - az) * hFrac + Math.sin(ang) * dist;
      this.pushParticle(
        px, py, pz,
        Math.cos(ang) * (1.5 + this.nextRand() * 3.5),
        12.0 + this.nextRand() * 18.0,
        Math.sin(ang) * (1.5 + this.nextRand() * 3.5),
        Math.min(1.0, r * 0.75 + 0.35),
        Math.min(1.0, g * 0.75 + 0.35),
        Math.min(1.0, b * 0.75 + 0.45),
        isSpire ? 0.16 : 0.34,
        0.04,
        0.35 + this.nextRand() * 0.45,
        -6.0,
        isSpire ? VFX_TRACER : VFX_MUZZLE,
        0.8,
      );
    }
  }

  /** Spawns fiery re-entry plasma trail sparks along a drop pod streak (never decals). */
  private spawnDropTrailSparks(
    ax: number, ay: number, az: number,
    bx: number, by: number, bz: number,
    r: number, g: number, b: number,
    radius: number,
  ): void {
    const count = 3;
    for (let i = 0; i < count; i++) {
      const t = this.nextRand() * 0.45;
      const ang = this.nextRand() * 6.283185;
      const spread = Math.max(0.4, radius * 0.9);
      const px = ax + (bx - ax) * t + Math.cos(ang) * spread;
      const py = ay + (by - ay) * t;
      const pz = az + (bz - az) * t + Math.sin(ang) * spread;
      this.pushParticle(
        px, py, pz,
        Math.cos(ang) * (2.0 + this.nextRand() * 4.5),
        3.5 + this.nextRand() * 7.5,
        Math.sin(ang) * (2.0 + this.nextRand() * 4.5),
        Math.min(1.0, r * 0.5 + 0.65),
        Math.min(1.0, g * 0.45 + 0.38),
        Math.min(1.0, b * 0.3 + 0.12),
        0.24,
        0.05,
        0.32 + this.nextRand() * 0.36,
        3.5,
        VFX_MUZZLE,
        1.1,
      );
    }
  }

  /** Spawns hot debris thrown forward from a firing weapon's muzzle (`a`) along its barrel (`b - a`). */
  private spawnMuzzleDebris(
    ax: number, ay: number, az: number,
    bx: number, by: number, bz: number,
    radius: number,
    groundY: number,
  ): void {
    const dx = bx - ax;
    const dy = by - ay;
    const dz = bz - az;
    const inv = 1 / (Math.hypot(dx, dy, dz) || 1);
    const count = radius > 1.0 ? 4 : 2;
    for (let i = 0; i < count; i++) {
      const spd = 7.0 + this.nextRand() * 9.0;
      this.pushParticle(
        ax, ay, az,
        dx * inv * spd + (this.nextRand() - 0.5) * 5.0,
        dy * inv * spd + 1.0 + this.nextRand() * 3.0,
        dz * inv * spd + (this.nextRand() - 0.5) * 5.0,
        1.0, 0.72, 0.28,
        0.13, 0.03,
        0.2 + this.nextRand() * 0.25,
        18.0,
        VFX_MUZZLE,
        1.0,
        groundY + 0.05,
        SPARK_RESTITUTION,
      );
    }
  }

  /**
   * Watches Blood's VFX array for fresh muzzle flashes, explosions, shock rings, drop trails & beams,
   * emits their particle bursts, and ages the particle clock & persistent ground decals.
   */
  public reactToSimVfx(
    vfxData: Float32Array,
    vfxCount: number,
    dt: number,
    sampleGroundHeight?: (x: number, z: number) => number,
  ): void {
    this.advanceClock(dt);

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

    // React to fresh simulation VFX:
    // - VFX_TRACER (0): an occasional glowing ember shed from the round's tail
    // - VFX_MUZZLE (1): hot debris thrown along the barrel
    // - VFX_EXPLOSION (2): explosion burst + ground decal ONLY when impact is near terrain ground height
    // - VFX_SHOCK_RING (3): ground scorch decal ONLY when near terrain ground height
    // - VFX_DROP_TRAIL (5): fiery re-entry plasma trail sparks (never decals)
    // - VFX_SKY_BEAM (6): rising ion sparks & plasma spires (never decals)
    const nearGroundAt = (y: number, gy: number): boolean =>
      sampleGroundHeight ? Number.isFinite(gy) && Math.abs(y - gy) <= 2.5 : y >= -3.0 && y <= 24.0;
    const spawnLimit = Math.min(this.capacity, this.pendingSpawns + MAX_EVENT_SPAWNS_PER_FRAME);

    for (let i = 0; i < vfxCount && this.pendingSpawns < spawnLimit; i++) {
      const b = i * VFX_STRIDE_FLOATS;
      const ax = vfxData[b]!;
      const ay = vfxData[b + 1]!;
      const az = vfxData[b + 2]!;
      const bx = vfxData[b + 3]!;
      const by = vfxData[b + 4]!;
      const bz = vfxData[b + 5]!;
      const r = vfxData[b + 6] ?? 1.0;
      const g = vfxData[b + 7] ?? 0.7;
      const bl = vfxData[b + 8] ?? 0.3;
      const alpha = vfxData[b + 9] ?? 0;
      const radius = vfxData[b + 10] ?? 1;
      const kind = Math.round(vfxData[b + 11] ?? 0);

      if (kind === VFX_EXPLOSION && alpha > 0.86 && this.nextRand() < 0.42) {
        const groundY = sampleGroundHeight ? sampleGroundHeight(ax, az) : ay;
        const nearGround = nearGroundAt(ay, groundY);
        this.spawnExplosionBurst(
          ax,
          ay,
          az,
          Math.min(2.4, Math.max(0.65, radius * 0.36)),
          nearGround,
          groundY,
        );
      } else if (kind === VFX_SHOCK_RING && alpha > 0.84 && this.nextRand() < 0.22) {
        const groundY = sampleGroundHeight ? sampleGroundHeight(ax, az) : ay;
        const nearGround = nearGroundAt(ay, groundY);
        if (nearGround) {
          this.spawnDecal(
            ax,
            groundY,
            az,
            Math.max(1.8, Math.min(4.5, radius * 0.55)),
            0.11,
            0.07,
            0.04,
            0.82,
            30.0 + this.nextRand() * 14.0,
          );
        }
      } else if (kind === VFX_DROP_TRAIL && alpha > 0.25 && this.nextRand() < 0.65) {
        this.spawnDropTrailSparks(ax, ay, az, bx, by, bz, r, g, bl, radius);
      } else if (kind === VFX_SKY_BEAM && alpha > 0.20 && this.nextRand() < 0.72) {
        this.spawnIonSparks(ax, ay, az, bx, by, bz, r, g, bl, radius);
      } else if (kind === VFX_MUZZLE && alpha > 0.7 && this.nextRand() < 0.3) {
        const groundY = sampleGroundHeight ? sampleGroundHeight(ax, az) : NO_FLOOR;
        this.spawnMuzzleDebris(ax, ay, az, bx, by, bz, radius, groundY);
      } else if (kind === VFX_TRACER && alpha > 0.5 && this.nextRand() < 0.03) {
        this.pushParticle(bx, by, bz, 0, 0.6, 0, r, g, bl, 0.1, 0.02, 0.35, 2.0, VFX_MUZZLE, 0.5);
      }
    }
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
      const emberHeat = Math.max(0, 1.0 - age / 3.5);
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
  }

  public clear(): void {
    this.clearParticles();
    this.dWriteCursor = 0;
    this.dActiveCount = 0;
    for (let i = 0; i < MAX_DECALS; i++) {
      this.dBuf[i * D_STRIDE + 11] = 0;
    }
  }
}
