// Loose things that are only looked at: wrecks, bodies and pieces of buildings. Each is a box that
// flies, tumbles over the ground and comes to rest. They touch the ground, not each other, and the
// simulation knows nothing of them.

export type GroundHeight = (x: number, z: number) => number;

export interface LooseBody {
  /** Its middle. */
  x: number;
  y: number;
  z: number;
  /** Half its size along its own axes. */
  readonly hx: number;
  readonly hy: number;
  readonly hz: number;
  /** How it lies: unit quaternion. */
  readonly turn: [number, number, number, number];
  /** Metres per second, and radians per second about each world axis. */
  vx: number;
  vy: number;
  vz: number;
  wx: number;
  wy: number;
  wz: number;
  /** Lies still, and costs next to nothing until something moves it or the ground under it. */
  resting: boolean;
  /** Seconds it has hardly moved. */
  still: number;
  /** Seconds it has touched the ground. */
  grounded: number;
  /** Height of the ground under it when it came to rest. */
  restedOn: number;
}

/** A burst that throws what is near: where, and how far it reaches, in metres. */
export interface Blast {
  x: number;
  y: number;
  z: number;
  radius: number;
}

const GRAVITY = 9.81;
const STEP = 1 / 60;
/** Most steps a frame, so that a long frame does not make the next one longer. */
const MAX_STEPS = 8;
const FRICTION = 0.65;
/** Share of the speed of a hard landing it bounces back with. */
const BOUNCE = 0.22;
const BOUNCE_ABOVE = 1.5;
/** How fast it is pushed out of the ground, per metre it is in it, and at most. */
const PUSH_OUT = 8;
const MAX_PUSH_OUT = 2;
const CONTACT_ROUNDS = 3;
const SPIN_KEPT_PER_SEC = 0.55;
/** Slower than this for `SLEEP_AFTER` seconds and it lies still. */
const SLEEP_SPEED = 0.25;
const SLEEP_AFTER = 0.3;
/** One that rocks on and on is put to rest. */
const SETTLE_WITHIN = 8;
const MAX_SPIN = 12;
const MAX_SPEED = 45;
/** Ground that sank or rose by this much under a body at rest sets it moving. */
const WAKE_RISE = 0.06;

/** `a` then `b`, as quaternions. */
export function thenTurn(
  a: readonly [number, number, number, number],
  b: readonly [number, number, number, number],
): [number, number, number, number] {
  return [
    b[3] * a[0] + b[0] * a[3] + b[1] * a[2] - b[2] * a[1],
    b[3] * a[1] - b[0] * a[2] + b[1] * a[3] + b[2] * a[0],
    b[3] * a[2] + b[0] * a[1] - b[1] * a[0] + b[2] * a[3],
    b[3] * a[3] - b[0] * a[0] - b[1] * a[1] - b[2] * a[2],
  ];
}

/** The world axes of something turned by `q`: nine numbers, its x axis first. */
function axesOf(q: readonly [number, number, number, number], out: Float64Array): Float64Array {
  const [x, y, z, w] = q;
  out[0] = 1 - 2 * (y * y + z * z);
  out[1] = 2 * (x * y + w * z);
  out[2] = 2 * (x * z - w * y);
  out[3] = 2 * (x * y - w * z);
  out[4] = 1 - 2 * (x * x + z * z);
  out[5] = 2 * (y * z + w * x);
  out[6] = 2 * (x * z + w * y);
  out[7] = 2 * (y * z - w * x);
  out[8] = 1 - 2 * (x * x + y * y);
  return out;
}

/** A body of this size with its middle at the point, about to fall. */
export function looseBody(
  x: number, y: number, z: number,
  sx: number, sy: number, sz: number,
  turn: readonly [number, number, number, number],
): LooseBody {
  return {
    x, y, z,
    hx: Math.max(0.05, sx / 2), hy: Math.max(0.05, sy / 2), hz: Math.max(0.05, sz / 2),
    turn: [...turn],
    vx: 0, vy: 0, vz: 0, wx: 0, wy: 0, wz: 0,
    resting: false, still: 0, grounded: 0, restedOn: 0,
  };
}

/**
 * Throws a body away from a blast and sets it spinning: light ones far, a tank hardly off the ground.
 * `random` gives numbers from 0 to 1.
 */
