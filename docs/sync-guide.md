# Downstream Game Sync & Engine SDK Guide

Bloodfront is an engine-only repository (`engine/*` + `hosts/web/src/sdk.ts`). Downstream games should vendor or sync Bloodfront cleanly **without forking `tactical.wgsl`, `postfx.wgsl`, or `renderer.ts`**.

## 1. Shader / Host ABI Version (`SHADER_ABI_VERSION`)

`hosts/web/src/theme.ts` (re-exported from `hosts/web/src/sdk.ts` and `renderer.ts`) exports:

```ts
import { SHADER_ABI_VERSION } from './sdk'; // currently 2
```

- Whenever Bloodfront changes WGSL uniform layouts or bind groups (`tactical.wgsl` or `postfx.wgsl`), `SHADER_ABI_VERSION` is incremented.
- **Best practice:** Import `WebGpuRenderer` and runtime helpers from `hosts/web/src/sdk.ts` directly so syncing Bloodfront updates shaders and WebGPU bind groups atomically.
- If a game maintains a custom host pass, assert `SHADER_ABI_VERSION === 2` at boot so bind-group changes surface immediately with a clear message instead of a silent WebGPU validation error.

### Current Bind-Group Contract (`SHADER_ABI_VERSION = 2`)
- `tactical.wgsl`:
  - `FrameUniforms`: `284` floats (`1136` bytes) — `220` base floats + `16 x vec4<f32>` biome theme uniforms (`THEME_UNIFORM_OFFSET = 220`).
  - `@group(0)`: `frame`, `shadowSampler`, `shadowMap`, `fowSampler`, `fowMap` (shadow passes bind `@group(0) @binding(0)` uniform-only).
  - `@group(1)`: `texSampler` + `auxTexture` (terrain LOS), OR 4 PBR maps (`aux`, `normal`, `mr`, `emissive`) on units/static props, OR `sceneDepthTex` on VFX/smoke passes.
  - `@group(2)`: `jointMatrices` storage buffer (16 pose banks × 64 joints) on skinned units.
  - `@group(3)`: `units` packed 48-byte storage buffer on GPU-culled units.
- `postfx.wgsl`:
  - `@group(0)`: `params` (`vec4` × 2, `p1.w = renderScale`), `texSampler`, `hdrTex`, `bloomTex`, `aoTex` (binding 4).

## 2. Customizing Biomes Without Forking Shaders

Use built-in generic presets (`'temperate' | 'arid' | 'arctic' | 'ash'`) or merge custom colors:

```ts
renderer.setTheme('arid', { applyDefaults: true });

// Or custom biome overrides:
renderer.setTheme({
  name: 'arid',
  fogColor: [0.24, 0.128, 0.076],
  terrainGrass: [0.315, 0.148, 0.074],
  boulderLichenStrength: 0.0,
  foliageEnabled: false,
  defaultGridMode: 2,
});
```

## 3. First-Class 3D Static Props, Structures & Obstacle Variants

Never shoehorn buildings or landmarks into live unit slots:

- **Static landmarks:** `renderer.registerStaticPropMesh(id, geom)` or `await renderer.registerStaticPropPbrAsset(id, glbAsset)`, then `renderer.setStaticProps([...])`.
- **RTS structures:** `renderer.setStructureMeshMap({ [defId]: { meshId, scale: [6, 4, 6] } })` + `renderer.syncStructuresFromHud(hud.rts.structures, sampleHeight)` — scales automatically with `build_remaining` and darkens with `health / max_health`.
- **Per-obstacle meshes & rotation:** Pack yaw into float slot `6` and variant ID into slot `7` of the 8-float obstacle buffer, and call `renderer.registerObstacleMesh(variant, geom)`.

## 4. Native Alpha-Blended Dark Smoke & Fading Wrecks

- Emit non-additive lit dark smoke/dust via `particles.spawnSmokePuff(...)` (`VFX_SMOKE = 8`), rendered in Pass 2.5 ahead of additive fire and tracers.
- Attach `new WreckManager()` to turn fallen infantry into fading corpses and destroyed vehicles/aircraft into charred burning wrecks (`wrecks.ingestUnits(tick, units, count)` → `wrecks.step(dt, particles)` → `renderer.setWrecks(wrecks.instances)`).

## 5. Native Air Units & Wide-Front Squad Formations

- Define flyers directly in Blood or JSON with `locomotion: Locomotion.Air` (`"air"`) and `cruise_altitude: 16.0`: they fly over ground obstacles at altitude without building flow fields or pushing ground units, and separate cleanly from other aircraft.
- Set `config.formation_width_bias = 2.5` (or issue `AttackMove` with 6+ selected units) to spread infantry waves into wide staggered battle lines across ridges and cover.
