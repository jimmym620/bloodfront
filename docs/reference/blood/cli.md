<!-- Written by scripts/gen-reference.ts from the source. Do not edit. -->

# `bfcli`

The `bloodfront` command line, which a game links into its own program. Source: [`tools/cli`](../../../tools/cli). [All packages](../README.md).

## Types

### Action

```blood
pub enum Action { Sim, Verify, Capture, Pick, Inspect, Catalog, Bench, ServeNative }
```

### BadArgs

```blood
pub struct BadArgs { pub reason: str }
```

### BenchReport

```blood
pub struct BenchReport {
    pub target: str
    /// Units at the start; the battle is real, so some die.
    pub units: u64
    pub ticks: u64
    pub fog: bool
    pub elapsed_ms: f64
    pub ms_per_tick: f64
    pub state_hash: str
}
```

One timed battle of `bench`. Field names are the JSON keys.

### CaptureReport

```blood
pub struct CaptureReport {
    pub scenario: str
    pub seed: u64
    pub tick: u64
    pub state_hash: str
    pub cam: str
    pub width: u32
    pub height: u32
    pub elapsed_ms: f64
    pub files: Vec<str>
    pub framing: bfqa.FramingReport
    pub golden_passed: bool
    pub golden_diffs: Vec<bfqa.GoldenDiff>
    pub ok: bool
    pub errors: Vec<str>
}
```

### Options

```blood
pub struct Options {
    pub action: Action
    pub ticks: u64
    pub seed: u64
    pub every: u64
    pub json: bool
    pub cam: str
    pub width: u32
    pub height: u32
    pub aovs: Vec<str>
    pub out_dir: str
    pub golden_dir: str
    pub tolerance: u8
    pub pick_x: u32
    pub pick_y: u32
    pub has_xy: bool
    pub entity_id: u64
    pub has_entity: bool
    pub query: str
    /// Battle sizes `bench` runs, one after another.
    pub units: Vec<u64>
    pub fog: bool
    /// `bench` also times `step_parallel` and compares it with the serial run.
    pub parallel: bool
    /// `bench` fights on a large generated field instead of the scenario's own.
    pub field: bool
    pub params: Vec<bfqa.ParamOverride>
}
```

### ParallelBenchReport

```blood
pub struct ParallelBenchReport {
    pub target: str
    pub units: u64
    pub ticks: u64
    pub fog: bool
    pub threads: u64
    pub ms_per_tick: f64
    pub parallel_ms_per_tick: f64
    /// Serial time over parallel time.
    pub speedup: f64
    /// Both battles had the same state hash after every tick.
    pub hash_match: bool
    pub state_hash: str
}
```

`BenchReport` of a battle run both serially and on every core.

## Functions

### execute

```blood
pub fn bfcli.execute(
    o: Options,
    scenario: str,
    build: u64 -> bfground.Battle,
    rules: bfground.GameRules = bfground.GameRules.none(),
) -> (str, bool) needs { std.sys.Fs, std.tasks.Tasks }
```

Runs one `bloodfront` subcommand against the scenario `build` makes. Returns the report
text and whether the run was clean.

### parse

```blood
pub fn bfcli.parse(args: Vec<str>) -> Options fails { BadArgs }
```

Parses the arguments after the target: the subcommand, then flags.

### run

```blood
pub fn bfcli.run(
    args: Vec<str>,
    scenario: str,
    build: u64 -> bfground.Battle,
    rules: bfground.GameRules = bfground.GameRules.none(),
) -> u8 needs { std.sys.Stdio, std.sys.Fs, std.tasks.Tasks }
```

Entry point for a program's `main`: parses `args`, runs, prints, and returns the exit
code (0 clean, 1 failed checks, 2 bad usage). `rules` are the game's own, if it has any. `main` provides `std.tasks.PoolTasks`.

### run_hosted

```blood
pub fn bfcli.run_hosted(
    args: Vec<str>,
    scenario: str,
    build: u64 -> bfground.Battle,
    create: u64 -> u64,
    rules: bfground.GameRules = bfground.GameRules.none(),
) -> u8 needs { std.sys.Stdio, std.sys.Fs, std.tasks.Tasks }
```

`run` for a scenario with its own look: `create` makes the host session `serve-native` plays,
usually the same `bfweb.adopt_styled` call as in the scenario's `bf_create`. Under plain `run`
that session has default colours, meshes and ability labels.

### serve_native

```blood
pub fn bfcli.serve_native(
    create: u64 -> u64,
    rules: bfground.GameRules = bfground.GameRules.none(),
) -> u8 needs { std.sys.Stdio, std.tasks.Tasks }
```

Plays sessions made by `create` (which takes a seed and returns a `bfweb` handle) for the
process at the other end of stdin and stdout, under the game's `rules`. Returns the exit code.

## Constants

### BOX_HEIGHT_TICKS

```blood
const BOX_HEIGHT_TICKS: u64 = 8
```

Ticks between responses that only tell how far buildings under construction have risen. Every other
change of the boxes is sent at once. The same as in `sim_worker.ts`.

### MAX_BENCH_UNITS

```blood
pub const MAX_BENCH_UNITS: u64 = 50000
```

Most units one `bench` battle may hold.

### USAGE

```blood
pub const USAGE: str = """
usage: bloodfront sim <target> [--ticks N] [--seed S] [--set k=v]... [--metrics json]
       bloodfront verify <target> [--ticks N] [--seed S] [--every N] [--set k=v]... [--json]
       bloodfront capture <target> [--tick T] [--seed S] [--cam SPEC] [--size WxH] [--aov LIST] [--out DIR] [--golden DIR] [--tolerance N] [--set k=v]... [--json]
       bloodfront pick <target> [--tick T] [--seed S] [--cam SPEC] [--size WxH] --xy X,Y [--set k=v]... [--json]
       bloodfront inspect <target> [--tick T] [--seed S] --entity ID [--set k=v]... [--json]
       bloodfront bench <target> [--units N,N...] [--ticks N] [--seed S] [--field] [--fog] [--parallel] [--set k=v]...
       bloodfront serve-native <target>
       bloodfront catalog [query]

sim      runs the target's scenario headless and reports telemetry and the state hash
verify   runs it twice from the encoded command log and fails on drift or broken invariants
capture  renders deterministic headless AOV PNGs (albedo,id,depth,los) + framing/golden checks
pick     exact pixel pick at X,Y returning entity ID, archetype, world coords, cover, exposure
inspect  dumps one entity's full state, armor, weapon, order, cover, and hostile exposure
bench    times large battles on the target's terrain and unit types; one JSON object per line.
         --field fights on a large generated field instead, with the units spread out, after
         60 untimed ticks that bring the armies into contact
         --parallel times each again on all cores and fails if the state hash ever differs
serve-native  plays the target on all cores for a desktop host, over length-prefixed binary
         messages on stdin and stdout (see tools/cli/native_server.blood)
catalog  prints structured JSON of engine modules, CLI commands, tunable --set knobs, and schemas
"""
```
