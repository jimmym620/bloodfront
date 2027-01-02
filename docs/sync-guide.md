# Downstream Game Sync & Engine SDK Guide

Bloodfront is an engine-only repository (`engine/*` + `hosts/web/src/sdk.ts`). Downstream games should vendor or sync Bloodfront cleanly **without forking `tactical.wgsl`, `postfx.wgsl`, or `renderer.ts`**. If the shaders live at another path in your repository, edit only `hosts/web/src/shaders.ts`.

## Moving a Game From a Copied Engine to the Package

The engine is now an installed dependency, so a game no longer copies or edits its files. The rest
of this guide still applies to games that keep a copy.

1. Add the dependency to the game's `package.json` (`"bloodfront": "github:<owner>/<repo>#vX.Y.Z"`,
   `file:` or a packed tarball), with `vite` and `typescript`, and run `bun install`.
2. Delete the copy (`vendor/bloodfront`, the copied web host) and run `bunx bloodfront sync`. It
   points `workspace.blood` at `node_modules/bloodfront` and writes `abi_exports.blood`, the `bf_*`
   forwarders. Then delete from your `web.blood` every export you had only copied: keep `bf_create`
   and whatever you do your own way, and run `bunx bloodfront exports`. Keep `fn rules()` in a
   `.blood` file of the package; the generated `bf_step` and `bf_step_fast` pass it.
3. Add `plugins: [bloodfront()]` (`import bloodfront from 'bloodfront/vite'`) to `vite.config.ts`.
4. Replace the copied `main.ts` with your own page over `createGame` (`bloodfront new` writes a small
   one to start from). Your code imports from `bloodfront` and `bloodfront/style.css` only.
5. Upgrade later with `bun run bloodfront upgrade [version]`.

What used to need an edit, and what replaces it:

| Edit in the copy | Hook or option |
| --- | --- |
| Own unit, obstacle, prop and structure meshes | `meshes` |
| Own theme, particle effects | `theme`, `effects` |
| Particle cap, LOD and other preset numbers | `qualityProfiles` |
| Camera pitch, distance, shake, trauma, start pose | `camera`, `cameraShake`, `camera.addTrauma` |
| WASM somewhere else, own seed | `wasmUrl`, `seed` |
| Own 3D marks (rings, lines, translucent triangles, domes) | `onDraw` with `shapes` |
| Labels and damage numbers over the world | `game.text` (section 12); icons: `worldToClient` in `onFrame` |
| Day and night, rain, snow, fog, your own lights | `game.renderer.setTimeOfDay`, `setWeather`, `addLight` (section 13) |
| Own effects or sounds from battle events | `onVfx`, `onPacket`, `particles`, `audio` |
| Own HUD, menus, end screens | your HTML, filled in `onHud`; `setPaused` |
| HUD of the engine with other radar colours | `attachTacticalHud(game, { minimap })`, or per faction `bfrender.FactionStyle.hud` (section 18) |
| Clicks, hover, hotkeys of your own | `onPointerDown`, `onPointerMove`, `onKeyDown` |
| State your rules keep, shown on the page | `game.hud.gameWords` (your `Battle.game`) |
| Orders your rules understand | `game.dispatch({ kind: 'Game', ... })`, section 7 |
| Selecting units from your own code | `game.select(ids, { additive })` |
| Your own WASM exports, added to `wasm.ts` and the worker | `game.sim.callExport` and `queryExport`, section 9 |
| Spectating | `setFaction` |

## 1. Shader / Host ABI Version (`SHADER_ABI_VERSION`)

`hosts/web/src/theme.ts` (re-exported from `hosts/web/src/sdk.ts` and `renderer.ts`) exports:

```ts
import { SHADER_ABI_VERSION } from './sdk'; // currently 18
```

- Whenever Bloodfront changes WGSL uniform layouts or bind groups (any file in `engine/render/shaders`), `SHADER_ABI_VERSION` is incremented.
- **Best practice:** Import `WebGpuRenderer` and runtime helpers from `hosts/web/src/sdk.ts` directly so syncing Bloodfront updates shaders and WebGPU bind groups atomically.
- If a game maintains a custom host pass, assert `SHADER_ABI_VERSION === 18` at boot so bind-group changes surface immediately with a clear message instead of a silent WebGPU validation error.

