// Visual particle spawner & persistent ground decal system.
// Particles live on the GPU: this side only turns sim VFX events into newly spawned particles, and
// `particles_compute.wgsl` moves them from then on. There is no per-particle work per frame here;
// the live count comes from a histogram of expiry times.
// Ground decals (up to 256) are few and static, so they stay on the CPU.
// Purely visual: never mutates Blood simulation state or deterministic state hashes.

import {
  DEFAULT_PARTICLE_EFFECTS,
  VFX_TRACER,
  VFX_TRAVEL_UNIT,
  VFX_MUZZLE,
  VFX_EXPLOSION,
  VFX_SHOCK_RING,
  VFX_DROP_TRAIL,
  VFX_SKY_BEAM,
  VFX_KIND_DECAL,
  LOOK_KINDS,
  type ParticleEffect,
  type ParticleEffects,
  type ParticleLayer,
  type Range,
} from './particle_effects';
import { ParticleStyleTable, ribbonOf } from './particle_styles';
import type { Blast } from './bodies';
import { VFX_STRIDE_FLOATS } from './wasm';

export {
  VFX_TRACER,
  VFX_TRAVEL_UNIT,
  VFX_MUZZLE,
  VFX_EXPLOSION,
  VFX_SHOCK_RING,
  VFX_SHIELD_RIPPLE,
  VFX_DROP_TRAIL,
  VFX_SKY_BEAM,
  VFX_KIND_DECAL,
  VFX_SMOKE,
  VFX_FIRE,
  VFX_DEBRIS,
  VFX_SPRITE,
  VFX_RIBBON,
  VFX_HEAT,
} from './particle_effects';

/** Slots in the GPU particle ring; once full, new particles replace the oldest. */
export const GPU_MAX_PARTICLES = 131072;
export const MAX_PARTICLES = GPU_MAX_PARTICLES;
export const MAX_DECALS = 256;
/** Emitters that can draw a ribbon at once. Each leads it with an unseen particle, in slots after the ring. */
export const MAX_RIBBON_LEADERS = 256;
/** Ribbons at once: those handed out here, then those of particles born on the GPU. */
export const MAX_RIBBONS = 1536;
export const MAX_GPU_RIBBONS = 512;

// GPU particle layout (16 x 4 bytes), identical to `GpuParticle` in particles_compute.wgsl:
// [0..2]: x, y, z          [3]:  age
// [4..6]: vx, vy, vz       [7]:  life
// [8]:    startSize        [9]:  endSize
// [10]:   gravity          [11]: drag
// [12]:   rgba8unorm color [13]: kind (`LOOK_KINDS`)
// [14]:   u32 `packLink`   [15]: angle
// An age below 0 is a particle still waiting to appear.
export const GPU_PARTICLE_FLOATS = 16;

/** Most particles sim events may spawn per frame, which bounds both CPU time and upload size. */
export const MAX_EVENT_SPAWNS_PER_FRAME = 2048;

// Expiry histogram: 1024 bins of 1/32 s cover the longest allowed particle life.
const EXPIRY_BINS = 1024;
const EXPIRY_BINS_PER_SEC = 32;
const MAX_PARTICLE_LIFE_SEC = 30;

/** Most particles emitters and trails may add to that, each frame. */
const MAX_EMITTER_SPAWNS_PER_FRAME = 8192;
/** Chunks with a trail that can fly at once. They move on the CPU too, to know where the trail goes. */
const MAX_CARRIERS = 256;
/** A new scorch mark this close to an older one, as a share of that one's radius, renews it instead. */
const DECAL_RENEW_SHARE = 0.7;
const TAU = Math.PI * 2;
/** Ribbons looked at for a free one; a particle that finds none flies without. */
const RIBBON_TRIES = 32;
/** Longer than any battle: a leader goes when its emitter stops. */
const LEADER_LIFE_SEC = 1e9;

