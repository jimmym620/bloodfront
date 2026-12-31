# Bloodfront — Phased Build Plan

> **Current Phase:** All Phases 0–5 Complete (Engine Core, WebGPU/Audio Runtime, Agent QA/MCP, SDK Packaging, Space & Galaxy Multi-Theater)
> **Pinned Blood Toolchain:** `0.0.28` (`scripts/BLOOD_VERSION` + `workspace.blood`; Blood is pre-alpha with no backward-compatibility guarantee before 1.0).

## Core Principles

1. **Engine-only repository (zero hardcoded game content)**: `engine/*` provides generic, data-driven RTS/4X primitives (unit/weapon/faction archetype registries, terrain, LOS/defilade, flow-fields, ballistics, `OrbitalTheater`, rendering, audio, HUD, QA). Actual games live in separate repositories; this repo keeps only minimal `examples/` fixtures to exercise and regression-test engine features.
2. **Pure sim core, zero hidden state**: `engine/sim`, `engine/ground`, and `engine/orbital` have zero GPU, OS, or wall-clock dependencies. Every unit, weapon, map, and scenario is typed Blood code/data validated by `blood check`.
3. **One shader language (WGSL)**: Share one WGSL 3D shader suite between `hosts/web` (`wasm32-unknown` + browser WebGPU) and `hosts/native` (`wgpu-native` via `std/ffi`).
4. **Provider-agnostic agent-native interfaces**: Never hardcode LLM providers inside the Blood engine. Expose a deterministic JSON CLI, a thin MCP server (`engine-mcp`), and a repo `SKILL.md` so T3 Code (Claude + Gemini + Codex) or any coding agent can build, test, and inspect games end-to-end. Keep optional in-game AI as a separate later sidecar.
5. **Ground-first, multi-theater ready**: Ship ground combat first while modeling orbit through an explicit `OrbitalTheater` interface so Space/Orbital and Strategic Galaxy layers plug in later with zero ground rewrite.

---

## Phase 0 — Toolchain & Vertical Spike ✅

**Goal:** Prove the entire Blood → `wasm32-unknown` → browser WebGPU + headless `blood test` loop before building game systems.

### Deliverables
- [x] Pin Blood toolchain version + setup script (`scripts/setup.sh`, `scripts/BLOOD_VERSION`) for `macos-arm64` (and `linux-x64` / WSL2 compatibility).
- [x] Verify local `wasm-ld` / LLVM toolchain (`brew install llvm lld` on macOS).
- [x] Minimal workspace (`workspace.blood`) with `engine/core`, `engine/sim`, and `hosts/web`.
- [x] Tiny Blood sim stepping a handful of entities on a procedural ridge heightmap, compiled to `wasm32-unknown` (`--emit cdylib`).
- [x] Thin TypeScript + WebGPU host in `hosts/web/` reading instance/terrain buffers from WASM memory and rendering a 3D heightmap + instanced boxes with basic orbit/pan camera.
- [x] One passing `blood test` verifying deterministic tick output on CPU.

### Exit Gate
- Browser renders a 3D heightmap + moving instanced units driven live by Blood WASM over WebGPU.
- `blood check` and `blood test` pass cleanly from CLI in under 2 seconds.

---

## Phase 1 — Pure Ground Engine Core ("Defilade Core") ✅

**Goal:** Replace the Phase 0 hardcoded spike with generic, data-driven, deterministic ground-combat engine primitives (zero GPU dependencies, zero hardcoded factions/units, full headless verification).

### Deliverables
- [x] **`engine/core`**: Deterministic math (`Vec2`, `Vec3`, `Aabb` with segment tests, yaw helpers), seeded splitmix64 `Rng`, FNV-1a state hashing, generational `EntityId` handles with a deterministic `Slots` allocator.
  - *Deferred:* `Mat4` / `Quat` move to Phase 2 with the renderer, their first user. `Slots` is hand-written instead of `std.SlotMap` because SoA columns need slot indices that never move; per-tick scratch is reused `Vec`s rather than an arena.
