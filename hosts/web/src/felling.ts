// Trees, posts and other props that a blast or a heavy vehicle knocks over. Only drawn: the simulation
// neither knows of them nor changes. A prop that stands costs nothing each frame.

import { thenTurn, type Blast, type GroundHeight } from './bodies';
import type { ParticleEffect } from './particle_effects';
import type { VisualParticleSystem } from './particles';
import type { StaticPropInstance } from './renderer';
import { RENDER_UNIT_STRIDE_FLOATS } from './wasm';

/** What happens to a prop that may be broken. Set it as `StaticPropInstance.breakable`. */
export interface Breakable {
  /** A blast fells it within this share of the blast's radius, seen from above. 0.8 if left out. */
  reach?: number;
  /** Drawn where it stood once it is broken: a stump, the foot of a post. */
  stump?: StaticPropInstance;
  /** Takes the prop away when it breaks, for a `stump` that replaces it, in place of laying it down. */
  gone?: boolean;
}

/** The size of a prop's mesh in its own units: where its foot is, how tall and how wide it is. */
export interface PropShape {
  foot: readonly [number, number, number];
  height: number;
  radius: number;
}

/** Most props falling at the same moment. Further ones wait their turn. */
export const MAX_FALLING = 96;
/** Props that fall share out over this many seconds, the nearest to the blast first. */
const WAVE_SECONDS = 0.35;
const GRID_CELL = 8;
const GRAVITY = 9.81;
const BOUNCE = 0.18;
/** Most clouds of dust in one step: dust covers the screen, which costs more than any number of falls. */
const MAX_DUST = 2;
/** A vehicle this wide and longer than it is tall enough knocks props over as it drives. */
const CRUSHER_WIDTH = 1.6;
const FLAG_ON_FOOT = 8;
const FLAG_MOVING = 32;
/** Metres a vehicle may be off the ground and still run into things. */
const CRUSHER_CLEARANCE = 1.5;

const DUST: ParticleEffect = [
  {
    look: 'smoke', count: 2, maxCount: 3, spread: 1, height: [0.1, 0.8], outward: [0.4, 2], rise: [0.2, 1],
    size: [0.6, 2], life: [1.2, 2.4], color: [0.45, 0.4, 0.32], shade: 0.2, gravity: -0.05, drag: 1.6,
    opacityCurve: [[0, 0], [0.15, 0.4], [1, 0]],
  },
];

/** A prop on its way down. */
interface Fall {
  prop: StaticPropInstance;
  /** Seconds until it starts. */
  wait: number;
  foot: [number, number, number];
  /** The way it falls, on the ground. */
  dx: number;
  dz: number;
  length: number;
  angle: number;
  speed: number;
  /** The angle at which it lies. */
  rest: number;
}

/**
 * Keeps the breakable props in a grid, fells those a blast or a vehicle reaches, and says how each is to
 * be drawn. A fallen prop stays as it came to lie until `reset` or `setProps` with new objects.
 */
export class PropFelling {
  /** Standing breakable props by grid cell. */
  private readonly standing = new Map<number, StaticPropInstance[]>();
  /** How each broken prop is drawn: where it lies, or null when it is gone. */
  private readonly broken = new Map<StaticPropInstance, StaticPropInstance | null>();
  private readonly falls: Fall[] = [];
  private readonly moved: StaticPropInstance[] = [];
  private seed = 0x2f6b3a91;
  private dirtyStumps = false;

  constructor(private readonly shapeOf: (meshId: number) => PropShape | null) {}

  private random(): number {
    this.seed = (Math.imul(this.seed, 1664525) + 1013904223) >>> 0;
    return this.seed / 2 ** 32;
  }

  /** Takes the props the renderer draws. Broken ones among them stay broken. */
  public setProps(props: readonly StaticPropInstance[]): void {
    this.standing.clear();
    const kept = new Set(props);
    for (const prop of this.broken.keys()) {
      if (kept.has(prop)) continue;
      this.broken.delete(prop);
      this.dirtyStumps = true;
    }
    for (let i = this.falls.length - 1; i >= 0; i--) if (!kept.has(this.falls[i]!.prop)) this.falls.splice(i, 1);
    for (const prop of props) if (prop.breakable && !this.broken.has(prop)) this.put(prop);
  }

  /** Stands everything up again, as when another battle starts. */
  public reset(): StaticPropInstance[] {
    const back = [...this.broken.keys()];
    this.broken.clear();
    this.falls.length = 0;
    for (const prop of back) this.put(prop);
    if (back.length > 0) this.dirtyStumps = true;
    return back;
  }

