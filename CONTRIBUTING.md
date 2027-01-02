# Contributing to Bloodfront

Thank you for helping improve Bloodfront.

## Setup

Follow [docs/SETUP.md](docs/SETUP.md) to install the pinned Blood toolchain, Clang/LLD, and Bun.

## Engine vs. Game

Bloodfront is a reusable game engine, not a specific game:

- `engine/*` must stay generic and data-driven (archetype, weapon, faction, and map registries are supplied by callers).
- Do not add hardcoded game content, player commands, or rules of play to the engine. Those belong in the game built on top of it.
- Keep `engine/core`, `engine/sim`, `engine/ground`, and `engine/orbital` pure (no GPU drivers, audio, filesystem I/O, networking, or wall-clock time). All randomness goes through seeded deterministic RNG.
- Demos in `examples/` are minimal verification fixtures only.

## Checks Before Opening a Pull Request

Run these from the repository root:

- `blood check` and `blood lint` pass cleanly across the workspace.
- `blood test` passes (including replay determinism and property tests).
- `./bloodfront verify examples/defilade_fixture` passes.
- `./bloodfront sim examples/defilade_fixture --ticks 1200 --metrics json` reports no `problems`.
- After an intended change to the simulation, run `./scripts/check-golden.sh --update` and explain in the pull request why the hashes moved.
- For `hosts/web` or ABI changes, `./scripts/build-wasm.sh` succeeds and `bun run build` in `hosts/web` compiles cleanly.
- After changing a public item or its comment, run `bun scripts/gen-reference.ts` (with `hosts/web` installed) and commit `docs/reference/`.
- After changing something the guide uses, `bun scripts/check-guide.ts` still passes.
- After changing any Markdown, `bun scripts/check-links.ts` finds no broken links.

## Sending Changes

Open a pull request with your change and wait for CI to pass. Keep changes focused and include tests for new engine behavior.

What you contribute is licensed under the same [MIT licence](LICENSE) as the rest of the engine.
