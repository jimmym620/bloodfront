# Downstream Game Sync & Engine SDK Guide

Bloodfront is an engine-only repository (`engine/*` + `hosts/web/src/sdk.ts`). Downstream games should vendor or sync Bloodfront cleanly **without forking `tactical.wgsl`, `postfx.wgsl`, or `renderer.ts`**. If the shaders live at another path in your repository, edit only `hosts/web/src/shaders.ts`.

## 1. Shader / Host ABI Version (`SHADER_ABI_VERSION`)

`hosts/web/src/theme.ts` (re-exported from `hosts/web/src/sdk.ts` and `renderer.ts`) exports:

```ts
import { SHADER_ABI_VERSION } from './sdk'; // currently 4
```

- Whenever Bloodfront changes WGSL uniform layouts or bind groups (any file in `engine/render/shaders`), `SHADER_ABI_VERSION` is incremented.
- **Best practice:** Import `WebGpuRenderer` and runtime helpers from `hosts/web/src/sdk.ts` directly so syncing Bloodfront updates shaders and WebGPU bind groups atomically.
- If a game maintains a custom host pass, assert `SHADER_ABI_VERSION === 4` at boot so bind-group changes surface immediately with a clear message instead of a silent WebGPU validation error.

### Current Bind-Group Contract (`SHADER_ABI_VERSION = 4`)
- `tactical.wgsl`:
  - `FrameUniforms`: `284` floats (`1136` bytes) — `220` base floats + `16 x vec4<f32>` biome theme uniforms (`THEME_UNIFORM_OFFSET = 220`, with `fogColor.w` carrying GPU sub-tick `interpAlpha`).
  - `@group(0)`: `frame`, `shadowSampler`, `shadowMap` (`texture_depth_2d_array`, 2 layers: 0 = near cascade, 1 = far 30 Hz cascade), `fowSampler`, `fowMap` (shadow passes bind `@group(0) @binding(0)` uniform-only).
  - `@group(1)`: `texSampler` + `auxTexture` (terrain LOS), OR 4 PBR maps (`aux`, `normal`, `mr`, `emissive`) on units/static props, OR on the VFX and particle passes `sceneDepthTex`, `puffSampler`, `puffLightA`, `puffLightB` and `particles` (bindings 0..4, made by `createVfxBindGroupLayout`).
  - `@group(2)`: `jointMatrices` storage buffer (16 pose banks × 64 joints) on skinned units, OR `particleLayer` when the finished particles are laid over the scene.
  - `@group(3)`: binding 0 = `units` (48-byte `UnitPacked`), binding 1 = `prevUnits` (32-byte `UnitPrevPose` for GPU-side 144 Hz interpolation).
- `cull_compute.wgsl`:
  - `@group(0)`: bindings 0..5 + binding 6 = `prevUnits` (`UnitPrevPose`); `CullParams` carries `interpAlpha` and `flags` (`bit 0` skips far cascade culling on throttled frames).
- `particles_bake.wgsl` (new in 4) bakes the smoke and fire shapes once at startup; `particles_compute.wgsl` moves and sorts the particles. Both belong to `hosts/web/src/particle_gpu.ts` alone.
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

- **Device loss:** pass a third callback to `WebGpuRenderer.create(canvas, onGpuError, onDeviceLost)`; stop your render loop and offer a reload when it fires. `destroy()` does not fire it.
- **Static landmarks:** `renderer.registerStaticPropMesh(id, geom)` or `await renderer.registerStaticPropPbrAsset(id, glbAsset)`, then `renderer.setStaticProps([...])`.
- **RTS structures:** `renderer.setStructureMeshMap({ [defId]: { meshId, scale: [6, 4, 6] } })` + `renderer.syncStructuresFromHud(hud.rts.structures, sampleHeight)` — scales automatically with `build_remaining` and darkens with `health / max_health`.
- Structures whose def has a mapped, registered mesh are no longer also drawn as a fortification box. `bf_write_obstacles` marks structure boxes with `-1 - defId` in slot `7`; rebuild your WASM to get the marker.
- **Per-obstacle meshes & rotation:** Pack yaw into float slot `6` and variant ID into slot `7` of the 8-float obstacle buffer, and call `renderer.registerObstacleMesh(variant, geom)`.

## 4. Particles, Smoke & Fading Wrecks

