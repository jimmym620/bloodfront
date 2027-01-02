// Draws units between simulation ticks. The battle steps at 30 Hz or slower; `UnitInterpolator` keeps
// the last two ticks by unit slot, and `interpolatePose` places a unit between them. No DOM access and
// no allocation after construction.

/** Where the flags float holds the unit's slot tag (`UNIT_SLOT_*` in `engine/render/frame.blood`). */
const UNIT_SLOT_SHIFT = 8;
const UNIT_SLOT_MASK = 0xffff;
export const SLOT_TAGS = UNIT_SLOT_MASK + 1;

/** Columns of a render unit. */
const COL_YAW = 3;
const COL_MESH = 11;
const COL_FLAGS = 15;
const COL_TURRET_YAW = 16;
export const COL_LEAN_X = 20;
export const COL_LEAN_Z = 21;

/** Ticks further apart than this are a fast-forward, which units do not glide through. */
const MAX_GLIDE_TICKS = 6;
/** A unit that moved further than 18 m in one step was teleported, or its slot has a new owner. */
const MAX_JUMP_SQ = 18 * 18;
/** Asymmetric jitter-buffer smoothing: widens quickly on slowdowns, tightens gently on recovery. */
const PACE_UP_WEIGHT = 0.40;
const PACE_DOWN_WEIGHT = 0.12;
/** From here on a unit is drawn exactly where the latest tick put it. */
const SETTLED_ALPHA = 0.999;

/** Poses at one tick, indexed by slot tag. An entry is valid if its `stamp` is the tick's epoch. */
export interface UnitBank {
  stamp: Uint32Array;
  x: Float32Array;
  y: Float32Array;
  z: Float32Array;
  yaw: Float32Array;
  turret: Float32Array;
  leanX: Float32Array;
  leanZ: Float32Array;
  mesh: Uint16Array;
}

/** The tick units are coming from, and how far they are (`0..1`) on the way to the latest one. */
export interface UnitInterpView {
  prev: UnitBank;
  prevEpoch: number;
  alpha: number;
}

function createBank(): UnitBank {
  return {
    stamp: new Uint32Array(SLOT_TAGS),
    x: new Float32Array(SLOT_TAGS),
    y: new Float32Array(SLOT_TAGS),
    z: new Float32Array(SLOT_TAGS),
    yaw: new Float32Array(SLOT_TAGS),
    turret: new Float32Array(SLOT_TAGS),
    leanX: new Float32Array(SLOT_TAGS),
    leanZ: new Float32Array(SLOT_TAGS),
    mesh: new Uint16Array(SLOT_TAGS),
  };
}

/** The slot tag in a unit's flags float: 0 if the simulation build predates tags. */
export function unitSlotTag(flags: number): number {
  return (Math.round(flags) >>> UNIT_SLOT_SHIFT) & UNIT_SLOT_MASK;
}

/** Interpolates between two angles in radians the short way round. */
export function lerpAngle(prev: number, curr: number, alpha: number): number {
  let delta = curr - prev;
  if (delta > Math.PI || delta < -Math.PI) delta -= 2 * Math.PI * Math.round(delta / (2 * Math.PI));
  return prev + delta * alpha;
}

/**
 * Writes the start-of-glide pose `[px, py, pz, pyaw, pturret, pleanX, pleanZ, 0]` for GPU-side interpolation
 * into `out[at..at+8]`. Falls back to the current pose for new, mesh-changed, or teleported units.
 */
export function resolvePrevPose(
  view: UnitInterpView | null,
  slotTag: number,
  meshCode: number,
  currX: number,
  currY: number,
  currZ: number,
  currYaw: number,
  currTurret: number,
  currLeanX: number,
  currLeanZ: number,
  out: Float32Array,
  at: number,
): void {
  if (view && slotTag !== 0 && view.prev.stamp[slotTag] === view.prevEpoch && view.prev.mesh[slotTag] === meshCode) {
    const px = view.prev.x[slotTag]!;
    const pz = view.prev.z[slotTag]!;
    const dx = currX - px;
    const dz = currZ - pz;
    if (dx * dx + dz * dz <= MAX_JUMP_SQ) {
      out[at] = px;
      out[at + 1] = view.prev.y[slotTag]!;
      out[at + 2] = pz;
      out[at + 3] = view.prev.yaw[slotTag]!;
      out[at + 4] = view.prev.turret[slotTag]!;
      out[at + 5] = view.prev.leanX[slotTag]!;
      out[at + 6] = view.prev.leanZ[slotTag]!;
      out[at + 7] = 0;
      return;
    }
  }
  out[at] = currX;
  out[at + 1] = currY;
  out[at + 2] = currZ;
  out[at + 3] = currYaw;
  out[at + 4] = currTurret;
  out[at + 5] = currLeanX;
  out[at + 6] = currLeanZ;
  out[at + 7] = 0;
}