/** Layers behind `spawnTracer` and `spawnSmokePuff`, whose callers give the numbers themselves. */
const PLAIN_TRACER: ParticleLayer = { look: 'streak', count: 1, size: [1, 1], life: [1, 1], gravity: 0, drag: 0 };
const PLAIN_SMOKE: ParticleLayer = { look: 'smoke', count: 1, size: [1, 1], life: [1, 1], gravity: 0, drag: 0 };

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
  /** One particle for each emitter with a ribbon, to upload whole. */
  leaders: Float32Array;
  leaderCount: number;
  /** Ribbons `0..ribbonCount` of `MAX_RIBBONS` may be in view. */
  ribbonCount: number;
  /** Whether particles born on the GPU, by `onHit` or `onEnd`, may be alive. */
  births: boolean;
  /** Whether hot air may be in view. */
  heat: boolean;
  /** Changes when all is gone: what is left in the GPU's own slots is then void. */
  epoch: number;
  /** The table of `ParticleStyleTable`; rows `[stylesFrom, stylesTo)` have changed. */
  styles: Float32Array;
  stylesFrom: number;
  stylesTo: number;
}

export interface EmitOptions {
  scale?: number;
  /** Unit direction of the `forward` speeds. Default: up. */
  dir?: readonly [number, number, number];
  /** For layers without a colour of their own. */
  color?: readonly [number, number, number];
  /** Share of the particles to spawn, 0..1. */
  detail?: number;
  /** Share of the lingering smoke and dust, 0..1. */
  smoke?: number;
}

/** An effect that keeps going, made by `VisualParticleSystem.play`. Move it freely; it leaves no gaps. */
export class ParticleEmitter {
  /** Seconds left; runs until `stop` by default. */
  public secondsLeft: number;
  /** Where it was when it last spawned. */
  public readonly from: [number, number, number];
  /** Parts of a particle owed by each layer's rate. */
  public readonly owed: number[];

  constructor(
    public readonly effect: ParticleEffect,
    public x: number, public y: number, public z: number,
    public readonly options: EmitOptions,
    seconds: number,
  ) {
    this.secondsLeft = seconds;
    this.from = [x, y, z];
    this.owed = effect.map(() => 0);
  }

  public moveTo(x: number, y: number, z: number): void {
    this.x = x;
    this.y = y;
    this.z = z;
  }

  public get playing(): boolean {
    return this.secondsLeft > 0;
  }

  /** Spawns no more. What is already in the air lives on. */
  public stop(): void {
    this.secondsLeft = 0;
  }
}

/** The unseen particle at the head of an emitter's ribbon. */
interface Leader {
  layer: ParticleLayer;
  emitter: ParticleEmitter;
  /** Counts from 1; 0 if there was no free one. */
  ribbon: number;
  age: number;
  /** Where the GPU has it. */
  readonly at: [number, number, number];
}

/** What a layer leaves for after its particles are gone. */
interface Aftermath {
  /** Seconds the particles it spawns on the GPU may outlive it, at scale 1. 0 if there are none. */
  born: number;
  heat: boolean;
}

/** Bits 0-7: row in the style table, 8-23: ribbon, counted from 1, 24-31: scale as 2^((n - 128) / 16). */
function packLink(row: number, ribbon: number, scale: number): number {
  const size = Math.min(255, Math.max(0, Math.round(Math.log2(Math.max(scale, 1e-3)) * 16 + 128)));
  return (row | (ribbon << 8) | (size << 24)) >>> 0;
}

