// Client-side fading corpses & burning vehicle wrecks for units the player saw die.
// Purely visual (zero DOM/GPU dependency, never mutates Blood simulation state or replay hashes).

import type { VisualParticleSystem } from './particles';
import type { StaticPropInstance } from './renderer';
import { RENDER_UNIT_STRIDE_FLOATS } from './wasm';

export const MAX_WRECKS = 256;
const FLAG_ON_FOOT = 8;
const UNIT_SLOT_SHIFT = 8;
const UNIT_SLOT_MASK = 0xffff;
const MAX_TICK_GAP = 15;

interface TrackedUnit {
  meshId: number;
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
  onFoot: boolean;
}

interface WreckRecord {
  meshId: number;
  x: number;
  baseY: number;
  z: number;
  yaw: number;
  sx: number;
  sy: number;
  sz: number;
  primary: [number, number, number];
  accent: [number, number, number];
  onFoot: boolean;
  age: number;
  life: number;
  sinkWindow: number;
  burnLife: number;
  smokeCooldown: number;
}

/**
 * Watches the live 20-float unit stream by stable 16-bit slot tag, spawns darkened fading corpses
 * for fallen infantry and smoking charred wrecks for destroyed vehicles/aircraft, and sinks them
 * cleanly into the terrain as they expire.
 *
 * Call `noteDeaths` with the simulation's death list: a unit also leaves the stream when the Fog of
 * War hides it, so only a listed one leaves a wreck. A host that never calls it (a simulation build
 * without `bf_drain_deaths`) gets a wreck for every unit that leaves the stream.
 */
export class WreckManager {
  private readonly maxWrecks: number;
  private prevUnits = new Map<number, TrackedUnit>();
  private currUnits = new Map<number, TrackedUnit>();
  private lastTick = -1;
  /** Slot tags reported dead since the last ingested tick. */
  private readonly deaths = new Set<number>();
  private hasDeathList = false;
  private readonly wrecks: WreckRecord[] = [];
  private readonly outInstances: StaticPropInstance[] = [];
  private rng = 0x51a7_7e3d;

  constructor(maxWrecks = MAX_WRECKS) {
    this.maxWrecks = Math.max(1, maxWrecks);
  }

  private nextRand(): number {
    let x = this.rng | 0;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.rng = x;
    return ((x >>> 0) & 0xffff) / 65536;
  }

  /** Clears tracked units and active wrecks (call on battle reset or snapshot reload). */
  public clear(): void {
    this.prevUnits.clear();
    this.currUnits.clear();
    this.wrecks.length = 0;
    this.outInstances.length = 0;
    this.deaths.clear();
    this.lastTick = -1;
  }

  /**
   * Reports the slot tags of units that died, such as a frame packet's `deaths`, before the
   * `ingestUnits` of the tick they are missing from. Pass an empty list when none did.
   */
  public noteDeaths(tags: ArrayLike<number>): void {
    this.hasDeathList = true;
    for (let i = 0; i < tags.length; i++) this.deaths.add(tags[i]!);
  }

  /** Number of active corpses & burning wrecks currently on the battlefield. */
  public get count(): number {
    return this.wrecks.length;
  }

  /** Latest `StaticPropInstance[]` list ready for `renderer.setWrecks(...)`. */
  public get instances(): readonly StaticPropInstance[] {
    return this.outInstances;
  }

  /**
   * Observes the current simulation tick's unit buffer. A unit of the previous consecutive tick that
   * `noteDeaths` listed (or, without any list, that vanished) becomes a fading corpse (infantry) or
   * burning wreck (vehicle/air).
   */
  public ingestUnits(
    tick: number,
    units: Float32Array,
    unitCount: number,
    stride = RENDER_UNIT_STRIDE_FLOATS,
  ): void {
    if (tick === this.lastTick) return;
    const contiguous = this.lastTick >= 0 && tick > this.lastTick && tick - this.lastTick <= MAX_TICK_GAP;

    this.currUnits.clear();
    for (let i = 0; i < unitCount; i++) {
      const o = i * stride;
      const flags = Math.round(units[o + 15] ?? 0);
      const slotTag = (flags >>> UNIT_SLOT_SHIFT) & UNIT_SLOT_MASK;
      if (slotTag === 0) continue;
      this.currUnits.set(slotTag, {
        meshId: Math.max(0, Math.round(units[o + 11] ?? 0)),
        x: units[o]!,
        y: units[o + 1]!,
        z: units[o + 2]!,
        yaw: units[o + 3]!,
        sx: units[o + 4]!,
        sy: units[o + 5]!,
        sz: units[o + 6]!,
        r: units[o + 8]!,
        g: units[o + 9]!,
        b: units[o + 10]!,
        ar: units[o + 12]!,
        ag: units[o + 13]!,
        ab: units[o + 14]!,
        onFoot: (flags & FLAG_ON_FOOT) !== 0,
      });
    }

    if (contiguous) {
      for (const [tag, prev] of this.prevUnits) {
        // A listed tag that is still drawn has already passed to a reinforcement.
        if (this.hasDeathList ? this.deaths.has(tag) : !this.currUnits.has(tag)) this.spawnWreck(prev);
      }
    }
    this.deaths.clear();

    // Swap maps without allocating a fresh Map every tick
    const tmp = this.prevUnits;
    this.prevUnits = this.currUnits;
    this.currUnits = tmp;
    this.lastTick = tick;
  }

