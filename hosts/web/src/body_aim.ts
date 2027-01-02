// Turns the body of a unit that cannot turn a turret towards what it aims at, while it stands still.
// Applied once to each packet's units, before anything reads them, so that every level of detail,
// the shadows and the body it leaves behind all face the same way.

import { FLAG_MOVING } from './clips';
import { SLOT_TAGS, unitSlotTag } from './unit_interp';

/** Radians a body turns in one tick: about 700 degrees a second at 30 ticks a second. */
export const BODY_TURN_PER_TICK = 0.4;

const COL_YAW = 3;
const COL_MESH = 11;
const COL_FLAGS = 15;
const COL_TURRET_YAW = 16;

/** A tick no battle has. */
const NEVER = -2;

const wrap = (angle: number): number => Math.atan2(Math.sin(angle), Math.cos(angle));

export class BodyAim {
  /** Per slot tag: how far the body is turned from the simulation's yaw. */
  private readonly offset = new Float32Array(SLOT_TAGS);
  /** Per slot tag: the tick it was last seen in. */
  private readonly seen = new Float64Array(SLOT_TAGS).fill(NEVER);
  private tick = -1;
  private previousTick = -1;

  /**
   * Rewrites the yaw of `count` units of simulation tick `tick`. `turnsWholeBody` says which mesh
   * codes have a skeleton and no turret bone; other units are left as they are.
   */
  public apply(units: Float32Array, count: number, stride: number, tick: number, turnsWholeBody: (meshCode: number) => boolean): void {
    if (stride <= COL_TURRET_YAW) return;
    // A packet without a new tick shows the same turn again.
    if (tick !== this.tick) {
      this.previousTick = this.tick;
      this.tick = tick;
    }
    const step = Math.min(8, Math.max(1, this.tick - this.previousTick)) * BODY_TURN_PER_TICK;
    for (let i = 0; i < count; i++) {
      const at = i * stride;
      const slot = unitSlotTag(units[at + COL_FLAGS]!);
      if (slot === 0 || !turnsWholeBody(Math.round(units[at + COL_MESH]!))) continue;
      const yaw = units[at + COL_YAW]!;
      const standing = (Math.round(units[at + COL_FLAGS]!) & FLAG_MOVING) === 0;
      const wanted = standing ? wrap(units[at + COL_TURRET_YAW]! - yaw) : 0;
      if (this.seen[slot] !== this.tick) {
        // A unit that was not there a tick ago is shown as it would stand, without turning into it.
        if (this.seen[slot] !== this.previousTick) this.offset[slot] = wanted;
        else this.offset[slot] = wrap(this.offset[slot]! + Math.max(-step, Math.min(step, wrap(wanted - this.offset[slot]!))));
        this.seen[slot] = this.tick;
      }
      if (this.offset[slot] !== 0) units[at + COL_YAW] = wrap(yaw + this.offset[slot]!);
    }
  }

  /** Forgets every unit, for a battle that was replaced. */
  public reset(): void {
    this.seen.fill(NEVER);
    this.offset.fill(0);
    this.tick = this.previousTick = -1;
  }
}