/** A chunk with a trail, moved like `advance` in particles_compute.wgsl moves it on the GPU. */
interface Carrier {
  layer: ParticleLayer;
  emitter: ParticleEmitter;
  vx: number;
  vy: number;
  vz: number;
  wait: number;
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

/** Camera trauma per second while a heavy explosion, or the beam of an orbital strike, is fresh. */
const BLAST_SHAKE_PER_SEC = 21;
const BEAM_SHAKE_PER_SEC = 33;
/** Up to this distance from the camera, about that of its default zoom, a blast shakes it in full. */
const SHAKE_FULL_WITHIN = 150;
/** From this distance on, not at all. */
const SHAKE_NONE_BEYOND = 400;

/**
 * Camera trauma per second that the effects in `vfxData` cause now, for a camera at `eye`: that of the
 * strongest one, where distance weakens each. Give `TacticalCamera.addTrauma` this times the length of
 * the frame, so that the same blast shakes the view as much at any frame rate.
 */
export function blastShake(vfxData: Float32Array, vfxCount: number, eye: ArrayLike<number>): number {
  let shake = 0;
  for (let i = 0; i < vfxCount; i++) {
    const b = i * VFX_STRIDE_FLOATS;
    const kind = Math.round(vfxData[b + 11]!);
    const alpha = vfxData[b + 9]!;
    let strength = 0;
    if (kind === VFX_SKY_BEAM && alpha > 0.82) strength = BEAM_SHAKE_PER_SEC;
    else if (kind === VFX_EXPLOSION && alpha > 0.85 && vfxData[b + 10]! >= 1.8) strength = BLAST_SHAKE_PER_SEC;
    if (strength <= shake) continue;
    const distance = Math.hypot(vfxData[b]! - eye[0]!, vfxData[b + 1]! - eye[1]!, vfxData[b + 2]! - eye[2]!);
    const nearness = (SHAKE_NONE_BEYOND - distance) / (SHAKE_NONE_BEYOND - SHAKE_FULL_WITHIN);
    shake = Math.max(shake, strength * Math.min(1, Math.max(0, nearness)));
  }
  return shake;
}

/** Turns what happens in the battle into particles: `game.particles`. */
export class VisualParticleSystem {
  /** The explosions that went off in the last `reactToSimVfx`, for `WreckManager.throwBy`. */
  public readonly blasts: Blast[] = [];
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
    leaders: new Float32Array(MAX_RIBBON_LEADERS * GPU_PARTICLE_FLOATS),
    leaderCount: 0,
    ribbonCount: 0,
    births: false,
    heat: false,
    epoch: 0,
    styles: new Float32Array(0),
    stylesFrom: 0,
    stylesTo: 0,
  };
  private readonly styleTable = new ParticleStyleTable();
  private emitters: ParticleEmitter[] = [];
  private carriers: Carrier[] = [];
  private readonly leaders: (Leader | null)[] = [];

  /** When each ribbon has faded and can be used again. */
  private readonly ribbonFree = new Float64Array(MAX_RIBBONS);
  private ribbonCursor = 0;
  private ribbonCount = 0;
  // When the last of what the GPU keeps on its own is gone
  private ribbonsUntil = 0;
  private birthsUntil = 0;
  private heatUntil = 0;
  private epoch = 0;
  private readonly aftermaths = new WeakMap<ParticleLayer, Aftermath>();

  private effects: ParticleEffects;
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

  /** The effects it plays by itself. */
  public getEffects(): ParticleEffects {
    return this.effects;
  }