- [x] **`engine/sim`**: SoA entity columns (`World`), caller-supplied `Registry` (archetype, weapon, armor, faction definitions with validation), typed `Command` stream (`Move`, `AttackMove`, `FocusTarget`, `SetFacing`, `Stop`, `CallSupport`), tick-ordered `CommandLog` with canonical byte encoding for replays, and the entity state hash.
- [x] **`engine/ground`**:
  - Generic 2D heightfield (`f32` grid) + per-cell cover and movement cost + rigid obstacles + live crater deformation with dirty rectangles and terrain/navigation versions.
  - 2D DDA heightfield line-of-sight plus `Exposure` (`Hidden` / `HullDown` / `Exposed`), separating hull height from turret/eye height.
  - Dijkstra flow fields (8-connected, climb-limited, no corner cutting), squad formation slots, foot and turn-radius vehicle steering with reverse-to-cover.
  - Ballistic solver (flat direct fire, lobbed indirect fire, vertical orbital payloads), shell-vs-unit and shell-vs-terrain collision, and the directional armor resolver (`front` / `side` / `rear` / `top`).
  - `Battle`: the fixed-tick loop `step()` composing commands, orbital releases, fire control, movement and shells in flight, with a canonical `state_hash()`.
- [x] **`engine/orbital`**:
  - Generic `OrbitalTheater` contract (assets, support slots, strike / drop-pod payloads, delays and cooldowns, orbital dominance, withdrawal and ground-to-orbit return fire) that games populate from configs now and from `engine/space` in Phase 5.
