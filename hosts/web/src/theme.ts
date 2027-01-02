// Data-driven biome, atmosphere, lighting & terrain palette configuration.
// Drives `FrameUniforms` in `engine/render/shaders/tactical.wgsl` so downstream games can author
// distinct biomes (temperate, arid, arctic, ash, or custom) without forking the shader set.

/**
 * Explicit ABI version for the `tactical.wgsl` + `postfx.wgsl` shader/renderer contract.
 * Bump whenever uniform layouts or bind groups change so downstream games can assert sync parity.
 */
export const SHADER_ABI_VERSION = 18;

import type { ColorGrade } from './tone';

export type Rgb3 = readonly [number, number, number];
export type BiomeThemeName = 'temperate' | 'arid' | 'arctic' | 'ash';

export interface Mist {
  /** How thick it is at its level, per metre of sight: 0.001 is a light haze, 0.004 hides most at 500 m. */
  readonly density: number;
  /** Metres above its level over which it thins to about a third. */
  readonly height: number;
  /** World height where it is thickest, such as the water's. 0 if left out. */
  readonly level?: number;
  /** How bright the shafts of sunlight in it are, 1 if left out and 0 for none. Presets from High on draw them. */
  readonly shafts?: number;
}

export interface Horizon {
  /** Height in metres of the furthest mountains, which stand 2.7 km away. */
  readonly mountains: number;
  /** World height of the land between the map and them. 0 if left out. */
  readonly level?: number;
}

export interface BiomeTheme {
  readonly name: string;
  /** World-space direction toward the sun (normalized by the shader/shadow frustum). */
  readonly sunDir: Rgb3;
  /** Linear HDR fog & clear color. */
  readonly fogColor: Rgb3;
  /** Direct directional sunlight linear radiance. */
  readonly sunRadiance: Rgb3;
  /** Atmospheric sun-haze tint along the horizon. */
  readonly sunWarmth: Rgb3;
  /** Zenith sky linear color. */
  readonly skyZenith: Rgb3;
  /** Horizon sky linear color. */
  readonly skyHorizon: Rgb3;
  /** Lower-hemisphere ground bounce IBL linear color. */
  readonly groundBounce: Rgb3;
  /** Terrain splat layer 1 dark valley soil/loam. */
  readonly terrainLoam: Rgb3;
  /** Terrain splat layer 1 valley grass/sand/snow primary cover. */
  readonly terrainGrass: Rgb3;
  /** Terrain splat layer 2 dark slope rock strata. */
  readonly terrainRockDark: Rgb3;
  /** Terrain splat layer 2 sunlit slope rock strata. */
  readonly terrainRockLight: Rgb3;
  /** Terrain splat layer 3 elevated ridge stone base. */
  readonly terrainRidgeBase: Rgb3;
  /** Terrain splat layer 3 highest crest highlights. */
  readonly terrainCrest: Rgb3;
  /** Scattered boulder dark rock tone. */
  readonly boulderDark: Rgb3;
  /** Scattered boulder sunlit rock tone. */
  readonly boulderLight: Rgb3;
  /** Upward-facing moss/lichen blend on boulders (0 = dry rock, 0.55 = mossy). */
  readonly boulderLichenStrength: number;
  /** Scattered foliage base tint. */
  readonly foliagePrimary: Rgb3;
  /** Scattered foliage dry/accent tint. */
  readonly foliageSecondary: Rgb3;
  /** Default terrain grid mode (0 = contours+grid, 1 = wireframe, 2 = clean). */
  readonly defaultGridMode: 0 | 1 | 2;
  /** Whether basin water rendering is enabled by default for this biome. */
  readonly waterEnabled: boolean;
  /** World Y height of the water plane when enabled. */
  readonly waterLevel: number;
  /** Colour of the water over a shallow bed and over a deep one. Clear blue if left out. */
  readonly waterShallow?: Rgb3;
  readonly waterDeep?: Rgb3;
  /** Whether scattered boulders are shown for this biome. */
  readonly bouldersEnabled: boolean;
  /** Whether scattered wind-swaying foliage is shown for this biome. */
  readonly foliageEnabled: boolean;
  /** Optional explicit fog distance overrides (when undefined, derived from field size). */
  readonly fogStart?: number;
  readonly fogEnd?: number;
  /** How strongly light on their edges sets units apart from the ground, 1 if left out. Less looks more natural; selected and hovered units keep theirs. */
  readonly unitRim?: number;
  /** Share of a fair sky that drifting clouds cover, 0 to 1. Their shadows cross the ground. None if left out; bad weather closes the sky only for a theme that has clouds. */
  readonly clouds?: number;
  /** Mist that lies low and thins with height, so that what is far stands apart from what is near. None if left out. */
  readonly mist?: Mist;
  /** Hills and mountains beyond the edge of the map. Nothing but sky if left out. */
  readonly horizon?: Horizon;
  /** Multiplies the light of the night sky, for `setTimeOfDay`. 1 if left out; a theme with a bright sky needs less. */
  readonly nightLight?: number;
  /** The curve that fits light to the screen, and the game's own colour grading. Plain ACES if left out. */
  readonly grade?: ColorGrade;
}