  /** Replaces some of them from now on. */
  public setEffects(effects: Partial<ParticleEffects>): void {
    this.effects = { ...this.effects, ...effects };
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
    life: number, gravity: number, drag: number,
    layer: ParticleLayer, age = 0, scale = 1,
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
    const strip = ribbonOf(layer);
    // The GPU starts a ribbon when its particle is born
    if (strip) age = Math.min(age, 0);
    const gone = this.clockSec + Math.min(lifeSec - age, MAX_PARTICLE_LIFE_SEC);
    const expiry = Math.max(this.clockBin + 1, Math.ceil(gone * EXPIRY_BINS_PER_SEC));
    this.slotExpiry[slot] = expiry;
    this.expiryBins[expiry % EXPIRY_BINS]!++;
    this.liveCount++;

    const o = slot * GPU_PARTICLE_FLOATS;
    const buf = this.ring;
    buf[o] = x;
    buf[o + 1] = y;
    buf[o + 2] = z;
    buf[o + 3] = age;
    buf[o + 4] = vx;
    buf[o + 5] = vy;
    buf[o + 6] = vz;
    buf[o + 7] = lifeSec;
    buf[o + 8] = startSize;
    buf[o + 9] = endSize;
    buf[o + 10] = gravity;
    buf[o + 11] = drag;
    this.ringU32[o + 12] = packRgba8(r, g, b);
    buf[o + 13] = LOOK_KINDS[layer.look];
    const ribbon = strip ? this.takeRibbon(gone + strip.life[1]) : 0;
    this.ringU32[o + 14] = packLink(this.styleTable.rowOf(layer, gone, scale), ribbon, scale);
    this.noteAftermath(layer, gone, scale);
    buf[o + 15] = this.nextRand() * TAU;
  }

  /** A ribbon in use until then, counted from 1, or 0 if none is free. */
  private takeRibbon(until: number): number {
    for (let i = 0; i < RIBBON_TRIES; i++) {
      const ribbon = this.ribbonCursor;
      this.ribbonCursor = (ribbon + 1) % MAX_RIBBONS;
      if (this.ribbonFree[ribbon]! > this.clockSec) continue;
      this.ribbonFree[ribbon] = until;
      this.ribbonCount = Math.max(this.ribbonCount, ribbon + 1);
      if (until < Infinity) this.ribbonsUntil = Math.max(this.ribbonsUntil, until);
      return ribbon + 1;
    }
    return 0;
  }

  private aftermathOf(layer: ParticleLayer): Aftermath {
    let after = this.aftermaths.get(layer);
    if (!after) {
      after = { born: 0, heat: layer.look === 'heat' };
      for (const child of [...(layer.onHit ?? []), ...(layer.onEnd ?? [])]) {
        const next = this.aftermathOf(child);
        after.born = Math.max(after.born, (child.delay?.[1] ?? 0) + child.life[1] + next.born + (ribbonOf(child)?.life[1] ?? 0));
        after.heat ||= next.heat;
      }
      this.aftermaths.set(layer, after);
    }
    return after;
  }

  private noteAftermath(layer: ParticleLayer, gone: number, scale: number): void {
    const { born, heat } = this.aftermathOf(layer);
    const until = gone + born * Math.max(1, Math.sqrt(scale));
    if (born > 0) this.birthsUntil = Math.max(this.birthsUntil, until);
    if (heat) this.heatUntil = Math.max(this.heatUntil, until);
  }