export function throwBody(b: LooseBody, blast: Blast, random: () => number): void {
  const dx = b.x - blast.x;
  const dy = b.y - blast.y;
  const dz = b.z - blast.z;
  const reach = blast.radius * 1.4;
  const distance = Math.hypot(dx, dy, dz);
  if (distance >= reach) return;
  // The square root of the volume would be too kind to tanks, the volume itself too hard on them.
  const weight = Math.max(0.6, (8 * b.hx * b.hy * b.hz) ** 0.4);
  const speed = ((1 - distance / reach) * (3.5 + 1.1 * Math.min(blast.radius, 9))) / weight;
  const flat = Math.hypot(dx, dz);
  // Right above the blast there is no way out but up.
  const away = Math.min(1, flat / 0.8);
  const ox = flat > 1e-3 ? (dx / flat) * away : 0;
  const oz = flat > 1e-3 ? (dz / flat) * away : 0;
  b.vx += ox * speed;
  b.vz += oz * speed;
  b.vy += speed * 0.8;
  // It tips over the way it flies, never quite straight.
  const spin = speed / Math.max(0.5, b.hy + Math.min(b.hx, b.hz));
  b.wx += (oz + (random() - 0.5) * 0.7) * spin * 0.7;
  b.wz += (-ox + (random() - 0.5) * 0.7) * spin * 0.7;
  b.wy += (random() - 0.5) * spin;
  wake(b);
}

function wake(b: LooseBody): void {
  b.resting = false;
  b.still = 0;
  b.grounded = 0;
}

const axes = new Float64Array(9);

/** Turns `(x, y, z)` by what an impulse there does to the spin: the inverse of the body's inertia. */
function spinFrom(x: number, y: number, z: number, ix: number, iy: number, iz: number, out: Float64Array): void {
  const a = (axes[0]! * x + axes[1]! * y + axes[2]! * z) * ix;
  const b = (axes[3]! * x + axes[4]! * y + axes[5]! * z) * iy;
  const c = (axes[6]! * x + axes[7]! * y + axes[8]! * z) * iz;
  out[0] = axes[0]! * a + axes[3]! * b + axes[6]! * c;
  out[1] = axes[1]! * a + axes[4]! * b + axes[7]! * c;
  out[2] = axes[2]! * a + axes[5]! * b + axes[8]! * c;
}

const spun = new Float64Array(3);
/** Corners in the ground this step: where from the middle, the way out of the ground, how deep, how hard it landed. */
const contacts = new Float64Array(8 * 8);

/** Moves a body on by `dt` seconds. */
export function stepBody(b: LooseBody, dt: number, ground: GroundHeight): void {
  if (b.resting) {
    if (Math.abs(ground(b.x, b.z) - b.restedOn) < WAKE_RISE) return;
    wake(b);
  }
  const steps = Math.min(MAX_STEPS, Math.ceil(dt / STEP - 1e-6));
  for (let s = 0; s < steps && !b.resting; s++) substep(b, Math.min(STEP, dt / steps), ground);
}

