# Bloodfront — Architecture Specification

## 1. Design Goals

1. **Deterministic Simulation First**: Simulation state advances exclusively through `Battle.step()` consuming the tick-stamped command log, with fixed timestep (`dt`), a seeded deterministic RNG, and zero OS/GPU/wall-clock side effects (enforced by Blood’s `needs { ... }` effect system and `caps: []` on every engine package).
2. **Coupled Multi-Theater Layers**: Support Ground Tactical (now), Orbital/Space Tactical (Phase 5), and Strategic Galaxy (Phase 5) on one shared ECS/replay/render core—without trying to simulate a 1:1 solar-system-to-foxhole coordinate space.
3. **Canonical WGSL + Deterministic Diagnostic AOV Host**: Real-time 3D rendering uses the single WGSL PBR shader suite (`engine/render/shaders/tactical.wgsl` + `postfx.wgsl`) in `hosts/web` (WebGPU). For driver-independent headless CI, golden diffs, and exact pixel picking (`--aov`, `--pick`), `hosts/native` runs a pure-Blood deterministic software AOV rasterizer against the same `bfrender.RenderState` frame buffers (zero GPU driver variance across machines).
4. **Agent-Native Verification**: Treat headless simulation metrics, deterministic replay hashes, AOV visual captures (`albedo`, `id`, `depth`, `los`), pixel picking, and self-describing catalogs as core engine modules, not afterthoughts.
5. **Provider-Agnostic Agent Integration**: The Blood engine has zero LLM SDK dependencies. Agents across any provider (or T3 Code’s multi-provider router) interact via the JSON CLI, `engine-mcp`, and `SKILL.md`.

---

## 2. Module DAG

Dependencies flow strictly downward. `scripts/dag.sh` enforces this graph:

```text
external games / examples/*   (game-defined archetypes, maps, factions; examples are engine test fixtures)
   │
   ▼
tools/cli, tools/mcp          (JSON CLI, catalog, MCP server, dev orchestrator)
   │
   ▼
hosts/web, hosts/native       (WASM/WebGPU browser shim, headless software rasterizer)
   │
   ▼
engine/qa                     (scenario runner, telemetry, invariants, AOV/golden checks)
   │
   ├──► engine/render         (RenderFrame snapshot, instancing, WGSL shaders, AOV pass specs)
   ├──► engine/audio          (procedural SFX & mix graph over pkg/audio & pkg/audio/sfx)
   └──► engine/ui             (tactical HUD, selection/order overlays, minimap layout)
          │
          ▼
   engine/ground               (heightmap/LOS/flow-field/ballistics + the Battle tick loop)
          │
          ├──────────────► engine/orbital   (OrbitalTheater contract)
          ▼                      │
   engine/sim                    │          (SoA world, registries, command log, state hash)
          │                      │
          └──────────┬───────────┘
                     ▼
               engine/core                  (math, generational handles, seeded RNG, hashing)
```

> **Hard Rule:** Nothing in `engine/core`, `engine/sim`, `engine/ground`, or `engine/orbital` may import GPU, audio, filesystem, network, or wall-clock services directly.

Ground and orbit affect each other at runtime, but the package dependency points one way: `engine/ground` imports `engine/orbital`. The theater hands the battle `Release` records (payloads arriving this tick) and the battle calls `return_fire` on the theater; `engine/orbital` knows nothing about terrain or units, so `engine/space` can drive it later without touching ground code.

Blood package names: `bfcore`, `bfsim`, `bforbital`, `bfground`, `bfspace`, `bfgalaxy`, `bfrender`, `bfui`, `bfaudio`, `bfqa`, `bfnative` (`hosts/native`), `bfweb` (`hosts/web/abi`), `bfcli` (`tools/cli`).

### Folders and packages