  /** How `prop` is drawn: itself while it stands, null once it is gone. */
  public drawn(prop: StaticPropInstance): StaticPropInstance | null {
    const as = this.broken.get(prop);
    return as === undefined ? prop : as;
  }

  /** The stumps of what has broken, if they changed since the last call. */
  public takeStumps(): StaticPropInstance[] | null {
    if (!this.dirtyStumps) return null;
    this.dirtyStumps = false;
    const out: StaticPropInstance[] = [];
    for (const prop of this.broken.keys()) if (prop.breakable?.stump) out.push(prop.breakable.stump);
    return out;
  }

  /** Props on their way down, or waiting to be. */
  public get fallingCount(): number {
    return this.falls.length;
  }

  /** Props that have broken, falling ones included. */
  public get brokenCount(): number {
    return this.broken.size;
  }

  /** Fells what the blasts reach, away from each. Pass `particles.blasts`. */
  public topple(blasts: readonly Blast[], ground: GroundHeight): void {
    for (const blast of blasts) {
      // A blast high in the air breaks nothing on the ground
      if (blast.y - ground(blast.x, blast.z) > blast.radius) continue;
      this.within(blast.x, blast.z, blast.radius, (prop, distance) => {
        const reach = blast.radius * (prop.breakable!.reach ?? 0.8);
        if (distance > reach) return false;
        const push = 1 - distance / Math.max(reach, 0.1);
        this.fell(prop, prop.x - blast.x, prop.z - blast.z, 0.35 + 1.4 * push, (1 - push) * WAVE_SECONDS, ground);
        return true;
      });
    }
  }

  /**
   * Knocks over what the heavy vehicles among the units drive into: those that move, stand on the ground
   * and are at least 1.6 m wide. `units` are the simulation's render records.
   */
  public crush(units: Float32Array, count: number, ground: GroundHeight, stride = RENDER_UNIT_STRIDE_FLOATS): void {
    if (this.standing.size === 0) return;
    for (let i = 0; i < count; i++) {
      const o = i * stride;
      const flags = units[o + 15]!;
      if ((flags & FLAG_ON_FOOT) !== 0 || (flags & FLAG_MOVING) === 0) continue;
      const half = Math.min(units[o + 4]!, units[o + 6]!) / 2;
      if (half * 2 < CRUSHER_WIDTH) continue;
      const [x, y, z] = [units[o]!, units[o + 1]!, units[o + 2]!];
      if (y - ground(x, z) > CRUSHER_CLEARANCE) continue;
      this.within(x, z, half + 0.4, (prop) => {
        this.fell(prop, prop.x - x, prop.z - z, 1.2, 0, ground);
        return true;
      });
    }
  }

  /** Moves the falling props on, and returns those whose `drawn` has changed. */
  public step(dtSec: number, particles?: VisualParticleSystem): readonly StaticPropInstance[] {
    const dt = Math.max(0, Math.min(dtSec, 0.1));
    const moved = this.moved;
    moved.length = 0;
    if (dt === 0) return moved;
    let moving = 0;
    let kept = 0;
    let dust = 0;
    for (const fall of this.falls) {
      if (fall.wait > 0 || moving >= MAX_FALLING) {
        fall.wait = Math.max(0, fall.wait - dt);
        this.falls[kept++] = fall;
        continue;
      }
      moving++;
      if (fall.prop.breakable!.gone) {
        this.broken.set(fall.prop, null);
        this.dirtyStumps = true;
        if (dust++ < MAX_DUST) particles?.emit(DUST, fall.foot[0], fall.foot[1], fall.foot[2], { scale: Math.min(2, 0.4 + fall.length / 6) });
        moved.push(fall.prop);
        continue;
      }
      // A rod about its foot: it starts slowly and crashes down
      fall.speed += ((1.5 * GRAVITY) / Math.max(fall.length, 0.5)) * Math.sin(fall.angle) * dt;
      fall.angle += fall.speed * dt;
      let lies = false;
      if (fall.angle >= fall.rest) {
        fall.angle = fall.rest;
        if (fall.speed > 0.9 && dust++ < MAX_DUST) {
          particles?.emit(
            DUST, fall.foot[0] + fall.dx * fall.length * 0.7, fall.foot[1], fall.foot[2] + fall.dz * fall.length * 0.7,
            { scale: Math.min(2.2, 0.4 + fall.length / 6) },
          );
        }
        fall.speed *= -BOUNCE;
        lies = Math.abs(fall.speed) < 0.25;
      }
      this.broken.set(fall.prop, tipped(fall));
      moved.push(fall.prop);
      if (!lies) this.falls[kept++] = fall;
    }
    this.falls.length = kept;
    return moved;
  }

