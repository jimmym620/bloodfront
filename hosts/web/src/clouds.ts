// The clouds of `BiomeTheme.clouds`: one picture of them, which tiles, and where the wind has carried it.
// The sky and the shadows on the ground both read it. Pure: no DOM, GPU or clock.

/** Pixels across the picture, and metres of sky it covers. `CLOUD_TILE` in `tactical.wgsl` is the same. */
export const CLOUD_MAP_SIZE = 256;
export const CLOUD_TILE = 1600;

/** Octaves of noise: cells across the picture, which have to divide `CLOUD_MAP_SIZE`, and their weight. */
const OCTAVES: readonly (readonly [cells: number, weight: number])[] = [[4, 0.26], [8, 0.42], [16, 0.18], [32, 0.09], [64, 0.05]];

function hash(x: number, y: number, seed: number): number {
  let h = Math.imul(x + 1, 374761393) ^ Math.imul(y + 1, 668265263) ^ Math.imul(seed, 1274126177);
  h = Math.imul(h ^ (h >>> 13), 1103515245);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/**
 * How thick the clouds are at each place, as bytes. They are spread evenly over 0 to 255, so that the share
 * of the sky above a threshold is that threshold: a cover of 0.3 covers 30%.
 */
export function bakeCloudMap(size = CLOUD_MAP_SIZE): Uint8Array<ArrayBuffer> {
  const value = new Float32Array(size * size);
  for (const [cells, weight] of OCTAVES) {
    const step = size / cells;
    for (let y = 0; y < size; y++) {
      const cy = Math.floor(y / step);
      const fy = (y / step - cy) ** 2 * (3 - 2 * (y / step - cy));
      for (let x = 0; x < size; x++) {
        const cx = Math.floor(x / step);
        const fx = (x / step - cx) ** 2 * (3 - 2 * (x / step - cx));
        const nx = (cx + 1) % cells;
        const ny = (cy + 1) % cells;
        const top = hash(cx, cy, cells) * (1 - fx) + hash(nx, cy, cells) * fx;
        const bottom = hash(cx, ny, cells) * (1 - fx) + hash(nx, ny, cells) * fx;
        value[y * size + x]! += (top * (1 - fy) + bottom * fy) * weight;
      }
    }
  }
  const order = Uint32Array.from(value, (_, i) => i).sort((a, b) => value[a]! - value[b]!);
  const out = new Uint8Array(size * size);
  order.forEach((place, rank) => (out[place] = Math.floor((rank * 256) / order.length)));
  return out;
}

/** The next smaller picture, each pixel the mean of four. */
export function halveCloudMap(map: Uint8Array, size: number): Uint8Array<ArrayBuffer> {
  const half = size >> 1;
  const out = new Uint8Array(half * half);
  for (let y = 0; y < half; y++) {
    for (let x = 0; x < half; x++) {
      const at = 2 * y * size + 2 * x;
      out[y * half + x] = (map[at]! + map[at + 1]! + map[at + size]! + map[at + size + 1]! + 2) >> 2;
    }
  }
  return out;
}

/** High up it is windier than on the ground, and never quite still. */
const WIND_ALOFT = 2;
const BREEZE: readonly [number, number] = [5, 2];

/** Moves the clouds on by `dt` seconds of `wind`. The place wraps with the picture, so nothing jumps. */
export function driftClouds(at: [number, number], wind: readonly [number, number], dt: number): void {
  for (const k of [0, 1] as const) at[k] = (at[k] + (wind[k] * WIND_ALOFT + BREEZE[k]) * dt) % CLOUD_TILE;
}

/** What of the sky clouds cover under this weather, and how much of the sun one takes away. */
export function cloudCover(clouds: number, overcast: number): { cover: number; shade: number } {
  if (clouds <= 0) return { cover: 0, shade: 0 };
  // A closed cover has no edges to cast: `weatherSky` already dims the sun for it
  return { cover: clouds + (1 - clouds) * overcast, shade: 0.84 * (1 - overcast) };
}