- **Call it as before:** `particles.reactToSimVfx(vfx, count, dt, sampleGroundHeight, camera.eye)` once a frame. The last argument is new and optional; with it, distant effects use fewer, larger puffs. Each event plays its effect once, at any frame rate.
- **Your own look:** effects are data (`hosts/web/src/particle_effects.ts`). `new VisualParticleSystem({ explosion: [...] })` replaces the ones you name and keeps the rest of `DEFAULT_PARTICLE_EFFECTS`.
- **Your own effects:** `particles.emit(effect, x, y, z, { scale, dir, color, groundY, detail, smoke })` plays any list of `ParticleLayer`s. `VFX_SMOKE = 8` is smoke or dust lit by the sun and by explosions, and `VFX_FIRE = 9` is fire that cools into smoke of its own colour. Sizes, speeds and lifetimes are per layer.
- **Smoke in crowded fights:** explosions close together leave less smoke each, so that units stay in view. This applies to the built-in explosion; pass `smoke` to `emit` for your own.
- `particles.spawnSmokePuff(...)` still spawns a single puff. `renderer.setWind(x, z)` sets the wind that carries smoke and embers, in m/s.
- Particles are drawn at half resolution, sorted from far to near. The simulation's flashes and shock rings lie under them; its tracers, beams and trails go on top.
- Attach `new WreckManager()` to turn fallen infantry into fading corpses and destroyed vehicles/aircraft into charred burning wrecks (`wrecks.noteDeaths(frame.deaths)` per packet → `wrecks.ingestUnits(tick, units, count)` → `wrecks.step(dt, particles)` → `renderer.setWrecks(wrecks.instances)`).
- A unit leaves the render stream when the Fog of War hides it as well as when it dies. `noteDeaths` takes the slot tags of the units the player saw die (`FramePacket.deaths`, `WasmSim.drainDeaths()`, or the `bf_death_count` / `bf_drain_deaths` exports), and once it has been called only listed units leave wrecks. A host that never calls it keeps the old behaviour, a wreck for every unit that vanishes, so call it to stop false wrecks. Add the two exports to your game's `web.blood` (see `tools/scaffold.ts`); a WASM without them is tolerated.

## 5. Native Air Units & Wide-Front Squad Formations

- Define flyers directly in Blood or JSON with `locomotion: Locomotion.Air` (`"air"`) and `cruise_altitude: 16.0`: they fly over ground obstacles at altitude without building flow fields or pushing ground units, and separate cleanly from other aircraft.
- Set `config.formation_width_bias = 2.5` (or issue `AttackMove` with 6+ selected units) to spread infantry waves into wide staggered battle lines across ridges and cover.

## 6. Simulation Changes That Affect Existing Games

- **Structures are solid.** Ground units path around them, and `PlaceStructure` is refused on closed ground or too close to another structure. Scenario setup through `rts.place_structure(..., true)` is not checked, but ground units standing under a structure are moved beside it on the first tick.
- **Flyers:** `Trajectory.Arcing` weapons no longer aim at `Locomotion.Air` units, and flyers neither capture points nor harvest.
- **Snapshots are written as `BFS4`** and keep cached routes, `formation_width_bias`, `flow_refresh_budget` and the game's own words (section 7). `BFS2` and `BFS3` saves still load, with defaults for what they lack.
- **Replay hashes differ** from earlier versions, so lockstep peers must run the same build.

## 7. Your Game's Own Commands

The engine has no patrol, repair or other rules of play. A game adds them in its own files with `bfground.GameRules`, two functions that run inside the tick:

```blood
const PATROL: u32 = 1

fn on_command(mut b: bfground.Battle, call: bfsim.GameCommand) -> bool {
    if call.kind != PATROL || call.unit.is_none() { return false }
    b.game.push(call.unit.raw())                      // remember it
    b.apply(.Move { unit: call.unit, to: call.at })   // and act on it
}

fn on_tick(mut b: bfground.Battle) { /* turn patrols around */ }

pub fn rules() -> bfground.GameRules { bfground.GameRules { on_command, on_tick } }
```

- **Pass `rules()` wherever the battle is stepped**: `bfweb.step` and `bfweb.step_fast` in `web.blood`, `bfcli.run` or `bfcli.run_hosted` in `main.blood`, `bfqa.verify` and `Battle.run` in tests. New games from `./bloodfront new` already do. Left out, every game command is refused. `bench` always runs without them.
- **Keep state in `Battle.game`**, a list of `u64` the engine saves and hashes. It is empty in a new battle and in older saves, so `on_tick` must cope with that. State kept anywhere else breaks saves and lockstep.
- **Give orders with `Battle.apply`**, not `Battle.command`: a replay runs your rules again, so logged orders would be given twice. Draw randomness only from `world.rng`.
- **From the browser** dispatch `{ kind: 'Game', code: PATROL, entityIds, x, z, arg }` through `applyNetCommand` or `LockstepClient.queueCommand`. It works offline, in lockstep and on the desktop host, and a player can only name their own units. Add the `bf_game_command_for` export to your `web.blood` (see `tools/scaffold.ts`).
- `engine/ground/rules_tests.blood` has a complete patrol.
