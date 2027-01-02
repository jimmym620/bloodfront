// What loose bodies bump into besides the ground: buildings, and other bodies that lie still.

import { axesOf, wake, type LooseBody } from './bodies';
import { OBSTACLE_STRIDE_FLOATS, boxFallen } from './wasm';

const CELL = 4;
/** How far apart two bodies may be for one to be thought to hold up the other. */
const TOUCHING = 0.15;

/** A box that stays where it is. */
export interface Solid {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly hx: number;
  readonly hy: number;
  readonly hz: number;
  /** Its own axes in the world: nine numbers, its x axis first. */
  readonly axes: Float64Array;
  /** No corner is further from its middle than this. */
  readonly radius: number;
  /** The body lying there, or null for a building. */
  readonly body: LooseBody | null;
  /** The last search that found it, as it is listed in every cell it reaches into. */
  seen: number;
}

/**
 * The buildings and resting bodies of a battlefield, by where they are. Share one between
 * `WreckManager.step` and `CollapseManager.step`, so that wrecks lie on rubble and rubble on wrecks.
 */
export class Solids {
  private readonly cells = new Map<number, Solid[]>();
  private readonly bodies = new Map<LooseBody, Solid>();
  private buildings = new Map<string, Solid>();
  private slabs: Solid[] = [];
  private search = 0;

  /** Forgets the bodies: call it along with `clear` of whatever tracks them here. */
  public clear(): void {
    for (const solid of this.bodies.values()) this.leave(solid);
    this.bodies.clear();
  }

  /** Takes the boxes given to `renderer.uploadObstacles`, whenever they change. */
  public setBuildings(boxes: Float32Array): void {
    const now = new Map<string, Solid>();
    for (let o = 0; o + OBSTACLE_STRIDE_FLOATS <= boxes.length; o += OBSTACLE_STRIDE_FLOATS) {
      const key = boxes.subarray(o, o + 6).join();
      if (now.has(key) || boxFallen(boxes, o)) continue;
      let solid = this.buildings.get(key);
      if (!solid) {
        const [hx, hy, hz] = [boxes[o + 3]! / 2, boxes[o + 4]! / 2, boxes[o + 5]! / 2];
        solid = {
          x: boxes[o]!, y: boxes[o + 1]!, z: boxes[o + 2]!, hx, hy, hz,
          axes: new Float64Array([1, 0, 0, 0, 1, 0, 0, 0, 1]), radius: Math.hypot(hx, hy, hz), body: null, seen: 0,
        };
        this.enter(solid);
      }
      now.set(key, solid);
    }
    for (const [key, solid] of this.buildings) {
      if (now.has(key)) continue;
      this.leave(solid);
      this.wakeOn(solid);
    }
    this.buildings = now;
  }

  /** Takes the roadways of the bridges that stand, whenever they change. */
  public setSlabs(slabs: readonly Pick<LooseBody, 'x' | 'y' | 'z' | 'hx' | 'hy' | 'hz' | 'turn'>[]): void {
    const gone = this.slabs;
    for (const solid of gone) this.leave(solid);
    this.slabs = slabs.map(({ turn, ...box }) => ({
      ...box, axes: axesOf(turn, new Float64Array(9)), radius: Math.hypot(box.hx, box.hy, box.hz), body: null, seen: 0,
    }));
    for (const solid of this.slabs) this.enter(solid);
    for (const solid of gone) this.wakeOn(solid);
  }

  /** Call it after `stepBody` for a body others may land on: it is in the way while it lies still. */
  public track(body: LooseBody): void {
    const was = this.bodies.get(body);
    if (body.resting === (was !== undefined)) return;
    if (was) return this.remove(body);
    const { x, y, z } = body;
    const [hx, hy, hz] = [body.hx * body.firm, body.hy * body.firm, body.hz * body.firm];
    const solid: Solid = { x, y, z, hx, hy, hz, axes: axesOf(body.turn, new Float64Array(9)), radius: Math.hypot(hx, hy, hz), body, seen: 0 };
    this.bodies.set(body, solid);
    this.enter(solid);
  }

  /** Call it for a tracked body that is gone. What lay on it falls. */
  public remove(body: LooseBody): void {
    const solid = this.bodies.get(body);
    if (!solid) return;
    this.bodies.delete(body);
    this.leave(solid);
    this.wakeOn(solid);
  }

  /** Lists in `out` what may be within `reach` of the point across the ground. */
  public near(x: number, z: number, reach: number, out: Solid[]): Solid[] {
    out.length = 0;
    if (this.cells.size === 0) return out;
    const round = ++this.search;
    for (let cz = Math.floor((z - reach) / CELL); cz <= Math.floor((z + reach) / CELL); cz++) {
      for (let cx = Math.floor((x - reach) / CELL); cx <= Math.floor((x + reach) / CELL); cx++) {
        const cell = this.cells.get(keyOf(cx, cz));
        if (!cell) continue;
        for (const solid of cell) {
          if (solid.seen === round) continue;
          solid.seen = round;
          out.push(solid);
        }
      }
    }
    return out;
  }

  private wakeOn(gone: Solid): void {
    for (const { body, x, y, z, radius } of this.near(gone.x, gone.z, gone.radius + TOUCHING, [])) {
      if (!body || y < gone.y) continue;
      if (Math.hypot(x - gone.x, y - gone.y, z - gone.z) < radius + gone.radius + TOUCHING) wake(body);
    }
  }

  private enter(solid: Solid): void {
    eachCell(solid, (key) => {
      const cell = this.cells.get(key);
      if (cell) cell.push(solid);
      else this.cells.set(key, [solid]);
    });
  }

  private leave(solid: Solid): void {
    eachCell(solid, (key) => {
      const cell = this.cells.get(key)!;
      if (cell.length === 1) this.cells.delete(key);
      else cell.splice(cell.indexOf(solid), 1);
    });
  }
}

function keyOf(cx: number, cz: number): number {
  return (cx + 0x8000) * 0x10000 + (cz + 0x8000);
}

function eachCell({ x, z, hx, hy, hz, axes }: Solid, visit: (key: number) => void): void {
  const wide = Math.abs(axes[0]!) * hx + Math.abs(axes[3]!) * hy + Math.abs(axes[6]!) * hz;
  const deep = Math.abs(axes[2]!) * hx + Math.abs(axes[5]!) * hy + Math.abs(axes[8]!) * hz;
  for (let cz = Math.floor((z - deep) / CELL); cz <= Math.floor((z + deep) / CELL); cz++) {
    for (let cx = Math.floor((x - wide) / CELL); cx <= Math.floor((x + wide) / CELL); cx++) visit(keyOf(cx, cz));
  }
}
