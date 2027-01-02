// Buildings that fall down in pieces when they are destroyed. Only drawn: the simulation takes a
// destroyed structure off the field at once.

import { footOf, heightOf, looseBody, stepBody, throwBody, type Blast, type GroundHeight, type LooseBody } from './bodies';
import type { MeshPiece } from './fracture';
import type { ParticleEffect } from './particle_effects';
import { VFX_EXPLOSION, type VisualParticleSystem } from './particles';
import type { StaticPropInstance } from './renderer';
import { Solids } from './solids';
import { OBSTACLE_STRIDE_FLOATS, VFX_STRIDE_FLOATS } from './wasm';

/** A building as it stood, and the pieces its mesh breaks into. */
export interface BrokenStructure {
  /** Names the broken mesh to `renderer.setDebris`. */
  source: number;
  pieces: readonly MeshPiece[];
  /** Where the origin of its mesh stood. */
  x: number;
  y: number;
  z: number;
  yaw: number;
  scale: readonly [number, number, number];
  primary: [number, number, number];
  accent: [number, number, number];
  /** As in `StaticPropInstance`. */
  emissiveBoost?: number;
}

/** One piece to draw. It is placed as a prop would be, `meshId` being the broken mesh. */
export interface DebrisInstance extends StaticPropInstance {
  piece: number;
}

/** What `CollapseManager` asks of the renderer. */
export interface StructureBreaker {
  breakStructure(box: ArrayLike<number>): BrokenStructure | null;
}

/** Most pieces lying about; the oldest make way. */
export const MAX_RUBBLE = 640;
/** Seconds within which a building that vanished and an explosion in its middle belong together. */
const MATCH_WITHIN = 0.6;
const SAME_PLACE = 0.75;
const LIFE: readonly [number, number] = [22, 30];
const SINK_SECONDS = 4;

/** Dust that rolls out from under a falling building, for one 6 m across at scale 1. */
const COLLAPSE_DUST: ParticleEffect = [
  {
    look: 'smoke', count: 16, maxCount: 40, shape: 'ring', spread: 2.2, height: [0.2, 0.8], outward: [2.5, 6], rise: [0.2, 1.2],
    size: [1.1, 3.6], life: [2.4, 4.2], delay: [0.1, 0.9], color: [0.5, 0.47, 0.43], shade: 0.2, gravity: -0.05, drag: 1.6,
    opacityCurve: [[0, 0], [0.12, 0.55], [1, 0]],
  },
  {
    look: 'smoke', count: 10, maxCount: 24, spread: 2.2, height: [0.5, 3], outward: [0.3, 1.5], rise: [0.5, 2],
    size: [1.4, 4.2], life: [3, 5], delay: [0, 0.7], color: [0.44, 0.42, 0.39], shade: 0.2, gravity: -0.15, drag: 1.1,
    opacityCurve: [[0, 0], [0.15, 0.5], [1, 0]],
  },
];

/** A structure's box, as the renderer got it. */
type Box = Float32Array;

interface Rubble {
  from: BrokenStructure;
  piece: number;
  body: LooseBody;
  /** Seconds until what held it up is gone. */
  wait: number;
  age: number;
  life: number;
}

/**
 * Watches the structure boxes the renderer draws. One that vanishes as an explosion goes off in its
 * middle has been destroyed, and falls down in pieces; one that vanishes without is only hidden by the
 * Fog of War.
 */
export class CollapseManager {
  private standing = new Map<string, Box>();
  private readonly vanished: Array<{ box: Box; look: BrokenStructure | null; age: number }> = [];
  private readonly rubble: Rubble[] = [];
  private readonly out: DebrisInstance[] = [];
  private seed = 0x1b873593;
  private readonly ownSolids = new Solids();

  constructor(private readonly breaker: StructureBreaker) {}

  private readonly random = (): number => {
    this.seed = (Math.imul(this.seed, 1664525) + 1013904223) >>> 0;
    return this.seed / 2 ** 32;
  };

  /** Forgets the rubble: call it when another battle starts or loads, before or after `noteStructures`. */
  public clear(): void {
    this.vanished.length = 0;
    this.rubble.length = 0;
    this.ownSolids.clear();
    this.out.length = 0;
  }

  /** Pieces falling or lying about. */
  public get count(): number {
    return this.rubble.length;
  }

  /**
   * Takes the boxes given to `renderer.uploadObstacles`, after that call and whenever they change. The
   * mesh of a new kind of building is broken up here, which takes about 2 ms per 1,000 triangles, once.
   */
  public noteStructures(boxes: Float32Array): void {
    const now = new Map<string, Box>();
    for (let o = 0; o + OBSTACLE_STRIDE_FLOATS <= boxes.length; o += OBSTACLE_STRIDE_FLOATS) {
      if (boxes[o + 7]! >= 0) continue;
      const box = boxes.slice(o, o + OBSTACLE_STRIDE_FLOATS);
      const key = `${box[0]},${box[2]},${box[7]}`;
      now.set(key, box);
      // So that its mesh is in pieces long before they are needed
      if (!this.standing.has(key)) this.breaker.breakStructure(box);
    }
    for (const [key, box] of this.standing) {
      if (!now.has(key)) this.vanished.push({ box, look: this.breaker.breakStructure(box), age: 0 });
    }
    this.standing = now;
  }

  /** Throws the pieces near a blast, such as `particles.blasts`. */
  public throwBy(blasts: readonly Blast[]): void {
    for (const blast of blasts) {
      for (const r of this.rubble) if (r.wait <= 0) throwBody(r.body, blast, this.random);
    }
  }