### Current Bind-Group Contract (`SHADER_ABI_VERSION = 18`)
- `tactical.wgsl`:
  - `FrameUniforms`: `176` floats (`704` bytes) — `92` base floats, then `lightGrid`, `weather`, `precipitation`, `wind` and `flash` (`vec4` each, new in 14, replacing the two arrays of 16 lights; the `w` of `cameraPos` is the theme's `unitRim`, new in 17), then `16 x vec4<f32>` biome theme uniforms (`THEME_UNIFORM_OFFSET = 112`, with `fogColor.w` carrying GPU sub-tick `interpAlpha` and the `w` of the six terrain colours the theme's deep and shallow water colours, new in 15, and the `w` of eight others and of `lightGrid` clouds, mist and the land beyond the map, new in 16).
  - `@group(0)`: `frame`, `shadowSampler`, `shadowMap` (`texture_depth_2d_array`, 2 layers: 0 = near cascade, 1 = far 30 Hz cascade), `fowSampler`, `fowMap`, `lights` and `lightCells` (storage buffers, bindings 5 and 6, new in 14), `cloudMap` and `cloudSampler` (bindings 7 and 8, new in 16), the `lampShadows` uniform and `lampShadowMap` (`texture_depth_2d_array`, a layer per casting light; bindings 9 and 10, new in 18), `envMap` (binding 11, a cube; `textureNumLevels` of 1 means there is none, new in 18) (shadow passes bind `@group(0) @binding(0)` uniform-only).
  - `@group(1)`: `texSampler` + `auxTexture` (terrain LOS), OR 4 PBR maps (`aux`, `normal`, `mr`, `emissive`) and the `unitMaterial` uniform (binding 5, new in 7; `teamColor` added to it in 9, `occlusion` in 17) on units/static props, OR on the VFX and particle passes `sceneDepthTex`, `puffSampler`, `puffLightA`, `puffLightB`, `particles`, `particleStyles`, `particlePictures` and `ribbons` (bindings 0..7, made by `createVfxBindGroupLayout`; 7 is new in 6), OR `decalHeights` on the scorch marks (binding 0, new in 8).
  - `@group(2)`: `skin` storage buffer (16 pose banks × 64 joints, then a `vec4` per bank for the turret bone, new in 10; then `gait`, `ground`, 32 fixed walk and run poses and their turret `vec4`s, new in 13) on skinned units, OR `particleLayer` when the finished particles are laid over the scene.
  - `@group(2)` on painted terrain (`terrain_painted_fs`, new in 12): `paintSampler`, `paintWeights`, `paintAlbedo`, `paintSurface` (2D arrays) and the `paintInfo` uniform (bindings 0..4, made by `groundPaintLayout`).
  - `@group(3)`: binding 0 = `units` (48-byte `UnitPacked`, with the lean in its last word since 11), binding 1 = `prevUnits` (32-byte `UnitPrevPose` for GPU-side 144 Hz interpolation; its last word is the unit's place in its stride since 13), binding 2 = `unitGround` (the terrain heights, new in 13).
  - `@group(3)` on terrain, painted terrain and water (new in 18): the `reflections` uniform, `reflectionSampler`, `reflectionColor` and `reflectionDepth` (bindings 3..6, made by `Reflections` in `reflections.ts`). `@group(1)` and `@group(2)` of the water and unpainted terrain pipelines that they do not use are empty.
  - Skinned unit vertices are 18 floats: the last (`@location(11)`) is how much the vertex follows the ground, new in 13.
- `cull_compute.wgsl`:
  - `@group(0)`: bindings 0..5 + binding 6 = `prevUnits` (`UnitPrevPose`); `CullParams` carries `interpAlpha` and `flags` (`bit 0` skips far cascade culling on throttled frames).
- `particles_bake.wgsl` (new in 4) bakes the smoke and fire shapes once at startup; `particles_compute.wgsl` moves, collides and sorts the particles, spawns those set off on the GPU and lays the ribbons. Both belong to `hosts/web/src/particle_gpu.ts` alone.
- `postfx.wgsl`:
  - `@group(0)`: `params` (`vec4` × 3 since 18: `p1.w = renderScale`, `p2.x` = 1 with a colour table), `texSampler`, `hdrTex`, `bloomTex`, `aoTex` (binding 4), `heatTex` (binding 5, new in 6; black without hot air), `sunTex` (binding 6, new in 18: sun shafts, and contact shadows in alpha) and `toneTable` (binding 7, new in 18, a 3D texture). `hosts/web/src/bloom.ts` draws the `bloom_*` entries with a layout of its own.
- `sun_pass.wgsl` (new in 18, used by `hosts/web/src/sun_pass.ts` alone) is compiled together with `tactical.wgsl`, whose `@group(0)` it shares; its `@group(1)` is the scene's depth, a texture to blur and a `SunPass` uniform.
- `world_text.wgsl` (new file, used by `hosts/web/src/world_text.ts` alone): drawn into the composite pass after `postfx.wgsl`, with its own bind group.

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
  - A loaded model fits a box of 1 x 1 x 1. Scale each instance by `asset.normScale` and move it by `asset.normOffset` to get the size and place it has in its file; `examples/showcase/page/src/scenery.ts` does both.
- **Textured models keep their own colours:** a glTF material with a base colour texture, on a unit or a static prop, is drawn with that texture and its own roughness, metallic and emissive values: no team tint, and nothing changes per part id. Turret and barrel motion still work. A white model without a texture takes its team's colours as before.
- **Metallic and roughness follow glTF** (changed): a material in a loaded file that leaves out `metallicFactor` or `roughnessFactor` gets 1 for it, as glTF says. It used to get 0.35 and 0.55, which made metal look dull (Blender leaves a *Metallic* of 1 out of the file). This shows on materials that are drawn as authored and have no metallic-roughness texture; with one, the texture is read as it is, as before. A full metal that is also fully rough, with a plain dark colour, can look dark: that is what the file says. A file that should keep the old look sets `metallicFactor: 0.35` and `roughnessFactor: 0.55` on its materials (*Metallic* and *Roughness* on Blender's Principled BSDF). So check models without these factors and re-export the ones that now look wrong. The engine's own generated models are unchanged.
- **Team colours on textured models** (new in 9): give the glTF material a custom property `teamColor`, which Blender exports as `extras` with *Include > Custom Properties* ticked. `"alpha"` tints where the base colour texture's alpha is high, so one texture can hold both kinds of surface. Leave the material's `alphaMode` as it is, since the engine draws it opaque. `true` tints the whole material, for a model that keeps its banners or plates in a material of their own, and costs one more draw call. The texture's brightness stays and its hue is replaced, so paint those parts white or light grey: dark paint gives a dark team colour. Alpha needs a PNG or WebP base colour, as JPEG has none; `bloodfront validate-asset` warns about that. Only the base model is read, LODs follow it.
- **Turrets and barrels** (new in 10), on units:
  - *Without a skeleton*, name the objects: `part_turret` turns to the unit's aim about the middle of the model, `part_weapon` also recoils. `part_hull`, `part_dark` and `part_emissive` pick a colour on models without a texture. A prefix and a Blender suffix are fine (`tank_lod0_part_turret.001`). `import-glb` up to v0.9.0 merged these objects into one, so that the turret stood still, and lost the names of bones: import such models again.
  - *With a skeleton*, name the bones: everything bound to a bone called `turret`, or to one below it, turns about that bone, and bones below it called `barrel`, `weapon`, `gun` or `cannon` recoil. Words may be joined as in `Gun_L` or `gunLeft`. The aim is added to what the clips do, so leave the turret's own turning out of them.
  - A skeleton with a turret bone keeps walking while it fires, and the engine recoils its barrels. Standing, it plays its fire clip, which brings its own recoil; without a fire clip the engine recoils there too. Other skeletons stop walking to play the fire clip, as before.
  - Barrels recoil a fifth of their length. A custom property `recoil` on any of the barrel objects or bones sets the distance instead, in the model's own units, for all barrels of that model. It used to be 45% of the whole unit's length, which still holds for meshes built in code with part id 3.
  - Far LODs of a skeleton model are rigid. They now keep its proportions, which needs nothing from you, and aim if they are marked in either of these two ways.
- **Where shots start:** set `ArchetypeStyle.muzzle: .Some(v3(right, up, ahead))`, in metres from the middle of the unit's feet, and flashes and tracers are drawn from the end of the barrel, turning with the turret and leaning with the hull. With a `right` other than 0 they take turns on both sides, for twin guns. Left out, they start at the unit's middle at `eye_height`, as before. The simulation fires from there in any case, so a shot slips over to its true path in its first 0.3 s, and no hash changes. Sync `particles.ts` with the Blood files: the kind of a shot's VFX row now has the metres it moved in the last tick, over 1000, as its fraction, which `mergeWithSimVfx` slides it by between ticks. Code of yours that reads these rows has to round the kind.
- **How battles are marked**, on `VisualRegistry`: `shot_scale` makes shots in flight thinner or thicker (1 if left out; the showcase uses 0.42), `ricochet: .None` ends deflected shots in sparks in place of the blue ripple, and `status_glow: false` leaves out the amber outline of soldiers in cover and the red one of suppressed units. Left alone, all three look as before.
- **Leaning** (new in 11): hulls lie on the slope under them, rock when they set off, stop or turn, and flyers bank. This is only drawn: the simulation and its hashes do not change.
  - Infantry stands upright. `ArchetypeStyle.lean` sets how much of it a unit shows: `.Some(0.0)` for a building-like unit that has to stay level, about `.Some(0.3)` for a walking machine.
  - A unit record of `write_unit_instances` is now 22 floats, with the up vector's X and Z at 20 and 21. Sync the Blood files, rebuild the WASM and sync the web files together, and use `RENDER_UNIT_STRIDE_FLOATS` rather than 20.
  - A static prop takes a quaternion, `turn: [x, y, z, w]`, applied after its `yaw`. `leanToTurn(x, z)` makes one from a lean.
- **Compressed models** load as they are: `KHR_mesh_quantization`, `EXT_meshopt_compression` and KTX2 textures (`KHR_texture_basisu`, ETC1S or UASTC). Draco is not read. Files from `gltfpack -c` and `-cc` load too; add `-kn -ke -km` to keep node names (turrets, barrels), `teamColor` and materials apart, which it otherwise drops. `bloodfront import-glb ... --compress` writes all of it, after `bun install` in the engine's `tools/` (`node_modules/bloodfront/tools` with the package, again after an upgrade; a model with three 2048 maps takes about half a minute). `bloodfront validate-asset` prints download size and estimated graphics memory. In code, load bytes with `await loadGlbPbrAsset(buffer)`; `parseGlbPbrAsset` cannot start the meshopt decoder. Textures stay compressed on GPUs with BC, ASTC or ETC2 and become RGBA8 elsewhere; their sides should be multiples of 4, and they should carry their mip levels.
  - With the engine as a package there is nothing to add: `createGame` loads these files, the package brings `meshoptimizer` and the transcoder, and `bloodfront()` in `vite.config.ts` keeps Vite from pre-bundling them. A game that keeps a copy runs `bun add meshoptimizer`, copies `gltf_compression.ts`, `ktx2.ts`, `ktx2_transcode.ts`, `ktx2_worker.ts` and `vendor/basis/` with their neighbours and `tactical.wgsl` (it rebuilds Z of two-channel normal maps), and keeps `THIRD_PARTY_NOTICES.md`'s Basis entry with the transcoder.
- **Normal maps** are read as glTF defines them (+X right, +Y up). Before version 7 the red channel came out mirrored, so remove any flip you added at load.
- **Ambient occlusion** (ABI 17): a glTF material whose `occlusionTexture` is the same picture as its `metallicRoughnessTexture` (occlusion, roughness and metalness in red, green and blue, as exporters pack them) has its corners darkened in ambient light, by `strength`. An occlusion picture of its own is not read, so pack it. Models without one look as before.
- **Textures repeat** (changed in ABI 17) where a model's uv goes outside 0 to 1, as glTF says for a file that names no wrapping. They used to smear their last pixels. A model whose uv stays inside looks the same.
- **Glossy glTF materials** stay calm at a distance: their textures have mip levels, and `unit_fs` widens the highlight where the surface or its normal map bends inside one pixel. Author roughness for close up and use the same maps for every LOD. Normal maps have to hold unit-length normals, as a short normal is read as a rougher surface. Leave a few pixels of padding around UV islands, or their neighbours' colours bleed in from far away.
- **Outlines** are smoothed with 4x MSAA on presets whose `msaa` is true, which are `high` and `ultra`, and with FXAA otherwise. It is on at full render scale only, and comes on a moment after start, once its pipelines are compiled. A game with its own `main.ts` should call `renderer.setRenderScale(controller.update(...), controller.getMsaa())`, so that `AUTO` switches MSAA off before it lowers the resolution. Left out, the second argument is true at a scale of 1. `postfx.wgsl`, `renderer.ts` and `quality.ts` have to be synced together.
- **Reflections** (ABI 18): water mirrors the banks, trees, bridges, units and fires above it. The preset's `reflections` field sets it: 0 off (`low`), 1 water with a coarse search (`medium`), 2 water with a fine one (`high`), 3 also the puddles of wet ground in rain, more softly (`ultra`). 0 costs nothing, and neither does a view with nothing that reflects. Puddles cost several times what water does, as they cover much of the screen. It works from the last frame's picture, kept at half the scene's size or less, so only what was on screen can be reflected: what is outside the view, behind something nearer or hidden from above (the underside of a deck) shows as sky, as do smoke and fire seen against the sky, and rays coming back toward the camera fade out, so a steep view shows little. The first frame after a start, a resize, a preset change or a camera cut reflects the sky alone. A game with its own shader copy syncs `tactical.wgsl`, `renderer.ts`, `quality.ts` and `reflections.ts` together.
- **RTS structures:** `renderer.setStructureMeshMap({ [defId]: { meshId, scale: [6, 4, 6] } })` + `renderer.syncStructuresFromHud(hud.rts.structures, sampleHeight)` — scales automatically with `build_remaining` and darkens with `health / max_health`.
- Structures whose def has a mapped, registered mesh are no longer also drawn as a fortification box. `bf_write_obstacles` marks structure boxes with `-1 - defId` in slot `7`; rebuild your WASM to get the marker.
- **Per-obstacle meshes & rotation:** Pack yaw into float slot `6` and variant ID into slot `7` of the 8-float obstacle buffer, and call `renderer.registerObstacleMesh(variant, geom)`.

## 4. Particles, Smoke & Fading Wrecks

- **Call it as before:** `particles.reactToSimVfx(vfx, count, dt, sampleGroundHeight, camera.eye)` once a frame. It also advances the emitters below, so call it with `count` 0 when there are no events. The last argument is optional; with it, distant effects use fewer, larger puffs. Each event plays its effect once, at any frame rate.
- **Effects are data:** an effect is a list of `ParticleLayer`s (`hosts/web/src/particle_effects.ts` describes every field). Each layer has a `look` (`streak`, `spark`, `glow`, `smoke`, `fire`, `debris`, `sprite`, `heat` or `ribbon`), and sets how many, where they start, how they move, and their size, colour and opacity over their life. `new VisualParticleSystem({ explosion: [...] })` or `particles.setEffects({ ... })` replaces the engine's own effects you name and keeps the rest.
- **One-off effects:** `particles.emit(effect, x, y, z, { scale, dir, color, detail, smoke })` spawns each layer's `count`.
- **Effects that keep going:** `const fire = particles.play(effect, x, y, z, { scale, dir, seconds })` also spawns each layer's `rate` every second. Use `fire.moveTo(x, y, z)` to attach it to something that moves and `fire.stop()` to end it; what is in the air lives on.

```ts
import { type ParticleEffect } from './sdk';

const exhaust: ParticleEffect = [
  { look: 'smoke', count: 0, rate: 20, size: [0.2, 0.9], life: [0.8, 1.6], color: [0.5, 0.5, 0.5], gravity: -0.5, drag: 1.5, turbulence: 1.2 },
  { look: 'spark', count: 0, rate: 8, forward: [4, 8], cone: 15, size: [0.06, 0.02], life: [0.6, 1.2], color: [1, 0.7, 0.3], gravity: 12, drag: 0.3, collide: 'bounce' },
];
const emitter = particles.play(exhaust, x, y, z, { dir: [0, 0, 1] });
```

- **Ground:** `collide` makes particles `bounce`, `slide` or `die` on the terrain. They pass through units and buildings.
- **Trails:** a layer's `trail` is an effect its particles leave behind on their way. At most 256 particles carry one at a time; the rest fly without.
- **Ribbons:** a layer with `look: 'ribbon'` is one unbroken strip. In a layer's `trail` it follows each of its particles; in an effect for `play` it follows the emitter, so `moveTo` draws a missile's trail. `life` is how long each piece stays, `size` its half width from new to old, and the colour, size and opacity curves run along it. It covers like smoke, or glows with `blend: 'add'`. `wind`, `turbulence`, `gravity` and `drag` carry it off. Up to 1,536 at once, 256 of them behind emitters, and 512 more behind particles the GPU spawned; whoever finds none free flies without. `emit` has nothing to follow and leaves ribbons out.

```ts
const missile = particles.play([
  { look: 'ribbon', count: 1, size: [0.15, 0.6], life: [1.5, 1.5], color: [0.7, 0.7, 0.7], gravity: -0.3, drag: 1, lit: true },
], x, y, z);
missile.moveTo(nextX, nextY, nextZ); // every frame, then missile.stop()
```

- **Effects set off by particles:** `onHit` is an effect that appears wherever a particle of the layer hits the ground (it needs `collide`), `onEnd` one where its life runs out. The GPU spawns both, so they cost the CPU nothing however many there are. They can hold each other up to 3 deep: a shell that bursts into stars that leave sparks. At most 64 particles of each layer appear per hit. They live in slots of their own, a quarter of the preset's particles on top, and are not in `getCounts()`. Their `trail` can only be a ribbon.
- **Hot air:** `look: 'heat'` bends the view of what is behind it; `glow` is how strongly. Units in front of it stay sharp, and the Low preset leaves it out.
- **Your own pictures:** `await renderer.registerParticleTexture('leaf', blob)`, then `{ look: 'sprite', texture: 'leaf', ... }`. `frames` plays a flipbook, `blend: 'add'` adds light, `lit` takes light from the sun and explosions. Up to 32 pictures, each stretched to 512 x 512.
- **FX editor:** the FX button in the web host edits any effect while it plays. EXPORT saves a JSON file; `effectFromJson(text)` reads it in your game and `parseParticleEffect(layers)` checks layers from elsewhere. To have it in a game with its own page, create `new ParticleEditor(panel, particles, hooks)` and copy the `.fx-*` and `.panel-fx` rules of `style.css`.
- **Smoke in crowded fights:** explosions close together leave less smoke each, so that units stay in view. This applies to the built-in explosion; pass `smoke` to `emit` for your own.
- `particles.spawnSmokePuff(...)` still spawns a single puff. `renderer.setWind(x, z)` sets the wind that carries smoke and embers, in m/s.
- Particles are drawn into a layer of half the scene's resolution (a third or a quarter above about 1,350 pixels of height), from near to far, and those behind solid smoke are skipped. So the cost grows with how much of the screen they cover, far more than with their number. The simulation's flashes and shock rings lie under them, in the same layer; its tracers, beams and trails go on top.
- A blast on an existing scorch mark renews that mark (`particles.spawnDecal`) in place of adding one.
- The graphics preset sets how many can be alive at once, up to 131,072 on High. Beyond that the oldest make way.
- **Coming from ABI 5:** existing effects work as they are. The engine's explosions, heavy muzzle flashes and wreck fires now have hot air over them, and burning chunks a ribbon of smoke and a splash of dust and sparks. Code that reads the particle ring itself: word 14 was the style row and is now `packLink` in `particles.ts`.
- **Coming from ABI 4:** in a layer, `kind: VFX_SMOKE` is now `look: 'smoke'` (and so on) and `bounces: true` is `collide: 'bounce'`. `emit` no longer takes `groundY`; the GPU knows the terrain.
- Attach `new WreckManager()` to turn fallen infantry into fading corpses and destroyed vehicles/aircraft into charred burning wrecks (`wrecks.noteDeaths(frame.deaths)` per packet → `wrecks.ingestUnits(tick, units, count)` → `wrecks.step(dt, particles)` → `renderer.setWrecks(wrecks.instances)`).
- **Tumbling wrecks:** pass the height of the ground as well, `wrecks.step(dt, particles, sampleHeight)`, and wrecks go on as they drove, fall, tumble and come to rest, soldiers fall over and aircraft come down. Call `wrecks.throwBy(particles.blasts)` between `ingestUnits` and `step` so that explosions throw them about. Without `sampleHeight` they lie where the unit died, as before. This is only drawn; 256 of them tumbling at once cost about 0.2 ms a frame.
- **Walkers that topple:** vehicles stay upright when they die. Name those that should fall on their side with `wrecks.setToppling([16 + slot, ...])`, by mesh id.
- **Walls and piles:** make one `new Solids()` and pass it last to both, `wrecks.step(dt, particles, sampleHeight, solids)` and `collapses.step(dt, vfx, vfxCount, sampleHeight, particles, solids)`. Call `solids.setBuildings(boxes)` wherever you call `collapses.noteStructures(boxes)`, and `solids.clear()` wherever you clear those two. Then nothing flies through a building, things come to lie on roofs, rubble and wrecks, and fall on when those go. Without it, wrecks touch only the ground, and pieces of buildings the ground and each other.
- **Ragdolls:** a soldier with a skeleton who dies near the camera falls as a ragdoll, in the pose he was drawn in, thrown by what killed him, in place of the box. The skeleton needs named hands, feet and a head, with knees and elbows (`thigh`, `shin`, `foot` and the like); any other falls as before, as do vehicles. The presets set how many move at once and how near (`ragdolls` and `ragdollDistance`: low 0, medium 24, high 72; 72 moving cost under 1 ms a frame). `createGame` does it by itself; `ragdolls: false` turns it off. On a page of your own: `const ragdolls = new RagdollManager((unit) => renderer.ragdollPose(unit))`, `ragdolls.setLimits(profile.ragdolls, profile.ragdollDistance)`, `wrecks.setRagdolls(ragdolls)`, and each frame `ragdolls.setViewpoint(camera.eye)` before `ingestUnits` and `renderer.setRagdolls(ragdolls)` after `step`. It is only drawn.
- A skinned unit without far models now leaves its own shape as a wreck, where it used to leave a plain box. Give big models an LOD, which the wreck uses instead.
- **Collapsing buildings:** `new CollapseManager(renderer)` breaks a destroyed structure's mesh into up to 28 pieces that fall, pile up and sink away, in a cloud of dust. It works with the engine's boxes and with your own models, textures included. Call `collapses.noteStructures(boxes)` after every `renderer.uploadObstacles(boxes)` and when a battle starts, then each frame `renderer.setDebris(collapses.step(dt, vfx, vfxCount, sampleHeight, particles))`, and `collapses.clear()` with `renderer.setDebris([])` when another battle loads. The pieces look as the building was drawn last, by `syncStructuresFromHud` or as one of your own `setStaticProps`; either way the mesh has to be in `setStructureMeshMap`. A game rule that damages structures should call `Battle.damage_structure`, as `RtsState.damage_structure` gives no event and so no explosion and no collapse. A structure that fog hides does not collapse. Only drawn: the field is clear the moment the structure is destroyed. A mesh is cut up when it is first seen, about 2 ms per 1,000 triangles. `breakMesh` is there for other things that should shatter.
- For loose things of your own, `looseBody`, `throwBody` and `stepBody` in `bodies.ts` do the same for any box. With a `Solids` they also touch buildings and what lies still; call `solids.track(body)` after each `stepBody` if others may land on it, and `solids.remove(body)` when it is gone. Two that move at the same time pass through each other.
- A unit leaves the render stream when the Fog of War hides it as well as when it dies. `noteDeaths` takes the slot tags of the units the player saw die (`FramePacket.deaths`, `WasmSim.drainDeaths()`, or the `bf_death_count` / `bf_drain_deaths` exports), and once it has been called only listed units leave wrecks. A host that never calls it keeps the old behaviour, a wreck for every unit that vanishes, so call it to stop false wrecks. Add the two exports to your game's `web.blood` (see `tools/scaffold.ts`); a WASM without them is tolerated.
- With the Fog of War on, effects and sounds cover only what the player sees, and what their own side does. The `bfweb` host does this by itself. A game with its own Blood host must pass `RenderState.advance` and `AudioMixer.ingest_events` the events from `Battle.events_seen_by`, and call `write_vfx_for_faction` instead of `write_vfx`.
- Create `WebAudioRuntime` while the game loads, not on the first click: it opens the browser's audio output at once, which takes about 250 ms the first time. It stays silent until `unlock`.
- `blastShake(vfx, vfxCount, camera.eye)` is camera trauma per second: call `camera.addBlast(blastShake(vfx, vfxCount, camera.eye), dt)` once a frame, also when nothing explodes. A blast after a quiet spell kicks, and the camera gets used to a barrage; up to v0.10.0 blasts added up, so that a large battle shook it all the time. `camera.addTrauma` is not held back: use it for the moments that should always be felt. A blast within 150 m of the camera shakes it in full, one 400 m away or more not at all. A game whose `main.ts` adds a fixed amount every frame shakes more the higher its frame rate.

## 5. Native Air Units & Wide-Front Squad Formations

- Define flyers directly in Blood or JSON with `locomotion: Locomotion.Air` (`"air"`) and `cruise_altitude: 16.0`: they fly over ground obstacles at altitude without building flow fields or pushing ground units, and separate cleanly from other aircraft.
- Set `config.formation_width_bias = 2.5` (or issue `AttackMove` with 6+ selected units) to spread infantry waves into wide staggered battle lines across ridges and cover.

### Weight and momentum

Three optional fields of `ArchetypeDef` (also in the registry JSON, and as `archetype.<name>.<field>` tuning parameters). Left out, units move as they always did, and the state hashes stay the same.

- `acceleration` (m/s², default 0 = instant): the unit works up to its speed and brakes twice as hard, so it stops at its goal, and rolls to a halt when it is told to stop or stops to fight. About 2 to 3 suits a tank, 6 a light vehicle, 10 a soldier.
- `mass` (any unit of your choice, default 1): in a crowd the heavier of two units gives less way. Only the ratio counts, so either give every archetype a mass or none.
- `slope_slowdown` (default 0): uphill the unit keeps `1 / (1 + slope_slowdown * rise over run)` of its speed. At 2, a slope of 1 in 4 costs a third.

### Water, ships and wading

Set `Terrain.set_water(.Some(level))` in your scenario (or `terrain.water=<level>` as a tuning parameter) and the ground below `level` is under water for the simulation too. A map that does not is dry, as before, and its state hashes and speed stay the same; the theme's water is then only painted on.

- `Locomotion.Foot` and `.Vehicle` wade up to `wade_depth` metres (default 0.5). Structures need ground no deeper than that default.
- `Locomotion.Ship` (`"ship"`) needs `draught` metres of water (default 1) and never goes ashore. It rides at the water's level, so build its model with the waterline at y = 0.
- `Locomotion.Amphibious` (`"amphibious"`) goes anywhere. Afloat, its feet are `draught` metres under the surface, which must be less than its `eye_height`.
- Everything else follows: routes, formations, drop pods, training and `Battle.spawn` put each unit where it can be, a crater can let water in, and shells burst on the surface. Sight is not affected by water.
- Kinds with different needs follow different routes. Each such class of movement costs one byte per cell and flow fields of its own. `Battle.move_class(archetype)` is what `Terrain.nearest_open` and `FlowField.build` take to answer for one kind.
- **Your own `match` on `Locomotion` needs arms for `.Ship` and `.Amphibious`.** Everywhere the engine tells only flyers or infantry apart, both count as vehicles.
- Generate `abi_exports.blood` again (`bloodfront exports`) for the two exports `bf_layer_floats` and `bf_write_layers`. The web host then draws a real surface at the simulated level (`renderer.setSimulatedWater(sim.layers.water)`) instead of the theme's water. A WASM without them is tolerated, and its water is not drawn.
- Bridges and tunnels: section 14.

### Blasts that shove

- `WeaponDef.knockback` (default 0) and `SupportDef.knockback` for strikes: the speed in m/s a hit gives a unit of mass 1. A blast shoves outwards and fades to its edge, a direct hit shoves along the shot, and heavier units get less in proportion. Units slide to a halt, stop at walls and keep their orders. Only hostile units are shoved, as only they are harmed.
- A rule of your own can shove a unit with `Battle.shove(slot, way, knockback)`.

### Wrecks that crash

Two optional fields of `ArchetypeDef`. Left out, a destroyed unit is simply gone, as before, and hashes stay the same.

- `death_weapon`: a weapon whose blast, crater and knockback go off when the unit is destroyed, for friend and foe alike. Close together, they set each other off one after another.
- `crash_damage` (default 0): the wreck goes on as the unit went. One in the air falls and hits what is under it, one on the ground slides to a halt and runs over who is in its way. The damage is `crash_damage * mass * speed² / 2`, and armor does not help: with a mass of 30 and 0.05, a gunship that comes down at 30 m/s does 675, a truck at 8 m/s 48. Bridges and structures take it too. The `death_weapon` of a flyer goes off where it lands.
- `Battle.wrecks` lists the wrecks that still move. `WreckManager` draws them on the same path and spins those that fall.

Turning any of these on changes how battles go, so check your balance afterwards.

### Fixed-wing aircraft, anti-air and attack drones

Everything here is off by default, and battles that use none of it run and hash as before.

- `ArchetypeDef.min_speed` (default 0): above 0, an `Air` unit flies like a fixed-wing aircraft and is never slower than this. It turns at `turn_rate` rad/s, so its arc is `speed / turn_rate` metres wide, slows a little towards `min_speed` in turns, takes `acceleration` into account, and stays over the map. It neither pushes nor is pushed by others, and no `Defensive` leash calls it back. It must not be above `speed`.
  - A `Move` or `AttackMove` does not complete: the aircraft passes over the point, flies on, and comes round again, firing as it goes. `FocusTarget` does the same over the target. With nothing to do (after `Stop`, say) it circles the spot at `min_speed`, on three times its tightest radius. A game that wants it to do something else after one pass watches for the pass and gives the next order.
  - A point closer to the edge than the turn radius is passed at that distance, in a corner at twice that.
  - When destroyed, its wreck falls with its speed (`crash_damage`, `death_weapon`, above). The page banks it into its turns, as it does all flyers (`ArchetypeStyle.lean`).
- `WeaponDef.targets_ground` and `targets_air` (both default true): what the weapon is aimed at, by itself and by `FocusTarget`, which is refused for a kind it may not aim at. Structures are ground. This only concerns aiming: a blast hurts whoever is in it.
- `WeaponDef.lead` (default false, direct fire only): aim where a moving target will be when the shell gets there. `World.vel_x` and `vel_z` hold how fast each unit moved in the last tick, kept only while some weapon leads.
- `WeaponDef.fuse_radius` (default 0): a proximity fuse, for flak. The shell goes off when it passes this near to a hostile flyer, without digging a crater, and hurts by `blast_radius`, which must be at least as large. It sends the usual `Event.Impact`.
- A small attack drone is an `Air` unit with a weapon, or with `death_weapon` and `crash_damage`. Flying it into its target and setting it off is a rule of the game's (section 7).
- Aircraft with ranged weapons need a `sight_range` that reaches from `cruise_altitude`, and the guns that answer them a `range` and `sight_range` to match: range is measured over the ground.

## 6. Simulation Changes That Affect Existing Games

- **Structures are solid.** Ground units path around them, and `PlaceStructure` is refused on closed ground or too close to another structure. Scenario setup through `rts.place_structure(..., true)` is not checked, but ground units standing under a structure are moved beside it on the first tick.
- **Flyers:** `Trajectory.Arcing` weapons no longer aim at `Locomotion.Air` units, and flyers neither capture points nor harvest.
- **Muzzle speed of `Arcing` weapons:** they take the high arc, so more speed means a longer flight. Set `muzzle_speed` to 1.1 to 1.3 times `sqrt(9.81 * range)`. At 146 m/s, a shell aimed 85 m away stays up for 30 seconds and misses anything that moves.
- **Snapshots are written as `BFS8`** and keep cached routes, `formation_width_bias`, `flow_refresh_budget`, the game's own words (section 7), how fast each unit is going, the map's water, and its bridges and tunnels, wrecks that still move, how worn obstacles are (section 17), shells with a proximity fuse and the speeds that leading weapons go by. `BFS2` to `BFS7` saves still load, with defaults for what they lack.
- **Replay hashes differ** from earlier versions, so lockstep peers must run the same build.
- **The picture tells less about the enemy, and more about your game** (nothing to change): order lines show the player's own side and its allies only, and everyone's to a spectator. The engine's HUD shows each faction in the `primary` colour of its `FactionStyle`, which `hud.factions[i].color` carries as `#rrggbb` for a HUD of your own. It leaves out the orbital panel in a game without orbital support, and the order buttons for units the player does not command.
- **Near models reach further in small battles** (nothing to change): with fewer than 500 units on the map, LOD1 and LOD2 begin up to three times further away, so that a few tanks no longer turn into plain boxes in plain sight. Battles with 500 units and more look and cost as before.
- **Shadows at every camera distance** (nothing to change): the sharp shadow map used to cover a fixed 38 m around what the camera looks at, so from further up small units stood without a shadow. It now grows with the distance of the camera, and a soft contact shadow lies under every unit on the ground. `createGame` passes the point the camera looks at. If you call `renderer.render` yourself, give that point as the optional last argument, `focus`; without it the engine works one out. A terrain of your own without a ground texture gets no contact shadows.
- **Bridges without a model of their own** have railings and joints in the roadway, and foam no longer draws a white line along water that is far away.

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

## 8. Controllers and Touch

`attachControls(canvas, camera, inputMap, host)` (from `sdk.ts`) adds both to a battlefield canvas. Call `controls.gamepad.poll(nowMs)` once a frame, before `camera.update`. `host` says whether something is armed (building, an ability, attack-move, editing), whether a dialog or another view blocks the battlefield, whether a lockstep match is on, and gives the sim (`ControlsHost` in `controls.ts`). Sync `controls.ts`, `gamepad.ts`, `touch.ts`, `camera.ts`, `input.ts` and `hud.ts` together, and copy the touch rules at the end of `style.css` (the controller cursor styles itself). A game built on `createGame` has all of this already.

- Selecting and ordering reach the host as made-up mouse `pointerdown`, `pointermove` and `pointerup` events on the canvas, so the mouse's own handlers do the work. Handle `pointercancel` there too, by letting go of any drag without selecting or ordering.
- **Controller** (standard mapping): the left stick pans, the right one orbits and tilts, the triggers zoom. A cursor stands in the middle of the screen: A selects (twice for the same kind, held for a box), X orders (held while panning to set facing), B cancels. `gamepad.deadZone` and `gamepad.curve` tune the sticks, `gamepad.rumble(strength, ms)` shakes the pad.
- Buttons and stick halves are codes (`Pad0`, `PadAxis2+`) bound to `InputAction`s in the same `InputActionMap` as keys. Each press also goes out as a `keydown` with that `code`, so your own `inputMap.matches(...)` shortcuts work with a pad unchanged. `rebind` replaces only the bindings of the same device, and stored maps from before keep their keys and get the pad defaults.
- **Touch:** drag to pan, pinch and twist to zoom and turn, two fingers side by side up or down to tilt. A tap on the ground orders the selection there, on a unit attacks it if hostile and selects it otherwise. A double tap selects the same kind, and a long press then drag draws a box. In a lockstep match a single tap on a unit is always an order, so select your own with a double tap or a box.
- **Prompts:** `lastInputDevice` is `'mouse'`, `'gamepad'` or `'touch'`, `onInputDeviceChange(listener)` reports changes, and `formatKeyCode` / `padLabel` name a binding (`A`, `RT`, `LB`).

## 9. Your Game's Own Exports

Your `.blood` package can export functions of its own and call them from the page, on the main thread or through the worker. Each takes the battle handle first, which the engine passes for you:

```blood
@export("bf_my_supplies_json")
pub fn bf_my_supplies_json(handle: u64, faction: u32, mut out: [u8]) -> u32 {
    std.hot.try_with_box<bfweb.HostSession, u32>(handle) { s =>
        let slot = faction.to_u64()
        let supplies = if slot < s.battle.game.len() { s.battle.game[slot] } else { 0u64 }
        let bytes = std.bytes.of_str("{\"supplies\":$supplies}")
        if out.len() >= bytes.len() {
            for i in 0..bytes.len() { out[i] = bytes[i] }
        }
        bytes.len().to_u32()
    } ?? 0
}
```

```ts
const { supplies } = (await game.sim.queryExportJson('bf_my_supplies_json', 0)) as { supplies: number };
const count = await game.sim.queryExport('bf_my_convoy_count');
await game.sim.callExport('bf_my_reinforce', 2, 100n); // changes the battle
```

- The name must be admitted by `ffi.symbols` in your `package.blood` (`bf_*` as scaffolded). Pick names the engine does not use.
- Pass `u64` parameters as a `bigint`. A `u32` result above 2^31 arrives negative; use `>>> 0`.
- `callExport` may change the battle, so a lockstep match refuses it and it resolves to 0. Change a shared battle with your rules' orders instead (section 7).
- `queryExport` and `queryExportJson` are for reading only and always work. Nothing checks that the export keeps to it.
- A JSON export returns the length of the whole text in bytes and writes it only when `out` is long enough. Returning 0 gives `null`.
- The desktop's native simulation has no WASM exports, so these calls reject there.

## 10. Painted Ground

Map makers paint up to 8 ground layers on the terrain. The paint is only for looks: it never reaches the simulation or its hash. A map without paint is drawn exactly as before, by the same shader and at the same cost.

```ts
const game = await createGame({ canvas });
await game.ground.setLayers([
  { name: 'grass', color: [0.28, 0.36, 0.21] },                    // no art needed
  { name: 'cobbles', albedo: '/cobbles.png', normal: '/cobbles_n.png', roughness: '/cobbles_mr.png', tileSize: 3, tint: [1, 0.95, 0.9] },
]);
game.ground.paint({ x: 10, z: -4, radius: 6, layer: 'cobbles', strength: 1, falloff: 0.25 });
game.ground.erase({ x: 10, z: -4, radius: 2 });
game.ground.fill('grass');                                         // or fill(null) to clear
game.ground.sample(10, -4);                                        // [{ layer, weight }], strongest first

const undo = game.ground.snapshot({ x0: 0, z0: -10, x1: 20, z1: 0 });  // before a stroke
game.ground.restore(undo);

const bytes = game.ground.save();                                  // versioned, run-length encoded
game.ground.load(bytes);                                           // throws for another map or a damaged file
```

- Without `setLayers` there are `DEFAULT_GROUND_LAYERS`: grass, dirt, sand, rock, road, snow, mud and concrete, drawn by the engine. Await `setLayers` before painting with new names. Paint follows its layer by name.
- Pictures go through the engine's texture loader and are kept as 8-bit arrays of at most 1024 texels a side. Normal maps are glTF's (green up); roughness is read from green.
- Paint is a byte per layer on a grid of 1 m texels, or coarser beyond 4096 texels a side: 8 MB of CPU and GPU memory for a 1 km x 1 km map. A new map of another size or place drops it, so load a map first and its paint after.
- On steep ground (changed) the pictures are also drawn from the side, so that they do not stretch into streaks: they blend in from a slope of 37 degrees and take over at 53. A picture stands upright there, its top up. Flat ground looks and costs as before; steep painted ground takes one or two more reads of each layer's pictures. The weights themselves are still painted from above.
- The Low preset draws two layers a pixel in colour only (`groundPaintDetail`); the others draw three with normals, roughness and a second tiling that hides the repeat.
- Movement is not affected. A game that wants mud to slow units sets `Terrain.set_cost` in its own Blood code, normally in the scenario's setup, so that replays and lockstep peers agree. `game.ground.sample` at each cell's centre tells it what is painted there.

## 11. Feet That Grip the Ground (Skinned Units)

Nothing to switch on. For a skinned model with legs the host does two things, in `hosts/web/src/gait.ts`:

- **No sliding.** Walking advances with the distance a unit really moves and turns, not with time. The stride is measured from the walk clip (how fast the planted feet run backwards under the body). A glTF animation's `extras.stride` wins: how far one cycle takes the body, in the model's own units. With a second clip named `run`, `jog` or `sprint` that is faster than the walk, units blend to it by speed. A unit turning on the spot steps round.
- **Feet on slopes.** Near the camera the legs are moved to the ground under each foot, up to 0.4 of the hip's height. It is on for two-legged models; `extras.groundFeet` on any node (`true` or `false`) decides otherwise.

What follows for a game's models:

- The cycle is now as fast as the ground speed asks: a walk clip with a short stride on a fast unit shows quick steps. Author the clip for the unit's speed, add a run clip, or give `extras.stride`.
- `setActiveClipForMesh` still plays a pinned clip by the clock, at its `speed`.
- A host that drives `WebGpuRenderer` itself calls `renderer.setUnitTime(seconds)` with the battle time before `uploadUnitsAndOverlays`; without it units never blend to a run.
- Idle, fire and die still play from the 16 shared pose banks. Units that walk share the 32 fixed poses but each is at its own place in them.

## 12. Text in the World

`game.text` (`WorldText`, `hosts/web/src/world_text.ts`) draws names over units, damage numbers and labels on the map in one draw call over the finished picture, so colours are the ones asked for on every preset and render scale.

```ts
const name = game.text.label('Alpha', { unit: id, color: [1, 1, 1] }); // follows the unit
name.set('Alpha (pinned)');
name.remove();
game.text.label('Hill 204', { at: [x, y, z], size: 2, sizeIn: 'metres', maxDistance: 400, occluded: 'fade' });
game.text.popup('-37', { at: [x, y + 2, z], color: [1, 0.3, 0.3], rise: 1.5, seconds: 1.2, scale: [0.6, 1.4, 1, 1] });
```

- `size` is the font's height: CSS pixels (14 by default), or metres with `sizeIn: 'metres'`.
- `offset` is metres from `at` or from the unit. A unit label without one stands just over the unit.
- `outline` is a colour or `false`. `font` and `weight` are CSS; load web fonts before using them, as each glyph is drawn once and kept.
- `occluded` says what terrain, buildings and units in front of the anchor do: `'hide'`, `'fade'` (default for a label at a place) or `'show'` (default for unit labels and popups).
- A unit's label is hidden while the fog hides the unit, and is removed when the unit is seen to die. A unit that dies out of sight leaves a hidden label, and a new unit that reuses its slot would take it over: remove labels of units your game knows are gone.
- A host that drives `WebGpuRenderer` itself gets the same on `renderer.text`.

Glyphs are made at run time from the browser's fonts, so there are no font files, and accents, Greek, Cyrillic, CJK and so on work. Scripts whose letters join or reorder (Arabic, Hebrew, Indic, Thai) are drawn a whole line at a time: right, but each different line takes its own atlas space, and one wider than about 1,000 atlas pixels (some 20 characters) is not drawn. Colour emoji come out as one-colour shapes. There is no kerning and no line breaking. The atlas holds a few thousand characters; past that, new ones are left out.

Cost of 2,000 labels and 2,000 popups at 1920 x 1080, on an Apple GPU: about 0.15 ms of CPU and 0.4 ms of GPU a frame. Nothing when there is no text.

## 13. Time of Day, Weather and Lights

All three are drawing only: nothing here reaches the simulation. A game that wants rain to slow units does that in its own rules, from the values it set. Call them on `game.renderer` (or your `WebGpuRenderer`). Until you do, the picture is the theme's own, as before.

### Time of day

```ts
// In `onFrame`: a day that lasts ten minutes, starting at 8 in the morning. The engine runs no clock.
game.renderer.setTimeOfDay(8 + seconds * (24 / 600));
game.renderer.setTimeOfDay(null); // back to the theme's fixed sun and sky
```

- `0` to `24`, wrapping. The sun rises at 6, sets at 18 and passes through the theme's `sunDir` at noon; the moon is opposite it. Colours are the theme's, shifted for dusk and night, so biomes keep their own look.
- Direct light and shadows fade out at the horizon, where sun and moon change. Shadows are drawn from at least 22 degrees up, so they never get longer than 2.5 times the height, and move in steps of half a degree.
- `skyAt(theme, hours).daylight` (exported) is 1 by day and 0 by night, for switching your own lamps. Emissive parts of models glow at night by themselves; there are no automatic headlights.
- A theme with a bright sky keeps its nights bright too. `nightLight` in the theme (1 if left out) multiplies the light of the night sky: `{ ...BIOME_THEMES.temperate, nightLight: 0.3 }`.
- `unitRim` in the theme (1 if left out) is how strongly light on their edges sets units apart from the ground. It helps in a busy fight and makes painted or cloth surfaces look glossy from close by: try 0.2 for a natural look. Selected and hovered units keep theirs.
- `clouds`, `mist` and `horizon` in the theme give the scene depth. All three are off if left out, and then nothing changes:

  ```ts
  theme: {
    ...BIOME_THEMES.temperate,
    clouds: 0.35, // share of a fair sky; they drift with the wind and their shadows cross the ground
    mist: { density: 0.0007, height: 26, level: 0 }, // lies low, so that the far side of a valley stands apart
    horizon: { mountains: 420, level: 1 }, // land and hills beyond the edge of the map
  }
  ```

  Rain, snow and fog close the clouds, which then cast no shadows of their own. `level` is a world height: the water's for mist, the plain's for the horizon. Mist of 0.001 suits a map of 500 m; a larger one needs less. At 3840 x 2160 all three together take 0.2 to 1 ms on an Apple GPU.
- With `mist`, the sun draws shafts through it where hills, trees and buildings stand in its way, on the `high` and `ultra` presets. `mist.shafts` is how strong they are: 1 if left out, 0 for none.
- `grade` in the theme is how light becomes the screen's colours. Left out, nothing changes:

  ```ts
  theme: { ...BIOME_THEMES.temperate, grade: { curve: 'agx', exposure: 1.3, contrast: 1.3, saturation: 1.2 } }
  ```

  `aces`, the curve used otherwise, is contrasty and turns bright fire yellow. `agx` keeps its hue and fades to white as film does; it is flat by itself, so raise `contrast` and `saturation` with it. `tint` colours the whole picture. All of it is one table lookup a pixel, whatever you choose.
- `waterShallow` and `waterDeep` in the theme colour the water over a shallow bed and a deep one. Left out, it is clear blue.

### Weather

```ts
game.renderer.setWeather({ rain: 0.8, wetness: 1, wind: [5, 2] }, 20); // blend over 20 s of render time
game.renderer.setWeather({ rain: 0, snow: 1, snowCover: 0.7 }, 30);   // what you leave out stays
game.renderer.setWeather({ rain: 0, snow: 0, fog: 0, wetness: 0, snowCover: 0, wind: [0, 0] }, 10);
game.renderer.flash(1.5, [0.4, 1, 0.2]); // lightning from that direction
```

- Everything is `0` to `1` except `wind` (m/s over x and z); all is `0` until set. `getWeather()` is the weather as it is now.
- `rain` and `snow` fall around where the camera looks and fade out when it is more than 90 m up (gone at 190 m). They are their own draw and take nothing from the particles of battle effects. Either also dims the sun, as does `fog`, which brings the theme's fog closer.
- `wetness` and `snowCover` change the ground and do not follow from `rain` and `snow`: set them yourself, as slowly as they should gather. Snow settles on what faces up, units included.
- `wind` leans rain and snow and carries smoke and dust, the same as `setWind`.
- `flash` lasts about half a second and casts no shadows.

### Lights

```ts
const lamp = game.renderer.addLight({ position: [x, y + 4, z], color: [1, 0.6, 0.25], intensity: 8, radius: 14 });
const beam = game.renderer.addLight({
  position: [x, y + 10, z], color: [0.8, 0.9, 1], intensity: 20, radius: 30,
  cone: { direction: [0, -1, 0.3], angle: 0.5 }, // radians from the middle to the edge
});
lamp.set({ intensity: 2 });
beam.remove();
```

- A light fades to nothing at its `radius`. Spotlights take a `cone`. **A light casts no shadows unless it asks**, see below.
- `maxLights` of the quality preset is how many are drawn: 64 (low), 160 (medium), 320 (high), 640 (ultra); `qualityProfiles` may raise it to 1024. Explosions and muzzle flashes share it. Your lights come first, and effects always have up to 16 places left for them; with more lights than room, the ones nearest the camera are drawn.
- A pixel only reads the lights listed for its 1/64th by 1/64th of the field, up to 128 of them. The cost is in how much lights overlap, so prefer small radii.
- **Shadows:** `castShadow: true` on a light (off without) makes terrain, buildings, props, wrecks and units cast shadows in its light, so a street lamp throws the shadows of walls and soldiers over the ground. `lightShadows` of the quality preset is how many lights cast at once: 0 (low), 2 (medium), 6 (high), 8 (ultra, and the most there can be). The brightest on screen get them and the rest light without; a shadow fades over 0.4 s as its light gains or loses its place. Effects cast none, unless the preset also has `explosionShadows: true` (`qualityProfiles: { high: { explosionShadows: true } }`): then the brightest explosions take the places your lights leave free.
- **Their limits:** a point light looks straight down through one wide view, so nothing is shadowed higher than about 75 degrees from straight below it (ground further out than 3.7 times its height, and the upper parts of walls beside it). One lower than 0.3 of its radius casts as if it hung that high, which keeps a fire on the ground from shadowing only its own feet but shortens its shadows. A spotlight casts over its cone, up to 75 degrees from the middle. Casters nearer than 0.8 m cast nothing, which leaves out a lamp's own housing. A still light keeps its picture until something in its reach changes; with units or fallen soldiers there it is redrawn up to 30 times a second, two lights in a frame at most.
- `maxPrecipitation` of the preset is how many drops or flakes a `rain` or `snow` of 1 draws.

### Shading and quality presets

There are four presets: `low`, `medium`, `high` (the default) and `ultra`, which is for strong graphics cards and for pictures. `qualityProfiles` in `createGame` replaces any value of any of them, so a game can turn each effect on or off by itself:

| Field | Low | Medium | High | Ultra | What it does |
|---|---|---|---|---|---|
| `maxDpr` | 1 | 1.25 | 1.5 | 2 | Most pixels drawn for each CSS pixel, per side. It is most of the cost on a Retina or 4K screen |
| `shadowTileSize` | 256 | 512 | 1024 | 2048 | Pixels along one side of each shadow map |
| `ssaoEnabled` | no | yes | yes | yes | Ambient occlusion: creases and the ground under things get less light from the sky |
| `aoSlices` | 1 | 1 | 2 | 3 | How carefully that is worked out |
| `lightShadows` | 0 | 2 | 6 | 8 | Lights with `castShadow` that cast at once |
| `environmentMap` | no | no | yes | yes | Surfaces reflect a picture of the sky, clouds included; see below |
| `reflections` | 0 | 1 | 2 | 3 | Water mirrors what stands by it; 3 also puddles |
| `contactShadows` | no | no | yes | yes | Short sun shadows of what is too small for the shadow maps |
| `shaftSteps` | 0 | 0 | 10 | 24 | Shafts of sunlight in `mist`; 0 for none |
| `bloomEnabled` | no | yes | yes | yes | Bright light spills over what is around it |
| `msaa` | no | no | yes | yes | Smooth outlines; FXAA otherwise |

`high` drew 2 pixels for each CSS pixel up to v0.11.0. Set `qualityProfiles: { high: { maxDpr: 2 } }` to have that back: it costs about 40% more GPU time on a Retina screen. Occlusion, contact shadows and sun shafts are drawn at half resolution and never at more than a million pixels.

The **Auto** render scale goes by the screen: it lowers the resolution when frames come late because of the GPU, or are about to, and raises it again when they do not. It does not go by GPU time alone, because a graphics card with time to spare slows itself down and then looks just as busy. A page that runs its own loop with `DynamicScaleController` has to call `frame(now)` once for every frame now, beside `update`; `createGame` does it for you. On a screen of 120 Hz or more whose own rate is out of reach, **Auto** draws at every second refresh, evenly (72 frames a second on a 144 Hz screen), and goes back to every one when frames have been cheap enough for some seconds. Such a page then also asks `due(now)` at every `requestAnimationFrame` and skips the frame when it says no.

A game that lists the presets in its own menu should read `GRAPHICS_QUALITIES` and `GRAPHICS_QUALITY_LABELS`, since `ultra` is new.

### What surfaces reflect

On `high` and `ultra` (`environmentMap` in the quality profile), metal, wet ground, glass and water reflect a picture of the sky: a 128-texel cube map with the theme's sky colours, sun glow, clouds and ground bounce, blurred for each roughness, plus the light it throws on matte surfaces. The sun disc is not in it, as direct light covers the sun. `low` and `medium` keep the two-colour sky of `eval_sky_ibl`.

It is drawn again when the sun, the sky's colours or the clouds have changed enough, one face of one blur level a frame, so reflections follow a sudden change of time or theme after 41 frames. Lightning is added in the shader.

To light surfaces with your own picture instead, give an equirectangular one, a Radiance `.hdr` or any image the browser reads, as a URL or its bytes:

```ts
await game.renderer.setEnvironmentPicture('/hangar.hdr', { intensity: 0.8, rotation: Math.PI / 2 });
await game.renderer.setEnvironmentPicture(null); // the sky again
```

- The middle of the picture faces -z, with +x to its right; `rotation` (radians) turns it. It is shrunk to 512 x 256.
- It changes only what surfaces reflect and the light they get from around: the sky you see stays the theme's, and the picture does not follow the time of day (set `intensity` again for that).
- On `low` and `medium` it is kept but not shown. `.hdr` files must be in the usual `-Y +X` order.

## 14. Bridges and tunnels

Units can pass over and under each other at the same spot. A `Deck` is a straight strip above the ground (a bridge) or under it (a tunnel). Add decks to the terrain before you make the `Battle`:

```blood
let ramp = t.add_deck(bfground.Deck.bridge(v3(-36.0, 0.6, 0.0), v3(-12.0, 5.4, 0.0), 7.0, 900.0))  // width, health
let span = t.add_deck(bfground.Deck.bridge(v3(-12.0, 5.4, 0.0), v3(12.0, 5.4, 0.0), 7.0, 900.0))
let tube = t.add_deck(bfground.Deck.tunnel(v3(34.0, 0.6, 44.0), v3(58.0, 0.6, 44.0), 6.0, 4.0))     // width, headroom
```

- **Levels:** `add_deck` returns the deck's level, counted from 1; the ground is 0. `World.level` says which one a unit is on. An end within 1 m of another deck's end joins it, one within 1 m of the ground is a way on and off, and any other end leads nowhere. Chain several decks for ramps, bends and forks. `Battle.spawn` takes a level too.
- **Orders:** `Command.Move`, `.AttackMove` and `.MoveFacing` have `level`, 0 if left out. Units find their own way over bridges and through tunnels; the level matters only when the goal itself is on one.
- **Under a bridge** whoever is no taller than the room below it can pass: a ship, a tank, infantry. Lower ends close the ground under them. A bridge's piers are solid to what goes under it (ships, swimmers, units driving or walking below): routes go around them, and shells pass. `Deck.piers()` says where they stand: rows of columns at both ends, and on a bridge of 25 m and more further rows 15 to 30 m apart, with one to three columns across by its width. A column closes the cell nearest its middle, but never the middle of the way between two rows, so a coarse grid cannot wall a bridge off. The built-in bridge is drawn from the same numbers (`MapDeck.piers`); a game that gives a bridge its own `mesh` should put its piers there too.
- **Sight and fire:** a bridge is a solid slab and the earth over a tunnel is earth, for sight, shells and blasts alike. Who is in a tunnel is seen and hit only through its ends. `Battle.sees_unit(viewer, slot)` answers it all: use it, not `sees`, wherever your game hides units or picks targets.
- **Damage:** shells and blasts wear down a deck with `max_health` above 0. `Battle.damage_deck(level, damage)` and `Battle.restore_deck(level)` do it by rule, and `Event.DeckChanged { level, at, standing }` tells of both. Routes change at once. Units on a falling bridge drop, and lose `Config.fall_damage` (0.1) of their full health per metre; those that land where they cannot be, or were in a tunnel, die. With `fall_damage = 0.0` they are put on the nearest ground instead.
- **In the browser** the engine draws bridges, tunnel portals and ships (`MeshKind.Ship`) by itself, clicks on a bridge mean the bridge, and your own units in a tunnel show as a diamond. Where you turn a click into an order yourself, use `game.moveOrder(point, attack)`, or pass `level: bridgeLevelAt(sim.layers.decks, point)`.
- **Wreckage:** a destroyed bridge breaks into pieces that drop into the water or onto the ground, with dust and splashes, and stumps of its piers stay. It is `CollapseManager`, as for buildings, with the same limit on pieces and the same fading, and a bridge with its own model breaks the same way. Only drawn: the way is closed the moment the bridge is destroyed. `createGame` does it by itself. On a page of your own: after `renderer.setDecks(scene)` call `collapses.noteBridges(scene.spans)`, and pass the water's height as the last argument of `collapses.step`.
- **Your own models:** set `mesh` on the `Deck` to the id of a static prop registered with `renderer.registerStaticPropMesh` (or `registerStaticPropPbrAsset`). A bridge runs along Z, is centred on the origin and has its roadway at y = 0. A tunnel's is the portal, standing at the origin and facing +Z.
- **Shape the ground to the tunnel:** the earth should rise steeply at its ends, or the engine draws a concrete casing until there is enough of it above. Cut the approach into a gentle slope.
- **Your own `match` on `Event`** needs an arm for `.DeckChanged`.
- Generate `abi_exports.blood` again (`bloodfront exports`): the three move orders take a last `level` parameter. An older WASM still works, and sends every order to the ground.
- **Pictures for the built-in meshes:** bridges and portals are plain colours until you give them materials, for the roadway and for the concrete (kerbs, sides, underside, piers, portals); railings and girders stay plain. One of the two may be left out. Pieces of a fallen bridge keep them.

  ```ts
  await game.renderer.setDeckMaterials({
    road: { albedo: 'asphalt_color.jpg', normal: 'asphalt_normal.jpg', orm: 'asphalt_orm.jpg', tileSize: 3 },
    concrete: { albedo: 'concrete_color.jpg', normal: 'concrete_normal.jpg', orm: 'concrete_orm.jpg', tileSize: 2.7 },
  });
  ```
- **Weather** treats a bridge's roadway like the ground: snow settles on it and rain wets it. Nothing settles on water or on the bed under it. Units with fitted feet stand on the roadway.

## 15. Maps

A map file (format at the top of `hosts/web/src/map_editor/map_file.ts`) holds a game's rules, its ground, water, movement costs, cover, bridges, tunnels, obstacles, units, structures, capture points and resource nodes, and what only the picture has: paint, ground layers, sky, weather, props and files of its own. The browser game loads, changes and saves them:

```ts
const game = await createGame({ canvas, mapAssets: [{ key: 'tree', name: 'Tree', kind: 'model', url: '/models/tree.glb' }], map: text });
await game.loadMap(text);                 // a file's text or a `MapDocument`; rejects with a `MapError`
await game.updateMap(before, after);      // only what differs; tick 0, units where the map says
await game.setMapHeights({ x0, z0, x1, z1 }, values); // a brush stroke, the ends excluded
const document = await game.saveMap('Crossing');     // the running battle as a map
```

- **What it replaces:** the whole battle (your scenario's rules included) with the map's data, at tick 0 and paused or running as it was. `Config`, tick length, seed and the orbital theater stay. A refused map changes nothing; the error names the place (`map.objects[3].archetype`).
- **Capture points and resource nodes:** objects of kind `capture_point` (`x`, `z`, `radius`, `owner`, `capture_rate`, `resource`, `income`, `victory_points`) and `resource_node` (`x`, `z`, `radius`, `resource`, `amount`, `harvest`). Names stand for factions and resources; `owner` and a point's `resource` may be `null`. A loaded map starts with no capture under way. The editor draws their circles while editing; during Play only the minimap marks capture points, and nodes are not drawn, so a game that wants them seen draws them from its own shapes. A game that placed them by code must not add them a second time.
- **Movement costs and cover:** `map.cost` and `map.cover` are base64 of one byte a grid point, row by row along x, as `Terrain.set_cost` (0 closes the cell) and `Terrain.set_cover` (percent, 0 to 100) take them. Each is left out when every cell is 1 or 0, so other maps are byte for byte as before. `Battle.map_json` writes what your scenario set by code; a cell under a structure has the ground's own cost, and obstacles close their cells again on loading, also ones your code had reopened. A game that added them to a loaded map from its own section of the file can now leave that to the map; doing both still works, as its code runs after.
- **Passage tool:** the editor brushes normal, slow and blocked ground (key 0) and tints the last two while it is active. It has no brush for cover.
- **Not part of a map:** what is under way.
- **Models:** a `prop` is drawn with the model its `model` key names, in `GameOptions.mapAssets` or the file's `assets`. A bridge or tunnel with `model` uses that mesh as described in section 14. A key nobody has is warned about and left out.
- **Names:** archetypes and factions keep the looks your scenario gave them by name; new names get the default look.
- **Lockstep:** `loadMap`, `updateMap` and `setMapHeights` are refused during a match. `GameOptions.map` loads before a match starts.
- **Reset:** `game.reset()` starts your scenario again and takes the map's paint, layers, sky, weather and props off the picture.
- **In Blood:** `bfground.load_map_json(text, running, rng, theater)` and `Battle.map_json(name)` are pure, for a native game or a server.
- **Action for a game:** generate `abi_exports.blood` again (`bloodfront exports`) and rebuild; an older WASM gives a clear error from `loadMap` and everything else is unchanged. A WASM from before movement costs ignores `cost` and `cover`, and `updateMap` with changed costs needs `bf_set_costs`. A game that drives `SimClient` itself gets a second argument to `sim.onWorld`, `rebuilt`: false means the grid stayed and the packet holds only the chunks that differ.

## 16. The map editor

`attachEditor` puts the engine's map editor on your game, next to `attachTacticalHud`:

```ts
const editor = attachEditor(game, { playHud: [myHudElement] });
await editor.open();          // edits the running battle, which is paused
await editor.open(mapText);   // or a map of yours
await editor.close();         // the page is as before
```

- The editor's code is fetched on the first `open`; a game that never calls it does not load it.
- It edits a `MapDocument` and shows it through the game's `loadMap`, `updateMap`, `setMapHeights` and `saveMap`. A build without them makes `open` reject.
- `options.slots` takes your elements for the FX and Rigging workspaces, `onWorkspace` tells you which one shows, and `playHud` lists the parts of your HUD to keep over the map during Play. `files` and `drafts` replace where maps and autosaves go.
- While you edit, the pointer and the keys are the editor's: neither the engine's shortcuts nor your `onKeyDown` hooks run. During Play they are your game's again, except Space (pause), the full stop (one tick), Shift+F5 (stop) and those with Ctrl or Cmd.
- The arrows pan the camera and a right drag turns it. While it is being dragged, letters fly it as in the game.
- `game.on(hooks, { first: true })` puts a tool of your own before the other hooks in the same way.
- The demo's first map editor (`editor.ts`, `MapEditorController`) is gone. Maps it exported still open, with `decodeMap` or `sim.loadMap(text)`.
- **A game that used `MapEditorController` with its own `main.ts`** (no `createGame`): delete its import and wiring, then choose one.
  - Move to `createGame` and call `attachEditor` as above. This is the supported way.
  - Call `attachEditor(myGame)` with an object of your own that has what `EditorGame` (`attach_editor.ts`) lists: `canvas`, `camera`, `sim`, `ground`, `guard`, `on`, `paused`, `speed`, `setPaused`, `setSpeed`, `step`, `sampleHeight`, `worldToClient`, and `loadMap`, `updateMap`, `setMapHeights` and `saveMap` (`createMapHost` in `map_host_game.ts` makes those four from your `sim`, renderer and assets). `open` rejects without them. `on` has to pass your pointer and key events to the hooks it is given.
  - Do without an editor in the game, and make maps with a page built on `createGame`.

## 17. Destructible obstacles, crater rims and stripped cover

All of it is off unless you ask for it: an obstacle without health is as it was, and battles replay to the same hashes.

```blood
// A house that takes 300 points of damage, and leaves rubble that hurts those beside it as it falls.
terrain.add_obstacle(bounds, 300.0, bfground.Rubble { cover: 50, cost: 3, collapse_damage: 40.0 })

let down = b.damage_obstacle(index, 120.0)  // true when this hit brings it down
```

- **Damage:** as for structures, all of it counts. A shell that hits an obstacle does its full damage, a blast that reaches one its damage less the further off it is, and wrecks that fall on one their crash damage. Whoever fired: obstacles are neutral. A rifle wears a house down too, so give it health to match.
- **When it falls:** it stops blocking movement, sight and shells, routes are planned anew, and the cells under it get the rubble's `cover` and `cost` (0 leaves them closed). Units on the ground within or beside it lose `collapse_damage` hit points. `Event.ObstacleDestroyed { index, at, size }` says so. It stays in `Terrain.obstacles` (`Obstacle.standing()` is false), so the other indices do not change.
- **Web host:** `bf_write_obstacles` keeps a fallen box in its place with a size of 0, and `createGame` does the rest: it breaks up and falls as structures do, and rubble, wrecks and scattered props stop treating it as solid. Where your own static prop is drawn in its place, set `obstacle: index` on the prop (index in the order you added them): the prop goes, and its mesh is what breaks. Several props may name one obstacle. One that also has `afterFall: true` is the other way round: it appears when the obstacle falls, for the rubble it leaves. A host that reads the boxes itself skips those of size 0.
- **Map files:** an `obstacle` object may have `max_health`, `rubble_cover`, `rubble_cost` and `collapse_damage`. `Battle.map_json` writes them for standing ones and leaves out fallen ones, whose rubble is in `cost` and `cover`.
- **Crater rims:** `Config.crater_rim` (0 to 1) is the share of the dug earth thrown up into a ring around each crater, out to 1.6 radii. `Terrain.crater` takes it as an optional `rim`.
- **Stripped cover:** `Config.cover_strip` is the percent of cover that a blast of 100 damage takes from the cell at its centre, fading to nothing at its radius, so that woods thin out. A blast high above the ground takes none.
- **Saves and hashes:** snapshots are `BFS8` and keep all of it.
- **Action for a game:** none unless you use it. Rebuild the WASM and the web host together. Code that matches every `bfground.Event` needs an arm for `ObstacleDestroyed`, and code that builds `bfground.Obstacle` or reads `Terrain.obstacles` should check `standing()`.
- **Water:** water is one level for the whole map (`Terrain.set_water`), so ground dug below it is under water, linked to a river or not: units wade or are stopped by it as anywhere else, and the web host draws it. A game that wants dry pits keeps its craters above the level, as the showcase did with a rule of its own until now.

### Props that fall (web host)

Mark a static prop `breakable` and blasts and heavy vehicles knock it over. Only drawn: the simulation, its hashes and its cover do not change (`cover_strip` above is what thins a wood's cover).

```ts
renderer.setStaticProps([
  { meshId: PINE, x, y, z, sx: 4, sy: 8, sz: 4, breakable: {
    reach: 0.8,                                     // felled within this share of a blast's radius
    stump: { meshId: STUMP, x, y, z, sx: 0.5, sy: 0.6, sz: 0.5 },
  } },
  { meshId: WALL, x: x2, y, z, breakable: { gone: true, stump: { meshId: RUBBLE, x: x2, y, z } } },
]);
```

- A blast near the ground lays a prop down away from it, about the foot of its mesh, to rest on the ground under its top. `gone: true` takes it away instead, for the `stump` to replace it.
- A vehicle knocks props over when it moves, is on the ground and is at least 1.6 m wide (`ArchetypeDef.size`). Soldiers and aircraft do not.
- A standing prop costs nothing each frame and instanced drawing stays. At most 96 fall at once; others wait their turn. Indexing 10,000 props takes 2 ms, 96 falling under 0.1 ms a frame, and 5,000 moving vehicles about 0.2 ms.
- A prop stays down while you pass the same objects to `setStaticProps` again. `createGame` stands all up when another battle starts. It works for `setStaticProps` and `setMapProps`, not for the engine's own scattered rocks and tufts.
- A page with its own loop calls `renderer.stepProps(dt, particles.blasts, sampleHeight, units, unitCount, particles)` after `particles.reactToSimVfx`, and `renderer.resetProps()` for another battle.

### Ground that shelling turns to mud (web host)

`createGame({ groundScars: true })`, or `{ groundScars: { layer: 'soil', strength: 0.45, reach: 0.65 } }`: every blast near the ground paints uneven patches of that layer into the ground paint (section 10), and they build up where shells keep falling. Off by default.

- `layer` has to be one of the ground's layers; the engine's own have `mud`.
- A map without paint works: it changes to the painted shader at its first scar, so from then on it costs what painted ground costs. Before that, and with the option off, nothing changes.
- The paint is the game's own `game.ground`, so `sample` and `save` see the scars. Another battle restores the paint as it was before the first scar, in squares of 32 texels: paint of yours made in such a square afterwards goes too.
- One blast is painted each frame (about 0.01 ms, and a small upload), and blasts beyond 64 waiting are dropped. A page with its own loop uses `new GroundScars(game.ground)`: `note(particles.blasts, sampleHeight)`, `step()` once a frame, `clear()`.
- **Action for a game:** none unless you use these. Sync the web files; no shader or ABI change.

## 18. Coming From v0.8.0 With a Web Host of Your Own

### Which files go together

- **`sdk.ts` re-exports the whole engine**, so it needs all of `hosts/web/src` (the `*.test.ts` files, `fake_*.ts` and `main.ts` aside), with `map_editor/`, `fonts/`, `vendor/` and the shaders. A copy of only some of it fails with `TS2307` (`Cannot find module './match_guard'`, `'./map_editor/map_document'` and so on).
- **`sim_client.ts` alone** needs `sim_worker.ts`, `wasm.ts`, `net.ts`, `profiler.ts`, `layers.ts`, `match_guard.ts`, `ground_paint.ts`, `theme.ts`, `sky.ts`, `weather.ts`, `map_editor/map_file.ts` and `map_editor/map_document.ts`.
- **Contact shadows:** `renderer.ts` and `tactical.wgsl` go together (the patch under a unit is now an indexed draw), so that slopes no longer cut it into hard wedges.

Taking the whole folder, or moving to the package (first section), saves keeping these lists.

### HUD colours

The faction dots, capture points and radar of the engine's HUD now show a side in the colour of its `bfrender.FactionStyle`, not in a fixed blue and orange. That is its `primary`, or the `accent` where `primary` is white, grey or black and `accent` is not. To name another:

```blood
vr.set_faction(ALPHA, bfrender.FactionStyle { primary: hull, secondary: shade, accent: trim, hud: .Some(bfrender.Rgb.new(0.2, 0.6, 1.0)) })
```

- A HUD of your own reads it as `FactionHud.color`. Sync the Blood files, rebuild the WASM and sync the web files together.
- `attachTacticalHud(game, { minimap: { units: 'primary' } })` (or `'accent'`) still draws the radar in the units' own paint.

### Buildings look darker

Static props no longer have the blue light on their edges that units have, which buildings drawn as props had up to v0.9.0. **No theme setting brings it back:** `unitRim` scales that light on units only. To make buildings lighter, give the props a lighter `primary` or texture.
