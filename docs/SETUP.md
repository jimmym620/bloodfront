# Bloodfront Cross-Platform Setup Guide

Pinned Blood toolchain: **`0.0.30`** (`scripts/BLOOD_VERSION` + `workspace.blood`).

## 1. macOS (Apple Silicon — arm64)

```bash
# Install Clang/LLD (for wasm32-unknown-unknown cdylib linking) and Bun (for hosts/web & MCP)
brew install llvm lld oven-sh/bun/bun

# Install Blood 0.0.30
curl -fsSL https://raw.githubusercontent.com/anomalyco/blood/HEAD/tools/install/install.sh | sh
export PATH="$HOME/.blood/bin:$PATH"
blood --version   # expect 0.0.30

# Verify workspace, DAG, tests, WASM, and WebGPU host
./scripts/dag.sh
blood check && blood lint && blood test
./scripts/build-wasm.sh examples/skirmish_demo
(cd hosts/web && bun install && bun run build)
```

Run the live WebGPU browser viewport:
```bash
(cd hosts/web && bun run dev)
# Open http://localhost:5173/ in Chrome, Arc, Edge, or Safari Technology Preview
```

### Two-player lockstep

```bash
bun tools/net/lockstep-relay.ts   # ws://127.0.0.1:7447, this machine only
(cd hosts/web && bun run dev)
# Both players open http://localhost:5173/?net=ws://127.0.0.1:7447&room=skirmish
```

The first to join commands faction 0, the second faction 1. Relay flags: `--host` (`0.0.0.0` to play over a LAN), `--port`, `--max-players 2`, `--stall-timeout 15` (seconds before a silent peer is dropped; `0` never) and `--allow-origin http://localhost:5173` (repeatable; only pages from these origins may connect).

During a match only committed turns change the battle: pause, step, reset, fog, snapshot loading, the map editor and the space theater are off. A dropped client reconnects to its slot, and one whose state differs from the host's resyncs from the host.

## 2. Linux (x86_64 & arm64)

```bash
# Ubuntu / Debian prerequisites (Clang 16+ and LLD)
sudo apt-get update && sudo apt-get install -y clang lld curl unzip

# Install Bun
curl -fsSL https://bun.sh/install | bash

# Install Blood 0.0.30
curl -fsSL https://raw.githubusercontent.com/anomalyco/blood/HEAD/tools/install/install.sh | sh
export PATH="$HOME/.blood/bin:$PATH"

# On Linux arm64 hosts without dotprod instructions:
# export BLOOD_CPU=generic

./scripts/dag.sh
blood check && blood lint && blood test
./bloodfront verify examples/skirmish_demo
./scripts/build-wasm.sh examples/skirmish_demo
(cd hosts/web && bun install && bun run build)
```

Headless visual QA (`./bloodfront capture ...`, `./bloodfront pick ...`) runs in pure Blood with **zero X11/Wayland/GPU driver dependencies**, making Linux CI fast and pixel-deterministic.

## 3. Windows 10/11 (Recommended: WSL2 + Desktop Browser WebGPU)

1. Install WSL2 (Ubuntu 24.04): `wsl --install -d Ubuntu`
2. Inside WSL2, follow the **Linux x86_64** instructions above.
3. Run the Vite dev server inside WSL2:
   ```bash
   (cd hosts/web && bun run dev -- --host)
   ```
4. Open `http://localhost:5173/` in **Windows Chrome or Edge** (hardware WebGPU works natively on Windows D3D12/Vulkan while Blood builds run cleanly in WSL2).

## 4. Creating an External Game Repository

The game depends on the engine as an installed package, pinned to the release it was made with
(`--engine <dependency spec>` chooses another, such as `file:../bloodfront`). Move to another
version with `bun run bloodfront upgrade [version]`.

```bash
./bloodfront new ../my-rts-game
cd ../my-rts-game
bun install
bun run check && bun run test
bun run dev
```

Validate custom Blender / glTF 2.0 `.glb` unit meshes before dropping them into your game:
```bash
/path/to/bloodfront/bloodfront validate-asset assets/my_tank.glb --max-tris 12000 --json
```
