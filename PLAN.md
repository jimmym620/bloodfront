# Bloodfront — Phased Build Plan

> **Current Phase:** Phase 1 (Pure Ground Simulation Core — "Defilade Core") *(Phase 0 Complete)*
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

## Phase 1 — Pure Ground Engine Core ("Defilade Core", 1–2 weeks)

**Goal:** Replace the Phase 0 hardcoded spike with generic, data-driven, deterministic ground-combat engine primitives (zero GPU dependencies, zero hardcoded factions/units, full headless verification).

### Deliverables
- [ ] **`engine/core`**: Deterministic math (`Vec2`, `Vec3`, `Mat4`, `Quat`), seeded deterministic RNG (`std/tape`), generational handles (`std/slot_map`), frame scratch allocator (`std/arena`).
- [ ] **`engine/sim`**: Generic SoA entity/component tables (`std/soa`), fixed-timestep loop (`step(world, commands, tick)`), generic command stream (move, attack-move, focus-target, facing, ability/orbital trigger), archetype/registry tables (unit, weapon, armor, faction definitions supplied by caller), canonical replay serialization & state hash.
- [ ] **`engine/ground`**:
  - Generic 2D heightfield (`f32` grid) + cover/passability cells + modular rigid obstacles + live crater deformation API.
  - Fast 2D DDA heightfield line-of-sight & hull-down / defilade elevation queries (separating hull vs turret/eye height).
  - Flow-field pathfinding + generic squad formation & vehicle steering solvers.
  - Physical ballistic projectile solver (direct fire, arcing indirect fire, vertical orbital trajectories) + directional armor arc resolver (`front` / `side` / `rear` / `top`).
- [ ] **`engine/orbital`**:
  - Generic `OrbitalTheater` contract (support slots, strike/drop-pod payloads, cooldowns, orbital control state, ground-to-orbit return fire hooks) that games populate from configs now and from `engine/space` in Phase 5.
- [ ] **`engine/qa` + CLI v1 (`tools/cli`)**:
  - `bloodfront sim <example-or-game> --ticks N --metrics json` (headless sim runner emitting generic telemetry & state hash).
  - `bloodfront verify <target>` (replay determinism check + `std/tape` property tests).
  - Minimal `examples/defilade_fixture` proving hull-down defilade LOS, craters, flow-fields, directional armor, and orbital support end-to-end.

### Exit Gate
- `engine/*` contains zero hardcoded game units/factions (all supplied via archetype registries).
- `bloodfront sim examples/defilade_fixture --ticks 1200 --metrics json` completes headless in <100ms on CPU with byte-identical replay hashes.
- Automated `blood test` suite proves defilade LOS, flow-field reachability, crater deformation, directional armor, and zero NaN / out-of-bounds invariants.

---

## Phase 2 — 3D WebGPU Engine Renderer, Controls & Audio Runtime (1–2 weeks)

**Goal:** Build the reusable 3D RTS rendering, input/selection, HUD, and procedural audio runtime (`engine/render`, `engine/ui`, `engine/audio`, `hosts/web`), validated by a minimal showcase example.

### Deliverables
- [ ] **`engine/render` + `hosts/web`**:
  - Pure `RenderFrame` snapshot/diff produced by Blood (aligned to `pkg/gpu` conventions), consumed by the thin WebGPU host.
  - Chunked heightmap terrain mesh with local crater dirty-rebuilds and tactical contour/elevation readability.
  - Generic instanced 3D mesh/archetype renderer + procedural kitbash primitives + glTF/GLB static mesh loader so external games can drop in custom unit models.
  - Generic VFX emitters: tracers/beams, muzzle flashes, explosions/dust, shield ripples, sky-beam & drop-pod trails, plus toggleable LOS/defilade & order debug overlays.
- [ ] **Generic RTS Controls & `engine/ui`**:
  - Reusable RTS camera controller (pan, orbit, zoom, terrain-aware focus), raycast click/box-select, control groups, right-click move/attack-move/drag-facing emitting standard `Command` records.
  - Data-driven tactical HUD primitives: selection card, minimap/radar, ability/orbital bar bound to game-defined commands.
