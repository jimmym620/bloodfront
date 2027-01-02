<!-- Written by scripts/gen-reference.ts from the source. Do not edit. -->

# `bfqa`

Invariants, metrics, replay checks, `--set` overrides and capture checks. Source: [`engine/qa`](../../../engine/qa). [All packages](../README.md).

## Types

### CatalogCommand

```blood
pub struct CatalogCommand {
    pub name: str
    pub usage: str
    pub summary: str
}
```

### CatalogEntry

```blood
pub struct CatalogEntry {
    pub kind: str
    pub name: str
    pub summary: str
}
```

### CatalogModule

```blood
pub struct CatalogModule {
    pub package: str
    pub path: str
    pub layer: str
    pub summary: str
}
```

### EngineCatalog

```blood
pub struct EngineCatalog {
    pub engine: str
    pub toolchain: str
    pub query: str
    pub modules: Vec<CatalogModule>
    pub commands: Vec<CatalogCommand>
    pub params: Vec<ParamSpec>
    pub aovs: Vec<CatalogEntry>
    pub schemas: Vec<CatalogEntry>
}
```

### FactionReport

```blood
pub struct FactionReport {
    pub faction: str
    pub alive: u64
    /// Share of the orbit the faction holds, 0 to 1.
    pub orbital_dominance: f64
}
```

### FramingReport

```blood
pub struct FramingReport {
    pub width: u32
    pub height: u32
    pub terrain_pixels: u64
    pub obstacle_pixels: u64
    pub unit_pixels: u64
    pub sky_pixels: u64
    pub unit_coverage_pct: f64
    pub terrain_coverage_pct: f64
    pub distinct_units_visible: u64
    pub ok: bool
    pub notes: Vec<str>
}
```

### GoldenDiff

```blood
pub struct GoldenDiff {
    pub width: u32
    pub height: u32
    pub tolerance: u8
    pub exact_pixels: u64
    pub mismatched_pixels: u64
    pub max_delta: u8
    pub passed: bool
}
```

### Metrics

```blood
pub struct Metrics {
    pub scenario: str
    pub seed: u64
    pub ticks: u64
    pub state_hash: str
    /// Wall-clock milliseconds the run took; the runner fills it in.
    pub elapsed_ms: f64
    pub factions: Vec<FactionReport>
    pub units_alive: u64
    pub shots_in_flight: u64
    pub shots: u64
    pub hits: u64
    pub hits_front: u64
    pub hits_side: u64
    pub hits_rear: u64
    pub hits_top: u64
    pub kills: u64
    pub craters: u64
    pub terrain_version: u64
    pub orbital_strikes: u64
    pub drop_pods: u64
    pub drop_pod_units: u64
    pub orbit_shots: u64
    pub orbit_hits: u64
    pub commands: u64
    pub commands_rejected: u64
    pub problems: Vec<str>
}
```

Telemetry of one headless run. Field names are the JSON keys.

### ParamError

```blood
pub struct ParamError {
    pub key: str
    pub reason: str
}
```

### ParamOverride

```blood
pub struct ParamOverride {
    pub key: str
    pub value: str
}
```

### ParamSpec

```blood
pub struct ParamSpec {
    pub key: str
    pub kind: str
    pub default_value: str
    pub description: str
}
```

### Verdict

```blood
pub struct Verdict {
    pub scenario: str
    pub seed: u64
    pub ticks: u64
    /// Points at which the two runs' hashes were compared.
    pub checkpoints: u64
    pub state_hash: str
    pub ok: bool
    pub failures: Vec<str>
}
```

Outcome of a determinism check.

## Functions

### apply_param

```blood
pub fn bfqa.apply_param(mut b: bfground.Battle, ov: ParamOverride) fails { ParamError }
```

Applies one typed `--set key=value` override to `battle` before or during simulation.
Supported keys:
- `sim.gravity`, `sim.formation_spacing`, `sim.acquire_ticks`, `sim.reverse_range`,
  `sim.direct_range`, `sim.max_shot_ticks`, `sim.flow_cache`, `terrain.max_climb`, `terrain.water`
