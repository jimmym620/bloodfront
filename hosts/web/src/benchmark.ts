// Automated hardware benchmark: a fixed four-stage battle, the same on every machine, whose report
// can be saved as JSON and compared with one from another machine. This module has no DOM or
// renderer access; `main.ts` supplies a `BenchmarkHost` and feeds it one sample per drawn frame.

import {
  GRAPHICS_QUALITY_LABELS,
  type GraphicsQuality,
  type RenderScaleMode,
  formatRenderScale,
  isGraphicsQuality,
  isRenderScaleMode,
} from './quality';

export const BENCHMARK_SEED = 42n;
const REPORT_KIND = 'bloodfront-benchmark';
const REPORT_VERSION = 1;
/** A stage waits this many times its window for a first simulation tick before giving up on one. */
const MAX_WINDOW_STRETCH = 5;
/** Timers cannot resolve less than this, so cheaper frames and ticks are not told apart. */
const MIN_COST_MS = 0.1;

export interface BenchmarkStageSpec {
  label: string;
  targetUnits: number;
  /** Units added to each side when the stage starts. */
  spawnPerSide: number;
  warmupMs: number;
  measureMs: number;
}

export const BENCHMARK_STAGES: readonly BenchmarkStageSpec[] = [
  { label: 'Baseline', targetUnits: 26, spawnPerSide: 0, warmupMs: 450, measureMs: 1800 },
  { label: '1,000 Units', targetUnits: 1000, spawnPerSide: 500, warmupMs: 550, measureMs: 2000 },
  { label: '3,000 Units', targetUnits: 3000, spawnPerSide: 1000, warmupMs: 550, measureMs: 2000 },
  { label: '5,000 Units', targetUnits: 5000, spawnPerSide: 1000, warmupMs: 550, measureMs: 2000 },
];

