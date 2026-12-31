# Bloodfront — Architecture Specification

## 1. Design Goals

1. **Deterministic Simulation First**: Simulation state advances exclusively through `step(world, commands, tick)` with fixed timestep (`dt`), deterministic RNG (`std/tape`), and zero OS/GPU/wall-clock side effects (enforced by Blood’s `needs { ... }` effect system).
2. **Coupled Multi-Theater Layers**: Support Ground Tactical (now), Orbital/Space Tactical (Phase 5), and Strategic Galaxy (Phase 5) on one shared ECS/replay/render core—without trying to simulate a 1:1 solar-system-to-foxhole coordinate space.
3. **One Shader Model (WGSL)**: Keep rendering contracts in pure Blood (building on `pkg/gpu` patterns) and share a single WGSL 3D shader set across WebGPU (browser) and `wgpu-native` (native headless/windowed).
4. **Agent-Native Verification**: Treat headless simulation metrics, deterministic replay hashes, AOV visual captures (`albedo`, `id`, `depth`, `los`), pixel picking, and self-describing catalogs as core engine modules, not afterthoughts.
5. **Provider-Agnostic Agent Integration**: The Blood engine has zero LLM SDK dependencies. Agents across any provider (or T3 Code’s multi-provider router) interact via the JSON CLI, `engine-mcp`, and `SKILL.md`.

---

## 2. Module DAG

Dependencies flow strictly downward. A future `scripts/dag.sh` check enforces this graph automatically:

```text
external games / examples/*   (game-defined archetypes, maps, factions; examples are engine test fixtures)
   │
   ▼
tools/cli, tools/mcp          (JSON CLI, catalog, MCP server, dev orchestrator)
   │
   ▼
hosts/web, hosts/native       (WASM/WebGPU browser shim, wgpu-native headless/window host)
   │
   ▼
engine/qa                     (scenario runner, telemetry, invariants, AOV/golden checks)
   │
   ├──► engine/render         (RenderFrame snapshot, instancing, WGSL shaders, AOV pass specs)
   ├──► engine/audio          (procedural SFX & mix graph over pkg/audio & pkg/audio/sfx)
   └──► engine/ui             (tactical HUD, selection/order overlays, minimap layout)
          │
          ▼
   engine/ground  ◄───► engine/orbital   (heightmap/LOS/flow-field/ballistics + OrbitalTheater)
          │                    │
          └────────┬───────────┘
                   ▼
             engine/sim                  (std/soa world, archetype registries, command log, fixed tick, hash)
                   │
                   ▼
             engine/core                 (math, std/slot_map handles, std/arena, std/tape RNG)
```

> **Hard Rule:** Nothing in `engine/core`, `engine/sim`, `engine/ground`, or `engine/orbital` may import GPU, audio, filesystem, network, or wall-clock services directly.

---

## 3. Core Subsystems

### 3.1 Simulation Core (`engine/core`, `engine/sim`)
- **Storage**: Generational entity IDs (`std/slot_map`) indexing struct-of-arrays tables (`std/soa`) for positions, velocities, health/armor, weapon cooldowns, squad links, and spatial cells. Per-tick scratch allocations use `std/arena`.
- **Command Log**: All player, AI, and agent inputs enter as typed `Command` records stamped with a target tick (`Move`, `AttackMove`, `SetFacing`, `FocusTarget`, `CallOrbitalStrike`, `CallDropPod`).
- **Determinism**: Every tick hashes canonical simulation state so replay regressions and cross-target drift (`macos-arm64` vs `wasm32`) are caught immediately in `blood test`.

### 3.2 Ground Combat (`engine/ground`)
- **Terrain**: Uniform 2D heightfield (`f32` grid, e.g. 256×256 or 512×512) + per-cell surface/cover/passability metadata + modular rigid obstacles (bunkers, walls, wreckage).
- **Defilade & Line-of-Sight**: Fast 2D DDA heightfield raymarching + obstacle AABB tests, separating **hull elevation** from **turret/eye elevation** so hull-down positions behind ridges provide genuine physical protection.
- **Craters**: Explosive impacts deform heightfield cells in-place, flagging affected terrain render chunks and flow-field regions dirty.
- **Movement**: 2D grid flow-field pathfinding for group navigation + local separation/steering, supporting both infantry squads (formation leader + soldier slots) and vehicles (turn radius, reverse-to-cover).
- **Ballistics & Armor**: Physical projectile integration (direct fire, arcing artillery/mortars, vertical orbital rods) resolved against terrain height, obstacles, and directional armor arcs (`front`, `side`, `rear`, `top`).

### 3.3 The Multi-Theater Bridge (`engine/orbital`)
Even while only Ground Combat is implemented, ground battles depend on an explicit `OrbitalTheater` state contract:
- Orbiting ships & faction orbital dominance
- Active support slots (orbital bombardment, drop-pod reinforcements, orbital recon/jamming)
- Ground-to-orbit return fire (planetary AA / ion cannons damaging or driving off orbiting ships)

In Phases 1–4, `OrbitalTheater` is seeded from scenario configs. In Phase 5, `engine/space` drives the exact same struct live, allowing seamless escalation across Strategic Galaxy → Space/Orbital → Ground without rewriting ground combat.

### 3.4 Rendering & Audio (`engine/render`, `engine/audio`, `hosts/*`)
- **Pure Frame Spec**: Each frame, `engine/render` projects `SimWorld` into flat, tightly packed instance/vertex/uniform buffers and pass descriptors (aligned with `pkg/gpu` alignment/ring-buffer rules).
- **Web Host (`hosts/web`)**: Blood compiles to `wasm32-unknown` (`--emit cdylib`). A minimal TypeScript WebGPU shim uploads dirty terrain chunks and instance buffers, dispatches the WGSL passes, plays WebAudio buffers generated by `engine/audio`, and forwards normalized pointer/keyboard input into the command queue.
- **Native Host (`hosts/native`, Phase 3)**: Thin `wgpu-native` C-FFI adapter running the exact same WGSL shaders for sub-second headless `--still`, `--aov`, and `--pick` CLI renders (no browser startup overhead during agent loops).
- **AOV Passes**: Standard `albedo` color buffer plus `entity_id` (32-bit exact entity handle), `depth`, and `los` (sightline/defilade heatmap) buffers for deterministic visual QA.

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
   - `sim_run` — run scenario headless for N ticks, return telemetry JSON + state hash
   - `sim_verify` — run invariants + replay determinism + shrinking property tests
   - `render_capture` — capture `albedo` / `id` / `depth` / `los` frames at any tick and camera pose
   - `render_pick` — query exact entity ID, world position, and cover state under `(x, y)`
   - `live_command` / `live_set_param` — inject commands or tune typed parameters in a running preview
   - `catalog_search` — discover engine APIs, unit/weapon schemas, and tunable parameters
3. **Optional Future In-Game AI Sidecar**: If an in-game LLM strategic commander or in-app prompt panel is added later, it runs as an external sidecar speaking OpenAI-compatible/provider APIs and emitting normal `Command` structs into the sim queue.
