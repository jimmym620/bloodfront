// @ts-ignore -- bun:test is provided by the Bun test runner at runtime
import { describe, expect, test } from 'bun:test';
import { type Atmosphere, MIN_SHADOW_ELEVATION, SHADOW_STEP_HOURS, fixedAtmosphere, luma, skyAt } from './sky';
import { BIOME_THEMES } from './theme';

/** What the shader draws with: the direct light is its direction times its strength. */
function drawn({ theme, exposure, shadowStrength, daylight }: Atmosphere): number[] {
  const strength = luma(theme.sunRadiance);
  return [
    ...theme.sunRadiance, ...theme.sunWarmth, ...theme.skyZenith, ...theme.skyHorizon, ...theme.fogColor,
    ...theme.groundBounce, ...theme.sunDir.map((v) => v * strength), exposure, shadowStrength, daylight,
  ];
}

describe('the sky over a day', () => {
  for (const theme of Object.values(BIOME_THEMES)) {
    test(`changes smoothly all day and night over ${theme.name}`, () => {
      const step = 1 / 600;
      let last = drawn(skyAt(theme, 0));
      for (let hours = step; hours <= 24 + step; hours += step) {
        const now = drawn(skyAt(theme, hours));
        const jump = Math.max(...now.map((v, i) => Math.abs(v - last[i]!)));
        expect(jump).toBeLessThan(0.02);
        last = now;
      }
      expect(drawn(skyAt(theme, 24))).toEqual(drawn(skyAt(theme, 0)));
      expect(drawn(skyAt(theme, -1))).toEqual(drawn(skyAt(theme, 23)));
    });

    test(`keeps the light above ground, and dark where sun and moon change over ${theme.name}`, () => {
      for (let hours = 0; hours < 24; hours += 0.05) {
        const sky = skyAt(theme, hours);
        expect(sky.theme.sunDir[1]).toBeGreaterThanOrEqual(-1e-9);
        expect(sky.shadowDir[1]).toBeGreaterThanOrEqual(MIN_SHADOW_ELEVATION - 1e-9);
        expect(Math.hypot(...sky.shadowDir)).toBeCloseTo(1, 6);
        expect(sky.moon).toBe(hours < 6 || hours > 18);
      }
      for (const hours of [6, 18]) {
        expect(luma(skyAt(theme, hours).theme.sunRadiance)).toBeLessThan(1e-9);
        expect(skyAt(theme, hours).shadowStrength).toBe(0);
      }
    });
  }

  test('noon is the theme itself, night is darker and bluer but not black', () => {
    const theme = BIOME_THEMES.temperate;
    const noon = skyAt(theme, 12);
    theme.sunDir.forEach((v, i) => expect(noon.theme.sunDir[i]!).toBeCloseTo(v / Math.hypot(...theme.sunDir), 6));
    theme.skyHorizon.forEach((v, i) => expect(noon.theme.skyHorizon[i]!).toBeCloseTo(v, 5));
    expect(noon.daylight).toBe(1);
    const night = skyAt(theme, 0);
    expect(night.moon).toBe(true);
    expect(night.exposure).toBeGreaterThan(noon.exposure);
    expect(luma(night.theme.sunRadiance)).toBeGreaterThan(0.3);
    expect(luma(night.theme.sunRadiance)).toBeLessThan(luma(noon.theme.sunRadiance) * 0.4);
    expect(night.theme.sunRadiance[2]).toBeGreaterThan(night.theme.sunRadiance[0]);
  });

  test('nightLight dims the night sky and leaves the day alone', () => {
    const theme = BIOME_THEMES.temperate;
    const dim = { ...theme, nightLight: 0.25 };
    expect(luma(skyAt(dim, 0).theme.skyHorizon)).toBeCloseTo(luma(skyAt(theme, 0).theme.skyHorizon) * 0.25, 5);
    expect(skyAt(dim, 12).theme.skyHorizon).toEqual(skyAt(theme, 12).theme.skyHorizon);
  });

  test('biomes stay apart by day and by night', () => {
    for (const hours of [12, 18, 0]) {
      const arid = skyAt(BIOME_THEMES.arid, hours).theme.skyHorizon;
      const arctic = skyAt(BIOME_THEMES.arctic, hours).theme.skyHorizon;
      expect(arid[0] / arid[2]).toBeGreaterThan(arctic[0] / arctic[2]);
    }
  });

  test('shadows follow the sun in steps', () => {
    const directions = new Set<string>();
    for (let i = 0; i < 600; i++) directions.add(skyAt(BIOME_THEMES.temperate, 9 + i / 600).shadowDir.join());
    expect(directions.size).toBeLessThanOrEqual(Math.ceil(1 / SHADOW_STEP_HOURS) + 1);
    expect(directions.size).toBeGreaterThan(20);
  });

  test('without a time of day the theme is drawn as it is', () => {
    const sky = fixedAtmosphere(BIOME_THEMES.arid);
    expect(sky.theme).toBe(BIOME_THEMES.arid);
    expect(sky.shadowDir).toBe(BIOME_THEMES.arid.sunDir);
  });
});
