# AGENTS.md — Working on Bloodfront

Read [PLAN.md](PLAN.md) and [ARCHITECTURE.md](ARCHITECTURE.md) before making structural changes.

## Hard Invariants

1. **Engine-only repo (zero hardcoded game content)**: This repository builds the reusable **Bloodfront game engine**, not a specific game. Keep `engine/*` strictly generic and data-driven (archetype/weapon/faction/map registries supplied by callers). Any runnable demos in `examples/` exist strictly as minimal engine smoke-tests and verification fixtures.
   The engine's job is performance, physics and graphics for large-scale games, plus the hooks a game needs to add its own rules. Player commands and rules of play (patrol, repair and the like) belong to the game: do not add new ones here.
2. **Keep the simulation pure**: `engine/core`, `engine/sim`, `engine/ground`, and `engine/orbital` must never depend on GPU drivers, audio devices, filesystem I/O, networking, or wall-clock time. All randomness flows through `std/tape` / seeded deterministic RNG.
3. **Respect the module DAG**: `engine/*` never imports `examples/*`, `hosts/*`, or `tools/*`. Lower engine layers never import higher ones (see [ARCHITECTURE.md](ARCHITECTURE.md)).
4. **One shader set**: Write 3D shaders in WGSL for `hosts/web` (browser WebGPU), and keep the software rasterizer in `hosts/native` aligned with their projection and palette.
5. **No LLM SDKs in the Blood core**: Agent integration lives exclusively in `tools/cli`, `tools/mcp`, and `skills/`.
6. **Pin the Blood toolchain**: Blood is pre-alpha with no backward compatibility before 1.0. Always pin the compiler version/SHA in `scripts/` and update via explicit tested upgrades.
7. **Every engine feature ships with headless tests**: New subsystems (LOS/defilade, ballistics, flow-fields, orbital hooks, archetype registries) must include deterministic `blood test` invariants and replay hash checks.
8. **Keep Linux CI jobs on Advin**: Linux jobs in `.github/workflows/ci.yml` and `.github/workflows/release.yml` must use `runs-on: [self-hosted, linux, x64, advin]` — never revert them to `ubuntu-latest` (GitHub-hosted runners are reserved for macOS/Windows installers and Tauri Linux desktop tests).

## Blood Notes Learned the Hard Way

- `std.Tape` tests (`test "..." (seed: u64, mut t: std.Tape)`) run in Blood's interpreter. Keep them small (a 16 x 16 field, a few units, tens of ticks): a full-size battle there runs for minutes or hits `step_budget_exceeded`. Use a plain `(seed: u64)` test, which runs native, for anything heavy.
- A `cdylib` exports only the `@export`s of the package being built, not those of its dependencies. Shared ABI code is plain functions in `hosts/web/abi`; the built package wraps them.
- Test-only unit, weapon and faction definitions belong in `*_tests.blood`, never in engine source files.

## Multi-Provider Workflow (T3 Code & Compatible Hosts)

Bloodfront is designed so different models/providers can collaborate cleanly across the same repo:
- **Systems / Simulation / Engine Code (e.g., Claude)**: Pure Blood sim modules, ECS/SoA data structures, pathfinding, ballistics, CLI/MCP plumbing, and `blood test` suites.
- **3D Assets / UI / Visual QA Triage (e.g., Gemini)**: Procedural/Blender 3D unit kitbashes, tactical HUD layout/styling, and scoring captured `--still` + `--aov` renders for readability, framing, and cover silhouette clarity.
- **Interactive Browser Playtesting (e.g., Codex / T3 `preview_*`)**: Driving the live `hosts/web` WebGPU canvas (camera controls, box-select, orders, orbital call-ins) and capturing playtest evidence.

## Verification Checklist (Before Marking a Phase Task Done)

- `blood check` and `blood lint` pass cleanly across the workspace.
- `blood test` passes (including replay determinism and property tests).
- `./bloodfront verify examples/defilade_fixture` passes, and `./bloodfront sim examples/defilade_fixture --ticks 1200 --metrics json` reports no `problems`.
- After an intended change to the simulation: `./scripts/check-golden.sh --update`, and say in the PR why the hashes moved.
- For `hosts/web` or ABI changes: `./scripts/build-wasm.sh` succeeds (it smoke-tests the `bf_*` exports) and `bun run build` in `hosts/web` compiles cleanly.
- For visual/gameplay changes (Phase 2+): verify via headless simulation metrics and visual captures (`--still` / `--aov`).
