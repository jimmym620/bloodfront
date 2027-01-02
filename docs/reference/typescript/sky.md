<!-- Written by scripts/gen-reference.ts from the source. Do not edit. -->

# Themes, sky, weather and lights

From `import ... from 'bloodfront'`. [All subjects](../README.md).

[`Atmosphere`](#atmosphere) · [`BIOME_THEMES`](#biome_themes) · [`BiomeTheme`](#biometheme) · [`BiomeThemeName`](#biomethemename) · [`CLEAR_WEATHER`](#clear_weather) · [`ColorGrade`](#colorgrade) · [`EFFECT_LIGHT_RESERVE`](#effect_light_reserve) · [`EnvironmentPictureOptions`](#environmentpictureoptions) · [`LightCone`](#lightcone) · [`LightHandle`](#lighthandle) · [`LightSpec`](#lightspec) · [`MAX_LIGHTS`](#max_lights) · [`Rgb3`](#rgb3) · [`SHADER_ABI_VERSION`](#shader_abi_version) · [`THEME_UNIFORM_FLOATS`](#theme_uniform_floats) · [`THEME_UNIFORM_OFFSET`](#theme_uniform_offset) · [`ToneCurve`](#tonecurve) · [`Weather`](#weather) · [`gradeColor`](#gradecolor) · [`isBiomeThemeName`](#isbiomethemename) · [`resolveBiomeTheme`](#resolvebiometheme) · [`skyAt`](#skyat) · [`writeThemeUniforms`](#writethemeuniforms)

## Atmosphere

```ts
interface Atmosphere {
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
```

## BIOME_THEMES

```ts
const BIOME_THEMES: Readonly<Record<BiomeThemeName, BiomeTheme>>
```

## BiomeTheme

```ts
interface BiomeTheme {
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
```

## BiomeThemeName

```ts
type BiomeThemeName = 'temperate' | 'arid' | 'arctic' | 'ash';
```

## CLEAR_WEATHER

```ts
const CLEAR_WEATHER: Weather
```

## ColorGrade

```ts
interface ColorGrade {
  /** `aces` if left out. */
  readonly curve?: ToneCurve;
  /** Multiplies the light before the curve. 1 if left out. */
  readonly exposure?: number;
  /** Above 1 sets dark and bright further apart. 1 if left out. */
  readonly contrast?: number;
  /** 0 is grey, 1 as it is. 1 if left out. */
  readonly saturation?: number;
  /** Multiplies the finished colour's channels, as a filter in front of the lens does. White if left out. */
  readonly tint?: Rgb3;
}
```

## EFFECT_LIGHT_RESERVE

```ts
const EFFECT_LIGHT_RESERVE = 16
```

Places kept free for battle effects when the game asks for more lights than there is room for.

## EnvironmentPictureOptions

```ts
interface EnvironmentPictureOptions {
  /** Multiplies the picture's light, 1 if left out. */
  intensity?: number;
  /** Turns the picture about the vertical, in radians. */
  rotation?: number;
}
```

## LightCone

```ts
interface LightCone {
  /** Which way the light points. Any length. */
  direction: Rgb3;
  /** Radians from `direction` to the edge of the cone, up to PI / 2. */
  angle: number;
  /** Share of `angle` over which the edge fades, 0 to 1 (0.2 without). */
  softness?: number;
}
```

## LightHandle

```ts
interface LightHandle {
  /** Changes some of the light. Does nothing after `remove`. */
  set(changes: Partial<LightSpec>): void;
  remove(): void;
}
```

## LightSpec

```ts
interface LightSpec {
  /** World position in metres. */
  position: Rgb3;
  /** Linear colour. */
  color: Rgb3;
  intensity: number;
  /** Metres at which the light has faded to nothing. */
  radius: number;
  /** Makes it a spotlight. */
  cone?: LightCone;
  /**
   * Walls, trees and units cast shadows in its light, if it is among the `lightShadows` of the quality
   * preset that matter most from where the camera is. Off without.
   */
  castShadow?: boolean;
}
```

A point light, or a spotlight when it has a `cone`.

## MAX_LIGHTS

```ts
const MAX_LIGHTS = 1024
```

Room in the light buffer. `maxLights` of the quality preset says how many of them are drawn.

## Rgb3

```ts
type Rgb3 = readonly [number, number, number];
```

## SHADER_ABI_VERSION

```ts
const SHADER_ABI_VERSION = 18
```

Explicit ABI version for the `tactical.wgsl` + `postfx.wgsl` shader/renderer contract.
Bump whenever uniform layouts or bind groups change so downstream games can assert sync parity.

## THEME_UNIFORM_FLOATS

```ts
const THEME_UNIFORM_FLOATS = 64
```

Number of floats written for theme uniforms (16 x `vec4<f32>`).

## THEME_UNIFORM_OFFSET

```ts
const THEME_UNIFORM_OFFSET = 112
```

Float offset into `FrameUniforms` where the 16 biome `vec4<f32>` entries begin.

## ToneCurve

```ts
type ToneCurve = 'aces' | 'agx';
```

`aces` is contrasty, and turns bright colours toward pure ones: fire goes yellow. `agx` keeps hues and lets
bright light fade to white as film does, which suits explosions and a low sun.

## Weather

```ts
interface Weather {
  /** 0 to 1, how hard it rains. */
  rain: number;
  /** 0 to 1, how hard it snows. */
  snow: number;
  /** 0 to 1, how close the fog comes. */
  fog: number;
  /** Over the ground (x, z) in m/s. It leans rain and snow and carries smoke and dust. */
  wind: readonly [number, number];
  /** 0 to 1, ground darkened and glossy with water. */
  wetness: number;
  /** 0 to 1, how much of what faces up is white. */
  snowCover: number;
}
```

How wet, snowy, foggy and windy it looks. Drawing only.

## gradeColor

```ts
function gradeColor(grade: ColorGrade, light: Rgb3): [number, number, number]
```

What `grade` makes of `light` (linear), as the screen's own values, 0 to 1.

## isBiomeThemeName

```ts
function isBiomeThemeName(value: string): value is BiomeThemeName
```

## resolveBiomeTheme

```ts
function resolveBiomeTheme(
  input: BiomeThemeName | Partial<BiomeTheme>,
  base: BiomeThemeName = 'temperate',
): BiomeTheme
```

Resolves a built-in biome name or merges partial overrides on top of a base biome preset.

## skyAt

```ts
function skyAt(theme: BiomeTheme, hours: number): Atmosphere
```

The scene at `hours` (0 to 24, wrapping). Everything changes smoothly: direct light is gone at the
horizon, which is where the sun gives way to the moon.

## writeThemeUniforms

```ts
function writeThemeUniforms(
  theme: BiomeTheme,
  out: Float32Array,
  offset = THEME_UNIFORM_OFFSET,
): void
```

Packs a `BiomeTheme` into the 16 trailing `vec4<f32>` slots of `FrameUniforms`. The renderer adds the clouds.
