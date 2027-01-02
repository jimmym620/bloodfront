// @ts-ignore -- bun:test is provided by the Bun test runner at runtime
import { describe, expect, test } from 'bun:test';
import {
  EFFECT_LIGHT_RESERVE,
  LIGHT_CELL_LIGHTS,
  LIGHT_CELL_WORDS,
  LIGHT_FLOATS,
  LIGHT_GRID,
  LightSet,
  type LightSpec,
  MAX_LIGHTS,
  binLights,
  lightGridFor,
  packLight,
} from './lights';

/** Numbers 0 to 1 that are the same on every run. */
function random(seed: number): () => number {
  let state = seed;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

const light = (x: number, changes: Partial<LightSpec> = {}): LightSpec => ({
  position: [x, 2, 0], color: [1, 0.5, 0.2], intensity: 5, radius: 8, ...changes,
});

function listed(cells: Uint32Array, grid: ReturnType<typeof lightGridFor>, x: number, z: number): number[] {
  const cell = (metres: number): number => Math.min(LIGHT_GRID - 1, Math.max(0, Math.floor(metres / grid.cellSize)));
  const header = cells[cell(z - grid.originZ) * LIGHT_GRID + cell(x - grid.originX)]!;
  const first = header & 0xffffff;
  return Array.from(cells.subarray(first, first + (header >>> 24)));
}

describe('light binning', () => {
  test('every light that reaches a place is listed in its cell, and few others are', () => {
    const next = random(7);
    const grid = lightGridFor(-100, -60, 320, 256);
    const count = 300;
    const data = new Float32Array(count * LIGHT_FLOATS);
    for (let i = 0; i < count; i++) {
      // Some of them off the field, which its edge cells have to answer for
      packLight(data, i * LIGHT_FLOATS, { position: [-130 + next() * 380, next() * 10, -90 + next() * 316], color: [1, 1, 1], intensity: 1, radius: 2 + next() * 25 });
    }
    const cells = new Uint32Array(LIGHT_CELL_WORDS);
    const words = binLights(data, count, grid, cells);
    let reached = 0;
    let looked = 0;
    for (let n = 0; n < 4000; n++) {
      const [x, z] = [-120 + next() * 360, -80 + next() * 300];
      const got = new Set(listed(cells, grid, x, z));
      looked += got.size;
      for (let i = 0; i < count; i++) {
        const at = i * LIGHT_FLOATS;
        if (Math.hypot(data[at]! - x, data[at + 2]! - z) >= data[at + 3]!) continue;
        reached++;
        expect(got.has(i)).toBe(true);
      }
    }
    expect(words).toBeLessThanOrEqual(cells.length);
    expect(reached).toBeGreaterThan(1000);
    expect(looked).toBeLessThan(reached * 2.5);
  });

  test('a cell that too many lights overlap lists the first of them', () => {
    const count = LIGHT_CELL_LIGHTS + 20;
    const data = new Float32Array(count * LIGHT_FLOATS);
    for (let i = 0; i < count; i++) packLight(data, i * LIGHT_FLOATS, light(10));
    const grid = lightGridFor(0, -10, 64, 64);
    const cells = new Uint32Array(LIGHT_CELL_WORDS);
    binLights(data, count, grid, cells);
    expect(listed(cells, grid, 10, 0)).toEqual(Array.from({ length: LIGHT_CELL_LIGHTS }, (_, i) => i));
    expect(listed(cells, grid, 60, 40)).toEqual([]);
  });
});

describe('light handles', () => {
  const out = new Float32Array(MAX_LIGHTS * LIGHT_FLOATS);
  const none = new Float32Array(0);
  const xs = (count: number): number[] => Array.from({ length: count }, (_, i) => out[i * LIGHT_FLOATS]!);

  test('a light is drawn until removed, and changes with `set`', () => {
    const lights = new LightSet();
    const a = lights.add(light(1));
    const b = lights.add(light(2));
    expect(xs(lights.compose(out, none, 0, 256, [0, 0, 0]))).toEqual([1, 2]);
    expect(lights.dirty).toBe(false);
    a.set({ position: [3, 2, 0] });
    expect(lights.dirty).toBe(true);
    expect(xs(lights.compose(out, none, 0, 256, [0, 0, 0]))).toEqual([3, 2]);
    b.remove();
    b.set({ intensity: 99 });
    b.remove();
    expect(lights.size).toBe(1);
    expect(xs(lights.compose(out, none, 0, 256, [0, 0, 0]))).toEqual([3]);
  });

  test('a big fight leaves the game its lights, and a crowd of lamps leaves effects some room', () => {
    const effects = new Float32Array(400 * LIGHT_FLOATS);
    for (let i = 0; i < 400; i++) packLight(effects, i * LIGHT_FLOATS, light(1000 + i));
    const lights = new LightSet();
    for (let i = 0; i < 30; i++) lights.add(light(i));
    const drawn = xs(lights.compose(out, effects, 400, 64, [0, 0, 0]));
    expect(drawn.length).toBe(64);
    expect(drawn.filter((x) => x < 1000).length).toBe(30);
    expect(lights.crowded).toBe(false);

    for (let i = 30; i < 100; i++) lights.add(light(i));
    // The camera stands at the far end, so the lamps there are the ones kept
    const crowded = xs(lights.compose(out, effects, 400, 64, [99, 0, 0]));
    expect(crowded.filter((x) => x >= 1000).length).toBe(EFFECT_LIGHT_RESERVE);
    const kept = crowded.filter((x) => x < 1000);
    expect(Math.min(...kept)).toBe(100 - (64 - EFFECT_LIGHT_RESERVE));
    expect(lights.crowded).toBe(true);
    // With no battle the game has the whole limit
    expect(lights.compose(out, none, 0, 64, [0, 0, 0])).toBe(64);
  });

  test('a cone is all in at its middle, out past its edge, and a light without one shines everywhere', () => {
    const share = (spec: LightSpec, [x, y, z]: readonly number[]): number => {
      const data = new Float32Array(LIGHT_FLOATS);
      packLight(data, 0, spec);
      // The shader: dot of the direction from the light to the place
      return Math.min(1, Math.max(0, x! * data[8]! + y! * data[9]! + z! * data[10]! - data[11]!));
    };
    const spot = light(0, { cone: { direction: [0, -3, 0], angle: 0.5 } });
    expect(share(spot, [0, -1, 0])).toBe(1);
    expect(share(spot, [Math.sin(0.6), -Math.cos(0.6), 0])).toBe(0);
    const edge = share(spot, [Math.sin(0.45), -Math.cos(0.45), 0]);
    expect(edge).toBeGreaterThan(0);
    expect(edge).toBeLessThan(1);
    expect(share(light(0), [0, 1, 0])).toBe(1);
  });
});