  private cellOf(x: number, z: number): number {
    return (Math.floor(x / GRID_CELL) + 4096) * 8192 + Math.floor(z / GRID_CELL) + 4096;
  }

  private put(prop: StaticPropInstance): void {
    const key = this.cellOf(prop.x, prop.z);
    const cell = this.standing.get(key);
    if (cell) cell.push(prop);
    else this.standing.set(key, [prop]);
  }

  /** Visits the standing props within `radius`; those `take` returns true for stand no longer. */
  private within(x: number, z: number, radius: number, take: (prop: StaticPropInstance, distance: number) => boolean): void {
    for (let cx = Math.floor((x - radius) / GRID_CELL); cx <= Math.floor((x + radius) / GRID_CELL); cx++) {
      for (let cz = Math.floor((z - radius) / GRID_CELL); cz <= Math.floor((z + radius) / GRID_CELL); cz++) {
        const key = (cx + 4096) * 8192 + cz + 4096;
        const cell = this.standing.get(key);
        if (!cell) continue;
        let kept = 0;
        for (const prop of cell) {
          const distance = Math.hypot(prop.x - x, prop.z - z);
          if (distance > radius || !take(prop, distance)) cell[kept++] = prop;
        }
        cell.length = kept;
        if (kept === 0) this.standing.delete(key);
      }
    }
  }

  private fell(prop: StaticPropInstance, awayX: number, awayZ: number, speed: number, wait: number, ground: GroundHeight): void {
    // Not quite straight, so that a row does not fall like a fence
    const heading = Math.hypot(awayX, awayZ) > 0.05 ? Math.atan2(awayZ, awayX) : this.random() * Math.PI * 2;
    const angle = heading + (this.random() - 0.5) * 0.7;
    const [dx, dz] = [Math.cos(angle), Math.sin(angle)];
    const shape = this.shapeOf(prop.meshId) ?? { foot: [0, 0, 0], height: 1, radius: 0.5 };
    const [sx, sy, sz] = [prop.sx ?? 1, prop.sy ?? 1, prop.sz ?? 1];
    const yaw = prop.yaw ?? 0;
    const [c, s] = [Math.cos(yaw), Math.sin(yaw)];
    const [lx, ly, lz] = [shape.foot[0] * sx, shape.foot[1] * sy, shape.foot[2] * sz];
    const [ox, oy, oz] = turned([lx * c + lz * s, ly, lz * c - lx * s], prop.turn ?? [0, 0, 0, 1]);
    const foot: [number, number, number] = [prop.x + ox, prop.y + oy, prop.z + oz];
    const length = Math.max(0.2, shape.height * sy);
    // It lies on the ground under its top, held up a little by what is wide about it
    const rise = ground(foot[0] + dx * length, foot[2] + dz * length) - ground(foot[0], foot[2]);
    const crown = Math.atan2(Math.min(shape.radius * Math.min(sx, sz) * 0.85, length * 0.35), length);
    const rest = Math.min(2, Math.max(0.5, Math.PI / 2 - Math.atan2(rise, length) - crown));
    this.broken.set(prop, prop);
    this.falls.push({
      prop, wait: wait * (0.7 + this.random() * 0.6), foot, dx, dz, length, angle: 0.04, speed: speed * (0.8 + this.random() * 0.4), rest,
    });
    this.dirtyStumps = true;
  }
}

/** The prop leaning `fall.angle` from where it stood, about its foot. */
function tipped({ prop, foot, dx, dz, angle }: Fall): StaticPropInstance {
  const half = Math.sin(angle / 2);
  const over = [dz * half, 0, -dx * half, Math.cos(angle / 2)] as const;
  const [x, y, z] = turned([prop.x - foot[0], prop.y - foot[1], prop.z - foot[2]], over);
  return { ...prop, x: foot[0] + x, y: foot[1] + y, z: foot[2] + z, turn: prop.turn ? thenTurn(prop.turn, over) : over };
}

/** `v` turned by the unit quaternion `q`. */
function turned([x, y, z]: readonly [number, number, number], [qx, qy, qz, qw]: readonly [number, number, number, number]): [number, number, number] {
  const sx = 2 * (qy * z - qz * y);
  const sy = 2 * (qz * x - qx * z);
  const sz = 2 * (qx * y - qy * x);
  return [x + sx * qw + qy * sz - qz * sy, y + sy * qw + qz * sx - qx * sz, z + sz * qw + qx * sy - qy * sx];
}
