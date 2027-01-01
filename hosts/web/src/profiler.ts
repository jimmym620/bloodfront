// Live simulation & render telemetry: tracks delivered simulation Hz, rolling P95/max tick costs,
// per-stage timings, and recent lag spikes with automatic cause attribution. Pure TypeScript, zero DOM.

export const TICK_PROFILE_U32S = 8;

/** Deterministic per-packet work counters emitted by Blood (`bf_write_tick_profile`). */
export interface TickProfileCounters {
  flowRebuilds: number;
  flowStale: number;
  craters: number;
  navBumps: number;
  shotsInFlight: number;
  kills: number;
  liveUnits: number;
  unitCapacity: number;
}

export const EMPTY_TICK_PROFILE: Readonly<TickProfileCounters> = Object.freeze({
  flowRebuilds: 0,
  flowStale: 0,
  craters: 0,
  navBumps: 0,
  shotsInFlight: 0,
  kills: 0,
  liveUnits: 0,
  unitCapacity: 0,
});

export function decodeTickProfile(words: Uint32Array): TickProfileCounters {
  if (words.length < TICK_PROFILE_U32S) return { ...EMPTY_TICK_PROFILE };
  return {
    flowRebuilds: words[0]!,
    flowStale: words[1]!,
    craters: words[2]!,
    navBumps: words[3]!,
    shotsInFlight: words[4]!,
    kills: words[5]!,
    liveUnits: words[6]!,
    unitCapacity: words[7]!,
  };
}

export interface SimPacketTelemetry {
  nowMs: number;
  tick: number;
  steps: number;
  stepMs: number;
  readbackMs: number;
  terrainMs: number;
  terrainApplyMs: number;
  units: number;
  chunksUpdated: number;
  profile: TickProfileCounters;
}

export interface RenderFrameTelemetry {
  nowMs: number;
  tick: number;
  packMs: number;
  renderMs: number;
  gpuMs: number;
  units: number;
}

export interface StageAveragesMs {
  step: number;
  readback: number;
  terrain: number;
  pack: number;
  render: number;
  gpu: number;
}

export interface LagSpike {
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

export interface TimelineSample {
  tick: number;
  timeMs: number;
  units: number;
  stepMs: number;
  readbackMs: number;
  terrainMs: number;
  renderMs: number;
  gpuMs: number;
  flowRebuilds: number;
  craters: number;
}

export interface ProfilerTelemetryView {
  actualSimHz: number;
  targetSimHz: number;
  simP95Ms: number;
  simMaxMs: number;
  stages: StageAveragesMs;
  lastProfile: TickProfileCounters;
  spikesLast5s: number;
  recentSpikes: readonly LagSpike[];
}

const SIM_HZ_WINDOW_MS = 1000;
const SPIKE_WINDOW_MS = 5000;
const SIM_HISTORY_CAP = 160;
const TIMELINE_CAP = 120;
const MAX_SPIKES = 32;
const SIM_SPIKE_THRESHOLD_MS = 16;
const RENDER_SPIKE_THRESHOLD_MS = 16;
const GPU_SPIKE_THRESHOLD_MS = 20;
const EMA_ALPHA = 0.18;

function ema(prev: number, next: number, seeded: boolean): number {
  return seeded ? prev * (1 - EMA_ALPHA) + next * EMA_ALPHA : next;
}

export function attributeLagCause(sample: {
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
}): string {
  if (sample.kind === 'gpu') return `GPU frame (${sample.gpuMs.toFixed(1)}ms)`;
  if (sample.kind === 'render') return `main render (${sample.renderMs.toFixed(1)}ms)`;
  if (sample.flowRebuilds >= 2 && (sample.navBumps > 0 || sample.flowStale > 0)) {
    const stale = sample.flowStale > 0 ? `, ${sample.flowStale} stale` : '';
    return `${sample.flowRebuilds} flow rebuilds (nav${stale})`;
  }
  if (sample.flowRebuilds >= 3) return `${sample.flowRebuilds} new flow fields`;
  if (sample.terrainMs >= 4 && sample.terrainMs >= sample.totalMs * 0.35) {
    return sample.craters > 0 ? `crater terrain (${sample.craters})` : 'terrain sync';
  }
  if (sample.readbackMs >= 4 && sample.readbackMs >= sample.totalMs * 0.4) {
    return 'worker readback';
  }
  if (sample.shots >= 300) return `combat (${sample.shots} shots)`;
  return `sim step (${sample.units} units)`;
}

function percentile95(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95));
  return sorted[idx]!;
}

/**
 * Rolling telemetry tracker for simulation tickrate, stage costs, and lag-spike attribution.
 */
export class RuntimeProfiler {
  private readonly hzSamples: Array<{ timeMs: number; steps: number }> = [];
  private readonly simHistory: Array<{ timeMs: number; ms: number }> = [];
  private readonly timeline: TimelineSample[] = [];
  private readonly spikes: LagSpike[] = [];

