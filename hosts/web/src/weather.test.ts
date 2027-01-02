// @ts-ignore -- bun:test is provided by the Bun test runner at runtime
import { describe, expect, test } from 'bun:test';
import { fixedAtmosphere, luma } from './sky';
import { BIOME_THEMES } from './theme';
import { CLEAR_WEATHER, WeatherState, foggedRange, weatherSky } from './weather';

describe('weather', () => {
  test('is clear until set, and blends over the time given', () => {
    const state = new WeatherState();
    expect(state.current).toEqual(CLEAR_WEATHER);
    state.set({ rain: 1, wind: [4, -2] }, 2);
    state.advance(0.5);
    expect(state.current.rain).toBeCloseTo(0.25);
    expect(state.current.wind).toEqual([1, -0.5]);
    state.advance(5);
    expect(state.current.rain).toBe(1);
    expect(state.current.wind).toEqual([4, -2]);
  });

  test('a change to one thing leaves the others on their way', () => {
    const state = new WeatherState();
    state.set({ snowCover: 1 }, 10);
    state.advance(5);
    state.set({ wind: [3, 0] });
    expect(state.current.snowCover).toBeCloseTo(0.5);
    state.advance(5);
    expect(state.current.snowCover).toBe(1);
    expect(state.current.wind).toEqual([3, 0]);
  });

  test('keeps amounts between 0 and 1', () => {
    const state = new WeatherState();
    state.set({ rain: 7, snow: -1, fog: Number.NaN });
    expect(state.current).toEqual({ ...CLEAR_WEATHER, rain: 1 });
  });

  test('hands the wind on only when it changes, and carries rain with it', () => {
    const state = new WeatherState();
    expect(state.takeWind()).toBeNull();
    state.set({ wind: [2, 0] });
    expect(state.takeWind()).toEqual([2, 0]);
    state.advance(3);
    expect(state.takeWind()).toBeNull();
    expect(state.drift).toEqual([6, 0]);
    state.set({ rain: 1 }, 1);
    state.advance(0.5);
    expect(state.takeWind()).toBeNull();
  });

  test('a flash is bright at once and soon gone', () => {
    const state = new WeatherState();
    expect(state.flashLevel).toBe(0);
    state.flash(2, [0, 3, 4]);
    [0, 0.6, 0.8].forEach((v, i) => expect(state.flashDir[i]!).toBeCloseTo(v));
    expect(state.flashLevel).toBeGreaterThan(1.9);
    state.advance(0.15);
    const between = state.flashLevel;
    state.advance(0.07);
    expect(state.flashLevel).toBeGreaterThan(between);
    state.advance(1);
    expect(state.flashLevel).toBe(0);
  });

  test('overcast takes the sun away, and clear weather changes nothing', () => {
    const sky = fixedAtmosphere(BIOME_THEMES.temperate);
    expect(weatherSky(sky, CLEAR_WEATHER)).toBe(sky);
    const rain = weatherSky(sky, { ...CLEAR_WEATHER, rain: 1 });
    expect(luma(rain.theme.sunRadiance)).toBeLessThan(luma(sky.theme.sunRadiance) * 0.3);
    expect(rain.shadowStrength).toBeLessThan(sky.shadowStrength * 0.3);
    const flash = weatherSky(sky, CLEAR_WEATHER, 1);
    expect(luma(flash.theme.skyZenith)).toBeGreaterThan(luma(sky.theme.skyZenith));
    expect(foggedRange(140, 380, 0)).toEqual([140, 380]);
    expect(foggedRange(140, 380, 1)).toEqual([10, 180]);
  });
});