  /**
   * Starts the collapses the simulation's effects tell of, moves the pieces on by `dtSec`, and returns
   * what to pass to `renderer.setDebris`. Pieces land on each other, and with `solids` on whatever else
   * is in them too.
   */
  public step(
    dtSec: number, vfx: Float32Array, vfxCount: number, ground: GroundHeight, particles?: VisualParticleSystem,
    solids: Solids = this.ownSolids,
  ): readonly DebrisInstance[] {
    const dt = Math.max(0, Math.min(dtSec, 0.25));
    for (let i = this.vanished.length - 1; i >= 0; i--) {
      const was = this.vanished[i]!;
      const fell = explodedAt(was.box, vfx, vfxCount);
      if (fell) this.collapse(was.box, was.look, ground, solids, particles);
      was.age += dt;
      if (fell || was.age > MATCH_WITHIN) this.vanished.splice(i, 1);
    }

    this.out.length = 0;
    let kept = 0;
    for (const r of this.rubble) {
      r.age += dt;
      if (r.age >= r.life) {
        solids.remove(r.body);
        continue;
      }
      this.rubble[kept++] = r;
      if (r.wait > 0) r.wait -= dt;
      else if (dt > 0) {
        stepBody(r.body, dt, ground, solids);
        solids.track(r.body);
      }
      this.out.push(this.instanceOf(r));
    }
    this.rubble.length = kept;
    return this.out;
  }

  private collapse(box: Box, look: BrokenStructure | null, ground: GroundHeight, solids: Solids, particles?: VisualParticleSystem): void {
    const [x, z] = [box[0]!, box[2]!];
    const [width, height, depth] = [box[3]!, box[4]!, box[5]!];
    const across = Math.max(width, depth);
    const base = ground(x, z);
    particles?.emit(COLLAPSE_DUST, x, base, z, { scale: Math.min(3, Math.max(0.5, across / 6)) });
    if (!look) return;
    const turn = [0, Math.sin(look.yaw / 2), 0, Math.cos(look.yaw / 2)] as const;
    const [cos, sin] = [Math.cos(look.yaw), Math.sin(look.yaw)];
    look.pieces.forEach((piece, k) => {
      const [lx, ly, lz] = [0, 1, 2].map((a) => piece.centre[a]! * look.scale[a]!) as [number, number, number];
      const size = [0, 1, 2].map((a) => piece.size[a]! * look.scale[a]!) as [number, number, number];
      const body = looseBody(look.x + lx * cos + lz * sin, look.y + ly, look.z - lx * sin + lz * cos, ...size, turn);
      const high = Math.min(1, Math.max(0, (body.y - base) / Math.max(height, 0.1)));
      // What was at the bottom is crushed the most
      body.firm = 0.6 + 0.3 * high;
      // It gives way from the middle outwards and leans out as it goes
      const [dx, dz] = [(body.x - x) / across, (body.z - z) / across];
      const out = (0.8 + this.random() * 2.2) * (0.9 + high);
      body.vx = dx * 2 * out + (this.random() - 0.5) * 0.8;
      body.vz = dz * 2 * out + (this.random() - 0.5) * 0.8;
      body.wx = (dz + (this.random() - 0.5) * 0.8) * (0.5 + high * 1.6);
      body.wz = (-dx + (this.random() - 0.5) * 0.8) * (0.5 + high * 1.6);
      if (this.rubble.length >= MAX_RUBBLE) solids.remove(this.rubble.shift()!.body);
      this.rubble.push({
        from: look, piece: k, body,
        wait: (high * 0.3 + Math.hypot(dx, dz) * 0.3) * (0.5 + this.random()),
        age: 0, life: LIFE[0] + this.random() * (LIFE[1] - LIFE[0]),
      });
    });
  }

  private instanceOf({ from, piece, body, age, life }: Rubble): DebrisInstance {
    const sink = Math.max(0, 1 - (life - age) / SINK_SECONDS);
    const [fx, fy, fz] = footOf(body);
    // The mesh is turned about its own origin, so that has to be put where the piece ends up in place
    const shape = from.pieces[piece]!;
    const o = [0, 1, 2].map((a) => (shape.centre[a]! - (a === 1 ? shape.size[1] / 2 : 0)) * from.scale[a]!) as [number, number, number];
    const [ox, oy, oz] = turned(o, body.turn);
    return {
      meshId: from.source,
      piece,
      x: fx - ox,
      y: fy - oy - (sink > 0 ? sink * sink * heightOf(body) * 1.1 : 0),
      z: fz - oz,
      yaw: 0,
      sx: from.scale[0],
      sy: from.scale[1],
      sz: from.scale[2],
      primary: from.primary,
      accent: from.accent,
      emissiveBoost: from.emissiveBoost,
      hpFrac: 1,
      turn: body.turn,
    };
  }
}

/** Whether an explosion is going off in the middle of this building. */
function explodedAt(box: Box, vfx: Float32Array, vfxCount: number): boolean {
  for (let i = 0; i < vfxCount; i++) {
    const o = i * VFX_STRIDE_FLOATS;
    if (Math.round(vfx[o + 11]!) === VFX_EXPLOSION && Math.abs(vfx[o]! - box[0]!) < SAME_PLACE && Math.abs(vfx[o + 2]! - box[2]!) < SAME_PLACE) return true;
  }
  return false;
}

/** `v` turned by the unit quaternion `q`. */
function turned([x, y, z]: readonly [number, number, number], [qx, qy, qz, qw]: readonly [number, number, number, number]): [number, number, number] {
  const sx = 2 * (qy * z - qz * y);
  const sy = 2 * (qz * x - qx * z);
  const sz = 2 * (qx * y - qy * x);
  return [x + sx * qw + qy * sz - qz * sy, y + sy * qw + qz * sx - qx * sz, z + sz * qw + qx * sy - qy * sx];
}