  private spawnWreck(u: TrackedUnit): void {
    if (this.wrecks.length >= this.maxWrecks) {
      this.wrecks.shift();
    }
    if (u.onFoot) {
      this.wrecks.push({
        meshId: u.meshId,
        x: u.x,
        baseY: u.y,
        z: u.z,
        yaw: u.yaw + (this.nextRand() - 0.5) * 1.4,
        sx: u.sx * 1.05,
        sy: u.sy * 0.28,
        sz: u.sz * 1.15,
        primary: [u.r * 0.34, u.g * 0.32, u.b * 0.32],
        accent: [u.ar * 0.25, u.ag * 0.25, u.ab * 0.25],
        onFoot: true,
        age: 0,
        life: 11.0 + this.nextRand() * 4.0,
        sinkWindow: 2.5,
        burnLife: 0,
        smokeCooldown: 0,
      });
      return;
    }

    this.wrecks.push({
      meshId: u.meshId,
      x: u.x,
      baseY: u.y,
      z: u.z,
      yaw: u.yaw + (this.nextRand() - 0.5) * 0.35,
      sx: u.sx,
      sy: u.sy * 0.86,
      sz: u.sz,
      primary: [u.r * 0.22, u.g * 0.20, u.b * 0.19],
      accent: [0.18, 0.12, 0.08],
      onFoot: false,
      age: 0,
      life: 20.0 + this.nextRand() * 6.0,
      sinkWindow: 3.0,
      burnLife: 10.0 + this.nextRand() * 5.0,
      smokeCooldown: 0.05 + this.nextRand() * 0.2,
    });
  }

  /**
   * Advances active corpses & wrecks by `dtSec`, emits rising dark smoke plumes from burning
   * vehicle wrecks, and rebuilds `instances`.
   */
  public step(dtSec: number, particles?: VisualParticleSystem): readonly StaticPropInstance[] {
    const dt = Math.max(0, Math.min(dtSec, 0.25));
    let write = 0;
    this.outInstances.length = 0;

    for (let i = 0; i < this.wrecks.length; i++) {
      const w = this.wrecks[i]!;
      w.age += dt;
      if (w.age >= w.life) continue;

      // Burning vehicle wrecks emit rising alpha-blended dark battle smoke while hot
      if (!w.onFoot && particles && dt > 0 && w.age < w.burnLife) {
        w.smokeCooldown -= dt;
        if (w.smokeCooldown <= 0) {
          w.smokeCooldown = 0.22 + this.nextRand() * 0.26;
          const tone = 0.12 + this.nextRand() * 0.08;
          const radius = Math.max(0.8, Math.max(w.sx, w.sz) * 0.35);
          particles.spawnSmokePuff(
            w.x + (this.nextRand() - 0.5) * radius * 0.6,
            w.baseY + w.sy * 0.55,
            w.z + (this.nextRand() - 0.5) * radius * 0.6,
            (this.nextRand() - 0.5) * 0.8,
            1.8 + this.nextRand() * 1.4,
            (this.nextRand() - 0.5) * 0.8,
            tone + 0.02,
            tone + 0.01,
            tone,
            radius * 0.75,
            radius * 3.1,
            1.5 + this.nextRand() * 1.0,
            -0.55,
            0.85,
          );
        }
      }

      const remaining = w.life - w.age;
      const sinkT = remaining < w.sinkWindow ? 1 - remaining / w.sinkWindow : 0;
      const sinkDepth = sinkT * sinkT * Math.max(w.sy, 0.6) * 1.15;
      const ember = !w.onFoot && w.age < w.burnLife ? (1 - w.age / w.burnLife) * 0.6 : 0;

      this.outInstances.push({
        meshId: w.meshId,
        x: w.x,
        y: w.baseY - sinkDepth,
        z: w.z,
        yaw: w.yaw,
        sx: w.sx,
        sy: w.sy,
        sz: w.sz,
        primary: w.primary,
        accent: ember > 0.05 ? [0.95 * ember, 0.34 * ember, 0.08 * ember] : w.accent,
        hpFrac: 0.05,
        flags: 0,
        emissiveBoost: 0,
      });
      this.wrecks[write++] = w;
    }
    this.wrecks.length = write;
    return this.outInstances;
  }
}
