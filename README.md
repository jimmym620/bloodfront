# Bloodfront

**An agent-native 3D RTS & 4X game engine written in [Blood](https://github.com/anomalyco/blood).**

Inspired by the code-first, verifiable design of [Bloodshot](https://github.com/anomalyco/bloodshot) and the multi-theater tactical feel of *Defilade*, *Stellaris*, and *Star Wars: Empire at War*.

## Vision

- **Ground-first, multi-theater by architecture**: Start with deterministic 3D tactical ground combat (heightfield terrain, true line-of-sight & hull-down defilade, craters, flow-field pathfinding, directional armor, squads, and orbital fire support) with a first-class `OrbitalTheater` contract that later plugs directly into live space/orbital combat and a strategic galaxy layer.
- **WebGPU-first + Native headless**: One set of WGSL 3D shaders runs in the browser via `wasm32-unknown` + WebGPU for instant sharing/playtesting, and natively via `wgpu-native` for fast headless visual QA.
- **Agent-native & provider-agnostic**: Pure fixed-tick simulation with zero hidden scene YAML/GUIDs, headless 1,000x battle/economy runners, `std/tape` repro shrinking, programmatic `--still` / `--aov` / `--pick` visual inspection, a structured JSON CLI, and a thin MCP server (`engine-mcp`) built for multi-provider workflows in T3 Code or any coding agent.
- **Pure engine repo**: `bloodfront` contains only reusable engine subsystems, host adapters, agent tooling (`cli`/`mcp`/`skills`), and tiny smoke-test examples (`examples/`). Actual games live in their own external repositories and import Bloodfront as a dependency/SDK.

## Documents

- [PLAN.md](PLAN.md) — Phased roadmap (Phases 0–5), deliverables, and exit gates.
- [ARCHITECTURE.md](ARCHITECTURE.md) — Module DAG, simulation & rendering architecture, `OrbitalTheater` contract, and multi-provider/T3 Code integration design.
- [AGENTS.md](AGENTS.md) — Working rules, invariants, and multi-provider agent workflow for this repository.

## Quick Start

```sh
./scripts/setup.sh          # Verifies Blood 0.0.28 + wasm-ld
blood test                  # Runs deterministic CPU tests
./scripts/build-wasm.sh     # Builds hosts/web/public/bloodfront_sim.wasm (~19 KB gzipped)
cd hosts/web && bun install && bun run dev
```

## Status

**Phase 0 Complete** — Blood `0.0.28` → `wasm32-unknown` → WebGPU 3D ridge terrain + instanced Blue/Red units verified live at 144 FPS with byte-identical native/WASM state hashes. Up next: **Phase 1 (Defilade Ground Simulation Core)**. See [PLAN.md](PLAN.md).