  private hasSimStage = false;
  private hasRenderStage = false;
  private readonly stages: StageAveragesMs = { step: 0, readback: 0, terrain: 0, pack: 0, render: 0, gpu: 0 };
  private lastProfile: TickProfileCounters = { ...EMPTY_TICK_PROFILE };
  private lastRenderMs = 0;
  private lastGpuMs = 0;
  private lastGpuSpikeMs = -1000;

  public reset(): void {
    this.hzSamples.length = 0;
    this.simHistory.length = 0;
    this.timeline.length = 0;
    this.spikes.length = 0;
    this.hasSimStage = false;
    this.hasRenderStage = false;
    this.stages.step = 0;
    this.stages.readback = 0;
    this.stages.terrain = 0;
    this.stages.pack = 0;
    this.stages.render = 0;
    this.stages.gpu = 0;
    this.lastProfile = { ...EMPTY_TICK_PROFILE };
    this.lastRenderMs = 0;
    this.lastGpuMs = 0;
    this.lastGpuSpikeMs = -1000;
  }

  public recordSimPacket(pkt: SimPacketTelemetry): void {
    const terrainTotalMs = pkt.terrainMs + pkt.terrainApplyMs;
    const perTickStepMs = pkt.steps > 0 ? pkt.stepMs / pkt.steps : pkt.stepMs;
    const hostTotalMs = pkt.stepMs + pkt.readbackMs + terrainTotalMs;

    if (pkt.steps > 0) {
      this.hzSamples.push({ timeMs: pkt.nowMs, steps: pkt.steps });
      this.pruneOld(pkt.nowMs);
      this.simHistory.push({ timeMs: pkt.nowMs, ms: perTickStepMs });
      if (this.simHistory.length > SIM_HISTORY_CAP) this.simHistory.shift();
      this.stages.step = ema(this.stages.step, perTickStepMs, this.hasSimStage);
      this.stages.readback = ema(this.stages.readback, pkt.readbackMs, this.hasSimStage);
      this.stages.terrain = ema(this.stages.terrain, terrainTotalMs, this.hasSimStage);
      this.hasSimStage = true;
      this.lastProfile = { ...pkt.profile };

      this.timeline.push({
        tick: pkt.tick,
        timeMs: Math.round(pkt.nowMs),
        units: pkt.units,
        stepMs: Number(perTickStepMs.toFixed(2)),
        readbackMs: Number(pkt.readbackMs.toFixed(2)),
        terrainMs: Number(terrainTotalMs.toFixed(2)),
        renderMs: Number(this.lastRenderMs.toFixed(2)),
        gpuMs: Number(this.lastGpuMs.toFixed(2)),
        flowRebuilds: pkt.profile.flowRebuilds,
        craters: pkt.profile.craters,
      });
      if (this.timeline.length > TIMELINE_CAP) this.timeline.shift();
    }

    const isSpike =
      hostTotalMs >= SIM_SPIKE_THRESHOLD_MS ||
      perTickStepMs >= SIM_SPIKE_THRESHOLD_MS * 0.75 ||
      (pkt.steps > 0 && pkt.profile.flowRebuilds >= 3 && hostTotalMs >= 8);
    if (isSpike) {
      this.pushSpike({
        tick: pkt.tick,
        timeMs: Math.round(pkt.nowMs),
        kind: 'sim',
        totalMs: Number(hostTotalMs.toFixed(2)),
        stepMs: Number(pkt.stepMs.toFixed(2)),
        readbackMs: Number(pkt.readbackMs.toFixed(2)),
        terrainMs: Number(terrainTotalMs.toFixed(2)),
        renderMs: Number(this.lastRenderMs.toFixed(2)),
        gpuMs: Number(this.lastGpuMs.toFixed(2)),
        units: pkt.units,
        flowRebuilds: pkt.profile.flowRebuilds,
        flowStale: pkt.profile.flowStale,
        craters: pkt.profile.craters,
        navBumps: pkt.profile.navBumps,
        shots: pkt.profile.shotsInFlight,
        cause: attributeLagCause({
          kind: 'sim',
          totalMs: hostTotalMs,
          stepMs: pkt.stepMs,
          readbackMs: pkt.readbackMs,
          terrainMs: terrainTotalMs,
          renderMs: this.lastRenderMs,
          gpuMs: this.lastGpuMs,
          units: pkt.units,
          flowRebuilds: pkt.profile.flowRebuilds,
          flowStale: pkt.profile.flowStale,
          craters: pkt.profile.craters,
          navBumps: pkt.profile.navBumps,
          shots: pkt.profile.shotsInFlight,
        }),
      });
    }
  }