- [ ] **`engine/audio`**:
  - Reusable procedural SFX synth/mix graph on `pkg/audio` + `pkg/audio/sfx` piped to WebAudio.

### Exit Gate
- An external game or `examples/skirmish_demo` can declare units, terrain, and abilities purely via engine APIs and run at 60 FPS in desktop WebGPU browsers with selection, orders, craters, orbital strikes, and procedural audio.

---

## Phase 3 — Agent-Native Visual QA, Hot Reload & MCP / T3 Code Integration (1–2 weeks)

**Goal:** Make Bloodfront legitimately faster and safer for coding agents than Unity/Unreal/Godot.

### Deliverables
- [ ] **Headless Visual Capture & AOV Pipeline (`hosts/native` via `wgpu-native` C-FFI, reusing WGSL shaders)**:
  - `bloodfront capture <project> --tick T --cam <spec> --aov albedo,id,depth,los --out <dir>`
  - `bloodfront pick <project> --tick T --xy X,Y` (returns exact entity ID, archetype, world coords, cover state, depth).
  - Golden-frame / AOV diff checks and framing/coverage assertions.
- [ ] **Live Iteration**:
  - Typed parameter registry (`--set key=value`) without recompiling.
  - Hot-reloadable game logic module via `std/hot` (`--emit dylib`) + live WebSocket bridge to `hosts/web`.
- [ ] **Self-Describing Catalog & MCP Server (`tools/mcp`)**:
  - `bloodfront catalog [query]` dumping structured JSON of engine APIs, archetype schemas, shader/sim knobs, and CLI commands.
  - `engine-mcp` server wrapping the CLI + live preview WebSocket bridge (`run_scenario`, `verify_scenario`, `capture_frame`, `pick_pixel`, `inspect_entity`, `send_command`, `set_param`, `query_catalog`).
  - Ready-to-use T3 Code MCP registration + `skills/bloodfront/SKILL.md` documenting the multi-provider loop (Claude sim/code + Gemini 3D/UI/visual QA + Codex/preview live browser playtesting).

### Exit Gate
- An agent in T3 Code working in a game project can define a new unit archetype, run 200 headless balance sims, capture `albedo + id + los` stills from multiple angles, pixel-pick to verify cover/silhouette, and confirm zero regressions—without manual clicking.

---

## Phase 4 — Standalone SDK Packaging & External Game Scaffolding (1 week)

**Goal:** Make Bloodfront effortless to consume from any external game repository (yours or your friend's Star Wars RTS).

### Deliverables
- [ ] Automated DAG check script (`scripts/dag.sh`, inspired by Bloodshot) guaranteeing `engine/*` never imports `examples/*` and layer dependencies stay strictly acyclic.
- [ ] `bloodfront new <game-name>` scaffolding a clean external RTS/4X project repo pre-wired with Bloodfront dependency, `AGENTS.md`, `SKILL.md`, starter archetype registry, sample map, and web build pipeline.
- [ ] Asset ingestion validator (glTF/GLB scale/orientation/triangle-budget checks + procedural kitbash helpers).
- [ ] Verified setup docs for macOS Apple Silicon, Linux x64, and Windows via WSL2 + browser WebGPU.

### Exit Gate
- A brand-new external game repository created with `bloodfront new` builds to WebGPU, passes headless QA + MCP inspection, and requires zero edits to the Bloodfront engine repo.

---

## Phase 5 — Space / Orbital Layer & Strategic Galaxy Map (Future — Zero Ground Rewrite)

**Goal:** Complete the *Stellaris* + *Empire at War* + *Defilade* multi-theater vision.

### Deliverables
- [ ] **`engine/space`**: 2.5D/3D fleet combat (capital ships, directional shields, destructible hardpoints, fighter squadrons, orbital defense stations) feeding directly into `OrbitalTheater` so orbital control dynamically unlocks/denies bombardments and reinforcements on the ground.
- [ ] **`engine/galaxy`**: Star-lane graph, planets, fleet movement, economy/production, planetary invasion triggers bridging Strategic → Orbital → Ground battles.
- [ ] *(Optional later sidecar)* **In-Game AI Commander**: External provider-agnostic sidecar translating high-level strategic/tactical intent into deterministic engine commands without touching the pure Blood core.
