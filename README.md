# Bloodfront

**An agent-native 3D RTS & 4X game engine written in [Blood](https://github.com/anomalyco/blood).**

Inspired by the code-first, verifiable design of [Bloodshot](https://github.com/anomalyco/bloodshot) and the multi-theater tactical feel of *Defilade*, *Stellaris*, and *Star Wars: Empire at War*.

## Vision

- **Ground-first, multi-theater by architecture**: Deterministic 3D tactical ground combat (heightfield terrain, true line-of-sight & hull-down defilade, craters, flow-field pathfinding, directional armor, squads, and orbital fire support) coupled to an explicit `OrbitalTheater` bridge for Space/Orbital and Strategic Galaxy campaigns.
- **WebGPU-first + Deterministic Native Headless AOVs**: Canonical WGSL 3D shaders in `engine/render/shaders/tactical.wgsl` power the 60+ FPS browser WebGPU runtime (`hosts/web`) alongside a pure-Blood sub-15 ms deterministic 4-AOV rasterizer (`hosts/native`) for pixel-exact agent QA.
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
./scripts/setup.sh          # Verifies Blood 0.0.28 + wasm-ld
./scripts/dag.sh            # Verifies strict acyclic layer DAG & engine purity
blood check && blood lint && blood test
./bloodfront sim examples/skirmish_demo --ticks 1200 --metrics json
./bloodfront verify examples/skirmish_demo
./bloodfront capture examples/skirmish_demo --tick 120 --cam overview --out /tmp/bf-aov --json
./bloodfront catalog
./scripts/build-wasm.sh examples/skirmish_demo
(cd hosts/web && bun install && bun run dev)
```

Create a standalone external game repo:

```sh
./bloodfront new ../my-rts-game
./bloodfront validate-asset ../my-rts-game/assets/unit.glb --max-tris 12000 --json
```

## Layout

| Path | Package | What it holds |
|---|---|---|
| `engine/core` | `bfcore` | Vectors, `Mat4`, `Quat`, boxes, seeded RNG, FNV-1a hashing, generational entity handles |
| `engine/sim` | `bfsim` | SoA `World`, caller-supplied `Registry`, `Command` log and replay encoding |
| `engine/orbital` | `bforbital` | `OrbitalTheater`: assets, support slots, dominance, return fire |
| `engine/ground` | `bfground` | Terrain, craters, LOS/defilade, flow fields, steering, ballistics, armor, `Battle` |
| `engine/space` | `bfspace` | 2.5D/3D fleet combat, 4-arc directional shields, destructible hardpoints, fighters, `OrbitalTheater` sync |
| `engine/galaxy` | `bfgalaxy` | Star-lane graph, planets, economy/production, fleets, multi-theater invasion triggers |
| `engine/render` | `bfrender` | `VisualRegistry`, `16x16` `ChunkGrid`, `RenderState`, VFX emitters, LOS/order overlays, canonical WGSL |
| `engine/ui` | `bfui` | Ray pick, box select, control groups, drag-facing command builders, JSON `HudSnapshot` |
| `engine/audio` | `bfaudio` | 11 procedural stereo SFX clips (`pkg/audio` + `audio.sfx`) and spatial `AudioMixer` |
| `engine/qa` | `bfqa` | Invariants, telemetry, replay verification, `--set` param overrides, golden PNG diff, `EngineCatalog` |
| `hosts/native` | `bfnative` | Deterministic headless 3D AOV rasterizer (`albedo`/`id`/`depth`/`los`), pixel pick, entity inspect |
| `hosts/web` | `bfweb` (`abi/`) | WebGPU + WebAudio browser runtime, procedural kitbash + glTF/GLB loader, live WS bridge |
| `tools/cli`, `tools/mcp`, `tools/ai-commander` | `bfcli` | `bloodfront` JSON CLI, `bloodfront new` scaffolder, `engine-mcp` stdio server, optional AI commander sidecar |
| `examples/` | `defilade_fixture`, `skirmish_demo` | Minimal engine verification & Phase 2 showcase scenarios |

## Status

**Phases 0–5 Complete** — Full multi-theater Bloodfront engine: pure ground core (`bfcore`/`bfsim`/`bforbital`/`bfground`), 3D WebGPU/WebAudio RTS runtime (`bfrender`/`bfui`/`bfaudio`/`hosts/web`), deterministic headless AOV capture & `engine-mcp` (`bfqa`/`bfnative`/`tools/mcp`), standalone SDK packaging (`scripts/dag.sh`, `bloodfront new`, GLB validator), and space/orbital + strategic galaxy layers (`bfspace`/`bfgalaxy`) coupled directly to `OrbitalTheater` with zero ground rewrites. See [PLAN.md](PLAN.md).
