// Deterministic scatter of environment props (rocks and foliage) over a heightfield. No DOM or GPU
// access. Props are decoration only: the simulation does not know about them.

import { OBSTACLE_STRIDE_FLOATS } from './wasm';

/** Floats per prop instance: `[x, y, z, yaw, sx, sy, sz, colorTint]`. */
export const PROP_INSTANCE_FLOATS = 8;

/** Props scattered over a field. Graphics presets draw a share of each list. */
export const SCATTER_BOULDERS = 220;
export const SCATTER_FOLIAGE = 550;

/** Share of a boulder's height that is buried, so none hovers over a slope. */
const BOULDER_SINK = 0.22;
/** Clear ground kept between foliage and an obstacle, and above the waterline. */
const FOLIAGE_OBSTACLE_GAP = 1.5;
const FOLIAGE_SHORE_GAP = 0.35;
const MAX_TRIES_PER_PROP = 24;

export type PropKind = 'boulder' | 'foliage';

export interface PropField {
  /** Row-major heights, `gridWidth * gridDepth` of them. */
  heights: Float32Array;
  gridWidth: number;
  gridDepth: number;
  cellSize: number;
  originX: number;
  originZ: number;
  /** Ground below this height is under water; `-Infinity` for a dry field. */
  waterLevel: number;
  /** Boxes as `WasmSim.readObstacles` returns them: `[cx, cy, cz, sx, sy, sz, 0, 0]`. */
  obstacles: Float32Array;
}

export type PropSet = Record<PropKind, Float32Array>;

function clamp(x: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, x));
}

/** Bilinear ground height, clamped to the edge of the field. */
export function sampleFieldHeight(field: PropField, x: number, z: number): number {
  const { heights, gridWidth: w, gridDepth: d } = field;
  const gx = clamp((x - field.originX) / field.cellSize, 0, w - 1);
  const gz = clamp((z - field.originZ) / field.cellSize, 0, d - 1);
  const ix = Math.min(Math.floor(gx), w - 2);
  const iz = Math.min(Math.floor(gz), d - 2);
  const fx = gx - ix;
  const fz = gz - iz;
  const at = iz * w + ix;
  const near = heights[at]! * (1 - fx) + heights[at + 1]! * fx;
  const far = heights[at + w]! * (1 - fx) + heights[at + w + 1]! * fx;
  return near * (1 - fz) + far * fz;
}

/** Rise over run of the ground around a point. */
function fieldSlope(field: PropField, x: number, z: number): number {
  const e = field.cellSize;
  const dx = sampleFieldHeight(field, x + e, z) - sampleFieldHeight(field, x - e, z);
  const dz = sampleFieldHeight(field, x, z + e) - sampleFieldHeight(field, x, z - e);
  return Math.hypot(dx, dz) / (2 * e);
}

function touchesObstacle(obstacles: Float32Array, x: number, z: number, gap: number): boolean {
  for (let o = 0; o + OBSTACLE_STRIDE_FLOATS <= obstacles.length; o += OBSTACLE_STRIDE_FLOATS) {
    if (
      Math.abs(x - obstacles[o]!) < obstacles[o + 3]! * 0.5 + gap
      && Math.abs(z - obstacles[o + 2]!) < obstacles[o + 5]! * 0.5 + gap
    ) return true;
  }
  return false;
}

/** Top of the highest obstacle over `(x, z)`, or `ground` where there is none. */
export function topAt(obstacles: Float32Array, x: number, z: number, ground: number): number {
  let top = ground;
  for (let o = 0; o + OBSTACLE_STRIDE_FLOATS <= obstacles.length; o += OBSTACLE_STRIDE_FLOATS) {
    if (touchesObstacle(obstacles.subarray(o, o + OBSTACLE_STRIDE_FLOATS), x, z, 0)) top = Math.max(top, obstacles[o + 1]! + obstacles[o + 4]! * 0.5);
  }
  return top;
}

/** FNV-1a over the field's dimensions and its heights in centimetres. */
function fieldSeed(field: PropField): number {
  let h = 0x811c9dc5;
  const mix = (n: number): void => {
    h = Math.imul(h ^ (n | 0), 0x01000193);
  };
  mix(field.gridWidth);
  mix(field.gridDepth);
  mix(Math.round(field.cellSize * 100));
  for (const y of field.heights) mix(Math.round(y * 100));
  return h >>> 0;
}