| Path | Package | What it holds |
|---|---|---|
| `engine/core` | `bfcore` | Vectors, `Mat4`, `Quat`, boxes, seeded RNG, FNV-1a hashing, generational entity handles |
| `engine/sim` | `bfsim` | SoA `World` (turrets, stances, XP, suppression), caller-supplied `Registry`, `RtsState` (resources, buildings, capture points, tech tree), `CommandLog` |
| `engine/orbital` | `bforbital` | `OrbitalTheater`: off-map assets, support slots, dominance, return fire |
| `engine/ground` | `bfground` | Terrain, craters, LOS/defilade, shared flow fields, `SpatialGrid`, `VisionMap` (Fog of War), steering, ballistics, armor, `SkirmishAi`, binary `save_snapshot`/`load_snapshot`, `Battle` |
| `engine/space` | `bfspace` | 2.5D/3D fleet combat, 4-arc directional shields, destructible hardpoints, finite hangars, `SpaceCommandLog`, `OrbitalTheater` sync |
| `engine/galaxy` | `bfgalaxy` | Strategic 4X map graph, economy/build catalog, fleets, `DiplomacyMatrix`, `EmpireResearch`, upkeep, `GalaxyAi`, `StrategicCommandLog` |
| `engine/render` | `bfrender` | `VisualRegistry`, `16x16` `ChunkGrid`, `RenderState`, VFX emitters, LOS/order overlays, PBR + shadow + HDR bloom WGSL |
| `engine/ui` | `bfui` | Ray pick, box select, control groups, drag-facing command builders, JSON `HudSnapshot` |
| `engine/audio` | `bfaudio` | 11 procedural stereo SFX clips (`pkg/audio` + `audio.sfx`) and spatial `AudioMixer` |
| `engine/qa` | `bfqa` | Invariants, telemetry, replay verification, `--set` param overrides, golden PNG diff, `EngineCatalog` |
| `hosts/native` | `bfnative` | Deterministic diagnostic CPU 3D AOV rasterizer (`albedo`/`id`/`depth`/`los`), pixel pick, entity inspect |
| `hosts/web` | `bfweb` (`abi/`) | WebGPU PBR + Shadow + Bloom runtime, glTF 2.0 PBR loader, visual particles, Audio v2 mix buses, lockstep client, authenticated WS bridge |
| `tools/` | `bfcli` | `bloodfront` JSON CLI, `bloodfront new` scaffolder, hardened `engine-mcp` stdio server, `tools/net/lockstep-relay.ts`, optional AI commander sidecar |
| `examples/` | `defilade_fixture`, `crossing_fixture`, `skirmish_demo` | Minimal engine verification scenarios |
| `examples/showcase/` | `showcase`, its web page and its models | The one example made to be looked at: a large battle with its own art ([README](examples/showcase/README.md)) |

---

## 3. Core Subsystems

### 3.1 Simulation Core (`engine/core`, `engine/sim`)
- **Storage**: `World` keeps one `Vec` column per component (position, yaw, health, cooldown, order, squad), indexed by slot. Generational `EntityId` handles come from `bfcore.Slots`; a slot keeps its index for life and freed slots are reused last-freed-first, so iteration order and handle values are the same on every run.
- **Registries**: `Registry` holds every archetype, weapon, armor and faction definition the caller registers, with `problems()` validating them. The engine names no unit: systems read definitions by id.
- **Command Log**: All player, AI, and agent inputs enter as typed `Command` records stamped with a target tick (`Move`, `AttackMove`, `FocusTarget`, `SetFacing`, `Stop`, `CallSupport`). `CommandLog.encode` / `decode` give the canonical replay bytes; seed + log is the whole replay. A game adds its own commands with `Command.Game` and `GameRules`, which also run once per tick; see `docs/sync-guide.md` section 7.
- **Determinism**: `Battle.state_hash()` folds entities, RNG position, theater, terrain and shells in flight into one FNV-1a hash, so replay regressions are caught in `blood test` and `bloodfront verify`. CI holds the native and `wasm32` builds to the same `scripts/golden-hashes.json`; after an intended simulation change, run `scripts/check-golden.sh --update`.

