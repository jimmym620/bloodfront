# 1. Install

At the end you have the tools on your machine and a copy of the engine.

You need:

| Tool | What it is for |
| --- | --- |
| [Blood](https://github.com/anomalyco/blood) 0.0.30 | The language the simulation is written in. Pre-alpha. |
| clang 18 or newer, and `wasm-ld` | Blood links with them, natively and for the browser. |
| [Bun](https://bun.sh) 1.3 or newer | Runs the tools and builds the web page. |
| A browser with WebGPU | Plays the game. Recent Chrome, Edge and Safari have it. |

macOS (Apple Silicon), Linux and Windows through WSL2 work. [docs/SETUP.md](../SETUP.md) has the
commands for each system.

Install Blood with its installer. Download it, read it, then run it:

```sh skip
curl -fsSL -O https://raw.githubusercontent.com/anomalyco/blood/HEAD/tools/install/install.sh
sh install.sh --version 0.0.30
```

Then get the engine and check the tools:

```sh skip
git clone https://github.com/jimmym620/bloodfront.git
cd bloodfront
./scripts/setup.sh
```

`setup.sh` says what is missing and how to get it. The pin matters: Blood changes without
backward compatibility, so this engine names one exact version in `scripts/BLOOD_VERSION`.

Next: [2. A new game](02-new-game.md)
