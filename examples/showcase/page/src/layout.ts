// Where things lie on the map, in metres. The heights come from the simulation; these numbers repeat
// `scenario.blood`, so that the paint and the scenery match the ground.

export const HALF = 240;
export const FORDS = [-117, 117] as const;
export const FORD_HALF_WIDTH = 42;
/** From the middle of the bridge to where its ramps meet the road. */
export const BRIDGE_END = 46;

export interface Spot {
  x: number;
  z: number;
  radius: number;
}

export const VILLAGE: Spot = { x: -95, z: 20, radius: 30 };
export const HAMLET: Spot = { x: 90, z: -30, radius: 24 };
/** The two hills and the groves by the river give cover; the others, beyond the fighting, only look good. */
export const WOODS: readonly Spot[] = [
  { x: 120, z: -130, radius: 45 },
  { x: -130, z: 140, radius: 45 },
  ...[-196, -78, 78, 196].flatMap((z) => [-28, 28].map((side) => ({ x: riverX(z) + side, z, radius: 12 }))),
  { x: 165, z: 75, radius: 26 },
  { x: -170, z: -35, radius: 22 },
];
export const FIELDS: readonly { x: number; z: number; w: number; d: number }[] = [
  { x: -120, z: -80, w: 50, d: 40 },
  { x: -60, z: 90, w: 50, d: 40 },
];
/** The road from the west rim to the east rim; the bridge is between the two middle points. */
export const ROAD: readonly (readonly [number, number])[] = [
  [-240, 40], [-160, 28], [-95, 14], [-60, 2], [-BRIDGE_END, 0], [BRIDGE_END, 0], [60, -3], [90, -12], [150, -18], [240, -30],
];
/** Tracks that lead to the fords. */
export const TRACKS: readonly (readonly (readonly [number, number])[])[] = [
  [[-150, 27], [-110, -45], [-60, -106], [-30, -117], [30, -117], [70, -95], [72, -6]],
  [[-95, 24], [-80, 70], [-40, 112], [-20, 117], [45, 117], [95, 90], [120, -15]],
];

export function riverX(z: number): number {
  const ease = Math.min(1, Math.max(0, (Math.abs(z) - 35) / 35));
  const bend = Math.min(1, Math.max(0, (Math.abs(z) - 165) / 75));
  return 16 * Math.sin(z / 75) * ease * ease * (3 - 2 * ease) + 90 * bend * bend * (3 - 2 * bend);
}

export function distanceToPath(path: readonly (readonly [number, number])[], x: number, z: number): number {
  let best = Infinity;
  for (let i = 1; i < path.length; i++) {
    const [ax, az] = path[i - 1]!;
    const [bx, bz] = path[i]!;
    const dx = bx - ax;
    const dz = bz - az;
    const t = Math.min(1, Math.max(0, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz)));
    best = Math.min(best, Math.hypot(x - ax - dx * t, z - az - dz * t));
  }
  return best;
}

export const smooth = (from: number, to: number, v: number): number => {
  const t = Math.min(1, Math.max(0, (v - from) / (to - from)));
  return t * t * (3 - 2 * t);
};

/** The same numbers every time, so that the valley always looks the same. */
export function random(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hash(x: number, z: number): number {
  let h = Math.imul(x, 374761393) + Math.imul(z, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** Smooth noise, 0 to 1, in patches about `size` metres across. */
export function noise(x: number, z: number, size: number): number {
  const gx = x / size;
  const gz = z / size;
  const x0 = Math.floor(gx);
  const z0 = Math.floor(gz);
  const fx = smooth(0, 1, gx - x0);
  const fz = smooth(0, 1, gz - z0);
  const a = hash(x0, z0) + (hash(x0 + 1, z0) - hash(x0, z0)) * fx;
  const b = hash(x0, z0 + 1) + (hash(x0 + 1, z0 + 1) - hash(x0, z0 + 1)) * fx;
  return a + (b - a) * fz;
}