  /** Nothing is left on the GPU. */
  private forgetGpuOwn(): void {
    this.ribbonFree.fill(0);
    this.ribbonCursor = 0;
    this.ribbonCount = 0;
    this.ribbonsUntil = 0;
    this.birthsUntil = 0;
    this.heatUntil = 0;
    this.epoch++;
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

    if (this.liveCount === 0 && this.leaders.length === 0 && this.clockSec >= Math.max(this.ribbonsUntil, this.birthsUntil)) {
      if (this.ribbonCount > 0 || this.birthsUntil > 0) this.forgetGpuOwn();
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
    this.writeLeaders(frame);
    frame.ribbonCount = this.ribbonCount;
    frame.births = this.clockSec < this.birthsUntil;
    frame.heat = this.clockSec < this.heatUntil;
    frame.epoch = this.epoch;
    frame.styles = this.styleTable.data;
    [frame.stylesFrom, frame.stylesTo] = this.styleTable.takeDirty();
    this.pendingSpawns = 0;
    this.pendingDt = 0;
    return frame;
  }

  /**
   * Puts each leader where the GPU last had it, at the speed that takes it to its emitter in this frame.
   * One whose emitter has stopped is ended, and its ribbon fades.
   */
  private writeLeaders(frame: GpuParticleFrame): void {
    const { leaders } = this;
    const { dt, leaders: out } = frame;
    const words = new Uint32Array(out.buffer);
    frame.leaderCount = leaders.length;
    for (let i = 0; i < leaders.length; i++) {
      const o = i * GPU_PARTICLE_FLOATS;
      const leader = leaders[i];
      out.fill(0, o, o + GPU_PARTICLE_FLOATS);
      if (!leader) continue;
      const { layer, emitter, ribbon, at } = leader;
      const gone = this.clockSec + layer.life[1];
      if (!emitter.playing) {
        if (ribbon > 0) this.ribbonFree[ribbon - 1] = gone;
        this.ribbonsUntil = Math.max(this.ribbonsUntil, gone);
        leaders[i] = null;
        continue;
      }
      const { scale = 1, color } = emitter.options;
      const to = [emitter.x, emitter.y, emitter.z] as const;
      for (let k = 0; k < 3; k++) {
        out[o + k] = at[k]!;
        out[o + 4 + k] = dt > 0 ? (to[k]! - at[k]!) / dt : 0;
        if (dt > 0) at[k] = to[k]!;
      }
      out[o + 3] = leader.age;
      out[o + 7] = LEADER_LIFE_SEC;
      const [r, g, b] = layer.color ?? color ?? [1, 1, 1];
      words[o + 12] = packRgba8(r, g, b);
      out[o + 13] = LOOK_KINDS.ribbon;
      words[o + 14] = packLink(this.styleTable.rowOf(layer, gone, scale), ribbon, scale);
      leader.age += dt;
    }
    while (leaders.length > 0 && !leaders[leaders.length - 1]) leaders.pop();
  }

  /**
   * Leaves a scorch mark that lasts. Where one is already, that one is renewed: marks piled on each
   * other look no different, but each costs as much to draw. At most `MAX_DECALS`; the oldest goes first.
   */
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
    const buf = this.dBuf;
    for (let i = 0; i < MAX_DECALS; i++) {
      const at = i * D_STRIDE;
      if (buf[at + 11] === 0) continue;
      const reach = buf[at + 3]! * DECAL_RENEW_SHARE;
      const dx = buf[at]! - x;
      const dz = buf[at + 2]! - z;
      if (dx * dx + dz * dz > reach * reach) continue;
      buf[at + 3] = Math.max(buf[at + 3]!, radius);
      buf[at + 8] = 0;
      buf[at + 9] = Math.max(buf[at + 9]!, life);
      return;
    }
    const slot = this.dWriteCursor;
    this.dWriteCursor = (slot + 1) % MAX_DECALS;
    const o = slot * D_STRIDE;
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
    this.pushParticle(x, y, z, vx, vy, vz, r, g, b, width, width * 0.4, life, 6.5, 0.5, PLAIN_TRACER);
  }

  /** Spawns an alpha-blended dark battle smoke or dust puff (rendered in the non-additive smoke pass). */
  public spawnSmokePuff(
    x: number, y: number, z: number,
    vx = 0, vy = 2.2, vz = 0,
    r = 0.20, g = 0.19, b = 0.18,
    startSize = 1.0, endSize = 3.8,
    life = 1.6, gravity = -0.65, drag = 0.9,
  ): void {
    this.pushParticle(x, y, z, vx, vy, vz, r, g, b, startSize, endSize, life, gravity, drag, PLAIN_SMOKE);
  }

  private pick(range: Range | undefined): number {
    return range ? range[0] + (range[1] - range[0]) * this.nextRand() : 0;
  }

  /** Spawns an effect's `count`s at a point, once. For effects that keep going, see `play`. */
  public emit(effect: ParticleEffect, x: number, y: number, z: number, options: EmitOptions = {}): void {
    const { scale = 1, detail = 1, smoke = 1 } = options;
    for (const layer of effect) {
      if (layer.look === 'ribbon') continue;
      const share = detail * (layer.look === 'smoke' ? smoke : 1);
      this.spawnLayer(layer, Math.min(layer.count * scale, layer.maxCount ?? layer.count) * share, x, y, z, options);
    }
  }