/** mulberry32 */
function createRandom(seed: number): () => number {
  let s = seed;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Scatters rocks along slopes, ridges and obstacle bases, and foliage in clumps on flat, open, dry
 * ground. The same field always gives the same props. Neither list is ordered by position, so a preset
 * can draw any prefix of it and still cover the whole field.
 */
export function scatterEnvironmentProps(field: PropField): PropSet {
  const { heights, gridWidth, gridDepth, cellSize, originX, originZ, waterLevel, obstacles } = field;
  if (gridWidth < 2 || gridDepth < 2 || heights.length < gridWidth * gridDepth) {
    return { boulder: new Float32Array(0), foliage: new Float32Array(0) };
  }
  const random = createRandom(fieldSeed(field));
  const spanX = (gridWidth - 1) * cellSize;
  const spanZ = (gridDepth - 1) * cellSize;
  let minH = Number.POSITIVE_INFINITY;
  let maxH = Number.NEGATIVE_INFINITY;
  for (const h of heights) {
    minH = Math.min(minH, h);
    maxH = Math.max(maxH, h);
  }
  const relief = Math.max(maxH - minH, 1);
  const inField = (x: number, z: number): boolean =>
    x > originX && x < originX + spanX && z > originZ && z < originZ + spanZ;

  const boulder: number[] = [];
  const obstacleCount = Math.floor(obstacles.length / OBSTACLE_STRIDE_FLOATS);
  const boulderTries = SCATTER_BOULDERS * MAX_TRIES_PER_PROP;
  for (let i = 0; i < boulderTries && boulder.length < SCATTER_BOULDERS * PROP_INSTANCE_FLOATS; i++) {
    let x = originX + random() * spanX;
    let z = originZ + random() * spanZ;
    const atBase = obstacleCount > 0 && random() < 0.2;
    if (atBase) {
      // Just outside a random point on a random obstacle's outline
      const o = Math.floor(random() * obstacleCount) * OBSTACLE_STRIDE_FLOATS;
      const side = random() < 0.5 ? -1 : 1;
      const along = random() - 0.5;
      const out = side * (0.5 + random() * 0.9);
      const alongX = random() < 0.5;
      x = obstacles[o]! + (alongX ? along * obstacles[o + 3]! : side * obstacles[o + 3]! * 0.5 + out);
      z = obstacles[o + 2]! + (alongX ? side * obstacles[o + 5]! * 0.5 + out : along * obstacles[o + 5]!);
    }
    const y = sampleFieldHeight(field, x, z);
    if (!inField(x, z) || y < waterLevel || touchesObstacle(obstacles, x, z, 0.3)) continue;
    const ruggedness = clamp((fieldSlope(field, x, z) - 0.1) * 2.6, 0, 1) + clamp(((y - minH) / relief - 0.6) * 1.5, 0, 0.5);
    // Rocky ground wins early; the bar reaches zero halfway through, so that flat fields get rocks too
    if (!atBase && ruggedness < random() * (1 - (2 * i) / boulderTries)) continue;
    const size = (atBase ? 0.5 : 0.7) + random() ** 3 * (atBase ? 0.8 : 2.1);
    boulder.push(
      x, y, z, random() * Math.PI * 2,
      size * (0.85 + random() * 0.5), size * (0.6 + random() * 0.4), size * (0.85 + random() * 0.5), random(),
    );
  }

  const clumps: number[][] = [];
  let tufts = 0;
  for (let i = 0; i < SCATTER_FOLIAGE * MAX_TRIES_PER_PROP && tufts < SCATTER_FOLIAGE; i++) {
    const cx = originX + random() * spanX;
    const cz = originZ + random() * spanZ;
    const tint = random();
    const members = Math.min(4 + Math.floor(random() * 6), SCATTER_FOLIAGE - tufts);
    const clump: number[] = [];
    for (let k = 0; k < members; k++) {
      const angle = random() * Math.PI * 2;
      const reach = Math.sqrt(random()) * 2.8;
      const x = cx + Math.cos(angle) * reach;
      const z = cz + Math.sin(angle) * reach;
      const size = 0.7 + random() * 0.6;
      const [yaw, tallness, shade] = [random() * Math.PI * 2, random(), random()];
      if (!inField(x, z) || !foliageFits(field, x, z) || fieldSlope(field, x, z) > 0.22) continue;
      clump.push(
        x, sampleFieldHeight(field, x, z), z, yaw,
        size, size * (0.65 + tallness * 0.5), size, clamp(tint * 0.75 + shade * 0.25, 0, 1),
      );
    }
    if (clump.length === 0) continue;
    clumps.push(clump);
    tufts += clump.length / PROP_INSTANCE_FLOATS;
  }
  return groundProps({ boulder: new Float32Array(boulder), foliage: new Float32Array(clumps.flat()) }, field);
}

function foliageFits(field: PropField, x: number, z: number): boolean {
  return sampleFieldHeight(field, x, z) > field.waterLevel + FOLIAGE_SHORE_GAP
    && !touchesObstacle(field.obstacles, x, z, FOLIAGE_OBSTACLE_GAP);
}

/**
 * Fits scattered props to the field as it is now: sets them on the ground, and leaves out those covered
 * by an obstacle built since and foliage that has been flooded. Order is kept.
 */
export function groundProps(props: PropSet, field: PropField): PropSet {
  const fit = (source: Float32Array, kind: PropKind): Float32Array => {
    const out = new Float32Array(source.length);
    let length = 0;
    for (let i = 0; i < source.length; i += PROP_INSTANCE_FLOATS) {
      const x = source[i]!;
      const z = source[i + 2]!;
      const keep = kind === 'foliage' ? foliageFits(field, x, z) : !touchesObstacle(field.obstacles, x, z, 0);
      if (!keep) continue;
      out.set(source.subarray(i, i + PROP_INSTANCE_FLOATS), length);
      out[length + 1] = sampleFieldHeight(field, x, z) - (kind === 'boulder' ? source[i + 5]! * BOULDER_SINK : 0);
      length += PROP_INSTANCE_FLOATS;
    }
    return out.subarray(0, length);
  };
  return { boulder: fit(props.boulder, 'boulder'), foliage: fit(props.foliage, 'foliage') };
}
