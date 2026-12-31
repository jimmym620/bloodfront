# Bloodfront — Phased Build Plan

> **Current Phase:** Phase 0 (Toolchain & Vertical Spike)
> **Target Blood Toolchain:** Pin explicitly in `scripts/BLOOD_VERSION` / `scripts/BLOOD_SHA` (latest observed release at init: `v0.0.28`; Blood is pre-alpha with no backward-compatibility guarantee before 1.0).

## Core Principles

1. **Build the engine around a real game**: Every engine subsystem is driven by `games/ridge_skirmish` (a *Defilade* + *Empire at War* ground skirmish with orbital fire support), never speculative abstractions.
2. **Pure sim core, zero hidden state**: `engine/sim`, `engine/ground`, and `engine/orbital` have zero GPU, OS, or wall-clock dependencies. Every unit, weapon, map, and scenario is typed Blood code/data validated by `blood check`.
3. **One shader language (WGSL)**: Share one WGSL 3D shader suite between `hosts/web` (`wasm32-unknown` + browser WebGPU) and `hosts/native` (`wgpu-native` via `std/ffi`).
4. **Provider-agnostic agent-native interfaces**: Never hardcode LLM providers inside the Blood engine. Expose a deterministic JSON CLI, a thin MCP server (`engine-mcp`), and a repo `SKILL.md` so T3 Code (Claude + Gemini + Codex) or any coding agent can build, test, and inspect games end-to-end. Keep optional in-game AI as a separate later sidecar.
5. **Ground-first, multi-theater ready**: Ship ground combat first while modeling orbit through an explicit `OrbitalTheater` interface so Space/Orbital and Strategic Galaxy layers plug in later with zero ground rewrite.

---

## Phase 0 — Toolchain & Vertical Spike (1–2 days)

**Goal:** Prove the entire Blood → `wasm32-unknown` → browser WebGPU + headless `blood test` loop before building game systems.

### Deliverables
- [ ] Pin Blood toolchain version + setup script (`scripts/setup.sh`, `scripts/BLOOD_VERSION`) for `macos-arm64` (and `linux-x64` / WSL2 compatibility).
- [ ] Verify local `wasm-ld` / LLVM toolchain (`brew install llvm lld` on macOS).
- [ ] Minimal workspace (`workspace.blood`) with `engine/core`, `engine/sim`, and `hosts/web`.
- [ ] Tiny Blood sim stepping a handful of entities on a procedural ridge heightmap, compiled to `wasm32-unknown` (`--emit cdylib`).
- [ ] Thin TypeScript + WebGPU host in `hosts/web/` reading instance/terrain buffers from WASM memory and rendering a 3D heightmap + instanced boxes with basic orbit/pan camera.
- [ ] One passing `blood test` verifying deterministic tick output on CPU.

### Exit Gate
- Browser renders a 3D heightmap + moving instanced units driven live by Blood WASM over WebGPU.
- `blood check` and `blood test` pass cleanly from CLI in under 2 seconds.

---

## Phase 1 — Pure Ground Simulation Core ("Defilade Core", 1–2 weeks)

**Goal:** Build the deterministic *Defilade* + *Empire at War* ground combat simulation with zero GPU dependencies and full headless verification.

### Deliverables
- [ ] **`engine/core`**: Deterministic math (`Vec2`, `Vec3`, `Mat4`, `Quat`), seeded deterministic RNG (`std/tape`), generational handles (`std/slot_map`), frame scratch allocator (`std/arena`).
- [ ] **`engine/sim`**: SoA entity/component tables (`std/soa`), fixed-timestep loop (`step(world, commands, tick)`), typed command stream (move, attack-move, focus-target, facing, orbital call-in), canonical replay serialization & state hash.
- [ ] **`engine/ground`**:
  - 2D heightfield (`f32` grid) + cover/passability cells + modular rigid obstacles (bunkers, walls, wreckage).
  - Live crater deformation (modifies heightfield cells + dirties local mesh/path chunks).
  - Fast 2D DDA heightfield line-of-sight & hull-down / defilade raycasts (distinguishing hull vs turret/eye elevation).
  - Flow-field pathfinding + squad formations (infantry squads) + vehicle steering/turn rates.
  - Physical ballistic projectiles (direct fire, arcing mortars/artillery, vertical orbital rods) + directional armor (front / side / rear / top).
- [ ] **`engine/orbital`**:
  - `OrbitalTheater` contract (orbiting ships, fire-support cooldowns, drop-pod slots, orbital control state, ground AA / planetary ion-cannon return fire).
  - Stubbed scenario-driven provider for Phase 1–4; designed to accept live space-layer state in Phase 5.
- [ ] **`engine/qa` + CLI v1 (`tools/cli`)**:
  - `bloodfront sim <scenario> --ticks N --metrics json` (headless battle runner emitting TTK, casualties, cover usage, stagnation, state hash).
  - `bloodfront verify <scenario>` (replay determinism check + `std/tape` property tests).
  - Dedicated hull-down defilade test: tank positioned behind ridge crest fires over crest while incoming low-angle shots impact the terrain ridge.

### Exit Gate
- `bloodfront sim games/ridge_skirmish --ticks 1200 --metrics json` completes headless in <100ms on CPU.
- Deterministic replay produces byte-identical state hashes across runs.
- Automated `blood test` suite proves defilade LOS, flow-field reachability, crater deformation, directional armor, and zero NaN / out-of-bounds invariants.

---

## Phase 2 — Playable WebGPU Ground Skirmish (1–2 weeks)

**Goal:** Turn `games/ridge_skirmish` into a genuinely playable, fun 5-minute 3D browser battle you can share with a friend.