/** Float offset into `FrameUniforms` where the 16 biome `vec4<f32>` entries begin. */
export const THEME_UNIFORM_OFFSET = 112;
/** Number of floats written for theme uniforms (16 x `vec4<f32>`). */
export const THEME_UNIFORM_FLOATS = 64;

const WATER_SHALLOW: Rgb3 = [0.030, 0.165, 0.175];
const WATER_DEEP: Rgb3 = [0.006, 0.024, 0.062];

export const BIOME_THEMES: Readonly<Record<BiomeThemeName, BiomeTheme>> = {
  /** Canonical Bloodfront tactical highlands (exact match for the original engine look). */
  temperate: {
    name: 'temperate',
    sunDir: [0.56, 0.72, 0.41],
    fogColor: [0.022, 0.042, 0.068],
    sunRadiance: [2.45, 2.22, 1.88],
    sunWarmth: [0.55, 0.36, 0.22],
    skyZenith: [0.024, 0.052, 0.105],
    skyHorizon: [0.095, 0.155, 0.215],
    groundBounce: [0.035, 0.042, 0.052],
    terrainLoam: [0.055, 0.072, 0.062],
    terrainGrass: [0.095, 0.145, 0.088],
    terrainRockDark: [0.065, 0.074, 0.088],
    terrainRockLight: [0.145, 0.152, 0.165],
    terrainRidgeBase: [0.245, 0.232, 0.185],
    terrainCrest: [0.420, 0.395, 0.335],
    boulderDark: [0.118, 0.124, 0.134],
    boulderLight: [0.215, 0.200, 0.168],
    boulderLichenStrength: 0.55,
    foliagePrimary: [0.085, 0.150, 0.052],
    foliageSecondary: [0.215, 0.190, 0.085],
    defaultGridMode: 0,
    waterEnabled: true,
    waterLevel: -1.8,
    bouldersEnabled: true,
    foliageEnabled: true,
  },
  /** Sun-baked red-ochre badlands, sandstone mesas & warm dusty atmosphere. */
  arid: {
    name: 'arid',
    sunDir: [0.64, 0.68, 0.35],
    fogColor: [0.240, 0.128, 0.076],
    sunRadiance: [2.85, 2.28, 1.65],
    sunWarmth: [0.92, 0.48, 0.22],
    skyZenith: [0.125, 0.078, 0.064],
    skyHorizon: [0.395, 0.215, 0.125],
    groundBounce: [0.140, 0.068, 0.036],
    terrainLoam: [0.205, 0.088, 0.044],
    terrainGrass: [0.315, 0.148, 0.074],
    terrainRockDark: [0.145, 0.062, 0.036],
    terrainRockLight: [0.285, 0.132, 0.072],
    terrainRidgeBase: [0.365, 0.182, 0.098],
    terrainCrest: [0.510, 0.285, 0.168],
    boulderDark: [0.195, 0.088, 0.048],
    boulderLight: [0.345, 0.168, 0.092],
    boulderLichenStrength: 0.0,
    foliagePrimary: [0.175, 0.140, 0.062],
    foliageSecondary: [0.285, 0.210, 0.095],
    defaultGridMode: 2,
    waterEnabled: false,
    waterLevel: -8.0,
    bouldersEnabled: true,
    foliageEnabled: false,
  },
  /** Glacial snowfields, exposed blue-slate cliffs & crisp high-latitude sky. */
  arctic: {
    name: 'arctic',
    sunDir: [0.48, 0.52, 0.70],
    fogColor: [0.115, 0.155, 0.215],
    sunRadiance: [2.35, 2.42, 2.60],
    sunWarmth: [0.42, 0.52, 0.68],
    skyZenith: [0.042, 0.085, 0.165],
    skyHorizon: [0.220, 0.285, 0.365],
    groundBounce: [0.125, 0.155, 0.195],
    terrainLoam: [0.280, 0.335, 0.405],
    terrainGrass: [0.560, 0.615, 0.680],
    terrainRockDark: [0.062, 0.080, 0.108],
    terrainRockLight: [0.165, 0.198, 0.242],
    terrainRidgeBase: [0.450, 0.505, 0.575],
    terrainCrest: [0.740, 0.785, 0.840],
    boulderDark: [0.088, 0.108, 0.142],
    boulderLight: [0.265, 0.305, 0.365],
    boulderLichenStrength: 0.0,
    foliagePrimary: [0.055, 0.095, 0.082],
    foliageSecondary: [0.145, 0.175, 0.165],
    defaultGridMode: 2,
    waterEnabled: true,
    waterLevel: -1.8,
    bouldersEnabled: true,
    foliageEnabled: false,
  },
  /** Volcanic basalt plains, soot ridges & ember-haze horizon. */
  ash: {
    name: 'ash',
    sunDir: [0.60, 0.55, 0.58],
    fogColor: [0.065, 0.048, 0.044],
    sunRadiance: [2.25, 1.72, 1.32],
    sunWarmth: [0.85, 0.32, 0.12],
    skyZenith: [0.025, 0.022, 0.028],
    skyHorizon: [0.165, 0.092, 0.062],
    groundBounce: [0.042, 0.026, 0.022],
    terrainLoam: [0.032, 0.030, 0.032],
    terrainGrass: [0.068, 0.062, 0.058],
    terrainRockDark: [0.024, 0.024, 0.028],
    terrainRockLight: [0.092, 0.084, 0.078],
    terrainRidgeBase: [0.128, 0.112, 0.102],
    terrainCrest: [0.225, 0.188, 0.162],
    boulderDark: [0.036, 0.036, 0.040],
    boulderLight: [0.115, 0.102, 0.095],
    boulderLichenStrength: 0.0,
    foliagePrimary: [0.095, 0.082, 0.052],
    foliageSecondary: [0.145, 0.115, 0.072],
    defaultGridMode: 2,
    waterEnabled: false,
    waterLevel: -8.0,
    bouldersEnabled: true,
    foliageEnabled: false,
  },
};