### 3.2 Ground Combat (`engine/ground`)
- **Terrain**: Uniform 2D heightfield (`f32` grid of any width, depth, cell size and origin) + per-cell cover and movement cost + rigid obstacle boxes (bunkers, walls, wreckage), which can be given health and shot down into rubble.
- **Defilade & Line-of-Sight**: 2D DDA walk over the grid lines a sightline crosses + obstacle box tests. `Exposure` separates **hull height** from **turret/eye height**: a `HullDown` target shows only its top, so most shells aimed at it strike the crest or sail over.
- **Craters**: Explosive impacts deform heightfield samples in place, bump `version`, record a dirty rectangle for render hosts, and bump `nav_version` only when the dig opens or closes a route (so flow fields are brought up to date only when needed). `FlowField.refresh` then works out only the cells whose way led through the changed ground, with the same result as a full build; the fields furthest out of date go first.
- **Movement**: Dijkstra flow fields shared by everything heading for the same cell, a straight-line shortcut near the goal, pairwise separation, squad formation slots, foot steering and turn-radius vehicle steering with reverse-to-cover.
- **Water** (`nav.blood`): `Terrain.water` is one level for the whole map. Kinds of unit that need different ground form movement classes, each with its own grid of costs and its own flow fields; class 0 is the plain cost grid, so a dry map has no others.
- **Bridges and tunnels** (`deck.blood`): a `Deck` is a straight strip with a level of its own; `World.level` is the one a unit is on. Their ends are extra nodes of the flow fields, so routes lead over and through them, and cells too low under a bridge close for the movement classes too tall for them. Lines of sight, shells and blasts test the slabs, and the earth over a tunnel. Maps without decks skip all of it. The page draws them with `hosts/web/src/decks.ts`.
- **Ballistics & Armor**: Shells integrate under gravity each tick (flat direct fire, lobbed indirect fire, vertical orbital payloads) and are resolved against terrain, obstacles and unit hit cylinders; hits land on a directional armor arc (`front`, `side`, `rear`, `top`) and blast damage fades with distance.
- **Structures**: The ground under a standing structure is closed to ground units and reopens when it falls. `PlaceStructure` needs open ground clear of other structures; `RtsState.place_structure`, for scenario setup, does not check.
- **Battle**: `Battle.step()` is the fixed-tick loop: due commands, orbital releases, fire control, movement, shells in flight.

### 3.3 The Multi-Theater Bridge (`engine/orbital`)
Even while only Ground Combat is implemented, ground battles depend on an explicit `OrbitalTheater` state contract:
- Orbiting assets & faction orbital dominance (share of strength on station)
- Support slots with delays, cooldowns and a dominance requirement; payloads are orbital strikes or drop pods today
- Ground-to-orbit return fire (planetary AA / ion cannons damaging, driving off or destroying orbiting assets)

In Phases 1–4, `OrbitalTheater` is seeded from scenario configs. In Phase 5, `engine/space` drives the exact same struct live, allowing seamless escalation across Strategic Galaxy → Space/Orbital → Ground without rewriting ground combat.

### 3.4 Rendering, UI & Audio (`engine/render`, `engine/ui`, `engine/audio`, `hosts/*`)
- **Pure Frame Spec (`engine/render`)**: Each frame, `bfrender.RenderState` projects `bfground.Battle` + observational `Event`s into flat, tightly packed instance/chunk/obstacle/VFX/overlay buffers aligned with `pkg/gpu` (`WEBGPU_COPY_ALIGN`). `ChunkGrid` partitions arbitrary rectangular heightfields into `16x16` quad chunks so craters only rebuild touched chunks. All faction palettes and mesh assignments come from caller-supplied `VisualRegistry` (including custom glTF/GLB slots).
- **Shared WGSL (`engine/render/shaders/tactical.wgsl`)**: Single canonical shader suite for chunked terrain (elevation, rock strata, crater scorch, contours/grid, LOS/defilade heatmap), generic instanced units, rigid obstacles, VFX, particles, and tactical overlay lines. `particles_bake.wgsl` bakes smoke and fire shapes lit from six sides at startup; `particles_compute.wgsl` moves the particles, collides them with the terrain, spawns what they set off when they land or end, lays ribbons behind them, then culls and sorts it all; they are drawn from near to far into a half-resolution layer whose depth closes where the smoke is already solid, so what lies behind is never shaded. Hot air goes into a map of its own, by which `postfx.wgsl` bends the finished picture. What an effect looks like is data (`hosts/web/src/particle_effects.ts`), baked into a style table for the GPU by `particle_styles.ts`.
- **RTS Controls & Tactical HUD (`engine/ui`)**: `bfui.SelectionState` handles ray picking, screen-space box selection, control groups, and formation/drag-facing command generation (emitting standard `bfsim.Command` records). `bfui.HudSnapshot` serializes the selection card, minimap blips, and orbital ability bar as JSON.
- **Procedural Audio (`engine/audio`)**: `bfaudio` synthesizes 11 deterministic stereo SFX clips via Blood's pure `audio` + `audio.sfx` packages and translates combat events into spatialized, equal-power-panned `AudioCue` records played by WebAudio.
- **Web Host (`hosts/web`)**: Blood compiles to `wasm32-unknown` (`--emit cdylib`). Shared `HostSession` ABI behaviour lives in `hosts/web/abi`; each game or example adds thin `@export("bf_*")` wrappers plus `bf_create` (see `examples/skirmish_demo/web.blood`). The TypeScript WebGPU host uploads dirty terrain chunks and instance/VFX buffers, loads procedural kitbash or `.glb` static meshes, renders the data-driven HUD and radar minimap, plays WebAudio cues, and forwards RTS input into the command log.
- **Native Diagnostic Host (`hosts/native`, Phase 3)**: Deterministic pure-Blood software AOV rasterizer (`albedo`, `id`, `depth`, `los`) reading the exact same `bfrender.RenderState` frame buffers for sub-second, driver-independent headless `--still`, `--aov`, and `--pick` CLI checks. Visual WebGPU shader regressions are verified directly in `hosts/web`.

