# Bloodfront

**An agent-native 3D RTS & 4X game engine written in [Blood](https://github.com/anomalyco/blood).**

Inspired by the code-first, verifiable design of [Bloodshot](https://github.com/anomalyco/bloodshot) and the multi-theater tactical feel of *Defilade*, *Stellaris*, and *Star Wars: Empire at War*.

## Vision

- **General-purpose RTS & 4X foundation**: Deterministic 3D tactical ground combat (heightfield terrain, true line-of-sight & hull-down defilade, craters, shared flow-fields, spatial hash grid, Fog of War, directional armor, independent turrets, squads, arbitrary resources/buildings/production queues/capture points/tech trees, built-in skirmish AI, binary save/load snapshots) plus optional Space/Orbital and 4X Grand-Strategy layers (diplomacy, treaties, empire tech, upkeep, strategic AI).
- **WebGPU PBR + Deterministic Diagnostic Native AOVs**: Canonical WGSL PBR shaders (`tactical.wgsl` + `postfx.wgsl`) power the 144 FPS browser WebGPU runtime (`hosts/web`) with 2-cascade Poisson soft shadows, procedural sky IBL, half-res GTAO, depth-tested soft particles, armored structures with scattered rocks and foliage, atmospheric skybox, HDR bloom + ACES tonemapping, a GPU particle system (up to 131,072 live particles with terrain collision, ribbons, GPU-spawned chain effects, heat shimmer, flipbooks and a live FX editor), multi-material glTF 2.0 PBR assets with per-unit idle/walk/fire/die animation, GPU-driven unit culling and LOD selection (`cull_compute.wgsl` + indirect draws over 48-byte units), dynamic render scaling, and live LOW/MED/HIGH graphics presets (F3 panel), alongside a pure-Blood deterministic software 4-AOV rasterizer (`hosts/native`) for driver-independent pixel-exact agent QA.
- **Agent-native & provider-agnostic**: Pure fixed-tick simulation with zero hidden scene YAML/GUIDs, 200-seed balance sweeps, `std.Tape` property tests, `--set key=value` live tuning, deterministic `albedo`/`id`/`depth`/`los` captures, exact pixel picking, a self-describing JSON catalog, and `engine-mcp` (`tools/mcp`).
- **Pure engine repo**: `bloodfront` contains only reusable engine subsystems, host adapters, agent tooling, and minimal verification fixtures (`examples/`). Actual games live in standalone repositories scaffolded with `./bloodfront new`.

## Documents

- [PLAN.md](PLAN.md) — Phased roadmap (Phases 0–5), deliverables, and exit gates.
- [ARCHITECTURE.md](ARCHITECTURE.md) — Module DAG, simulation/rendering/audio architecture, `OrbitalTheater` contract, and MCP integration.
- [docs/SETUP.md](docs/SETUP.md) — Cross-platform setup for macOS Apple Silicon, Linux x64/arm64, and Windows WSL2 + browser WebGPU.
- [skills/bloodfront/SKILL.md](skills/bloodfront/SKILL.md) — Agent inner-loop and multi-provider T3 Code workflow.
- [AGENTS.md](AGENTS.md) — Hard invariants and engineering rules for this repository.

## Quick Start

```sh
./scripts/setup.sh          # Verifies Blood 0.0.30 + wasm-ld
./scripts/dag.sh            # Verifies strict acyclic layer DAG & engine purity
blood check && blood lint && blood test
./bloodfront sim examples/skirmish_demo --ticks 1200 --metrics json
./bloodfront verify examples/skirmish_demo
./bloodfront capture examples/skirmish_demo --tick 120 --cam overview --out /tmp/bf-aov --json
./bloodfront catalog
./scripts/build-wasm.sh examples/skirmish_demo
(cd hosts/web && bun install && bun run dev)
```

### Render scale

The F3 panel's `SCALE` row sets the resolution of the 3D scene, not of the HUD. `AUTO`, the default, starts at 100% and steps between 50% and 100% to keep the GPU under about 10 ms a frame; `100%`, `75%` and `50%` are fixed. Below 100% units also change to their simpler LOD1 models sooner, at the same size in pixels. On the `HIGH` preset, outlines are smoothed with 4x MSAA at 100%; `AUTO` switches that off before it lowers the resolution. The choice is saved. `?scale=auto|100|75|50` overrides it for one page load. Benchmark reports record the mode and the scale in use when the run ended; compare runs made at a fixed scale.

`scripts/webgpu-smoke.ts` renders the web host headlessly on Dawn and checks culling, presets and scaling; its header explains how to run it.

Create a standalone external game repo:

```sh
./bloodfront new ../my-rts-game   # a playable game that installs the engine as a package
./bloodfront validate-asset ../my-rts-game/assets/unit.glb --max-tris 12000 --json
```

## Layout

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
| `examples/` | `defilade_fixture`, `crossing_fixture`, `skirmish_demo` | Minimal engine verification & showcase scenarios |

## Status

**Phases 0–8 Complete** — General-purpose 3D RTS & 4X Bloodfront engine: pure deterministic ground/RTS core (economy, buildings, capture points, tech trees, Fog of War, spatial grid, independent turrets, built-in skirmish AI, binary save/load), Godot-class WebGPU PBR/shadows/skybox/bloom/glTF 2.0 graphics & Audio v2 runtime, 4X grand-strategy layer (diplomacy, empire tech, upkeep, strategic AI), space/orbital theater, deterministic lockstep multiplayer relay, and hardened agent-native CLI/AOV/MCP tooling. See [PLAN.md](PLAN.md).

## Licence

Bloodfront is free to use under the [MIT licence](LICENSE), in games you sell too. To report a problem or send a change, see [CONTRIBUTING.md](CONTRIBUTING.md).
