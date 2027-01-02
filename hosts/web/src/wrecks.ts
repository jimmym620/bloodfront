// Client-side fading corpses & burning vehicle wrecks for units the player saw die. They fall, tumble
// and are thrown about by blasts.
// Purely visual (zero DOM/GPU dependency, never mutates Blood simulation state or replay hashes).

import { footOf, heightOf, looseBody, stepBody, thenTurn, throwBody, type Blast, type GroundHeight, type LooseBody } from './bodies';
import type { ParticleEmitter, VisualParticleSystem } from './particles';
import type { FallenUnit, RagdollManager } from './ragdoll';
import type { StaticPropInstance } from './renderer';
import type { Solids } from './solids';
import { COL_LEAN_X, COL_LEAN_Z } from './unit_interp';
import { RENDER_UNIT_STRIDE_FLOATS } from './wasm';

export const MAX_WRECKS = 256;
const FLAG_ON_FOOT = 8;
const UNIT_SLOT_SHIFT = 8;
const UNIT_SLOT_MASK = 0xffff;
const MAX_TICK_GAP = 15;
const TICKS_PER_SEC = 30;
/** Faster than this it was not driven but put there. */
const MAX_UNIT_SPEED = 60;
/** Standing soldiers go down with this much spin, in radians per second. */
const KNOCKED_OVER = 2.8;
/** Higher over the ground than this it was flying: it comes down spinning, and no blast turns it from its way. */
const FLEW_ABOVE = 3;
/** What was flying spins with this to twice this, in radians per second. */
const OUT_OF_CONTROL = 1.6;
/** What topples does so with this many times the spin that just tips it. */
const TIPPED_WELL = 1.35;

interface TrackedUnit extends FallenUnit {
  onFoot: boolean;
  /** Metres per second over the ticks since it was last seen. */
  vx: number;
  vy: number;
  vz: number;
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
  /** How it lies, as a quaternion. */
  turn: [number, number, number, number];
  onFoot: boolean;
  age: number;
  life: number;
  sinkWindow: number;
  burnLife: number;
  /** How it moves; only if `step` is told where the ground is. */
  body: LooseBody;
  /** What burns on it, once `step` has lit it. */
  fire?: ParticleEmitter;
}

/** The shortest turn that takes straight up to the up vector with this world x and z (`tip_over` in WGSL). */
export function leanToTurn(leanX: number, leanZ: number): [number, number, number, number] {
  const w = 1 + Math.sqrt(Math.max(0, 1 - leanX * leanX - leanZ * leanZ));
  const length = Math.hypot(leanZ, leanX, w);
  return [leanZ / length, 0, -leanX / length, w / length];
}