/**
 * Moves the pose at `pose[at]`, `[x, y, z, yaw, -, -, -, turretYaw]` as in a packed unit, from the
 * latest tick back towards the previous one. Leaves it alone if the unit was not there then.
 */
export function interpolatePose(
  view: UnitInterpView,
  slotTag: number,
  meshCode: number,
  pose: Float32Array,
  at: number,
): void {
  const { prev, alpha } = view;
  if (slotTag === 0 || prev.stamp[slotTag] !== view.prevEpoch || prev.mesh[slotTag] !== meshCode) return;
  const px = prev.x[slotTag]!;
  const pz = prev.z[slotTag]!;
  const dx = pose[at]! - px;
  const dz = pose[at + 2]! - pz;
  if (dx * dx + dz * dz > MAX_JUMP_SQ) return;
  const py = prev.y[slotTag]!;
  pose[at] = px + dx * alpha;
  pose[at + 1] = py + (pose[at + 1]! - py) * alpha;
  pose[at + 2] = pz + dz * alpha;
  pose[at + 3] = lerpAngle(prev.yaw[slotTag]!, pose[at + 3]!, alpha);
  pose[at + 7] = lerpAngle(prev.turret[slotTag]!, pose[at + 7]!, alpha);
}

/** Places units between ticks, so that they move smoothly at any frame rate. */
export class UnitInterpolator {
  /** Time units take to glide from the previous tick to the latest one. */
  public intervalMs = 0;

  private prev = createBank();
  private curr = createBank();
  /** Only ever counts up, which invalidates old entries without clearing them. */
  private epoch = 0;
  /** Epoch of `prev`, or 0 while there is no tick to come from. */
  private prevEpoch = 0;
  /** Monotonic version bumped whenever a new tick is ingested or `reset()` is called. */
  private version = 0;
  private lastTick = -1;
  private currArrivalMs = 0;
  /** Average of how long ticks take to arrive, relative to how long they should. */
  private pace = 1;
  private readonly view: UnitInterpView = { prev: this.prev, prevEpoch: 0, alpha: 1 };
  private readonly sample = new Float32Array(8);

  /**
   * Takes in the units of simulation tick `tick`, first seen at `nowMs`. Call it every frame: it does
   * nothing for a tick it already has. `expectedTickMs` is the real time a tick lasts at this speed.
   */
  public ingest(
    units: Float32Array,
    count: number,
    stride: number,
    tick: number,
    nowMs: number,
    expectedTickMs: number,
  ): void {
    if (tick === this.lastTick) return;
    const deltaTicks = tick - this.lastTick;
    if (this.lastTick < 0 || deltaTicks < 0 || deltaTicks > MAX_GLIDE_TICKS) {
      this.prevEpoch = 0;
      this.pace = 1;
      this.intervalMs = expectedTickMs;
    } else {
      // Bake where units were visually drawn at this instant so an early tick never snaps forward.
      const prevAlpha = this.alpha(nowMs, false);
      if (this.prevEpoch !== 0 && prevAlpha < SETTLED_ALPHA) {
        this.bakeCurrentVisualPose(units, count, stride, prevAlpha);
      }
      const arrived = this.curr;
      this.curr = this.prev;
      this.prev = arrived;
      this.prevEpoch = this.epoch;
      // Packets hold varying numbers of ticks and the speed can change, so average the pace, not the time.
      const spanMs = deltaTicks * expectedTickMs;
      const minMs = spanMs * 0.92;
      const maxMs = Math.max(spanMs * 4, 250);
      const measuredMs = Math.min(maxMs, Math.max(minMs, nowMs - this.currArrivalMs));
      const measuredPace = measuredMs / spanMs;
      const weight = measuredPace > this.pace ? PACE_UP_WEIGHT : PACE_DOWN_WEIGHT;
      this.pace += (measuredPace - this.pace) * weight;
      this.intervalMs = Math.min(maxMs, Math.max(minMs, spanMs * this.pace));
    }
    this.lastTick = tick;
    this.currArrivalMs = nowMs;
    this.advanceEpoch();
    this.store(units, count, stride);
    this.version = (this.version + 1) >>> 0;
  }

  /** Monotonic tick version for skipping redundant per-frame unit packing on the GPU path. */
  public get tickVersion(): number {
    return this.version;
  }