  /**
   * Starts an effect that keeps going: its `count`s at once, then its `rate`s for `seconds` or until
   * the emitter is stopped. `reactToSimVfx` moves it on, so call that every frame.
   */
  public play(
    effect: ParticleEffect,
    x: number, y: number, z: number,
    options: EmitOptions & { seconds?: number } = {},
  ): ParticleEmitter {
    const emitter = new ParticleEmitter(effect, x, y, z, options, options.seconds ?? Infinity);
    this.emit(effect, x, y, z, options);
    this.emitters.push(emitter);
    for (const layer of effect) if (layer.look === 'ribbon') this.lead(layer, emitter);
    return emitter;
  }

  /** Draws a ribbon behind an emitter. */
  private lead(layer: ParticleLayer, emitter: ParticleEmitter): void {
    const free = this.leaders.indexOf(null);
    const slot = free < 0 ? this.leaders.length : free;
    if (slot >= MAX_RIBBON_LEADERS) return;
    this.leaders[slot] = { layer, emitter, ribbon: this.takeRibbon(Infinity), age: 0, at: [emitter.x, emitter.y, emitter.z] };
  }

  /**
   * Spawns `wanted` particles of a layer; a share of a particle is a chance of one. With `from` and
   * `dt` they are spread over the way from there and over that time.
   */
  private spawnLayer(
    layer: ParticleLayer, wanted: number,
    x: number, y: number, z: number,
    { scale = 1, dir, color, detail = 1 }: EmitOptions,
    from?: readonly [number, number, number], dt = 0,
  ): void {
    const count = Math.floor(wanted + this.nextRand());
    const slower = Math.sqrt(scale);
    const tint = layer.color ?? color ?? [1, 1, 1];
    // Fewer puffs are larger ones, so that a distant cloud is as big as a near one
    const size = layer.look === 'smoke' || layer.look === 'fire' ? scale / Math.sqrt(detail) : slower;
    const spread = (layer.spread ?? 0) * scale;
    const turn = this.nextRand();
    for (let i = 0; i < count; i++) {
      // Around the middle in even steps, so that a few particles do not all go one way
      const angle = ((i + this.nextRand()) / count + turn) * TAU;
      const cos = Math.cos(angle);
      const sin = Math.sin(angle);
      let ox = cos * spread;
      let oy = 0;
      let oz = sin * spread;
      if (layer.shape === 'box') {
        ox = (this.nextRand() * 2 - 1) * spread;
        oy = (this.nextRand() * 2 - 1) * spread;
        oz = (this.nextRand() * 2 - 1) * spread;
      } else if (layer.shape === 'ball') {
        const up = this.nextRand() * 2 - 1;
        const out = Math.cbrt(this.nextRand());
        const flat = Math.sqrt(1 - up * up) * out;
        ox *= flat;
        oz *= flat;
        oy = up * out * spread;
      } else if (layer.shape !== 'ring') {
        const out = Math.sqrt(this.nextRand());
        ox *= out;
        oz *= out;
      }

      const outward = this.pick(layer.outward) * slower;
      const forward = this.pick(layer.forward) * slower;
      let fx = dir?.[0] ?? 0;
      let fy = dir?.[1] ?? 1;
      let fz = dir?.[2] ?? 0;
      if (layer.cone && forward !== 0) [fx, fy, fz] = this.stray(fx, fy, fz, layer.cone);
      const vx = cos * outward + fx * forward;
      const vy = this.pick(layer.rise) * slower + fy * forward;
      const vz = sin * outward + fz * forward;
      const shade = 1 + (this.nextRand() * 2 - 1) * (layer.shade ?? 0);
      const life = this.pick(layer.life) * slower;
      const wait = this.pick(layer.delay);
      // How long ago, within this frame, and where it was then
      const ago = from ? (i + this.nextRand()) / count : 0;
      const px = x + ox + (from ? (from[0] - x) * ago : 0);
      const py = y + oy + this.pick(layer.height) * scale + (from ? (from[1] - y) * ago : 0);
      const pz = z + oz + (from ? (from[2] - z) * ago : 0);
      const since = ago * dt;
      this.pushParticle(
        px + vx * since, py + vy * since, pz + vz * since, vx, vy, vz,
        tint[0] * shade, tint[1] * shade, tint[2] * shade,
        layer.size[0] * size, layer.size[1] * size,
        life, layer.gravity, layer.drag, layer, Math.min(since, life * 0.5) - wait, scale,
      );
      if (layer.trail?.some((l) => l.look !== 'ribbon') && this.carriers.length < MAX_CARRIERS) {
        const emitter = new ParticleEmitter(layer.trail, px, py, pz, { scale, detail }, life);
        this.carriers.push({ layer, emitter, vx, vy, vz, wait });
      }
    }
  }