/**
 * Watches the live unit stream by stable 16-bit slot tag, spawns darkened fading corpses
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
  /** Bodies dropped for new ones since the last `step`, which has to take them out of its solids. */
  private readonly evicted: LooseBody[] = [];
  private rng = 0x51a7_7e3d;
  private toppling: ReadonlySet<number> = new Set();
  private ragdolls: RagdollManager | null = null;
  /** As the last `step` had it. */
  private ground: GroundHeight | undefined;

  constructor(maxWrecks = MAX_WRECKS) {
    this.maxWrecks = Math.max(1, maxWrecks);
  }

  /**
   * Names the units whose wrecks fall on their side in place of staying upright, such as walking machines,
   * by the mesh ids in the unit stream: 16 and up for your own models. Soldiers always do.
   */
  public setToppling(meshIds: Iterable<number>): void {
    this.toppling = new Set(meshIds);
  }

  /**
   * Soldiers whose death `ragdolls` takes fall as ragdolls and leave no wreck. It is moved, thrown and
   * cleared along with the wrecks. Null (the default) turns this off.
   */
  public setRagdolls(ragdolls: RagdollManager | null): void {
    this.ragdolls?.clear();
    this.ragdolls = ragdolls;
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
    for (const wreck of this.wrecks) wreck.fire?.stop();
    this.wrecks.length = 0;
    this.evicted.length = 0;
    this.outInstances.length = 0;
    this.deaths.clear();
    this.lastTick = -1;
    this.ragdolls?.clear();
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
    const perSecond = contiguous ? TICKS_PER_SEC / (tick - this.lastTick) : 0;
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
        leanX: stride > COL_LEAN_Z ? units[o + COL_LEAN_X]! : 0,
        leanZ: stride > COL_LEAN_Z ? units[o + COL_LEAN_Z]! : 0,
        onFoot: (flags & FLAG_ON_FOOT) !== 0,
        vx: 0,
        vy: 0,
        vz: 0,
        tag: slotTag,
        flags: flags & 0xff,
        hpFrac: units[o + 7]!,
        recoil: stride > 17 ? units[o + 17]! : 0,
      });
      const before = perSecond > 0 ? this.prevUnits.get(slotTag) : undefined;
      if (before) this.noteSpeed(this.currUnits.get(slotTag)!, before, perSecond);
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

  private noteSpeed(now: TrackedUnit, before: TrackedUnit, perSecond: number): void {
    const vx = (now.x - before.x) * perSecond;
    const vy = (now.y - before.y) * perSecond;
    const vz = (now.z - before.z) * perSecond;
    if (Math.hypot(vx, vy, vz) > MAX_UNIT_SPEED) return;
    now.vx = vx;
    now.vy = vy;
    now.vz = vz;
  }

  /**
   * Throws every wreck and body near a blast, such as `particles.blasts`. Call it after `ingestUnits`, so
   * that what just died is thrown by what killed it, and before `step`. Aircraft on their way down are not
   * thrown, so that they land where the simulation has them crash (`ArchetypeDef.crash_damage`).
   */
  public throwBy(blasts: readonly Blast[]): void {
    for (const blast of blasts) {
      for (const w of this.wrecks) if (w.onFoot || !this.flew(w.body)) throwBody(w.body, blast, () => this.nextRand());
      this.ragdolls?.throwBy(blast, () => this.nextRand());
    }
  }

  private flew(b: LooseBody): boolean {
    return this.ground !== undefined && !b.resting && b.y - b.hy - this.ground(b.x, b.z) > FLEW_ABOVE;
  }

  /** The body of a unit as it stood, going on as it went. */
  private bodyOf(u: TrackedUnit, yaw: number, turn: readonly [number, number, number, number]): LooseBody {
    const lies = thenTurn([0, Math.sin(yaw / 2), 0, Math.cos(yaw / 2)], turn);
    const up = u.sy / 2;
    const body = looseBody(u.x + u.leanX * up, u.y + Math.sqrt(Math.max(0, 1 - u.leanX ** 2 - u.leanZ ** 2)) * up, u.z + u.leanZ * up, u.sx, u.sy, u.sz, lies);
    body.vx = u.vx;
    body.vy = u.vy;
    body.vz = u.vz;
    if (u.onFoot || this.toppling.has(u.meshId)) {
      let way = this.nextRand() * 2 * Math.PI;
      let spin = KNOCKED_OVER;
      if (!u.onFoot) {
        // To its narrow side, left or right: over its edge the middle has to rise the least
        way = (u.sx <= u.sz ? Math.PI / 2 : 0) - yaw + (this.nextRand() - 0.5) * 0.6 + (this.nextRand() < 0.5 ? Math.PI : 0);
        const slant = Math.hypot(Math.min(u.sx, u.sz) / 2, up);
        // Part of it is lost as it turns from its feet onto its edge
        spin = (TIPPED_WELL * Math.sqrt(1.5 * 9.81 * (slant - up)) * 4 * slant) / (slant * slant + 3 * up * up);
      }
      body.wx = Math.cos(way) * spin;
      body.wz = Math.sin(way) * spin;
      // About the feet, not the middle
      body.vx -= body.wz * up;
      body.vz += body.wx * up;
    } else if (this.flew(body)) {
      body.wy = OUT_OF_CONTROL * (1 + this.nextRand()) * (this.nextRand() < 0.5 ? -1 : 1);
      body.wx = (this.nextRand() - 0.5) * OUT_OF_CONTROL;
      body.wz = (this.nextRand() - 0.5) * OUT_OF_CONTROL;
    }
    return body;
  }

  private spawnWreck(u: TrackedUnit): void {
    // A ragdoll starts with the same speed and topple as the wreck it stands in for
    if (u.onFoot && this.ragdolls?.spawn(u, this.bodyOf(u, u.yaw, leanToTurn(u.leanX, u.leanZ)), 11 + this.nextRand() * 4, 2.5)) return;
    if (this.wrecks.length >= this.maxWrecks) {
      const oldest = this.wrecks.shift();
      oldest?.fire?.stop();
      if (oldest) this.evicted.push(oldest.body);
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
        turn: leanToTurn(u.leanX, u.leanZ),
        body: this.bodyOf(u, u.yaw, leanToTurn(u.leanX, u.leanZ)),
        onFoot: true,
        age: 0,
        life: 11.0 + this.nextRand() * 4.0,
        sinkWindow: 2.5,
        burnLife: 0,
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
      turn: leanToTurn(u.leanX, u.leanZ),
      body: this.bodyOf(u, u.yaw, leanToTurn(u.leanX, u.leanZ)),
      onFoot: false,
      age: 0,
      life: 20.0 + this.nextRand() * 6.0,
      sinkWindow: 3.0,
      burnLife: 10.0 + this.nextRand() * 5.0,
    });
  }

  /**
   * Advances active corpses & wrecks by `dtSec`, emits rising dark smoke plumes from burning
   * vehicle wrecks, and rebuilds `instances`. With `ground` they fall, tumble and come to rest on it;
   * without, each lies where its unit died. With `solids` they do not pass through what is in them.
   */
  public step(dtSec: number, particles?: VisualParticleSystem, ground?: GroundHeight, solids?: Solids): readonly StaticPropInstance[] {
    const dt = Math.max(0, Math.min(dtSec, 0.25));
    this.ground = ground;
    let write = 0;
    this.outInstances.length = 0;
    for (const body of this.evicted) solids?.remove(body);
    this.evicted.length = 0;

    for (let i = 0; i < this.wrecks.length; i++) {
      const w = this.wrecks[i]!;
      w.age += dt;
      const { body } = w;
      if (w.age >= w.life) {
        solids?.remove(body);
        continue;
      }
      if (ground && dt > 0) {
        stepBody(body, dt, ground, solids);
        // The box of a fallen soldier is much fatter than the soldier, so nothing lies on those
        if (!w.onFoot) solids?.track(body);
      }

      // Vehicles burn: flames, smoke and sparks, until `burnLife`
      const fireX = ground ? body.x : w.x;
      const fireY = ground ? body.y : w.baseY + w.sy * 0.4;
      const fireZ = ground ? body.z : w.z;
      if (!w.onFoot && particles && !w.fire && w.age < w.burnLife) {
        w.fire = particles.play(particles.getEffects().burning, fireX, fireY, fireZ, {
          scale: Math.min(2.5, Math.max(0.5, Math.max(w.sx, w.sz) / 3)),
          seconds: w.burnLife - w.age,
        });
      }
      w.fire?.moveTo(fireX, fireY, fireZ);

      const remaining = w.life - w.age;
      const sinkT = remaining < w.sinkWindow ? 1 - remaining / w.sinkWindow : 0;
      const sinkDepth = sinkT > 0 ? sinkT * sinkT * Math.max(ground ? heightOf(body) : w.sy, 0.6) * 1.15 : 0;
      const ember = !w.onFoot && w.age < w.burnLife ? (1 - w.age / w.burnLife) * 0.6 : 0;
      const [x, y, z] = ground ? footOf(body) : [w.x, w.baseY, w.z];

      this.outInstances.push({
        meshId: w.meshId,
        x,
        y: y - sinkDepth,
        z,
        yaw: ground ? 0 : w.yaw,
        sx: ground ? body.hx * 2 : w.sx,
        sy: ground ? body.hy * 2 : w.sy,
        sz: ground ? body.hz * 2 : w.sz,
        primary: w.primary,
        accent: ember > 0.05 ? [0.95 * ember, 0.34 * ember, 0.08 * ember] : w.accent,
        hpFrac: 0.05,
        flags: 0,
        emissiveBoost: 0,
        turn: ground ? body.turn : w.turn,
      });
      this.wrecks[write++] = w;
    }
    this.wrecks.length = write;
    this.ragdolls?.step(dt, ground, solids);
    return this.outInstances;
  }
}