- [x] **`engine/qa` + CLI v1 (`tools/cli`)**:
  - `./bloodfront sim <example-or-game> --ticks N --metrics json` (headless runner emitting telemetry and the state hash).
  - `./bloodfront verify <target>` (replay determinism from the encoded command log + invariants, then the target's `blood test` suite with its `std.Tape` property tests).
  - `examples/defilade_fixture` proving hull-down defilade LOS, craters, flow fields, directional armor and orbital support end-to-end; it also supplies the `bf_*` WebAssembly ABI that `hosts/web` renders (shared host code in `hosts/web/abi`).

### Exit Gate (met)
- `engine/*` contains zero hardcoded game units/factions (all supplied via registries; test-only definitions live in `*_tests.blood`).
- `./bloodfront sim examples/defilade_fixture --ticks 1200 --metrics json` completes in about 5 ms on CPU (gate: <100 ms) with byte-identical replay hashes, and the native and `wasm32` builds agree on the hash.
- `blood check`, `blood lint` and `blood test` (74 tests) pass: defilade LOS, flow-field reachability, crater deformation, directional armor, orbital support, and zero NaN / out-of-bounds invariants, with `std.Tape` property tests in `engine/core`, `engine/sim`, `engine/orbital` and `engine/ground`.

### Known limits carried forward
- Fire control and unit separation scan all units (`O(n^2)`): fine for hundreds of units, needs a spatial grid before thousands.
- Turrets are not modelled separately from hulls: a unit fires in any direction, while armor arcs follow the hull's facing.
- Blast and direct hits harm hostile factions only (no friendly fire).
- `hosts/web` still draws square heightfields only and re-meshes the whole terrain when a crater lands; chunked dirty rebuilds are Phase 2.

---

## Phase 2 — 3D WebGPU Engine Renderer, Controls & Audio Runtime ✅

**Goal:** Build the reusable 3D RTS rendering, input/selection, HUD, and procedural audio runtime (`engine/render`, `engine/ui`, `engine/audio`, `hosts/web`), validated by a minimal showcase example.

### Deliverables
- [x] **`engine/core` transforms**: Column-major `Mat4` (WebGPU `[0, 1]` perspective, look-at, inverse, ray unproject) and `Quat` (axis-angle, yaw, slerp, rotation) deferred from Phase 1.
- [x] **`engine/ground` observational events**: Zero-hash-impact `Battle.events` (`Fired`, `Impact`, `Crater`, `Killed`, `OrbitalStrike`, `DropPod`, `PodLanded`, `OrbitFire`) gated by `record_events: bool` for VFX and audio runtimes.
- [x] **`engine/render` + `hosts/web`**:
  - Pure `RenderState` / `RenderFrame` snapshot buffers (`bfrender`, aligned to `pkg/gpu` `WEBGPU_COPY_ALIGN`) and data-driven `VisualRegistry` (zero hardcoded units/factions).
  - Chunked heightmap terrain (`16x16` quad chunks, arbitrary rectangular `width x depth`) with local crater dirty-rebuilds, crater scorch depth shading, and tactical contour/elevation/wireframe modes.
  - Generic instanced 3D mesh renderer bucketed by `MeshKind`, 5 procedural kitbash primitives (`TrackedArmor`, `SquadTrooper`, `ArtilleryCarrier`, `Emplacement`, `ScoutVehicle`), and zero-dependency glTF 2.0 / `.glb` static mesh loader (`parseGlbStaticMesh` + drag-and-drop viewport loading).
  - Shared canonical WGSL shader suite in `engine/render/shaders/tactical.wgsl`.
  - Generic VFX emitters (`MuzzleFlash`, `TracerBeam`, `Explosion`, `ShockRing`, `ShieldRipple`, `DropTrail`, `SkyBeam`) plus toggleable LOS/defilade terrain heatmap (`L`) and order lines (`O`) debug overlays.
- [x] **Generic RTS Controls & `engine/ui`**:
  - Terrain-aware RTS camera (`WASD`/MMB pan, `Q`/`E`/Alt+LMB orbit, scroll zoom, `F` focus-on-selection, terrain heightfield raycasting).
  - Raycast click/double-click/box-select (`bfui.SelectionState`), control groups (`Ctrl+1..9` / `1..9`), right-click move/attack-move/focus/drag-facing emitting standard `bfsim.Command` records.
  - Data-driven tactical HUD (`bfui.HudSnapshot` JSON): selection card with directional armor diamond, interactive radar minimap with camera frustum, faction command switcher, and orbital dominance/ability bar.
- [x] **`engine/audio`**:
  - Reusable procedural SFX synth & spatial mix graph (`bfaudio`) built on Blood's pure `audio` + `audio.sfx` packages (11 stereo clips + distance-attenuated equal-power stereo cues) piped to WebAudio in `hosts/web`.
- [x] **`examples/skirmish_demo`**:
  - Rectangular `80x64` multi-ridge showcase scenario declaring 5 archetypes, 2 styled factions, 3 fortifications, and orbital support purely via engine APIs; works headless (`./bloodfront sim|verify examples/skirmish_demo`) and via `./scripts/build-wasm.sh`.

### Exit Gate (met)
- `blood check`, `blood lint` (0 findings), and `blood test` (90 tests, including `std.Tape` property tests in every engine package) pass cleanly.
- `./bloodfront sim` and `./bloodfront verify` pass for both `examples/defilade_fixture` (byte-identical Phase 1 hashes) and `examples/skirmish_demo` (~6 ms for 1,200 ticks, zero problems).
- `./scripts/build-wasm.sh` compiles both fixtures to zero-import WASM (`~112 KB` gzipped including procedural audio) and passes all smoke tests; `hosts/web` builds cleanly (`tsc --noEmit && vite build`).
- Verified live in WebGPU browser with selection, orders, LOS overlay, craters, orbital strikes, and procedural audio.

---

## Phase 3 — Agent-Native Visual QA, Hot Reload & MCP / T3 Code Integration ✅

**Goal:** Make Bloodfront legitimately faster and safer for coding agents than Unity/Unreal/Godot.

### Deliverables
- [x] **Headless Visual Capture & AOV Pipeline (`hosts/native`, `bfnative`)**:
  - Deterministic sub-15 ms headless 3D AOV rasterizer in pure Blood (matching `engine/render/shaders/tactical.wgsl` projection, elevation palette, crater scorch, obstacles, unit silhouettes, and LOS/defilade heatmap; zero GPU-driver variance across machines) encoding RGBA8 PNGs via Blood's pure `image` package.
  - `./bloodfront capture <project> --tick T --cam <spec> --size WxH --aov albedo,id,depth,los --out <dir> [--golden <dir>] [--json]`
  - `./bloodfront pick <project> --tick T --cam <spec> --xy X,Y --json` (returns exact entity ID, archetype, faction, world coords, cover %, hostile exposure, depth) and `./bloodfront inspect <project> --tick T --entity ID --json`.
  - Golden-frame PNG diff (`bfqa.diff_png_bytes` over `image.diff`) and framing/coverage assertions (`bfqa.check_framing`).
- [x] **Live Iteration**:
  - Typed parameter registry (`bfqa.ParamOverride` / `--set key=value`) overriding sim config, terrain `max_climb`, weapons, archetypes, and armor plates without recompiling—supported both in CLI/MCP and live via `bf_set_param` in `hosts/web`.
  - Hot-reloadable native game logic build (`scripts/build-hot.sh` using `--emit dylib` + `std.hot`) and optional live WebSocket dev bridge (`hosts/web/src/bridge.ts` + `BLOODFRONT_WS_PORT` in `tools/mcp/server.ts`).
- [x] **Self-Describing Catalog & MCP Server (`tools/mcp`)**:
  - `./bloodfront catalog [query]` dumping structured JSON of engine modules, CLI commands, tunable `--set` parameters, AOV layers, and schemas.
  - `engine-mcp` stdio JSON-RPC server (`tools/mcp/server.ts`) exposing `run_scenario` (including up to 200-seed balance sweeps), `verify_scenario`, `capture_frame`, `pick_pixel`, `inspect_entity`, `send_command`, `set_param`, and `query_catalog`.
  - Ready-to-use T3 Code MCP config (`tools/mcp/t3-mcp.json`) and `skills/bloodfront/SKILL.md` documenting the multi-provider loop.

### Exit Gate (met)
- `blood check`, `blood lint` (0 findings), and `blood test` (94 tests) pass cleanly.
- `engine-mcp` verified end-to-end over JSON-RPC stdio: multi-seed `--set` sweeps, 4-AOV PNG capture (~5 ms), pixel-perfect golden diff, entity inspect, and catalog queries all pass without manual clicking.

---

## Phase 4 — Standalone SDK Packaging & External Game Scaffolding ✅

**Goal:** Make Bloodfront effortless to consume from any external game repository (yours or your friend's Star Wars RTS).

### Deliverables
- [x] Automated DAG check script (`scripts/dag.sh`) verifying strict acyclic downward layer dependencies across every workspace package, `caps: []` on all pure engine layers, and zero forbidden OS/host/tool imports inside pure engine sources.
- [x] `./bloodfront new <dir> [--name <pkg>]` (`tools/scaffold.ts`) scaffolding a self-contained standalone external RTS/4X repository with vendored Bloodfront SDK (`vendor/bloodfront/` + `scripts/sync-engine.sh`), `AGENTS.md`, `SKILL.md`, starter archetype/map/orbital scenario, CLI/AOV runner, and `./scripts/build-web.sh` WASM/WebGPU pipeline.
- [x] Asset ingestion validator (`./bloodfront validate-asset <file.glb> [--max-tris N] [--json]`, `scripts/validate-asset.ts`) checking GLB 2.0 header/chunks, `POSITION`/`NORMAL` attributes, triangle budget, finite bounds, and grounding/scale sanity.
- [x] Cross-platform setup documentation (`docs/SETUP.md` + updated `README.md`) covering macOS Apple Silicon, Linux x64/arm64, Windows WSL2 + browser WebGPU, and external game scaffolding.

### Exit Gate (met)
- A brand-new external game created via `./bloodfront new /tmp/bf-ext-test-game` passes `blood check`, `blood test .` (85 tests), headless `sim`, headless 4-AOV `capture`, and `./scripts/build-web.sh` WASM + WebGPU build with zero edits to the Bloodfront engine repo.

---

## Phase 5 — Space / Orbital Layer & Strategic Galaxy Map (Zero Ground Rewrite) ✅

**Goal:** Complete the *Stellaris* + *Empire at War* + *Defilade* multi-theater vision.

### Deliverables
- [x] **`engine/space` (`bfspace`)**: 2.5D/3D fleet combat (capital ships, escorts, 4-arc directional shields `Fore`/`Port`/`Starboard`/`Aft` with generator-gated regen, destructible hardpoints `TurretBattery`/`ShieldGenerator`/`EngineBank`/`HangarBay`/`OrbitalWeapon`, launched fighter squadrons, orbital defense stations) with bidirectional `SpaceBattle.sync_with_theater(...)` feeding directly into `bforbital.OrbitalTheater` (zero rewrites to `engine/ground`).
- [x] **`engine/galaxy` (`bfgalaxy`)**: Star-lane hyperlane graph with Dijkstra routing, planets, faction treasuries & production queues, strategic fleet movement, and multi-theater triggers (`TheaterTrigger.SpaceBattle`, `TheaterTrigger.PlanetaryInvasion`) bridging Strategic → Space/Orbital → Ground battles end-to-end.
- [x] **Optional External In-Game AI Commander Sidecar (`tools/ai-commander/commander.ts`)**: Provider-agnostic sidecar outside the pure Blood core translating JSON radar/HUD state into deterministic tactical commands (`AttackMove`, `Move`, `CallSupport`).

### Exit Gate (met)
- `./scripts/dag.sh` verifies all 15 workspace packages across strict acyclic layers with `caps: []` on every pure engine layer.
- `blood check`, `blood lint` (0 findings), and `blood test` (**98 / 98 tests**, including `std.Tape` property tests in `bfspace` and `bfgalaxy`, plus an end-to-end Galaxy → Space → OrbitalTheater → Ground conquest integration test with zero changes to `engine/ground`) pass cleanly.

---

## Phase 6 — Godot-Class WebGPU 3D Graphics Pipeline ✅

**Goal:** Elevate the WebGPU 3D renderer from clean tactical low-poly to modern PBR visuals with real-time shadows, textured/hierarchical glTF 2.0 assets, HDR bloom, skybox, terrain detail normals, and visual particles.

### Deliverables
- [x] **Real-time Directional Shadow Maps**: `2048×2048` `depth32float` shadow pass (dedicated uniform-only bind group) with 3×3 PCF soft filtering cast by terrain ridges, rigid obstacles, and units.
- [x] **Cook-Torrance GGX PBR + Skybox + Terrain Detail Splatting**: Metallic/roughness PBR shading, procedural atmospheric sky dome with sun halo & horizon haze, and multi-octave fbm terrain detail normals & crater scorch (`engine/render/shaders/tactical.wgsl`).
- [x] **Full glTF 2.0 / `.glb` PBR, Hierarchy & Animation Loader (`hosts/web/src/gltf_pbr.ts`)**: UVs (`TEXCOORD_0`), embedded PNG/JPEG albedo textures (`GPUTexture`), node hierarchies, and keyframe TRS animation clips.
- [x] **HDR Post-Processing (`engine/render/shaders/postfx.wgsl`)**: `rgba16float` HDR render target, bright-pass extraction, 9-tap separable Gaussian bloom for tracers/explosions/orbital beams, vignette, and ACES filmic tonemapping.
- [x] **Client-Side Visual Particle System (`hosts/web/src/particles.ts`)**: Sparks, embers, and billowing smoke driven by battle events with zero impact on simulation determinism. Verified live in Chrome WebGPU at 144 FPS with zero validation errors.

---

## Phase 7 — General-Purpose RTS Engine Systems, Scale, Fog of War, Save/Load & Audio v2 ✅

**Goal:** Make Bloodfront a complete general-purpose RTS/4X engine (economy, base building, capture points, tech trees, 1,000+ unit scaling, Fog of War, animated turrets, built-in AI, binary save/load, and rich mixed audio).

### Deliverables
- [x] **General-Purpose RTS Economy, Buildings, Territory & Tech Trees (`engine/sim/rts.blood`)**: Caller-defined arbitrary resources, harvestable `ResourceNode`s, contestable `CapturePoint`s with Victory Points, buildable `StructureDef`s with production queues/supply caps/rally points, and stackable `TechDef` modifiers.
- [x] **Uniform Spatial Hash Grid (`engine/ground/spatial.blood`)**: `O(1)` neighborhood queries replacing `O(n²)` separation, verified at 240+ live units.
- [x] **Independent Turret Yaw, Recoil, Stances, Veterancy & Suppression (`engine/sim/world.blood`, `engine/ground/battle.blood`)**: Separate `turret_yaw` & decaying `recoil`, `Aggressive`/`Defensive`/`HoldFire` stances, XP veterancy ranks, and cover-mitigated suppression.
- [x] **Fog of War & Shared Vision (`engine/ground/vision.blood`)**: Per-alliance `Unexplored`/`Explored`/`Visible` map with allied spotter requirement for indirect arcing fire.
- [x] **Built-in Deterministic RTS Skirmish AI (`engine/ground/ai.blood`)**: Generic pure-Blood AI researching tech, training units, capturing points, retreating damaged units, and launching attack waves.
- [x] **Full Binary Save / Load Snapshots (`engine/ground/snapshot.blood`)**: `Battle.save_snapshot()` / `Battle.load_snapshot()` verified with exact `state_hash()` equality and deterministic continuation tests.
- [x] **Audio Engine v2 (`hosts/web/src/audio.ts`)**: Master/SFX/UI/Ambient mix buses, dynamics limiter, distance lowpass filter, procedural outdoor battlefield reverb send, and voice cap limiting.

---

## Phase 8 — 4X Grand-Strategy Systems, Replay Logs & Deterministic Lockstep Netcode ✅

**Goal:** Flesh out general-purpose 4X strategic systems (diplomacy, empire tech, upkeep, built-in 4X AI, canonical replay logs for all theaters), remediate all Opus audit findings, and ship deterministic lockstep multiplayer transport.

### Deliverables
- [x] **4X Diplomacy, Empire Tech, Upkeep & Built-in Strategic AI (`engine/galaxy/strategy_4x.blood`)**: Symmetric `DiplomacyMatrix` (`War`/`Neutral`/`Truce`/`Allied` with enforced truce durations), `EmpireResearch` tech tree, fleet/garrison upkeep economy, and deterministic `GalaxyAi`.
- [x] **Canonical Replay Logs for All Theaters (`engine/space/log.blood`, `engine/galaxy/strategy_4x.blood`)**: Binary `SpaceCommandLog` and `StrategicCommandLog` encode/decode round-trip parity.
- [x] **Deterministic Lockstep Multiplayer Transport (`tools/net/lockstep-relay.ts`, `hosts/web/src/net.ts`)**: Turn-buffered WebSocket lockstep room relay exchanging ordered commands per turn with live `state_hash()` desync detection.
- [x] **Full Audit Hardening & CI**: Fixed all 17 Opus P0 findings across MCP stdio queueing, WS bridge localhost/origin/token security, hot-reload WASM + relay, DAG top-level `caps: []` parsing, shared coarse flow-field bucketing, obstacle goal snapping, target acquisition, safe separation, complete `state_hash`, galaxy fleet ownership/pricing/garrisons, and space weapon range/hangar reserves/generational theater sync, plus `.github/workflows/ci.yml`.