- `weapon.<name>.<damage|penetration|range|min_range|muzzle_speed|cooldown_ticks|blast_radius|crater_radius|crater_depth|dispersion|orbit_damage|knockback|targets_ground|targets_air|lead|fuse_radius>`
- `archetype.<name>.<max_health|speed|reverse_speed|turn_rate|sight_range|hull_height|eye_height|acceleration|mass|slope_slowdown|wade_depth|draught|crash_damage|min_speed>`
- `armor.<name>.<front|side|rear|top>`

### apply_params

```blood
pub fn bfqa.apply_params(mut b: bfground.Battle, overrides: [ParamOverride]) fails { ParamError }
```

### bare_battle

```blood
pub fn bfqa.bare_battle(
    b: bfground.Battle,
    move terrain: bfground.Terrain,
    seed: u64,
    fog: bool,
) -> bfground.Battle
```

`b`'s definitions and tuning on `terrain`, with nothing on the field or in orbit and a fresh
economy. `fog` turns Fog of War on whatever `b` has.

### build_catalog

```blood
pub fn bfqa.build_catalog(query: str) -> EngineCatalog
```

Builds the structured, query-filterable engine catalog JSON payload.

### builtin_param_specs

```blood
pub fn bfqa.builtin_param_specs() -> Vec<ParamSpec>
```

Lists built-in tunable engine parameters for `bloodfront catalog`.

### check_framing

```blood
pub fn bfqa.check_framing(
    width: u32,
    height: u32,
    terrain_pixels: u64,
    obstacle_pixels: u64,
    unit_pixels: u64,
    sky_pixels: u64,
    distinct_units_visible: u64,
) -> FramingReport
```

Asserts reasonable tactical framing: terrain visible, at least one unit visible, and
unit screen coverage within `[min_unit_pct, max_unit_pct]`.

### diff_png_bytes

```blood
pub fn bfqa.diff_png_bytes(
    expected_png: [u8],
    actual_png: [u8],
    tolerance: u8,
) -> GoldenDiff fails { image.Error }
```

Compares two PNG byte buffers with a per-channel tolerance using Blood's `image.diff`.

### hash_hex

```blood
pub fn bfqa.hash_hex(hash: u64) -> str
```

Fixed-width lower-case hex, the form state hashes are reported in.

### large_field

```blood
pub fn bfqa.large_field(base: bfground.Battle, seed: u64, units: u64, fog: bool) -> bfground.Battle
```

A big battle on open country, with the definitions and tuning of `base`: a field sized for
`units` of its mobile unit types, split between its first two factions, which stand in deep
lines facing each other and attack-move into the other's ground.

### metrics

```blood
pub fn bfqa.metrics(scenario: str, seed: u64, b: bfground.Battle) -> Metrics
```

### mobile_kinds

```blood
pub fn bfqa.mobile_kinds(registry: bfsim.Registry) -> Vec<u32>
```

The archetypes that can march.

### parse_override

```blood
pub fn bfqa.parse_override(text: str) -> ParamOverride fails { ParamError }
```

Parses `"key=value"` into a `ParamOverride`.

### problems

```blood
pub fn bfqa.problems(b: bfground.Battle) -> Vec<str>
```

Lists every broken invariant in the battle's current state; empty when it is sound.
Covers non-finite values, units off the field or off the ground, health out of range,
dangling registry ids and orbital assets out of range.

### verify

```blood
pub fn bfqa.verify(
    scenario: str,
    seed: u64,
    ticks: u64,
    every: u64,
    build: u64 -> bfground.Battle,
    rules: bfground.GameRules = bfground.GameRules.none(),
) -> Verdict requires every >= 1
```

Builds the scenario twice from the same seed, plays the second copy from the first
copy's encoded command log, and compares state hashes every `every` ticks while
checking invariants. Any drift, undecodable replay or broken invariant fails it.

## Constants

### FIELD_WARMUP_TICKS

```blood
pub const FIELD_WARMUP_TICKS: u64 = 60
```

Ticks `bench` plays a large field before it starts timing: the routes are planned and the
front lines have met by then.
