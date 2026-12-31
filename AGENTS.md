# AGENTS.md — Working on Bloodfront

Read [PLAN.md](PLAN.md) and [ARCHITECTURE.md](ARCHITECTURE.md) before making structural changes.

## Hard Invariants

1. **Engine-only repo (zero hardcoded game content)**: This repository builds the reusable **Bloodfront game engine**, not a specific game. Keep `engine/*` strictly generic and data-driven (archetype/weapon/faction/map registries supplied by callers). Any runnable demos in `examples/` exist strictly as minimal engine smoke-tests and verification fixtures.
2. **Keep the simulation pure**: `engine/core`, `engine/sim`, `engine/ground`, and `engine/orbital` must never depend on GPU drivers, audio devices, filesystem I/O, networking, or wall-clock time. All randomness flows through `std/tape` / seeded deterministic RNG.
3. **Respect the module DAG**: `engine/*` never imports `examples/*`, `hosts/*`, or `tools/*`. Lower engine layers never import higher ones (see [ARCHITECTURE.md](ARCHITECTURE.md)).
4. **One shader set**: Write 3D shaders in WGSL so `hosts/web` (browser WebGPU) and `hosts/native` (`wgpu-native`) stay visually and structurally aligned.
5. **No LLM SDKs in the Blood core**: Agent integration lives exclusively in `tools/cli`, `tools/mcp`, and `skills/`.
6. **Pin the Blood toolchain**: Blood is pre-alpha with no backward compatibility before 1.0. Always pin the compiler version/SHA in `scripts/` and update via explicit tested upgrades.
7. **Every engine feature ships with headless tests**: New subsystems (LOS/defilade, ballistics, flow-fields, orbital hooks, archetype registries) must include deterministic `blood test` invariants and replay hash checks.

## Multi-Provider Workflow (T3 Code & Compatible Hosts)

Bloodfront is designed so different models/providers can collaborate cleanly across the same repo:
- **Systems / Simulation / Engine Code (e.g., Claude)**: Pure Blood sim modules, ECS/SoA data structures, pathfinding, ballistics, CLI/MCP plumbing, and `blood test` suites.
- **3D Assets / UI / Visual QA Triage (e.g., Gemini)**: Procedural/Blender 3D unit kitbashes, tactical HUD layout/styling, and scoring captured `--still` + `--aov` renders for readability, framing, and cover silhouette clarity.
- **Interactive Browser Playtesting (e.g., Codex / T3 `preview_*`)**: Driving the live `hosts/web` WebGPU canvas (camera controls, box-select, orders, orbital call-ins) and capturing playtest evidence.

## Verification Checklist (Before Marking a Phase Task Done)

- `blood check` passes cleanly across the workspace.
- `blood test` passes (including replay determinism and property tests).
- For `hosts/web` changes: `wasm32-unknown` build succeeds and WebGPU host compiles cleanly.
- For visual/gameplay changes (Phase 2+): verify via headless simulation metrics and visual captures (`--still` / `--aov`).