  /** A direction up to `degrees` away from a unit one, evenly spread. */
  private stray(x: number, y: number, z: number, degrees: number): [number, number, number] {
    const cos = 1 - this.nextRand() * (1 - Math.cos((degrees * Math.PI) / 180));
    const sin = Math.sqrt(Math.max(0, 1 - cos * cos));
    const around = this.nextRand() * TAU;
    // Two directions square to it
    const isUpright = Math.abs(y) > 0.9;
    const [hx, hy] = isUpright ? [1, 0] : [0, 1];
    let ax = -z * hy;
    let ay = z * hx;
    let az = x * hy - y * hx;
    const length = Math.hypot(ax, ay, az);
    ax /= length;
    ay /= length;
    az /= length;
    const bx = y * az - z * ay;
    const by = z * ax - x * az;
    const bz = x * ay - y * ax;
    const a = Math.cos(around) * sin;
    const b = Math.sin(around) * sin;
    return [x * cos + ax * a + bx * b, y * cos + ay * a + by * b, z * cos + az * a + bz * b];
  }

  /** What an emitter's rates add in `dt` seconds. */
  private spawnRates(emitter: ParticleEmitter, dt: number, detail: number, limit: number): void {
    const { effect, owed, options, x, y, z } = emitter;
    const time = Math.min(dt, emitter.secondsLeft);
    for (let i = 0; i < effect.length; i++) {
      const layer = effect[i]!;
      if (!layer.rate || layer.look === 'ribbon') continue;
      owed[i]! += layer.rate * time * detail * (options.detail ?? 1);
      const due = Math.min(Math.floor(owed[i]!), Math.max(0, limit - this.pendingSpawns));
      // What found no room is lost, or it would all come at once later
      owed[i] = owed[i]! % 1;
      if (due > 0) this.spawnLayer(layer, due, x, y, z, { ...options, detail: detail * (options.detail ?? 1) }, emitter.from, time);
    }
    emitter.from[0] = x;
    emitter.from[1] = y;
    emitter.from[2] = z;
    emitter.secondsLeft -= dt;
  }

  private detailAt(x: number, y: number, z: number, viewer: ArrayLike<number> | undefined): number {
    const dist = viewer ? Math.hypot(x - viewer[0]!, y - viewer[1]!, z - viewer[2]!) : 0;
    return Math.max(LEAST_DETAIL, Math.min(1, FULL_DETAIL_DIST / Math.max(dist, 1)));
  }