### Deliverables
- [ ] **`engine/render` + `hosts/web`**:
  - Pure `RenderFrame` snapshot/diff produced by Blood (aligned to `pkg/gpu` conventions), consumed by the thin WebGPU host.
  - Chunked heightmap terrain mesh with local crater dirty-rebuilds and tactical contour/elevation readability.
  - Instanced 3D kitbash unit meshes (tanks, infantry squads, bunkers, drop pods) + glTF/GLB static mesh loader for custom models.
  - VFX: glowing tracers, muzzle flashes, dust/explosion bursts, shield ripples, orbital strike sky-beam & drop-pod contrails.
  - Toggleable tactical overlays: selection rings, order lines, LOS / defilade sightline preview.
- [ ] **RTS Controls & `engine/ui`**:
  - Smooth RTS camera (WASD/edge pan, Q/E or right-drag orbit, scroll zoom, terrain-aware focus).
  - Click select, drag box-select, control groups, right-click move / attack-move / drag-facing.
  - Minimal tactical HUD: selected squad/vehicle card, minimap/radar, orbital strike & drop-pod call-in buttons with cooldowns.
- [ ] **`engine/audio`**:
  - Procedural SFX using `pkg/audio` + `pkg/audio/sfx` (cannon thumps, blaster cracks, mortar whistles, orbital strike bass drop, UI clicks) piped to WebAudio.

### Exit Gate
- Playable `ridge_skirmish` WebGPU build runs smoothly at 60 FPS in desktop browsers with 100+ active units, craters, orbital strikes, and procedural audio.
- Shareable static web bundle works out-of-the-box for a friend on macOS, Linux, or Windows.

---

## Phase 3 — Agent-Native Visual QA, Hot Reload & MCP / T3 Code Integration (1–2 weeks)

**Goal:** Make Bloodfront legitimately faster and safer for coding agents than Unity/Unreal/Godot.

### Deliverables
- [ ] **Headless Visual Capture & AOV Pipeline (`hosts/native` via `wgpu-native` C-FFI, reusing WGSL shaders)**:
  - `bloodfront capture <scenario> --tick T --cam <spec> --aov albedo,id,depth,los --out <dir>`
  - `bloodfront pick <scenario> --tick T --xy X,Y` (returns exact entity ID, unit type, world coords, cover state, depth).
  - Golden-frame / AOV diff checks and coverage assertions (e.g., unit silhouette visible, HUD non-overlapping).
- [ ] **Live Iteration**:
  - Typed parameter overrides (`--set turn_rate=1.8 --set orbital_blast=14.0`) without recompiling.
  - Hot-reloadable gameplay module via `std/hot` (`--emit dylib`) + live WebSocket bridge to `hosts/web`.
- [ ] **Self-Describing Catalog & MCP Server (`tools/mcp`)**:
  - `bloodfront catalog [query]` dumping structured JSON of engine APIs, unit/weapon schemas, shader/sim knobs, and CLI commands.
  - `engine-mcp` server wrapping the CLI + live preview WebSocket bridge (`run_scenario`, `verify_scenario`, `capture_frame`, `pick_pixel`, `inspect_entity`, `send_command`, `set_param`, `query_catalog`).
  - Ready-to-use T3 Code MCP registration + `skills/bloodfront/SKILL.md` documenting the multi-provider loop (Claude sim/code + Gemini 3D/UI/visual QA + Codex/preview live browser playtesting).

### Exit Gate
- An agent in T3 Code can add a brand-new unit (e.g., mortar squad or heavy walker), run 200 headless balance sims, capture `albedo + id + los` stills from multiple angles, pixel-pick to verify cover/silhouette, and confirm zero regressions—without manual clicking.

---

## Phase 4 — Friend-Ready SDK & Multi-Game Extraction (1 week)

**Goal:** Package Bloodfront so a second game (e.g., a Star Wars RTS) can live in its own clean repo on top of the engine.

### Deliverables
- [ ] Automated DAG check script (`scripts/dag.sh`, inspired by Bloodshot) guaranteeing `engine/*` never imports `games/*` and layer dependencies stay strictly acyclic.
- [ ] `bloodfront new <game-name>` scaffolding a clean starter RTS project with `AGENTS.md`, `SKILL.md`, sample units, sample map, and web build pipeline.
- [ ] Asset ingestion guide & validator (glTF/GLB scale/orientation/triangle-budget checks + procedural kitbash helpers).
- [ ] Verified setup docs for macOS Apple Silicon, Linux x64, and Windows via WSL2 + browser WebGPU.

### Exit Gate
- A separate game repository initialized with `bloodfront new` builds to WebGPU, passes headless QA, and is ready for an external user/friend to vibe-code their own RTS.

---

## Phase 5 — Space / Orbital Layer & Strategic Galaxy Map (Future — Zero Ground Rewrite)

**Goal:** Complete the *Stellaris* + *Empire at War* + *Defilade* multi-theater vision.

### Deliverables
- [ ] **`engine/space`**: 2.5D/3D fleet combat (capital ships, directional shields, destructible hardpoints, fighter squadrons, orbital defense stations) feeding directly into `OrbitalTheater` so orbital control dynamically unlocks/denies bombardments and reinforcements on the ground.
- [ ] **`engine/galaxy`**: Star-lane graph, planets, fleet movement, economy/production, planetary invasion triggers bridging Strategic → Orbital → Ground battles.
- [ ] *(Optional later sidecar)* **In-Game AI Commander**: External provider-agnostic sidecar translating high-level strategic/tactical intent into deterministic engine commands without touching the pure Blood core.
