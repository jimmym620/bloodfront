// Client-side GPU-instanced visual particle system (smoke plumes, ballistic sparks,
// crater dust, debris) feeding into Bloodfront's additive/alpha VFX pipeline.
// Purely visual: never mutates Blood simulation state or deterministic state hashes.

import { VFX_STRIDE_FLOATS } from './wasm';

interface Particle {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  r: number;
  g: number;
  b: number;
  startSize: number;
  endSize: number;
  age: number;
  life: number;
  gravity: number;
  kind: number; // 1 = spark glow, 2 = explosion/smoke sphere
}

export class VisualParticleSystem {
  private readonly particles: Particle[] = [];
  private readonly maxParticles = 420;
  private rngState = 0x9e3779b9;

  private nextRand(): number {
    let x = this.rngState | 0;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.rngState = x;
    return ((x >>> 0) % 10000) / 10000;
  }

  private push(p: Particle): void {
    if (this.particles.length >= this.maxParticles) return;
    this.particles.push(p);
  }

  /** Spawns sparks + rising smoke from newly detected explosion VFX primitives. */
  public spawnExplosionBurst(x: number, y: number, z: number, scale = 1.0): void {
    const sparkCount = Math.min(10, Math.round(6 * scale));
    for (let i = 0; i < sparkCount; i++) {
      const ang = this.nextRand() * Math.PI * 2;
      const spd = (4 + this.nextRand() * 10) * scale;
      this.push({
        x,
        y: y + 0.5,
        z,
        vx: Math.cos(ang) * spd,
        vy: (6 + this.nextRand() * 10) * scale,
        vz: Math.sin(ang) * spd,
        r: 1.0,
        g: 0.68 + this.nextRand() * 0.25,
        b: 0.22,
        startSize: 0.35 * scale,
        endSize: 0.06,
        age: 0,
        life: 0.45 + this.nextRand() * 0.45,
        gravity: 16.0,
        kind: 1.0,
      });
    }

    // Rising ember/smoke puffs
    for (let i = 0; i < 4; i++) {
      const ang = this.nextRand() * Math.PI * 2;
      const drift = (0.8 + this.nextRand() * 2.0) * scale;
      this.push({
        x: x + Math.cos(ang) * 0.6 * scale,
        y: y + 0.6,
        z: z + Math.sin(ang) * 0.6 * scale,
        vx: Math.cos(ang) * drift,
        vy: (2.2 + this.nextRand() * 2.4) * scale,
        vz: Math.sin(ang) * drift,
        r: 0.45,
        g: 0.36,
        b: 0.30,
        startSize: 1.1 * scale,
        endSize: 3.4 * scale,
        age: 0,
        life: 0.9 + this.nextRand() * 0.7,
        gravity: -0.6, // buoyant rise
        kind: 2.0,
      });
    }
  }

  /** Watches Blood's VFX array for fresh explosion/sky-beam origins and spawns secondary particles. */
  public reactToSimVfx(vfxData: Float32Array, vfxCount: number, dt: number): void {
    // Advance existing particles first
    let kept = 0;
    for (let i = 0; i < this.particles.length; i++) {
      const p = this.particles[i]!;
      p.age += dt;
      if (p.age >= p.life) continue;
      p.vy -= p.gravity * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.z += p.vz * dt;
      this.particles[kept++] = p;
    }
    this.particles.length = kept;

    // Sample fresh high-alpha explosions (kind == 2) or shock rings (kind == 3)
    for (let i = 0; i < vfxCount; i++) {
      const b = i * VFX_STRIDE_FLOATS;
      const alpha = vfxData[b + 9] ?? 0;
      const radius = vfxData[b + 10] ?? 1;
      const kind = vfxData[b + 11] ?? 0;
      if (kind > 1.5 && kind < 2.5 && alpha > 0.88 && this.nextRand() < 0.35) {
        this.spawnExplosionBurst(vfxData[b]!, vfxData[b + 1]!, vfxData[b + 2]!, Math.min(2.0, Math.max(0.6, radius * 0.35)));
      }
    }
  }

  /** Merges Blood VFX + client-side particles into one contiguous Float32Array for GPU draw. */
  public mergeWithSimVfx(simVfx: Float32Array, simCount: number): { data: Float32Array; count: number } {
    const pCount = this.particles.length;
    if (pCount === 0) return { data: simVfx, count: simCount };
    const total = simCount + pCount;
    const out = new Float32Array(total * VFX_STRIDE_FLOATS);
    if (simCount > 0) {
      out.set(simVfx.subarray(0, simCount * VFX_STRIDE_FLOATS), 0);
    }
    for (let i = 0; i < pCount; i++) {
      const p = this.particles[i]!;
      const t = Math.min(1, p.age / Math.max(0.01, p.life));
      const alpha = (1 - t) * (1 - t) * (p.kind > 1.5 ? 0.42 : 0.92);
      const rad = p.startSize + (p.endSize - p.startSize) * t;
      const off = (simCount + i) * VFX_STRIDE_FLOATS;
      out[off] = p.x;
      out[off + 1] = p.y;
      out[off + 2] = p.z;
      out[off + 3] = p.x;
      out[off + 4] = p.y;
      out[off + 5] = p.z;
      out[off + 6] = p.r;
      out[off + 7] = p.g;
      out[off + 8] = p.b;
      out[off + 9] = alpha;
      out[off + 10] = rad;
      out[off + 11] = p.kind;
    }
    return { data: out, count: total };
  }

  public clear(): void {
    this.particles.length = 0;
  }
}