export function isBiomeThemeName(value: string): value is BiomeThemeName {
  return value === 'temperate' || value === 'arid' || value === 'arctic' || value === 'ash';
}

/** Resolves a built-in biome name or merges partial overrides on top of a base biome preset. */
export function resolveBiomeTheme(
  input: BiomeThemeName | Partial<BiomeTheme>,
  base: BiomeThemeName = 'temperate',
): BiomeTheme {
  if (typeof input === 'string') {
    return BIOME_THEMES[input] ?? BIOME_THEMES[base];
  }
  const parent = (input.name && isBiomeThemeName(input.name) ? BIOME_THEMES[input.name] : BIOME_THEMES[base]);
  return { ...parent, ...input };
}

function writeVec4(out: Float32Array, at: number, rgb: Rgb3, w = 1.0): void {
  out[at] = rgb[0];
  out[at + 1] = rgb[1];
  out[at + 2] = rgb[2];
  out[at + 3] = w;
}

/** Packs a `BiomeTheme` into the 16 trailing `vec4<f32>` slots of `FrameUniforms`. The renderer adds the clouds. */
export function writeThemeUniforms(
  theme: BiomeTheme,
  out: Float32Array,
  offset = THEME_UNIFORM_OFFSET,
): void {
  // The two water colours travel in the spare fourth values of the terrain's.
  const deep = theme.waterDeep ?? WATER_DEEP;
  const shallow = theme.waterShallow ?? WATER_SHALLOW;
  writeVec4(out, offset, theme.fogColor, 1.0);
  writeVec4(out, offset + 4, theme.sunRadiance, 1.0);
  writeVec4(out, offset + 8, theme.sunWarmth, 1.0);
  writeVec4(out, offset + 12, theme.skyZenith, theme.mist?.density ?? 0);
  writeVec4(out, offset + 16, theme.skyHorizon, 1 / Math.max(theme.mist?.height ?? 1, 0.1));
  writeVec4(out, offset + 20, theme.groundBounce, theme.mist?.level ?? 0);
  writeVec4(out, offset + 24, theme.terrainLoam, deep[0]);
  writeVec4(out, offset + 28, theme.terrainGrass, deep[1]);
  writeVec4(out, offset + 32, theme.terrainRockDark, deep[2]);
  writeVec4(out, offset + 36, theme.terrainRockLight, shallow[0]);
  writeVec4(out, offset + 40, theme.terrainRidgeBase, shallow[1]);
  writeVec4(out, offset + 44, theme.terrainCrest, shallow[2]);
  writeVec4(out, offset + 48, theme.boulderDark, theme.boulderLichenStrength);
  writeVec4(out, offset + 52, theme.boulderLight, 1.0);
  writeVec4(out, offset + 56, theme.foliagePrimary, 1.0);
  writeVec4(out, offset + 60, theme.foliageSecondary, theme.horizon?.mountains ?? 0);
}
