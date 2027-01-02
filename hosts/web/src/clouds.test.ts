// @ts-ignore -- bun:test is provided by the Bun test runner at runtime
import { describe, expect, test } from 'bun:test';
import { CLOUD_MAP_SIZE, CLOUD_TILE, bakeCloudMap, cloudCover, driftClouds, halveCloudMap } from './clouds';
import { BIOME_THEMES, THEME_UNIFORM_FLOATS, writeThemeUniforms } from './theme';

describe('clouds', () => {
  const map = bakeCloudMap();

  test('the picture covers the share of the sky a theme asks for, and tiles', () => {
    for (const cover of [0.1, 0.34, 0.8]) {
      const covered = map.filter((thick) => thick / 255 > 1 - cover).length / map.length;
      expect(covered).toBeCloseTo(cover, 1);
    }
    // No seam: across the edge it changes no more than between any other two neighbours
    const step = (from: number, to: number): number => {
      let sum = 0;
      for (let y = 0; y < CLOUD_MAP_SIZE; y++) sum += Math.abs(map[y * CLOUD_MAP_SIZE + from]! - map[y * CLOUD_MAP_SIZE + to]!);
      return sum / CLOUD_MAP_SIZE;
    };
    expect(step(CLOUD_MAP_SIZE - 1, 0)).toBeLessThan(2 * step(100, 101) + 2);
    expect(bakeCloudMap()).toEqual(map);
  });

  test('smaller levels keep the mean', () => {
    const mean = (bytes: Uint8Array): number => bytes.reduce((a, b) => a + b, 0) / bytes.length;
    const half = halveCloudMap(map, CLOUD_MAP_SIZE);
    expect(half.length).toBe(map.length / 4);
    expect(Math.abs(mean(half) - mean(map))).toBeLessThan(1);
  });

  test('drift with the wind and wrap with the picture', () => {
    const at: [number, number] = [0, 0];
    driftClouds(at, [0, 0], 10);
    expect(at[0]).toBeGreaterThan(0);
    for (let i = 0; i < 2000; i++) driftClouds(at, [-12, 3], 1);
    expect(Math.abs(at[0])).toBeLessThan(CLOUD_TILE);
    expect(Math.abs(at[1])).toBeLessThan(CLOUD_TILE);
  });

  test('close the sky in bad weather, and then cast no shadows of their own', () => {
    expect(cloudCover(0.3, 0)).toEqual({ cover: 0.3, shade: 0.84 });
    expect(cloudCover(0.3, 1)).toEqual({ cover: 1, shade: 0 });
    // A theme without clouds looks as it always did, in rain too
    expect(cloudCover(0, 1)).toEqual({ cover: 0, shade: 0 });
  });

  test('a theme without mist or horizon turns both off in the shader', () => {
    const slots = (theme: Parameters<typeof writeThemeUniforms>[0]): number[] => {
      const out = new Float32Array(THEME_UNIFORM_FLOATS);
      writeThemeUniforms(theme, out, 0);
      return [out[15]!, out[19]!, out[23]!, out[63]!];
    };
    for (const theme of Object.values(BIOME_THEMES)) expect(slots(theme)).toEqual([0, 1, 0, 0]);
    const [density, thinning, level, mountains] = slots({
      ...BIOME_THEMES.temperate, mist: { density: 0.25, height: 20, level: -2 }, horizon: { mountains: 400 },
    });
    expect([density, level, mountains]).toEqual([0.25, -2, 400]);
    expect(thinning).toBeCloseTo(0.05, 5);
  });
});