  /** How far units are from the previous tick (0) to the latest (1); 1 when there is nothing to glide. */
  public alpha(nowMs: number, paused: boolean): number {
    if (paused || this.prevEpoch === 0 || this.intervalMs <= 0) return 1;
    return Math.min(1, Math.max(0, (nowMs - this.currArrivalMs) / this.intervalMs));
  }

  /** What `UnitPacker.pack` needs to draw at `alpha`, or `null` to draw the latest tick. Reused. */
  public packView(alpha: number): UnitInterpView | null {
    if (this.prevEpoch === 0 || alpha >= SETTLED_ALPHA) return null;
    this.view.prev = this.prev;
    this.view.prevEpoch = this.prevEpoch;
    this.view.alpha = alpha;
    return this.view;
  }

  /** Pose `[x, y, z, yaw, ...]` of the unit at `units[at]` as drawn with `view`. Reused. */
  public sampleUnit(units: Float32Array, at: number, view: UnitInterpView | null): Float32Array {
    const pose = this.sample;
    for (let i = 0; i <= COL_YAW; i++) pose[i] = units[at + i]!;
    pose[7] = units[at + COL_TURRET_YAW]!;
    if (view) interpolatePose(view, unitSlotTag(units[at + COL_FLAGS]!), Math.round(units[at + COL_MESH]!), pose, 0);
    return pose;
  }

  /** Forgets all ticks, so the next one shows at once. */
  public reset(): void {
    this.lastTick = -1;
    this.prevEpoch = 0;
    this.version = (this.version + 1) >>> 0;
  }

  private advanceEpoch(): void {
    this.epoch = (this.epoch + 1) >>> 0;
    if (this.epoch !== 0) return;
    this.prev.stamp.fill(0);
    this.curr.stamp.fill(0);
    this.prevEpoch = 0;
    this.epoch = 1;
  }

  /**
   * Bakes each unit's currently displayed pose into `curr` right before `curr` becomes `prev`,
   * keeping motion C0-continuous (zero forward snaps) when ticks arrive before `alpha` reaches 1.
   */
  private bakeCurrentVisualPose(units: Float32Array, count: number, stride: number, alpha: number): void {
    const prev = this.prev;
    const curr = this.curr;
    const prevEpoch = this.prevEpoch;
    const currEpoch = this.epoch;
    for (let i = 0, s = 0; i < count; i++, s += stride) {
      const tag = unitSlotTag(units[s + COL_FLAGS]!);
      if (tag === 0) continue;
      if (curr.stamp[tag] !== currEpoch || prev.stamp[tag] !== prevEpoch || prev.mesh[tag] !== curr.mesh[tag]) {
        continue;
      }
      const px = prev.x[tag]!;
      const pz = prev.z[tag]!;
      const dx = curr.x[tag]! - px;
      const dz = curr.z[tag]! - pz;
      if (dx * dx + dz * dz > MAX_JUMP_SQ) continue;
      const py = prev.y[tag]!;
      curr.x[tag] = px + dx * alpha;
      curr.y[tag] = py + (curr.y[tag]! - py) * alpha;
      curr.z[tag] = pz + dz * alpha;
      curr.yaw[tag] = lerpAngle(prev.yaw[tag]!, curr.yaw[tag]!, alpha);
      curr.turret[tag] = lerpAngle(prev.turret[tag]!, curr.turret[tag]!, alpha);
      curr.leanX[tag] = prev.leanX[tag]! + (curr.leanX[tag]! - prev.leanX[tag]!) * alpha;
      curr.leanZ[tag] = prev.leanZ[tag]! + (curr.leanZ[tag]! - prev.leanZ[tag]!) * alpha;
    }
  }

  private store(units: Float32Array, count: number, stride: number): void {
    const { stamp, x, y, z, yaw, turret, leanX, leanZ, mesh } = this.curr;
    const epoch = this.epoch;
    const turretColumn = stride > COL_TURRET_YAW ? COL_TURRET_YAW : COL_YAW;
    const leans = stride > COL_LEAN_Z;
    for (let i = 0, s = 0; i < count; i++, s += stride) {
      const tag = unitSlotTag(units[s + COL_FLAGS]!);
      if (tag === 0) continue;
      stamp[tag] = epoch;
      x[tag] = units[s]!;
      y[tag] = units[s + 1]!;
      z[tag] = units[s + 2]!;
      yaw[tag] = units[s + COL_YAW]!;
      turret[tag] = units[s + turretColumn]!;
      leanX[tag] = leans ? units[s + COL_LEAN_X]! : 0;
      leanZ[tag] = leans ? units[s + COL_LEAN_Z]! : 0;
      mesh[tag] = Math.round(units[s + COL_MESH]!);
    }
  }
}
