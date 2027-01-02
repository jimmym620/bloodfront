import type { Game } from '../../../../hosts/web/src/sdk';
import { FIELDS, FORDS, FORD_HALF_WIDTH, HAMLET, HALF, ROAD, TRACKS, VILLAGE, WOODS, distanceToPath, noise, riverX, smooth } from './layout';

const picture = (name: string) => ({
  name,
  albedo: `assets/ground/${name}_color.jpg`,
  normal: `assets/ground/${name}_normal.jpg`,
  roughness: `assets/ground/${name}_rough.jpg`,
});

/** In the order of the weights in `mix`. */
const LAYERS = [
  { ...picture('grass'), tileSize: 9, tint: [0.74, 0.78, 0.62] as const },
  { ...picture('dry'), tileSize: 8, tint: [0.92, 0.9, 0.72] as const },
  { ...picture('forest'), tileSize: 7, tint: [0.8, 0.78, 0.66] as const },
  { ...picture('rock'), tileSize: 16, tint: [0.72, 0.76, 0.84] as const },
  { ...picture('pebbles'), tileSize: 4.5 },
  { ...picture('soil'), tileSize: 7, tint: [1, 0.86, 0.72] as const },
  { ...picture('road'), tileSize: 5, tint: [0.86, 0.82, 0.76] as const },
  { ...picture('cobble'), tileSize: 3.2, tint: [0.8, 0.79, 0.77] as const },
];
const N = LAYERS.length;

/** Paints the whole valley from its shape: rock where it is steep, pebbles by the river, woods, fields and roads. */
export async function paintGround(game: Game): Promise<void> {
  await game.ground.setLayers(LAYERS);
  const shot = game.ground.snapshot();
  const { width, depth, texel } = game.ground;
  const plane = width * depth * 4;
  const w = new Float32Array(N);

  /** Moves the mix toward layer `i` by `amount`. */
  const mix = (i: number, amount: number): void => {
    if (amount <= 0) return;
    for (let k = 0; k < N; k++) w[k]! *= 1 - amount;
    w[i]! += amount;
  };

  for (let tz = 0; tz < depth; tz++) {
    const z = (tz + 0.5) * texel - HALF;
    for (let tx = 0; tx < width; tx++) {
      const x = (tx + 0.5) * texel - HALF;
      const ragged = noise(x, z, 5) - 0.5;
      const h = game.sampleHeight(x, z);
      const slope = Math.hypot(game.sampleHeight(x + 1.5, z) - game.sampleHeight(x - 1.5, z), game.sampleHeight(x, z + 1.5) - game.sampleHeight(x, z - 1.5)) / 3;

      w.fill(0);
      w[0] = 1;
      mix(1, 0.75 * smooth(0.5, 0.72, noise(x, z, 34) * 0.7 + noise(x + 90, z, 9) * 0.3));
      for (const wood of WOODS) {
        mix(2, 0.9 * smooth(wood.radius + 5, wood.radius - 9, Math.hypot(x - wood.x, z - wood.z) + ragged * 14));
      }
      for (const f of FIELDS) {
        const inside = Math.min(f.w / 2 - Math.abs(x - f.x), f.d / 2 - Math.abs(z - f.z)) + ragged * 1.5;
        // Furrows: bands of bare soil with a little stubble between them.
        mix(5, smooth(-0.5, 1.5, inside) * (0.72 + 0.28 * Math.sin((x - f.x) * 1.9)));
      }
      mix(3, smooth(0.5, 0.95, slope + ragged * 0.25));
      const bank = Math.abs(x - riverX(z));
      mix(4, smooth(24, 15, bank + ragged * 7) * smooth(2.4, 0.4, h));
      for (const ford of FORDS) mix(4, 0.85 * smooth(FORD_HALF_WIDTH + 2, FORD_HALF_WIDTH - 8, Math.abs(z - ford) + ragged * 9) * smooth(40, 24, bank));
      for (const track of TRACKS) mix(6, 0.8 * smooth(4.2, 1.6, distanceToPath(track, x, z) + ragged * 3));
      for (const place of [VILLAGE, HAMLET]) {
        mix(1, 0.55 * smooth(place.radius + 8, place.radius - 12, Math.hypot(x - place.x, z - place.z) + ragged * 10));
      }
      const road = distanceToPath(ROAD, x, z);
      // The road dwindles before the map ends, which would otherwise cut it off square.
      mix(6, smooth(6.2, 3.6, road + ragged * 2.6) * smooth(HALF - 6, HALF - 48, Math.max(Math.abs(x), Math.abs(z)) + ragged * 16));
      mix(7, smooth(5.2, 4, road + ragged) * smooth(VILLAGE.radius + 4, VILLAGE.radius - 6, Math.hypot(x - VILLAGE.x, z - VILLAGE.z)));
      mix(7, smooth(11, 9, Math.hypot(x - VILLAGE.x, z - VILLAGE.z) + ragged * 2));

      // Bytes that add up to 255: what is short of it would show the bare ground.
      const at = (tz * width + tx) * 4;
      let left = 255;
      let largest = 0;
      for (let k = 0; k < N; k++) {
        const byte = Math.floor(w[k]! * 255);
        shot.data[at + (k & 3) + (k >> 2) * plane] = byte;
        left -= byte;
        if (w[k]! > w[largest]!) largest = k;
      }
      shot.data[at + (largest & 3) + (largest >> 2) * plane]! += left;
    }
  }
  game.ground.restore(shot);
}
