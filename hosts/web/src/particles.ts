// Zero-GC GPU-instanced visual particle & persistent ground decal system.
// Uses pre-allocated flat Float32Array ring buffers (4,096 particles + 256 persistent decals)
// with ZERO per-frame JS object, array, or Float32Array allocations.
// Purely visual: never mutates Blood simulation state or deterministic state hashes.

import { VFX_STRIDE_FLOATS } from './wasm';

export const MAX_PARTICLES = 4096;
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

// Per-particle flat stride (16 floats):
// [0..2]: x, y, z
// [3..5]: vx, vy, vz
// [6..8]: r, g, b
// [9]:    startSize
// [10]:   endSize
// [11]:   age
// [12]:   life
// [13]:   gravity
// [14]:   kind (0 = tracer ribbon, 1 = spark/ember, 2 = smoke/explosion)
// [15]:   drag
const P_STRIDE = 16;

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
  private readonly pBuf = new Float32Array(MAX_PARTICLES * P_STRIDE);
  private pCount = 0;

  private readonly dBuf = new Float32Array(MAX_DECALS * D_STRIDE);
  private dWriteCursor = 0;
  private dActiveCount = 0;

  // Pre-allocated merge output buffer (grows only if simCount exceeds spare slots)
  private mergedCap = MAX_PARTICLES + MAX_DECALS + 1024;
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
  ): void {
    // Ring-buffer overwrite if full (replace oldest slot at index 0 via modulo or drop)
    let slot = this.pCount;
    if (slot >= MAX_PARTICLES) {
      slot = (this.rngState >>> 0) % MAX_PARTICLES;
    } else {
      this.pCount = slot + 1;
    }
    const o = slot * P_STRIDE;
    const buf = this.pBuf;
    buf[o] = x;
    buf[o + 1] = y;
    buf[o + 2] = z;
    buf[o + 3] = vx;
    buf[o + 4] = vy;
    buf[o + 5] = vz;
    buf[o + 6] = r;
    buf[o + 7] = g;
    buf[o + 8] = b;
    buf[o + 9] = startSize;
    buf[o + 10] = endSize;
    buf[o + 11] = 0;
    buf[o + 12] = life;
    buf[o + 13] = gravity;
    buf[o + 14] = kind;
    buf[o + 15] = drag;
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

  /** Spawns sparks, rising embers, billowing smoke, tracer shrapnel, and an optional ground scorch decal. */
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

    // Billowing smoke & fire puffs
    const smokeCount = Math.min(8, Math.round(5 * scale));
    for (let i = 0; i < smokeCount; i++) {
      const ang = this.nextRand() * 6.283185;
      const drift = (0.7 + this.nextRand() * 2.2) * scale;
      const warm = this.nextRand() * 0.16;
      this.pushParticle(
        x + Math.cos(ang) * 0.6 * scale,
        y + 0.65,
        z + Math.sin(ang) * 0.6 * scale,
        Math.cos(ang) * drift,
        (2.0 + this.nextRand() * 2.8) * scale,
        Math.sin(ang) * drift,
        0.38 + warm,
        0.32 + warm * 0.6,
        0.28,
        1.05 * scale,
        3.8 * scale,
        1.0 + this.nextRand() * 0.9,
        -0.75,
        2.0,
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

  /**
   * Watches Blood's VFX array for fresh explosions, shock rings, drop trails, and sky beams,
   * and updates all pooled particles & persistent ground decals.
   */
  public reactToSimVfx(
    vfxData: Float32Array,
    vfxCount: number,
    dt: number,
    sampleGroundHeight?: (x: number, z: number) => number,
  ): void {
    const pBuf = this.pBuf;
    let write = 0;
    const count = this.pCount;

    // Advance & compact live particles in-place (zero allocations)
    for (let i = 0; i < count; i++) {
      const o = i * P_STRIDE;
      const age = pBuf[o + 11]! + dt;
      const life = pBuf[o + 12]!;
      if (age >= life) continue;

      const drag = Math.max(0, 1 - pBuf[o + 15]! * dt);
      const vx = pBuf[o + 3]! * drag;
      const vy = (pBuf[o + 4]! - pBuf[o + 13]! * dt) * drag;
      const vz = pBuf[o + 5]! * drag;
      const nx = pBuf[o]! + vx * dt;
      const ny = pBuf[o + 1]! + vy * dt;
      const nz = pBuf[o + 2]! + vz * dt;

      const dst = write * P_STRIDE;
      pBuf[dst] = nx;
      pBuf[dst + 1] = ny;
      pBuf[dst + 2] = nz;
      pBuf[dst + 3] = vx;
      pBuf[dst + 4] = vy;
      pBuf[dst + 5] = vz;
      if (dst !== o) {
        pBuf[dst + 6] = pBuf[o + 6]!;
        pBuf[dst + 7] = pBuf[o + 7]!;
        pBuf[dst + 8] = pBuf[o + 8]!;
        pBuf[dst + 9] = pBuf[o + 9]!;
        pBuf[dst + 10] = pBuf[o + 10]!;
        pBuf[dst + 12] = life;
        pBuf[dst + 13] = pBuf[o + 13]!;
        pBuf[dst + 14] = pBuf[o + 14]!;
        pBuf[dst + 15] = pBuf[o + 15]!;
      }
      pBuf[dst + 11] = age;
      write++;
    }
    this.pCount = write;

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
    // - VFX_EXPLOSION (2): explosion burst + ground decal ONLY when impact is near terrain ground height
    // - VFX_SHOCK_RING (3): ground scorch decal ONLY when near terrain ground height
    // - VFX_DROP_TRAIL (5): fiery re-entry plasma trail sparks (never decals)
    // - VFX_SKY_BEAM (6): rising ion sparks & plasma spires (never decals)
    for (let i = 0; i < vfxCount; i++) {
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
        let groundY = ay;
        let nearGround = ay >= -3.0 && ay <= 24.0;
        if (sampleGroundHeight) {
          const gy = sampleGroundHeight(ax, az);
          nearGround = Number.isFinite(gy) && Math.abs(ay - gy) <= 2.5;
          groundY = gy;
        }
        this.spawnExplosionBurst(
          ax,
          ay,
          az,
          Math.min(2.4, Math.max(0.65, radius * 0.36)),
          nearGround,
          groundY,
        );
      } else if (kind === VFX_SHOCK_RING && alpha > 0.84 && this.nextRand() < 0.22) {
        let groundY = ay;
        let nearGround = ay >= -3.0 && ay <= 24.0;
        if (sampleGroundHeight) {
          const gy = sampleGroundHeight(ax, az);
          nearGround = Number.isFinite(gy) && Math.abs(ay - gy) <= 2.5;
          groundY = gy;
        }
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
      }
    }
  }

  /**
   * Merges Blood VFX + pooled particles + persistent ground decals into a pre-allocated
   * contiguous Float32Array (ZERO per-frame allocations).
   */
  public mergeWithSimVfx(simVfx: Float32Array, simCount: number): { data: Float32Array; count: number } {
    const total = simCount + this.pCount + this.dActiveCount;
    if (this.pCount === 0 && this.dActiveCount === 0) {
      this.mergedResult.data = simVfx;
      this.mergedResult.count = simCount;
      return this.mergedResult;
    }

    if (total > this.mergedCap) {
      this.mergedCap = Math.max(total * 2, MAX_PARTICLES + MAX_DECALS + 1024);
      this.mergedBuf = new Float32Array(this.mergedCap * VFX_STRIDE_FLOATS);
    }

    const out = this.mergedBuf;
    let cursor = 0;

    if (simCount > 0) {
      const simFloats = simCount * VFX_STRIDE_FLOATS;
      for (let i = 0; i < simFloats; i++) {
        out[i] = simVfx[i]!;
      }
      cursor = simCount;
    }

    // Write live particles
    const pBuf = this.pBuf;
    for (let i = 0; i < this.pCount; i++) {
      const po = i * P_STRIDE;
      const x = pBuf[po]!;
      const y = pBuf[po + 1]!;
      const z = pBuf[po + 2]!;
      const vx = pBuf[po + 3]!;
      const vy = pBuf[po + 4]!;
      const vz = pBuf[po + 5]!;
      const age = pBuf[po + 11]!;
      const life = pBuf[po + 12]!;
      const kind = pBuf[po + 14]!;

      const t = Math.min(1, age / Math.max(0.01, life));
      const inv = 1 - t;
      const alpha = inv * inv * (kind > 1.5 ? 0.36 : 0.92);
      const rad = pBuf[po + 9]! + (pBuf[po + 10]! - pBuf[po + 9]!) * t;

      const off = cursor * VFX_STRIDE_FLOATS;
      out[off] = x;
      out[off + 1] = y;
      out[off + 2] = z;
      if (kind < 0.5) {
        // Tracer ribbon tail along -velocity
        out[off + 3] = x - vx * 0.045;
        out[off + 4] = y - vy * 0.045;
        out[off + 5] = z - vz * 0.045;
      } else {
        out[off + 3] = x;
        out[off + 4] = y;
        out[off + 5] = z;
      }
      out[off + 6] = pBuf[po + 6]!;
      out[off + 7] = pBuf[po + 7]!;
      out[off + 8] = pBuf[po + 8]!;
      out[off + 9] = alpha;
      out[off + 10] = rad;
      out[off + 11] = kind;
      cursor++;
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
    return { particles: this.pCount, decals: this.dActiveCount };
  }

  public clear(): void {
    this.pCount = 0;
    this.dWriteCursor = 0;
    this.dActiveCount = 0;
    for (let i = 0; i < MAX_DECALS; i++) {
      this.dBuf[i * D_STRIDE + 11] = 0;
    }
  }
}
