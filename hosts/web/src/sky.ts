// What the light and the sky look like at a time of day, blended with the theme so that each biome keeps
// its own colours. Pure: no DOM, GPU or clock; the game says what time it is.

import type { BiomeTheme, Rgb3 } from './theme';

export interface Atmosphere {
  /** The theme to draw with: its `sunDir` is toward whatever lights the scene, the sun or the moon. */
  theme: BiomeTheme;
  /** Direction the shadow maps are drawn from: never low, and moving in steps. */
  shadowDir: Rgb3;
  /** 0 to 1, how dark shadows are. */
  shadowStrength: number;
  exposure: number;
  /** 1 by day, 0 by night. A game can switch its lamps on when this falls. */
  daylight: number;
  /** Whether the moon lights the scene. */
  moon: boolean;
}

export const DAY_EXPOSURE = 1.08;
export const NIGHT_EXPOSURE = 1.4;
export const DAY_SHADOW_STRENGTH = 0.85;
/** Lowest angle the shadow maps are drawn from, as the sine: shadows stay under 2.5 times the height. */
export const MIN_SHADOW_ELEVATION = 0.37;
/**
 * Shadow maps follow the sun in steps of this many hours, which is half a degree of its path. That moves
 * the shadow of a 5 m wall by 12 cm at most, less than the shadow filter is wide.
 */
export const SHADOW_STEP_HOURS = 1 / 30;

export function smoothstep(from: number, to: number, value: number): number {
  const t = Math.min(1, Math.max(0, (value - from) / (to - from)));
  return t * t * (3 - 2 * t);
}

export function mix(a: Rgb3, b: Rgb3, t: number): Rgb3 {
  // Written so that `t` of 0 and 1 give exactly `a` and `b`
  return [a[0] * (1 - t) + b[0] * t, a[1] * (1 - t) + b[1] * t, a[2] * (1 - t) + b[2] * t];
}

export function times(a: Rgb3, b: Rgb3 | number): Rgb3 {
  const [x, y, z] = typeof b === 'number' ? [b, b, b] : b;
  return [a[0] * x, a[1] * y, a[2] * z];
}

export function luma(c: Rgb3): number {
  return c[0] * 0.2126 + c[1] * 0.7152 + c[2] * 0.0722;
}

/** The same colour by moonlight: greyer, bluer and `strength` as bright. */
function nightly(c: Rgb3, strength: number): Rgb3 {
  const grey = luma(c);
  return times(mix(c, [grey, grey, grey], 0.6), times([0.62, 0.8, 1.22], strength));
}

/** Sine of the sun's height: 0 at 6 and 18 o'clock, and the theme's own at noon. */
function sunElevation(theme: BiomeTheme, hours: number): number {
  const [x, y, z] = theme.sunDir;
  return (y / (Math.hypot(x, y, z) || 1)) * Math.cos((hours - 12) * (Math.PI / 12));
}

/**
 * Toward the sun, which crosses the sky through the theme's `sunDir` at noon. The moon is opposite, so
 * it stands there at midnight.
 */
function bodyDirection(theme: BiomeTheme, hours: number, moon: boolean): Rgb3 {
  const [x, y, z] = theme.sunDir;
  const length = Math.hypot(x, y, z) || 1;
  const level = Math.hypot(x, z);
  const east: Rgb3 = level > 1e-6 ? [z / level, 0, -x / level] : [1, 0, 0];
  const angle = (hours - 12) * (Math.PI / 12);
  const cos = Math.cos(angle) / length;
  const sin = Math.sin(angle);
  const side = moon ? -1 : 1;
  return [(x * cos - east[0] * sin) * side, y * cos * side, (z * cos - east[2] * sin) * side];
}

/** Raises a direction that is too low for shadows, keeping where it points on the ground. */
function lifted([x, y, z]: Rgb3): Rgb3 {
  if (y >= MIN_SHADOW_ELEVATION) return [x, y, z];
  const level = Math.sqrt(1 - MIN_SHADOW_ELEVATION ** 2) / (Math.hypot(x, z) || 1);
  return [x * level, MIN_SHADOW_ELEVATION, z * level];
}

/** The theme's own look, which is what a scene without a time of day has. */
export function fixedAtmosphere(theme: BiomeTheme): Atmosphere {
  return { theme, shadowDir: theme.sunDir, shadowStrength: DAY_SHADOW_STRENGTH, exposure: DAY_EXPOSURE, daylight: 1, moon: false };
}

/**
 * The scene at `hours` (0 to 24, wrapping). Everything changes smoothly: direct light is gone at the
 * horizon, which is where the sun gives way to the moon.
 */
export function skyAt(theme: BiomeTheme, hours: number): Atmosphere {
  const time = ((hours % 24) + 24) % 24;
  const elevation = sunElevation(theme, time);
  const moon = elevation < 0;
  const day = smoothstep(-0.1, 0.3, elevation);
  const dusk = Math.exp(-(((elevation - 0.04) / 0.18) ** 2));
  const direct = smoothstep(0, 0.22, Math.abs(elevation));
  const nightLight = theme.nightLight ?? 1;

  // The glow is partly the theme's own colour and partly plain sunset, or a blue sky would only turn grey
  const sky = (noon: Rgb3, night: number, glow: Rgb3, share: number): Rgb3 =>
    mix(mix(nightly(noon, night * nightLight), noon, day), mix(times(noon, glow), times(glow, luma(noon)), 0.65), dusk * share);

  const sunRadiance: Rgb3 = moon
    ? times([0.2, 0.28, 0.46], luma(theme.sunRadiance) * direct)
    : times(theme.sunRadiance, times(mix([1.1, 0.55, 0.28], [1, 1, 1], smoothstep(0.04, 0.55, elevation)), direct));
  const sunWarmth: Rgb3 = moon
    ? times([0.04, 0.07, 0.15], direct)
    : times(mix(theme.sunWarmth, [1.05, 0.42, 0.13], dusk), smoothstep(0, 0.09, elevation));

  const stepped = Math.round(time / SHADOW_STEP_HOURS) * SHADOW_STEP_HOURS;
  return {
    theme: {
      ...theme,
      sunDir: bodyDirection(theme, time, moon),
      sunRadiance,
      sunWarmth,
      skyZenith: sky(theme.skyZenith, 0.75, [1.2, 0.85, 0.9], 0.5),
      skyHorizon: sky(theme.skyHorizon, 0.7, [1.7, 0.85, 0.5], 0.7),
      fogColor: sky(theme.fogColor, 0.6, [2.4, 1.15, 0.65], 0.6),
      groundBounce: sky(theme.groundBounce, 1.25, [1.3, 0.9, 0.7], 0.6),
    },
    shadowDir: lifted(bodyDirection(theme, stepped, moon)),
    shadowStrength: (moon ? 0.65 : DAY_SHADOW_STRENGTH) * smoothstep(0.01, 0.25, Math.abs(elevation)),
    exposure: NIGHT_EXPOSURE + (DAY_EXPOSURE - NIGHT_EXPOSURE) * day,
    daylight: day,
    moon,
  };
}