  private stepEmitters(dt: number, viewer?: ArrayLike<number>, groundAt?: (x: number, z: number) => number): void {
    const limit = Math.min(this.capacity, this.pendingSpawns + MAX_EMITTER_SPAWNS_PER_FRAME);
    for (const emitter of this.emitters) {
      if (emitter.playing) this.spawnRates(emitter, dt, this.detailAt(emitter.x, emitter.y, emitter.z, viewer), limit);
    }
    this.emitters = this.emitters.filter((e) => e.playing);

    for (const carrier of this.carriers) {
      const { layer, emitter } = carrier;
      if (carrier.wait > 0) {
        carrier.wait -= dt;
        continue;
      }
      const keep = Math.exp(-layer.drag * dt);
      carrier.vx *= keep;
      carrier.vy = (carrier.vy - layer.gravity * dt) * keep;
      carrier.vz *= keep;
      emitter.moveTo(emitter.x + carrier.vx * dt, emitter.y + carrier.vy * dt, emitter.z + carrier.vz * dt);
      const ground = layer.collide && layer.collide !== 'none' ? groundAt?.(emitter.x, emitter.z) : undefined;
      if (ground !== undefined && emitter.y < ground && carrier.vy < 0) {
        emitter.y = ground;
        if (layer.collide === 'die') emitter.stop();
        const along = layer.friction ?? 0.7;
        carrier.vx *= along;
        carrier.vy *= -(layer.collide === 'bounce' ? (layer.bounciness ?? 0.35) : 0);
        carrier.vz *= along;
      }
      if (emitter.playing) this.spawnRates(emitter, dt, 1, limit);
    }
    this.carriers = this.carriers.filter((c) => c.emitter.playing);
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
    this.emit(this.effects.explosion, x, y, z, { scale, detail, smoke });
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
   * Also moves on the emitters made by `play`.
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
    this.blasts.length = 0;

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
      const detail = this.detailAt(ax, ay, az, viewer);

      if (kind === VFX_EXPLOSION) {
        const groundY = sampleGroundHeight ? sampleGroundHeight(ax, az) : ay;
        const blast = radius / EXPLOSION_START_SHARE;
        this.blasts.push({ x: ax, y: ay, z: az, radius: blast });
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
        this.emit(effects.muzzle, ax, ay, az, { dir, detail, color });
        if (radius > 1.0) this.emit(effects.heavyMuzzle, ax, ay, az, { dir, detail, color });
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
    if (dt > 0) this.stepEmitters(dt, viewer, sampleGroundHeight);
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
      // Sub-tick 144 Hz glide for shots & drop pods: slide from previous-tick position up to curr.
      if (needAdvect) {
        const backFrac = 1.0 - Math.max(0, tracerInterpAlpha);
        for (let i = 0; i < simCount; i++) {
          const off = i * VFX_STRIDE_FLOATS;
          const kind = Math.round(out[off + 11] ?? 0);
          if (kind !== VFX_TRACER && kind !== VFX_DROP_TRAIL) continue;
          const travel = (out[off + 11]! - kind) * VFX_TRAVEL_UNIT;
          out[off + 11] = kind;
          if (travel <= 0) continue;
          const dx = out[off + 3]! - out[off]!;
          const dy = out[off + 4]! - out[off + 1]!;
          const dz = out[off + 5]! - out[off + 2]!;
          const len = Math.hypot(dx, dy, dz);
          if (len > 0.05) {
            const scale = (travel * backFrac) / len;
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
    this.styleTable.resetClock();
    this.forgetGpuOwn();
    for (const leader of this.leaders) {
      if (!leader) continue;
      leader.age = 0;
      leader.ribbon = this.takeRibbon(Infinity);
    }
  }

  public clear(): void {
    this.leaders.length = 0;
    this.clearParticles();
    for (const emitter of this.emitters) emitter.stop();
    this.emitters = [];
    this.carriers = [];
    this.knownEvents.clear();
    this.dWriteCursor = 0;
    this.dActiveCount = 0;
    for (let i = 0; i < MAX_DECALS; i++) {
      this.dBuf[i * D_STRIDE + 11] = 0;
    }
  }
}
