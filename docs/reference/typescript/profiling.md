<!-- Written by scripts/gen-reference.ts from the source. Do not edit. -->

# Profiling and benchmarks

From `import ... from 'bloodfront'`. [All subjects](../README.md).

[`BENCHMARK_SEED`](#benchmark_seed) · [`BENCHMARK_STAGES`](#benchmark_stages) · [`BenchmarkReport`](#benchmarkreport) · [`BenchmarkRunner`](#benchmarkrunner) · [`BenchmarkSample`](#benchmarksample) · [`BenchmarkStageResult`](#benchmarkstageresult) · [`BenchmarkSystemInfo`](#benchmarksysteminfo) · [`EMPTY_TICK_PROFILE`](#empty_tick_profile) · [`LagSpike`](#lagspike) · [`ProfilerTelemetryView`](#profilertelemetryview) · [`RuntimeProfiler`](#runtimeprofiler) · [`TICK_PROFILE_U32S`](#tick_profile_u32s) · [`TickProfileCounters`](#tickprofilecounters) · [`attributeLagCause`](#attributelagcause) · [`benchmarkFilename`](#benchmarkfilename) · [`compareBenchmarkReports`](#comparebenchmarkreports) · [`computeBenchmarkScore`](#computebenchmarkscore) · [`decodeTickProfile`](#decodetickprofile) · [`formatBenchmarkMarkdown`](#formatbenchmarkmarkdown) · [`parseBenchmarkReportJson`](#parsebenchmarkreportjson)

## BENCHMARK_SEED

```ts
const BENCHMARK_SEED = 42n
```

## BENCHMARK_STAGES

```ts
const BENCHMARK_STAGES: readonly BenchmarkStageSpec[]
```

## BenchmarkReport

```ts
interface BenchmarkReport {
  kind: typeof REPORT_KIND;
  version: typeof REPORT_VERSION;
  createdAt: string;
  seed: string;
  system: BenchmarkSystemInfo;
  stages: BenchmarkStageResult[];
  score: number;
}
```

## BenchmarkRunner

```ts
class BenchmarkRunner {
  constructor(host: BenchmarkHost);
  /** Resolves with the report, or `null` if the run was cancelled. */
  async run(): Promise<BenchmarkReport | null>;
  cancel(): void;
  /** Reports a drawn frame and the time since the one before it. */
  pushFrame(frameDeltaMs: number, sample: BenchmarkSample): void;
}
```

Runs the stages once. Time advances only through `pushFrame`.

## BenchmarkSample

```ts
interface BenchmarkSample {
  units: number;
  /** `1000 / time since the previous frame`. */
  vsyncFps: number;
  renderMs: number;
  gpuMs: number;
  /** Cost per tick of the packet that arrived since the previous frame; `null` if none did. */
  simMs: number | null;
  draws: number;
  gpuParticles: number;
}
```

What one drawn frame cost.

## BenchmarkStageResult

```ts
interface BenchmarkStageResult {
  label: string;
  targetUnits: number;
  avgUnits: number;
  avgVSyncFps: number;
  /** `1000 / mean(max(renderMs, gpuMs))`: throughput if the display did not cap it. */
  avgUncappedFps: number;
  p1LowUncappedFps: number;
  avgSimMs: number;
  p95SimMs: number;
  avgRenderMs: number;
  avgGpuMs: number;
  drawCalls: number;
  avgGpuParticles: number;
  /**
   * State hash near the end of the stage, and the tick it belongs to. Stages are timed by the
   * clock, so machines reach different ticks and their hashes only match at equal ticks.
   */
  finalHash: string;
  finalTick: number;
}
```

## BenchmarkSystemInfo

```ts
interface BenchmarkSystemInfo {
  os: string;
  arch: string;
  gpu: string;
  /** `native`, `worker` or `main`. */
  simMode: string;
  simThreads: number;
  cpuThreads: number;
  /** Size of the rendered picture, in device pixels. */
  width: number;
  height: number;
  dpr: number;
  desktop: boolean;
  /** Graphics preset; missing in reports saved before presets existed. */
  gfxQuality?: GraphicsQuality;
  /** How the 3D scene's resolution was chosen; missing in reports saved before it could be. */
  renderScaleMode?: RenderScaleMode;
  /** Scene resolution relative to `width` x `height` at the end of the run, 0 to 1. */
  effectiveRenderScale?: number;
}
```

## EMPTY_TICK_PROFILE

```ts
const EMPTY_TICK_PROFILE: Readonly<TickProfileCounters>
```

## LagSpike

```ts
interface LagSpike {
  tick: number;
  timeMs: number;
  kind: 'sim' | 'render' | 'gpu';
  totalMs: number;
  stepMs: number;
  readbackMs: number;
  terrainMs: number;
  renderMs: number;
  gpuMs: number;
  units: number;
  flowRebuilds: number;
  flowStale: number;
  craters: number;
  navBumps: number;
  shots: number;
  cause: string;
}
```

## ProfilerTelemetryView

```ts
interface ProfilerTelemetryView {
  actualSimHz: number;
  targetSimHz: number;
  simP95Ms: number;
  simMaxMs: number;
  stages: StageAveragesMs;
  lastProfile: TickProfileCounters;
  spikesLast5s: number;
  recentSpikes: readonly LagSpike[];
}
```

## RuntimeProfiler

```ts
class RuntimeProfiler {
  reset(): void;
  recordSimPacket(pkt: SimPacketTelemetry): void;
  recordRenderFrame(frame: RenderFrameTelemetry): void;
  snapshot(nowMs: number, targetSimHz: number): ProfilerTelemetryView;
  exportTrace(nowMs: number, targetSimHz: number, meta: Record<string, unknown> = {}): string;
}
```

Rolling telemetry tracker for simulation tickrate, stage costs, and lag-spike attribution.

## TICK_PROFILE_U32S

```ts
const TICK_PROFILE_U32S = 8
```

## TickProfileCounters

```ts
interface TickProfileCounters {
  flowRebuilds: number;
  flowStale: number;
  craters: number;
  navBumps: number;
  shotsInFlight: number;
  kills: number;
  liveUnits: number;
  unitCapacity: number;
}
```

Deterministic per-packet work counters emitted by Blood (`bf_write_tick_profile`).

## attributeLagCause

```ts
function attributeLagCause(sample: {
  kind: 'sim' | 'render' | 'gpu';
  totalMs: number;
  stepMs: number;
  readbackMs: number;
  terrainMs: number;
  renderMs: number;
  gpuMs: number;
  units: number;
  flowRebuilds: number;
  flowStale: number;
  craters: number;
  navBumps: number;
  shots: number;
}): string
```

## benchmarkFilename

```ts
function benchmarkFilename(system: Pick<BenchmarkSystemInfo, 'os' | 'simMode'>): string
```

## compareBenchmarkReports

```ts
function compareBenchmarkReports(
  current: BenchmarkReport,
  baseline: BenchmarkReport,
): BenchmarkComparison
```

## computeBenchmarkScore

```ts
function computeBenchmarkScore(stages: readonly BenchmarkStageResult[]): number
```

Geometric mean of render throughput (itself the geometric mean of every stage's uncapped FPS)
and simulation throughput (ticks per second in the largest battle). Doubling either one raises
the score by the same factor on every machine. 0 when a part was not measured.

## decodeTickProfile

```ts
function decodeTickProfile(words: Uint32Array): TickProfileCounters
```

## formatBenchmarkMarkdown

```ts
function formatBenchmarkMarkdown(report: BenchmarkReport, baseline?: BenchmarkReport | null): string
```

## parseBenchmarkReportJson

```ts
function parseBenchmarkReportJson(text: string): BenchmarkReport | null
```

Reads a saved report. Returns `null` for anything that is not a complete one of this version.
