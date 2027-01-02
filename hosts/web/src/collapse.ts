// Buildings and bridges that fall down in pieces when they are destroyed. Only drawn: the simulation takes
// a destroyed structure off the field, and closes a destroyed bridge, at once.

import { footOf, heightOf, looseBody, stepBody, thenTurn, throwBody, type Blast, type GroundHeight, type LooseBody } from './bodies';
import type { MeshPiece } from './fracture';
import type { ParticleEffect } from './particle_effects';
import { VFX_EXPLOSION, type VisualParticleSystem } from './particles';
import type { StaticPropInstance } from './renderer';
import { Solids } from './solids';
import { OBSTACLE_STRIDE_FLOATS, VFX_STRIDE_FLOATS, boxFallen } from './wasm';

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
  /** A tilt after the yaw, as in `StaticPropInstance`. */
  turn?: readonly [number, number, number, number];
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

/** A bridge as it stands: its deck, and the prop that draws it. */
export interface BridgeSpan {
  level: number;
  /** The middle of each end of the roadway. */
  from: readonly [number, number, number];
  to: readonly [number, number, number];
  width: number;
  thickness: number;
  prop: StaticPropInstance;
}

/** What `CollapseManager` asks of the renderer. */
export interface StructureBreaker {
  breakStructure(box: ArrayLike<number>): BrokenStructure | null;
  /** The pieces of a prop's mesh, for bridges and for the props that stand for obstacles. */
  breakProp?(prop: StaticPropInstance): BrokenStructure | null;
  /** The props that draw the obstacle of this index, in place of its box. */
  obstacleProps?(index: number): readonly StaticPropInstance[];
}

/** Most pieces lying about; the oldest make way. */
export const MAX_RUBBLE = 640;
/** Walls and roofs are thin but heavy: a blast moves them this many times less than their boxes say. */
const MASONRY = 2.5;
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

/** What a piece of a bridge throws up as it hits the water. */
const SPLASH: ParticleEffect = [
  {
    look: 'spark', count: 14, maxCount: 30, shape: 'ring', spread: 0.6, height: [0, 0.2], outward: [0.8, 3.5], rise: [2.5, 7],
    size: [0.3, 0.08], life: [0.5, 1.1], color: [0.82, 0.9, 0.95], shade: 0.1, gravity: 11, drag: 0.6,
  },
  {
    look: 'smoke', count: 4, maxCount: 10, spread: 0.8, height: [0.1, 0.6], outward: [0.3, 1.6], rise: [0.8, 2.4],
    size: [0.7, 2.2], life: [0.9, 1.8], color: [0.86, 0.9, 0.93], shade: 0.1, gravity: 1.5, drag: 1.6,
    opacityCurve: [[0, 0], [0.12, 0.6], [1, 0]],
  },
];
/** Share of its speed and spin a piece keeps as it breaks the surface, and how the water then slows it. */
const WATER_ENTRY = 0.35;
const WATER_DRAG_PER_SEC = 2.2;

/** A structure's box, as the renderer got it. */
type Box = Float32Array;

interface Standing {
  box: Box;
  /** The index of the obstacle it is, if it is one. */
  obstacle?: number;
}

interface Rubble {
  from: BrokenStructure;
  piece: number;
  body: LooseBody;
  /** Seconds until what held it up is gone. */
  wait: number;
  age: number;
  life: number;
  /** The bridge it is a piece of. */
  level?: number;
  /** A stump left standing in the ground: it does not move. */
  stuck?: boolean;
  /** Has been under water. */
  wet?: boolean;
}

/** Something gone from the field, waiting for the explosion that says it was destroyed. */
interface Vanished {
  destroyed(vfx: Float32Array, vfxCount: number): boolean;
  fall(ground: GroundHeight, water: number | null, solids: Solids, particles?: VisualParticleSystem): void;
  age: number;
  level?: number;
}

/**
 * Watches the structure and obstacle boxes the renderer draws, and the bridges. One that vanishes as an explosion goes
 * off in its middle (for a bridge, anywhere along it) has been destroyed, and falls down in pieces; one
 * that vanishes without is only hidden by the Fog of War, or was taken off the map.
 */