/** What one drawn frame cost. */
export interface BenchmarkSample {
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

export interface BenchmarkStageResult {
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

export interface BenchmarkSystemInfo {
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

export interface BenchmarkReport {
  kind: typeof REPORT_KIND;
  version: typeof REPORT_VERSION;
  createdAt: string;
  seed: string;
  system: BenchmarkSystemInfo;
  stages: BenchmarkStageResult[];
  score: number;
}

/** Ratios above 1, and positive percentages, mean the current machine is faster. */
export interface BenchmarkDelta {
  current: number;
  baseline: number;
  /** `null` when either side has no measurement. */
  ratio: number | null;
  deltaPct: number | null;
}

export interface BenchmarkStageComparison {
  label: string;
  uncappedFps: BenchmarkDelta;
  p1LowFps: BenchmarkDelta;
  simMs: BenchmarkDelta;
  renderMs: BenchmarkDelta;
  gpuMs: BenchmarkDelta;
}

export interface BenchmarkComparison {
  score: BenchmarkDelta;
  stages: BenchmarkStageComparison[];
  /** False when the two runs drew a different number of pixels, which skews the FPS columns. */
  sameResolution: boolean;
  sameGraphics: boolean;
  /** Reports from before render scaling count as full resolution. */
  sameRenderScale: boolean;
}

export interface BenchmarkProgress {
  stageIndex: number;
  stageCount: number;
  stage: BenchmarkStageSpec;
  phase: 'warmup' | 'measure';
  /** Whole-run progress, 0 to 1. */
  fraction: number;
}

export interface BenchmarkHost {
  /** Resets to `BENCHMARK_SEED` with the fixed camera and overlay settings. */
  prepare: () => Promise<unknown>;
  spawn: (perSide: number) => Promise<unknown>;
  finalState: () => { hash: string; tick: number };
  systemInfo: () => BenchmarkSystemInfo;
  onProgress: (progress: BenchmarkProgress) => void;
}

function mean(values: readonly number[]): number {
  return values.length === 0 ? 0 : values.reduce((sum, v) => sum + v, 0) / values.length;
}

/** Nearest-rank percentile, `p` in 0..1. */
function percentile(values: readonly number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil(p * sorted.length) - 1)]!;
}

function round(value: number, digits: number): number {
  const scale = 10 ** digits;
  return Math.round(value * scale) / scale;
}

/** Averages rates through their frame times, so that one brief frame cannot dominate. */
function fpsOfCosts(costMs: number): number {
  return costMs > 0 ? 1000 / costMs : 0;
}

export function summarizeSamples(
  stage: Pick<BenchmarkStageSpec, 'label' | 'targetUnits'>,
  samples: readonly BenchmarkSample[],
  final: { hash: string; tick: number },
): BenchmarkStageResult {
  const frameCosts = samples.map((s) => Math.max(MIN_COST_MS, s.renderMs, s.gpuMs));
  const frameTimes = samples.filter((s) => s.vsyncFps > 0).map((s) => 1000 / s.vsyncFps);
  const simCosts = samples.flatMap((s) => (s.simMs === null ? [] : [s.simMs]));
  return {
    label: stage.label,
    targetUnits: stage.targetUnits,
    avgUnits: round(mean(samples.map((s) => s.units)), 0),
    avgVSyncFps: round(fpsOfCosts(mean(frameTimes)), 1),
    avgUncappedFps: round(fpsOfCosts(mean(frameCosts)), 1),
    p1LowUncappedFps: round(fpsOfCosts(percentile(frameCosts, 0.99)), 1),
    avgSimMs: round(mean(simCosts), 3),
    p95SimMs: round(percentile(simCosts, 0.95), 3),
    avgRenderMs: round(mean(samples.map((s) => s.renderMs)), 3),
    avgGpuMs: round(mean(samples.map((s) => s.gpuMs)), 3),
    drawCalls: round(mean(samples.map((s) => s.draws)), 0),
    avgGpuParticles: round(mean(samples.map((s) => s.gpuParticles)), 0),
    finalHash: final.hash,
    finalTick: final.tick,
  };
}

/**
 * Geometric mean of render throughput (itself the geometric mean of every stage's uncapped FPS)
 * and simulation throughput (ticks per second in the largest battle). Doubling either one raises
 * the score by the same factor on every machine. 0 when a part was not measured.
 */
export function computeBenchmarkScore(stages: readonly BenchmarkStageResult[]): number {
  const last = stages[stages.length - 1];
  if (!last || last.avgSimMs <= 0 || stages.some((s) => s.avgUncappedFps <= 0)) return 0;
  const renderFps = Math.exp(mean(stages.map((s) => Math.log(s.avgUncappedFps))));
  const ticksPerSec = 1000 / Math.max(MIN_COST_MS, last.avgSimMs);
  return Math.round(Math.sqrt(renderFps * ticksPerSec));
}

function compareValues(current: number, baseline: number, lowerIsBetter: boolean): BenchmarkDelta {
  const ratio =
    current > 0 && baseline > 0 ? (lowerIsBetter ? baseline / current : current / baseline) : null;
  return { current, baseline, ratio, deltaPct: ratio === null ? null : (ratio - 1) * 100 };
}

export function compareBenchmarkReports(
  current: BenchmarkReport,
  baseline: BenchmarkReport,
): BenchmarkComparison {
  return {
    score: compareValues(current.score, baseline.score, false),
    sameResolution:
      current.system.width === baseline.system.width && current.system.height === baseline.system.height,
    sameGraphics: current.system.gfxQuality === baseline.system.gfxQuality,
    sameRenderScale: (current.system.effectiveRenderScale ?? 1) === (baseline.system.effectiveRenderScale ?? 1),
    stages: current.stages.flatMap((stage) => {
      const other = baseline.stages.find((s) => s.targetUnits === stage.targetUnits);
      if (!other) return [];
      return [
        {
          label: stage.label,
          uncappedFps: compareValues(stage.avgUncappedFps, other.avgUncappedFps, false),
          p1LowFps: compareValues(stage.p1LowUncappedFps, other.p1LowUncappedFps, false),
          simMs: compareValues(stage.avgSimMs, other.avgSimMs, true),
          renderMs: compareValues(stage.avgRenderMs, other.avgRenderMs, true),
          gpuMs: compareValues(stage.avgGpuMs, other.avgGpuMs, true),
        },
      ];
    }),
  };
}

/** `+48%`, `-12%`, `0%`, or `n/a`. */
export function formatDelta(delta: BenchmarkDelta): string {
  if (delta.deltaPct === null) return 'n/a';
  const pct = Math.round(delta.deltaPct);
  return pct > 0 ? `+${pct}%` : `${pct === 0 ? 0 : pct}%`;
}

export function formatSimMode(system: Pick<BenchmarkSystemInfo, 'simMode' | 'simThreads'>): string {
  if (system.simMode === 'native') return `Native ${system.simThreads}c`;
  return system.simMode === 'worker' ? 'Worker' : 'Main';
}

export function formatMachine(system: Pick<BenchmarkSystemInfo, 'os' | 'arch'>): string {
  return [system.os, system.arch].filter(Boolean).join(' / ');
}

export function formatResolution(system: Pick<BenchmarkSystemInfo, 'width' | 'height' | 'dpr'>): string {
  return `${system.width}×${system.height} @ ${round(system.dpr, 2)}x`;
}

export function formatGraphics(system: Pick<BenchmarkSystemInfo, 'gfxQuality'>): string {
  return system.gfxQuality ? GRAPHICS_QUALITY_LABELS[system.gfxQuality] : 'n/a';
}

export function formatSystemScale(system: Pick<BenchmarkSystemInfo, 'renderScaleMode' | 'effectiveRenderScale'>): string {
  const { renderScaleMode: mode, effectiveRenderScale: scale } = system;
  return mode !== undefined && scale !== undefined ? formatRenderScale(mode, scale) : 'n/a';
}

export function benchmarkFilename(system: Pick<BenchmarkSystemInfo, 'os' | 'simMode'>): string {
  const safe = (text: string): string => text.toLowerCase().replace(/[^a-z0-9]+/g, '-') || 'unknown';
  return `bloodfront_bench_${safe(system.os)}_${safe(system.simMode)}.json`;
}

function markdownRow(cells: readonly (string | number)[]): string {
  // Labels can come from a loaded file or a driver: keep them from breaking the table.
  return `| ${cells.map((cell) => String(cell).replace(/\s+/g, ' ').replace(/\|/g, '\\|')).join(' | ')} |`;
}

export function formatBenchmarkMarkdown(report: BenchmarkReport, baseline?: BenchmarkReport | null): string {
  const cmp = baseline ? compareBenchmarkReports(report, baseline) : null;
  const { system } = report;
  const lines = [
    '## Bloodfront Benchmark',
    '',
    `**Score: ${report.score}**${cmp && baseline ? ` (${formatDelta(cmp.score)} vs baseline ${baseline.score})` : ''}`,
    '',
    markdownRow(['System', 'This PC', ...(baseline ? ['Baseline'] : [])]),
    markdownRow(['---', '---', ...(baseline ? ['---'] : [])]),
  ];
  const describe: Array<[string, (s: BenchmarkSystemInfo) => string]> = [
    ['OS', formatMachine],
    ['GPU', (s) => s.gpu],
    ['Sim', formatSimMode],
    ['CPU threads', (s) => String(s.cpuThreads)],
    ['Resolution', formatResolution],
    ['Graphics', formatGraphics],
    ['Render scale', formatSystemScale],
    ['Host', (s) => (s.desktop ? 'Desktop app' : 'Browser')],
  ];
  for (const [name, get] of describe) {
    lines.push(markdownRow([name, get(system), ...(baseline ? [get(baseline.system)] : [])]));
  }

  const header = ['Stage', 'Units', 'FPS (vsync)', 'Uncapped FPS', '1% low', 'Sim ms', 'Sim p95', 'Render ms', 'GPU ms', 'Draws', 'Particles'];
  if (cmp) header.push('Δ Uncapped FPS', 'Δ Sim speed');
  lines.push('', markdownRow(header), markdownRow(header.map((_, i) => (i === 0 ? '---' : '---:'))));
  for (const s of report.stages) {
    const row: Array<string | number> = [
      s.label,
      s.avgUnits,
      s.avgVSyncFps.toFixed(1),
      s.avgUncappedFps.toFixed(1),
      s.p1LowUncappedFps.toFixed(1),
      s.avgSimMs.toFixed(2),
      s.p95SimMs.toFixed(2),
      s.avgRenderMs.toFixed(2),
      s.avgGpuMs.toFixed(2),
      s.drawCalls,
      s.avgGpuParticles,
    ];
    if (cmp) {
      const stage = cmp.stages.find((c) => c.label === s.label);
      row.push(stage ? formatDelta(stage.uncappedFps) : 'n/a', stage ? formatDelta(stage.simMs) : 'n/a');
    }
    lines.push(markdownRow(row));
  }

  if (cmp) lines.push('', 'Positive deltas mean this PC is faster than the baseline.');
  if (cmp && !cmp.sameResolution) {
    lines.push('', '**Note:** the two runs used different resolutions, so FPS is not directly comparable.');
  }
  if (cmp && !cmp.sameGraphics) {
    lines.push('', '**Note:** the two runs did not use the same graphics preset, so FPS is not directly comparable.');
  }
  if (cmp && !cmp.sameRenderScale) {
    lines.push('', '**Note:** the two runs used different render scales, so FPS is not directly comparable.');
  }
  const hashes = report.stages.map((s) => `${s.finalHash} (tick ${s.finalTick})`).join(', ');
  lines.push('', `Seed ${report.seed} · ${report.createdAt} · state hashes: ${hashes}`);
  return `${lines.join('\n')}\n`;
}

type Fields<T, V> = { [K in keyof T]-?: T[K] extends V ? K : never }[keyof T];

const SYSTEM_TEXT: readonly Fields<BenchmarkSystemInfo, string>[] = ['os', 'arch', 'gpu', 'simMode'];
const SYSTEM_NUMBERS: readonly Fields<BenchmarkSystemInfo, number>[] = ['simThreads', 'cpuThreads', 'width', 'height', 'dpr'];
const STAGE_TEXT: readonly Fields<BenchmarkStageResult, string>[] = ['label', 'finalHash'];
const STAGE_NUMBERS: readonly Fields<BenchmarkStageResult, number>[] = [
  'targetUnits', 'avgUnits', 'avgVSyncFps', 'avgUncappedFps', 'p1LowUncappedFps', 'avgSimMs', 'p95SimMs',
  'avgRenderMs', 'avgGpuMs', 'drawCalls', 'avgGpuParticles', 'finalTick',
];

function hasFields(value: unknown, text: readonly string[], numbers: readonly string[]): boolean {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Record<string, unknown>;
  return (
    text.every((key) => typeof record[key] === 'string') &&
    numbers.every((key) => Number.isFinite(record[key]) && (record[key] as number) >= 0)
  );
}

/** Reads a saved report. Returns `null` for anything that is not a complete one of this version. */
export function parseBenchmarkReportJson(text: string): BenchmarkReport | null {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (!hasFields(value, ['createdAt', 'seed'], ['score'])) return null;
  const report = value as BenchmarkReport;
  if (report.kind !== REPORT_KIND || report.version !== REPORT_VERSION) return null;
  if (!hasFields(report.system, SYSTEM_TEXT, SYSTEM_NUMBERS) || typeof report.system.desktop !== 'boolean') return null;
  if (report.system.gfxQuality !== undefined && !isGraphicsQuality(report.system.gfxQuality)) return null;
  const { renderScaleMode, effectiveRenderScale: scale } = report.system;
  if (renderScaleMode !== undefined && !isRenderScaleMode(renderScaleMode)) return null;
  if (scale !== undefined && !(Number.isFinite(scale) && scale > 0 && scale <= 1)) return null;
  const { stages } = report;
  if (!Array.isArray(stages) || stages.length !== BENCHMARK_STAGES.length) return null;
  const valid = stages.every(
    (s, i) => hasFields(s, STAGE_TEXT, STAGE_NUMBERS) && s.targetUnits === BENCHMARK_STAGES[i]!.targetUnits,
  );
  return valid ? report : null;
}

const TOTAL_MS = BENCHMARK_STAGES.reduce((sum, s) => sum + s.warmupMs + s.measureMs, 0);

interface Window {
  durationMs: number;
  elapsedMs: number;
  /** Null while warming up. */
  samples: BenchmarkSample[] | null;
  finish: () => void;
}

/** Runs the stages once. Time advances only through `pushFrame`. */
export class BenchmarkRunner {
  private readonly host: BenchmarkHost;
  private window: Window | null = null;
  private cancelled = false;
  private stageIndex = 0;
  private doneMs = 0;