#### Render scale

The F3 panel's `SCALE` row sets the resolution of the 3D scene, not of the HUD. `AUTO`, the default, starts at 100% and steps between 50% and 100% to keep the GPU under about 10 ms a frame; `100%`, `75%` and `50%` are fixed. Below 100% units also change to their simpler LOD1 models sooner, at the same size in pixels. On the `HIGH` preset, outlines are smoothed with 4x MSAA at 100%; `AUTO` switches that off before it lowers the resolution. The choice is saved. `?scale=auto|100|75|50` overrides it for one page load. Benchmark reports record the mode and the scale in use when the run ended; compare runs made at a fixed scale.

`scripts/webgpu-smoke.ts` renders the web host headlessly on Dawn and checks culling, presets and scaling; its header explains how to run it.

---

## 4. Agent-Native & Multi-Provider Integration

```text
  T3 Code (Claude / Gemini / Codex)  │  Any CLI / MCP Agent  │  CI
                 │                   │           │           │
                 └───────────────────┴─────┬─────┴───────────┘
                                           ▼
                       ┌───────────────────────────────────────┐
                       │  tools/mcp (engine-mcp)  ◄─►  WS Dev  │
                       │  tools/cli (bloodfront JSON CLI)      │
                       │  skills/bloodfront/SKILL.md           │
                       └───────────────────┬───────────────────┘
                                           ▼
                       ┌───────────────────────────────────────┐
                       │    Pure Blood Engine + Hosts          │
                       │    (zero LLM SDKs in core)            │
                       └───────────────────────────────────────┘
```

### Interface Contracts
1. **CLI (`bloodfront`)**: Every subcommand supports `--json` for structured output and exits non-zero on verification failures.
2. **MCP (`tools/mcp`)**: Exposes tools directly mapping to CLI subcommands and live WebSocket preview controls:
   - `run_scenario` — run a scenario headless for N ticks, return telemetry JSON + state hash
   - `verify_scenario` — run invariants + replay determinism + property tests
   - `capture_frame` — capture `albedo` / `id` / `depth` / `los` frames at any tick and camera pose
   - `pick_pixel` / `inspect_entity` — query the entity, world position and cover under `(x, y)`, or one entity by ID
   - `send_command` / `set_param` / `get_state` — inject commands, tune typed parameters and read state in a running preview
   - `query_catalog` — discover engine APIs, unit/weapon schemas, and tunable parameters
3. **Optional Future In-Game AI Sidecar**: If an in-game LLM strategic commander or in-app prompt panel is added later, it runs as an external sidecar speaking OpenAI-compatible/provider APIs and emitting normal `Command` structs into the sim queue.