export class CollapseManager {
  private standing = new Map<string, Standing>();
  private bridges = new Map<number, BridgeSpan>();
  private readonly vanished: Vanished[] = [];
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
    const now = new Map<string, Standing>();
    for (let o = 0; o + OBSTACLE_STRIDE_FLOATS <= boxes.length; o += OBSTACLE_STRIDE_FLOATS) {
      // A fallen obstacle is one that has vanished
      if (boxFallen(boxes, o)) continue;
      const box = boxes.slice(o, o + OBSTACLE_STRIDE_FLOATS);
      // Obstacles come first, so their place in the list is their index
      const obstacle = box[7]! >= 0 ? o / OBSTACLE_STRIDE_FLOATS : undefined;
      const key = obstacle === undefined ? `${box[0]},${box[2]},${box[7]}` : `o${obstacle}`;
      const stands = { box, obstacle };
      now.set(key, stands);
      // So that its mesh is in pieces long before they are needed
      if (!this.standing.has(key)) this.looksOf(stands);
    }
    for (const [key, stands] of this.standing) {
      if (now.has(key)) continue;
      const { box } = stands;
      const looks = this.looksOf(stands);
      this.vanished.push({
        destroyed: (vfx, count) => explodedAt(vfx, count, () => [box[0]!, box[2]!]),
        fall: (ground, _water, solids, particles) => this.collapse(box, looks, ground, solids, particles),
        age: 0,
      });
    }
    this.standing = now;
  }

  /** The broken meshes of what is drawn where a box stands: the props that stand for it, or its own. */
  private looksOf({ box, obstacle }: Standing): BrokenStructure[] {
    const props = obstacle === undefined ? [] : (this.breaker.obstacleProps?.(obstacle) ?? []);
    const looks = props.length > 0 ? props.map((p) => this.breaker.breakProp?.(p)) : [this.breaker.breakStructure(box)];
    return looks.filter((look): look is BrokenStructure => Boolean(look));
  }

  /**
   * Takes the bridges that stand, as `DeckScene.spans` has them, after `renderer.setDecks` and whenever
   * they change. The wreckage of one that stands again is cleared away.
   */
  public noteBridges(spans: readonly BridgeSpan[]): void {
    const now = new Map(spans.map((span) => [span.level, span]));
    for (const [level, span] of this.bridges) {
      if (now.has(level)) continue;
      const look = this.breaker.breakProp?.(span.prop);
      if (!look) continue;
      this.vanished.push({
        destroyed: (vfx, count) => explodedAt(vfx, count, (x, z) => nearestOn(span, x, z)),
        fall: (ground, water, solids, particles) => this.breakBridge(span, look, ground, water, solids, particles),
        age: 0, level,
      });
    }
    for (const level of now.keys()) {
      if (this.bridges.has(level)) continue;
      for (const r of this.rubble) if (r.level === level) r.life = 0;
      for (let i = this.vanished.length - 1; i >= 0; i--) if (this.vanished[i]!.level === level) this.vanished.splice(i, 1);
    }
    this.bridges = now;
  }

  /** Throws the pieces near a blast, such as `particles.blasts`. */
  public throwBy(blasts: readonly Blast[]): void {
    for (const blast of blasts) {
      for (const r of this.rubble) if (r.wait <= 0 && !r.stuck) throwBody(r.body, blast, this.random, MASONRY);
    }
  }

  /**
   * Starts the collapses the simulation's effects tell of, moves the pieces on by `dtSec`, and returns
   * what to pass to `renderer.setDebris`. Pieces land on each other, and with `solids` on whatever else
   * is in them too. With the height of the `water`, what falls into it splashes and sinks slowly.
   */
  public step(
    dtSec: number, vfx: Float32Array, vfxCount: number, ground: GroundHeight, particles?: VisualParticleSystem,
    solids: Solids = this.ownSolids, water: number | null = null,
  ): readonly DebrisInstance[] {
    const dt = Math.max(0, Math.min(dtSec, 0.25));
    for (let i = this.vanished.length - 1; i >= 0; i--) {
      const was = this.vanished[i]!;
      const fell = was.destroyed(vfx, vfxCount);
      if (fell) was.fall(ground, water, solids, particles);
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
      else if (dt > 0 && !r.stuck) {
        stepBody(r.body, dt, ground, solids);
        solids.track(r.body);
        if (water !== null && r.body.y < water) sinking(r, dt, water, particles);
      }
      this.out.push(this.instanceOf(r));
    }
    this.rubble.length = kept;
    return this.out;
  }

  private collapse(box: Box, looks: readonly BrokenStructure[], ground: GroundHeight, solids: Solids, particles?: VisualParticleSystem): void {
    const [x, z] = [box[0]!, box[2]!];
    const [width, height, depth] = [box[3]!, box[4]!, box[5]!];
    const across = Math.max(width, depth);
    const base = ground(x, z);
    particles?.emit(COLLAPSE_DUST, x, base, z, { scale: Math.min(3, Math.max(0.5, across / 6)) });
    for (const look of looks) for (const { piece, body } of piecesOf(look)) {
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
      this.add(look, piece, body, (high * 0.3 + Math.hypot(dx, dz) * 0.3) * (0.5 + this.random()), solids);
    }
  }

  /** The span breaks in the middle first, its halves tipping into the gap, and stumps of piers stay. */
  private breakBridge(
    span: BridgeSpan, look: BrokenStructure, ground: GroundHeight, water: number | null, solids: Solids,
    particles?: VisualParticleSystem,
  ): void {
    const { from, to, width, thickness, level } = span;
    const [dx, dz] = [to[0] - from[0], to[2] - from[2]];
    const length = Math.hypot(dx, dz);
    const [wx, wz] = [dx / length, dz / length];
    /** Share of the way from `from` to `to`, and the height of the roadway there. */
    const alongOf = (x: number, z: number): number => Math.min(1, Math.max(0, ((x - from[0]) * wx + (z - from[2]) * wz) / length));
    const roadAt = (part: number): number => from[1] + (to[1] - from[1]) * part;

    const puffs = Math.max(2, Math.round(length / 12));
    for (let k = 0; k < puffs; k++) {
      const part = (k + 0.5) / puffs;
      const [x, z] = [from[0] + dx * part, from[2] + dz * part];
      const bed = ground(x, z);
      // Over water the dust is where it breaks; on land it rolls out from where it comes down
      const y = water !== null && bed < water ? roadAt(part) : bed;
      particles?.emit(COLLAPSE_DUST, x, y, z, { scale: Math.min(2, Math.max(0.5, width / 7)) });
    }

    for (const { piece, body } of piecesOf(look)) {
      const part = alongOf(body.x, body.z);
      const under = ground(body.x, body.z);
      const [low, top] = [body.y - body.hy, body.y + body.hy];
      // Footings buried out of sight
      if (top < under) continue;
      body.firm = 0.7;
      const stuck = low <= under && top < roadAt(part) - thickness - 0.3;
      // 0 in the middle of the span, 1 at its ends
      const out = Math.abs(part - 0.5) * 2;
      const tip = (part < 0.5 ? 1 : -1) * (0.5 + this.random()) * (1 - out * 0.5);
      body.wx = wz * tip + (this.random() - 0.5) * 0.4;
      body.wz = -wx * tip + (this.random() - 0.5) * 0.4;
      body.vx = (this.random() - 0.5) * 1.2;
      body.vz = (this.random() - 0.5) * 1.2;
      const r = this.add(look, piece, body, out * 0.7 + this.random() * 0.25, solids);
      r.level = level;
      r.stuck = stuck;
      r.wet = water !== null && body.y < water;
    }
  }

  private add(from: BrokenStructure, piece: number, body: LooseBody, wait: number, solids: Solids): Rubble {
    if (this.rubble.length >= MAX_RUBBLE) solids.remove(this.rubble.shift()!.body);
    const r: Rubble = { from, piece, body, wait, age: 0, life: LIFE[0] + this.random() * (LIFE[1] - LIFE[0]) };
    this.rubble.push(r);
    return r;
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

/** Whether an explosion is going off where `where` says, given where it is. */
function explodedAt(vfx: Float32Array, vfxCount: number, where: (x: number, z: number) => [number, number]): boolean {
  for (let i = 0; i < vfxCount; i++) {
    const o = i * VFX_STRIDE_FLOATS;
    if (Math.round(vfx[o + 11]!) !== VFX_EXPLOSION) continue;
    const [x, z] = where(vfx[o]!, vfx[o + 2]!);
    if (Math.abs(vfx[o]! - x) < SAME_PLACE && Math.abs(vfx[o + 2]! - z) < SAME_PLACE) return true;
  }
  return false;
}

/** The point along the middle of a bridge nearest to `(x, z)`. */
function nearestOn({ from, to }: BridgeSpan, x: number, z: number): [number, number] {
  const [dx, dz] = [to[0] - from[0], to[2] - from[2]];
  const part = Math.min(1, Math.max(0, ((x - from[0]) * dx + (z - from[2]) * dz) / (dx * dx + dz * dz)));
  return [from[0] + dx * part, from[2] + dz * part];
}

/** Each piece of `look` as a loose body, where it was as part of the whole. */
function piecesOf(look: BrokenStructure): Array<{ piece: number; body: LooseBody }> {
  const yawed = [0, Math.sin(look.yaw / 2), 0, Math.cos(look.yaw / 2)] as const;
  const turn = look.turn ? thenTurn(yawed, look.turn) : yawed;
  return look.pieces.map((shape, piece) => {
    const local = [0, 1, 2].map((a) => shape.centre[a]! * look.scale[a]!) as [number, number, number];
    const size = [0, 1, 2].map((a) => shape.size[a]! * look.scale[a]!) as [number, number, number];
    const [x, y, z] = turned(local, turn);
    return { piece, body: looseBody(look.x + x, look.y + y, look.z + z, ...size, turn) };
  });
}

/** A piece under water: it splashes as it breaks the surface, and the water slows it from then on. */
function sinking(r: Rubble, dt: number, water: number, particles?: VisualParticleSystem): void {
  const b = r.body;
  let keep = Math.exp(-WATER_DRAG_PER_SEC * dt);
  if (!r.wet) {
    r.wet = true;
    keep = WATER_ENTRY;
    particles?.emit(SPLASH, b.x, water, b.z, { scale: Math.min(2, Math.max(0.5, Math.max(b.hx, b.hz))) });
  }
  b.vx *= keep;
  b.vy *= keep;
  b.vz *= keep;
  b.wx *= keep;
  b.wy *= keep;
  b.wz *= keep;
}

/** `v` turned by the unit quaternion `q`. */
function turned([x, y, z]: readonly [number, number, number], [qx, qy, qz, qw]: readonly [number, number, number, number]): [number, number, number] {
  const sx = 2 * (qy * z - qz * y);
  const sy = 2 * (qz * x - qx * z);
  const sz = 2 * (qx * y - qy * x);
  return [x + sx * qw + qy * sz - qz * sy, y + sy * qw + qz * sx - qx * sz, z + sz * qw + qx * sy - qy * sx];
}