function substep(b: LooseBody, h: number, ground: GroundHeight): void {
  b.vy -= GRAVITY * h;
  const speed = Math.hypot(b.vx, b.vy, b.vz);
  if (speed > MAX_SPEED) {
    b.vx *= MAX_SPEED / speed;
    b.vy *= MAX_SPEED / speed;
    b.vz *= MAX_SPEED / speed;
  }
  const spin = Math.hypot(b.wx, b.wy, b.wz);
  const kept = SPIN_KEPT_PER_SEC ** h * Math.min(1, MAX_SPIN / Math.max(spin, 1e-9));
  b.wx *= kept;
  b.wy *= kept;
  b.wz *= kept;

  axesOf(b.turn, axes);
  const { hx, hy, hz } = b;
  const ix = 3 / (hy * hy + hz * hz);
  const iy = 3 / (hx * hx + hz * hz);
  const iz = 3 / (hx * hx + hy * hy);

  let touching = 0;
  // No corner is further from the middle than this.
  const around = Math.hypot(hx, hy, hz);
  const near = b.y - around < ground(b.x, b.z) + around;
  for (let k = 0; near && k < 8; k++) {
    const lx = k & 1 ? hx : -hx;
    const ly = k & 2 ? hy : -hy;
    const lz = k & 4 ? hz : -hz;
    const rx = axes[0]! * lx + axes[3]! * ly + axes[6]! * lz;
    const ry = axes[1]! * lx + axes[4]! * ly + axes[7]! * lz;
    const rz = axes[2]! * lx + axes[5]! * ly + axes[8]! * lz;
    const px = b.x + rx;
    const pz = b.z + rz;
    const top = ground(px, pz);
    const deep = top - (b.y + ry);
    if (!(deep > 0)) continue;
    const sx = (ground(px + 0.3, pz) - top) / 0.3;
    const sz = (ground(px, pz + 0.3) - top) / 0.3;
    const length = Math.hypot(sx, 1, sz);
    const c = touching++ * 8;
    contacts[c] = rx;
    contacts[c + 1] = ry;
    contacts[c + 2] = rz;
    contacts[c + 3] = -sx / length;
    contacts[c + 4] = 1 / length;
    contacts[c + 5] = -sz / length;
    contacts[c + 6] = deep / length;
    const nx = contacts[c + 3]!;
    const ny = contacts[c + 4]!;
    const nz = contacts[c + 5]!;
    const closing = nx * (b.vx + b.wy * rz - b.wz * ry) + ny * (b.vy + b.wz * rx - b.wx * rz) + nz * (b.vz + b.wx * ry - b.wy * rx);
    contacts[c + 7] = closing < -BOUNCE_ABOVE ? -closing * BOUNCE : 0;
  }

  for (let round = 0; round < CONTACT_ROUNDS; round++) {
    for (let k = 0; k < touching; k++) {
      const c = k * 8;
      const rx = contacts[c]!;
      const ry = contacts[c + 1]!;
      const rz = contacts[c + 2]!;
      const nx = contacts[c + 3]!;
      const ny = contacts[c + 4]!;
      const nz = contacts[c + 5]!;
      const ux = b.vx + b.wy * rz - b.wz * ry;
      const uy = b.vy + b.wz * rx - b.wx * rz;
      const uz = b.vz + b.wx * ry - b.wy * rx;
      const closing = ux * nx + uy * ny + uz * nz;
      const out = Math.max(contacts[c + 7]!, Math.min(MAX_PUSH_OUT, Math.max(0, contacts[c + 6]! - 0.01) * PUSH_OUT));
      if (closing >= out) continue;
      const push = (out - closing) / pull(rx, ry, rz, nx, ny, nz, ix, iy, iz);
      strike(b, rx, ry, rz, nx * push, ny * push, nz * push, ix, iy, iz);
      // Friction holds back what slides along the ground, as hard as it is pressed on it.
      const tx = ux - nx * closing;
      const ty = uy - ny * closing;
      const tz = uz - nz * closing;
      const sliding = Math.hypot(tx, ty, tz);
      if (sliding < 1e-6) continue;
      const ex = -tx / sliding;
      const ey = -ty / sliding;
      const ez = -tz / sliding;
      const hold = Math.min(push * FRICTION, sliding / pull(rx, ry, rz, ex, ey, ez, ix, iy, iz));
      strike(b, rx, ry, rz, ex * hold, ey * hold, ez * hold, ix, iy, iz);
    }
  }

  b.x += b.vx * h;
  b.y += b.vy * h;
  b.z += b.vz * h;
  const q = b.turn;
  const [qx, qy, qz, qw] = q;
  const half = h / 2;
  q[0] = qx + half * (b.wx * qw + b.wy * qz - b.wz * qy);
  q[1] = qy + half * (b.wy * qw + b.wz * qx - b.wx * qz);
  q[2] = qz + half * (b.wz * qw + b.wx * qy - b.wy * qx);
  q[3] = qw - half * (b.wx * qx + b.wy * qy + b.wz * qz);
  const length = Math.hypot(q[0], q[1], q[2], q[3]);
  for (let k = 0; k < 4; k++) q[k] = q[k]! / length;

  if (touching === 0) {
    b.still = 0;
    return;
  }
  b.grounded += h;
  const moving = Math.hypot(b.vx, b.vy, b.vz) + Math.hypot(b.wx, b.wy, b.wz) * Math.min(hx, hy, hz);
  b.still = moving < SLEEP_SPEED ? b.still + h : 0;
  if (b.still >= SLEEP_AFTER || b.grounded >= SETTLE_WITHIN) {
    b.resting = true;
    b.vx = b.vy = b.vz = b.wx = b.wy = b.wz = 0;
    b.restedOn = ground(b.x, b.z);
  }
}

/** Speed a unit impulse along `(nx, ny, nz)` gives the point it acts on. */
function pull(rx: number, ry: number, rz: number, nx: number, ny: number, nz: number, ix: number, iy: number, iz: number): number {
  spinFrom(ry * nz - rz * ny, rz * nx - rx * nz, rx * ny - ry * nx, ix, iy, iz, spun);
  return 1
    + nx * (spun[1]! * rz - spun[2]! * ry)
    + ny * (spun[2]! * rx - spun[0]! * rz)
    + nz * (spun[0]! * ry - spun[1]! * rx);
}

function strike(b: LooseBody, rx: number, ry: number, rz: number, jx: number, jy: number, jz: number, ix: number, iy: number, iz: number): void {
  b.vx += jx;
  b.vy += jy;
  b.vz += jz;
  spinFrom(ry * jz - rz * jy, rz * jx - rx * jz, rx * jy - ry * jx, ix, iy, iz, spun);
  b.wx += spun[0]!;
  b.wy += spun[1]!;
  b.wz += spun[2]!;
}

/** Where the middle of its underside is: the origin of a unit's mesh. */
export function footOf(b: LooseBody): [number, number, number] {
  axesOf(b.turn, axes);
  return [b.x - axes[3]! * b.hy, b.y - axes[4]! * b.hy, b.z - axes[5]! * b.hy];
}

/** How tall it stands as it lies now. */
export function heightOf(b: LooseBody): number {
  axesOf(b.turn, axes);
  return 2 * (Math.abs(axes[1]!) * b.hx + Math.abs(axes[4]!) * b.hy + Math.abs(axes[7]!) * b.hz);
}