  constructor(host: BenchmarkHost) {
    this.host = host;
  }

  /** Resolves with the report, or `null` if the run was cancelled. */
  public async run(): Promise<BenchmarkReport | null> {
    const results: BenchmarkStageResult[] = [];
    await this.host.prepare();
    for (const [index, stage] of BENCHMARK_STAGES.entries()) {
      if (this.cancelled) return null;
      this.stageIndex = index;
      if (stage.spawnPerSide > 0) await this.host.spawn(stage.spawnPerSide);
      await this.wait(stage.warmupMs, null);
      const samples: BenchmarkSample[] = [];
      await this.wait(stage.measureMs, samples);
      if (this.cancelled) return null;
      results.push(summarizeSamples(stage, samples, this.host.finalState()));
    }
    return {
      kind: REPORT_KIND,
      version: REPORT_VERSION,
      createdAt: new Date().toISOString(),
      seed: BENCHMARK_SEED.toString(),
      system: this.host.systemInfo(),
      stages: results,
      score: computeBenchmarkScore(results),
    };
  }

  public cancel(): void {
    this.cancelled = true;
    this.window?.finish();
  }

  /** Reports a drawn frame and the time since the one before it. */
  public pushFrame(frameDeltaMs: number, sample: BenchmarkSample): void {
    const win = this.window;
    if (!win) return;
    win.elapsedMs += frameDeltaMs;
    win.samples?.push(sample);
    this.reportProgress(win);
    if (win.elapsedMs < win.durationMs) return;
    // A very slow simulation may not have finished a tick yet: wait for one, within reason.
    const needsTick = win.samples !== null && win.samples.every((s) => s.simMs === null);
    if (needsTick && win.elapsedMs < win.durationMs * MAX_WINDOW_STRETCH) return;
    win.finish();
  }

  private async wait(durationMs: number, samples: BenchmarkSample[] | null): Promise<void> {
    if (this.cancelled) return;
    await new Promise<void>((resolve) => {
      this.window = { durationMs, elapsedMs: 0, samples, finish: resolve };
      this.reportProgress(this.window);
    });
    this.window = null;
    this.doneMs += durationMs;
  }

  private reportProgress(win: Window): void {
    this.host.onProgress({
      stageIndex: this.stageIndex,
      stageCount: BENCHMARK_STAGES.length,
      stage: BENCHMARK_STAGES[this.stageIndex]!,
      phase: win.samples ? 'measure' : 'warmup',
      fraction: (this.doneMs + Math.min(win.elapsedMs, win.durationMs)) / TOTAL_MS,
    });
  }
}
