// @ts-ignore -- bun:test is provided by the Bun test runner at runtime
import { describe, expect, test } from 'bun:test';
import { bloomLevels } from './bloom';
import { GRAPHICS_QUALITY_PROFILES, softPassSize } from './quality';
import { writeSunParams } from './sun_pass';
import { BIOME_THEMES } from './theme';
import { gradeColor, toneTable, toneTableLight, TONE_TABLE_SIZE } from './tone';

const luma = (c: readonly number[]): number => c[0]! * 0.2126 + c[1]! * 0.7152 + c[2]! * 0.0722;

describe('colour grading', () => {
  test('a game without a grade needs no table', () => {
    expect(toneTable(undefined)).toBeNull();
    expect(toneTable({ curve: 'aces', exposure: 1, tint: [1, 1, 1] })).toBeNull();
    expect(toneTable({ curve: 'agx' })).not.toBeNull();
    expect(toneTable({ saturation: 0.9 })).not.toBeNull();
  });

  test('both curves keep greys grey, and brighter light never comes out darker', () => {
    for (const curve of ['aces', 'agx'] as const) {
      let before = -1;
      for (let i = 0; i < 200; i++) {
        const light = toneTableLight((i / 199) * (TONE_TABLE_SIZE - 1));
        const [r, g, b] = gradeColor({ curve }, [light, light, light]);
        expect(Math.max(r, g, b) - Math.min(r, g, b)).toBeLessThan(0.01);
        expect(g).toBeGreaterThanOrEqual(before - 1e-6);
        before = g;
      }
      expect(before).toBeGreaterThan(0.95);
    }
  });

  test('a bright fire stays orange with agx, where aces makes it yellow', () => {
    const greenOfRed = (curve: 'aces' | 'agx'): number => {
      const [r, g] = gradeColor({ curve }, [6, 1.8, 0.3]);
      return g / r;
    };
    expect(greenOfRed('agx')).toBeLessThan(greenOfRed('aces') - 0.05);
  });

  test('exposure, saturation, contrast and tint do what they say', () => {
    const light = [0.3, 0.12, 0.05] as const;
    const plain = gradeColor({}, light);
    expect(luma(gradeColor({ exposure: 2 }, light))).toBeGreaterThan(luma(plain));
    const grey = gradeColor({ saturation: 0 }, light);
    expect(Math.max(...grey) - Math.min(...grey)).toBeLessThan(1e-6);
    const [dark, bright] = [0.02, 0.8].map((v) => [gradeColor({ contrast: 1.4 }, [v, v, v])[0], gradeColor({}, [v, v, v])[0]]) as [number[], number[]];
    expect(dark[0]! / bright[0]!).toBeLessThan(dark[1]! / bright[1]!);
    expect(gradeColor({ tint: [1, 0.5, 1] }, light)[1]).toBeCloseTo(plain[1] * 0.5, 6);
  });

  test('the table holds the graded colours, red fastest', () => {
    const grade = { curve: 'agx', exposure: 1.2 } as const;
    const table = toneTable(grade)!;
    const n = TONE_TABLE_SIZE;
    expect(table.length).toBe(n ** 3 * 4);
    const [r, g, b] = [20, 9, 3];
    const at = ((b * n + g) * n + r) * 4;
    const want = gradeColor(grade, [toneTableLight(r), toneTableLight(g), toneTableLight(b)]).map((v) => Math.round(v * 255));
    expect([...table.slice(at, at + 4)]).toEqual([...want, 255]);
  });
});

describe('bloom', () => {
  test('levels halve from a quarter of the scene down, and a tiny scene still has one', () => {
    expect(bloomLevels(1920, 1080)).toEqual([[480, 270], [240, 135], [120, 67], [60, 33], [30, 16]]);
    expect(bloomLevels(128, 80)).toEqual([[32, 20], [16, 10]]);
    expect(bloomLevels(1, 1)).toEqual([[1, 1]]);
  });
});

test('soft passes take half the scene, and stop growing on a large screen', () => {
  expect(softPassSize(1600, 900)).toEqual({ width: 800, height: 450 });
  expect(softPassSize(1, 1)).toEqual({ width: 1, height: 1 });
  const large = softPassSize(3840, 2160);
  expect(large.width * large.height).toBeLessThanOrEqual(1_000_000);
  expect(large.width / large.height).toBeCloseTo(16 / 9, 2);
});

describe('contact shadows and sun shafts', () => {
  const day = { ...BIOME_THEMES.temperate, mist: { density: 0.001, height: 20, level: 0 } };
  const params = (theme: Parameters<typeof writeSunParams>[1], quality: keyof typeof GRAPHICS_QUALITY_PROFILES, shadows = 1): [boolean, Float32Array] => {
    const out = new Float32Array(4);
    return [writeSunParams(out, theme, GRAPHICS_QUALITY_PROFILES[quality], shadows), out];
  };

  test('low and medium draw neither', () => {
    expect(params(day, 'low')[0]).toBe(false);
    expect(params(day, 'medium')[0]).toBe(false);
  });

  test('shafts need mist, and a theme can turn them off', () => {
    expect(params(day, 'high')[1][0]).toBe(GRAPHICS_QUALITY_PROFILES.high.shaftSteps);
    expect(params({ ...day, mist: undefined }, 'high')[1][0]).toBe(0);
    expect(params({ ...day, mist: { ...day.mist, shafts: 0 } }, 'high')[1][0]).toBe(0);
  });

  test('contact shadows take only the sun away, and go with its shadows', () => {
    const noon = params(day, 'high')[1][3]!;
    expect(noon).toBeGreaterThan(0.1);
    expect(noon).toBeLessThanOrEqual(0.72 + 1e-6);
    expect(params(day, 'high', 0.5)[1][3]!).toBeLessThan(noon + 1e-6);
    expect(params(day, 'high', 0)[1][3]).toBe(0);
    const [drawn, dark] = params({ ...day, sunRadiance: [0, 0, 0] }, 'high');
    expect(drawn).toBe(false);
    expect([dark[0], dark[3]]).toEqual([0, 0]);
  });
});