  public recordRenderFrame(frame: RenderFrameTelemetry): void {
    this.lastRenderMs = frame.renderMs;
    this.lastGpuMs = frame.gpuMs;
    this.stages.pack = ema(this.stages.pack, frame.packMs, this.hasRenderStage);
    this.stages.render = ema(this.stages.render, frame.renderMs, this.hasRenderStage);
    this.stages.gpu = ema(this.stages.gpu, frame.gpuMs, this.hasRenderStage);
    this.hasRenderStage = true;

    const gpuSpike = frame.gpuMs >= GPU_SPIKE_THRESHOLD_MS;
    const renderSpike = frame.renderMs >= RENDER_SPIKE_THRESHOLD_MS;
    if ((gpuSpike || renderSpike) && frame.nowMs - this.lastGpuSpikeMs >= 250) {
      this.lastGpuSpikeMs = frame.nowMs;
      const kind: 'gpu' | 'render' = gpuSpike && frame.gpuMs >= frame.renderMs ? 'gpu' : 'render';
      const totalMs = Math.max(frame.gpuMs, frame.renderMs);
      this.pushSpike({
        tick: frame.tick,
        timeMs: Math.round(frame.nowMs),
        kind,
        totalMs: Number(totalMs.toFixed(2)),
        stepMs: Number(this.stages.step.toFixed(2)),
        readbackMs: Number(this.stages.readback.toFixed(2)),
        terrainMs: Number(this.stages.terrain.toFixed(2)),
        renderMs: Number(frame.renderMs.toFixed(2)),
        gpuMs: Number(frame.gpuMs.toFixed(2)),
        units: frame.units,
        flowRebuilds: this.lastProfile.flowRebuilds,
        flowStale: this.lastProfile.flowStale,
        craters: this.lastProfile.craters,
        navBumps: this.lastProfile.navBumps,
        shots: this.lastProfile.shotsInFlight,
        cause: attributeLagCause({
          kind,
          totalMs,
          stepMs: this.stages.step,
          readbackMs: this.stages.readback,
          terrainMs: this.stages.terrain,
          renderMs: frame.renderMs,
          gpuMs: frame.gpuMs,
          units: frame.units,
          flowRebuilds: this.lastProfile.flowRebuilds,
          flowStale: this.lastProfile.flowStale,
          craters: this.lastProfile.craters,
          navBumps: this.lastProfile.navBumps,
          shots: this.lastProfile.shotsInFlight,
        }),
      });
    }
  }

  public snapshot(nowMs: number, targetSimHz: number): ProfilerTelemetryView {
    this.pruneOld(nowMs);
    let totalSteps = 0;
    for (const s of this.hzSamples) totalSteps += s.steps;
    const spanMs =
      this.hzSamples.length >= 2
        ? Math.max(250, Math.min(SIM_HZ_WINDOW_MS, nowMs - this.hzSamples[0]!.timeMs))
        : SIM_HZ_WINDOW_MS;
    const actualSimHz = totalSteps > 0 ? (totalSteps * 1000) / spanMs : 0;

    const recentMs: number[] = [];
    let maxMs = 0;
    for (const h of this.simHistory) {
      if (nowMs - h.timeMs <= SPIKE_WINDOW_MS) {
        recentMs.push(h.ms);
        if (h.ms > maxMs) maxMs = h.ms;
      }
    }

    let spikesLast5s = 0;
    for (const sp of this.spikes) {
      if (nowMs - sp.timeMs <= SPIKE_WINDOW_MS) spikesLast5s++;
    }

    return {
      actualSimHz,
      targetSimHz,
      simP95Ms: percentile95(recentMs),
      simMaxMs: maxMs,
      stages: { ...this.stages },
      lastProfile: { ...this.lastProfile },
      spikesLast5s,
      recentSpikes: this.spikes.slice(-6).reverse(),
    };
  }

  public exportTrace(nowMs: number, targetSimHz: number, meta: Record<string, unknown> = {}): string {
    const view = this.snapshot(nowMs, targetSimHz);
    return JSON.stringify(
      {
        schema: 'bloodfront.trace.v1',
        capturedAtMs: Math.round(nowMs),
        meta,
        summary: {
          actualSimHz: Number(view.actualSimHz.toFixed(1)),
          targetSimHz: Number(view.targetSimHz.toFixed(1)),
          simP95Ms: Number(view.simP95Ms.toFixed(2)),
          simMaxMs: Number(view.simMaxMs.toFixed(2)),
          spikesLast5s: view.spikesLast5s,
          stagesMs: {
            step: Number(view.stages.step.toFixed(2)),
            readback: Number(view.stages.readback.toFixed(2)),
            terrain: Number(view.stages.terrain.toFixed(2)),
            pack: Number(view.stages.pack.toFixed(2)),
            render: Number(view.stages.render.toFixed(2)),
            gpu: Number(view.stages.gpu.toFixed(2)),
          },
          lastProfile: view.lastProfile,
        },
        recentSpikes: this.spikes.slice(-MAX_SPIKES).reverse(),
        timeline: this.timeline.slice(),
      },
      null,
      2,
    );
  }

  private pushSpike(spike: LagSpike): void {
    this.spikes.push(spike);
    if (this.spikes.length > MAX_SPIKES) this.spikes.shift();
  }

  private pruneOld(nowMs: number): void {
    while (this.hzSamples.length > 0 && nowMs - this.hzSamples[0]!.timeMs > SIM_HZ_WINDOW_MS) {
      this.hzSamples.shift();
    }
    while (this.simHistory.length > 0 && nowMs - this.simHistory[0]!.timeMs > SPIKE_WINDOW_MS) {
      this.simHistory.shift();
    }
  }
}
