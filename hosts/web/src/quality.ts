// Live graphics quality presets and their `localStorage` persistence. No DOM or GPU access.

import { GPU_MAX_PARTICLES } from './particles';
import type { ReflectionLevel } from './reflections';

export type GraphicsQuality = 'low' | 'medium' | 'high' | 'ultra';

export interface GraphicsQualityProfile {
  /** Side of one shadow cascade, in texels. The atlas holds two side by side. */
  shadowTileSize: number;
  bloomEnabled: boolean;
  /** Cap on device pixels per CSS pixel. */
  maxDpr: number;
  /** Units farther than this many metres draw LOD1, and past `lod1Dist` LOD2; further with few units (`lodStretch`). */
  lod0Dist: number;
  lod1Dist: number;
  maxParticles: number;
  /** Point lights and spotlights drawn at once, the game's and those of battle effects, up to 1024. */
  maxLights: number;
  /** Lights with `castShadow` that may cast shadows at once, up to 8; 0 for none. */
  lightShadows: number;
  /** The brightest explosions take the places of `lightShadows` that the game's lights leave free. */
  explosionShadows: boolean;
  /** Drops or flakes drawn at a rain or snow of 1. */
  maxPrecipitation: number;
  /** Hot air bends the view of what is behind it. */
  heatShimmer: boolean;
  /** Smooths outlines with 4x multisampling at full resolution. FXAA does it otherwise, which costs less. */
  msaa: boolean;
  /** Half-resolution ambient occlusion computed from the depth buffer. */
  ssaoEnabled: boolean;
  /** Cuts through the view around a pixel that it is worked out from, 1 to 4. More are smoother and truer. */
  aoSlices: number;
  /** Surfaces reflect a cube map of the sky, drawn again when it changes, in place of two colours of sky. */
  environmentMap: boolean;
  /** Short shadows under what is too small for the shadow maps, such as feet, straps and stones. Half resolution. */
  contactShadows: boolean;
  /** Looks along each pixel's way through the mist for shafts of sunlight, 0 for none. Only for a theme with `mist`. */
  shaftSteps: number;
  /** Rotates the shadow filter per pixel, which trades banding for fine grain. */
  softShadows: boolean;
  /** Water mirrors what is on screen (1), with more steps (2), and so do the puddles of wet ground (3). */
  reflections: ReflectionLevel;
  /** Painted ground shows three layers a pixel with normals, roughness and anti-tiling; two in colour only otherwise. */
  groundPaintDetail: boolean;
  /**
   * Fallen soldiers with a skeleton that move as ragdolls at once, and the distance from the camera in
   * metres within which one dying becomes one. The rest fall as one box. 0 turns ragdolls off.
   */
  ragdolls: number;
  ragdollDistance: number;
  /** Share of the environment rocks and foliage that is drawn, 0..1. */
  boulderDensity: number;
  foliageDensity: number;
}

export const GRAPHICS_QUALITIES: readonly GraphicsQuality[] = ['low', 'medium', 'high', 'ultra'];

export const GRAPHICS_QUALITY_LABELS: Readonly<Record<GraphicsQuality, string>> = {
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  ultra: 'Ultra',
};

export const GRAPHICS_QUALITY_PROFILES: Readonly<Record<GraphicsQuality, Readonly<GraphicsQualityProfile>>> = {
  low: {
    shadowTileSize: 256, bloomEnabled: false, maxDpr: 1.0, lod0Dist: 35, lod1Dist: 85, maxParticles: 4096, maxLights: 64, lightShadows: 0, explosionShadows: false, maxPrecipitation: 4000, heatShimmer: false, msaa: false,
    ssaoEnabled: false, environmentMap: false, aoSlices: 1, contactShadows: false, shaftSteps: 0, softShadows: false, reflections: 0, groundPaintDetail: false, boulderDensity: 80 / 220, foliageDensity: 0,
    ragdolls: 0, ragdollDistance: 0,
  },
  medium: {
    shadowTileSize: 512, bloomEnabled: true, maxDpr: 1.25, lod0Dist: 55, lod1Dist: 125, maxParticles: 16384, maxLights: 160, lightShadows: 2, explosionShadows: false, maxPrecipitation: 9000, heatShimmer: true, msaa: false,
    ssaoEnabled: true, environmentMap: false, aoSlices: 1, contactShadows: false, shaftSteps: 0, softShadows: true, reflections: 1, groundPaintDetail: true, boulderDensity: 0.5, foliageDensity: 0.5,
    ragdolls: 24, ragdollDistance: 80,
  },
  high: {
    shadowTileSize: 1024, bloomEnabled: true, maxDpr: 1.5, lod0Dist: 75, lod1Dist: 165, maxParticles: GPU_MAX_PARTICLES, maxLights: 320, lightShadows: 6, explosionShadows: false, maxPrecipitation: 16000, heatShimmer: true, msaa: true,
    ssaoEnabled: true, environmentMap: true, aoSlices: 2, contactShadows: true, shaftSteps: 10, softShadows: true, reflections: 2, groundPaintDetail: true, boulderDensity: 1, foliageDensity: 1,
    ragdolls: 72, ragdollDistance: 120,
  },
  /** For strong graphics cards, and for pictures. */
  ultra: {
    shadowTileSize: 2048, bloomEnabled: true, maxDpr: 2.0, lod0Dist: 110, lod1Dist: 240, maxParticles: GPU_MAX_PARTICLES, maxLights: 640, lightShadows: 8, explosionShadows: true, maxPrecipitation: 24000, heatShimmer: true, msaa: true,
    ssaoEnabled: true, environmentMap: true, aoSlices: 3, contactShadows: true, shaftSteps: 24, softShadows: true, reflections: 3, groundPaintDetail: true, boulderDensity: 1, foliageDensity: 1,
    ragdolls: 72, ragdollDistance: 160,
  },
};

/** Most pixels of a pass that the composite blends over the scene: more cannot be seen, and a 4K screen has four times as many. */
const MOST_SOFT_PIXELS = 1_000_000;

/** Size of the passes for occlusion, contact shadows and sun shafts: half the scene's, and less on a large screen. */
export function softPassSize(width: number, height: number): { width: number; height: number } {
  const scale = Math.min(0.5, Math.sqrt(MOST_SOFT_PIXELS / (width * height)));
  return { width: Math.max(1, Math.floor(width * scale)), height: Math.max(1, Math.floor(height * scale)) };
}

/** Parts of the presets a game replaces with its own values. */
export type QualityOverrides = Partial<Record<GraphicsQuality, Partial<GraphicsQualityProfile>>>;

export const DEFAULT_GRAPHICS_QUALITY: GraphicsQuality = 'high';
export const GRAPHICS_QUALITY_STORAGE_KEY = 'bloodfront.gfxQuality';

export function isGraphicsQuality(value: unknown): value is GraphicsQuality {
  return (GRAPHICS_QUALITIES as readonly unknown[]).includes(value);
}

/** The saved preset, or `high` if none is saved or storage is unavailable. */
export function loadGraphicsQuality(): GraphicsQuality {
  try {
    const saved = globalThis.localStorage.getItem(GRAPHICS_QUALITY_STORAGE_KEY);
    return isGraphicsQuality(saved) ? saved : DEFAULT_GRAPHICS_QUALITY;
  } catch {
    return DEFAULT_GRAPHICS_QUALITY;
  }
}

export function saveGraphicsQuality(quality: GraphicsQuality): void {
  try {
    globalThis.localStorage.setItem(GRAPHICS_QUALITY_STORAGE_KEY, quality);
  } catch {
    // Storage can be blocked or full; the preset then lasts for this session only.
  }
}

/** Resolution of the 3D scene relative to the screen's, in percent, or chosen from the GPU's load. */
export type RenderScaleMode = 'auto' | '100' | '75' | '50';

export const RENDER_SCALE_MODES: readonly RenderScaleMode[] = ['auto', '100', '75', '50'];

export const RENDER_SCALE_LABELS: Readonly<Record<RenderScaleMode, string>> = {
  auto: 'Auto',
  '100': '100%',
  '75': '75%',
  '50': '50%',
};

const FIXED_RENDER_SCALES: Readonly<Record<Exclude<RenderScaleMode, 'auto'>, number>> = { '100': 1, '75': 0.75, '50': 0.5 };

export const DEFAULT_RENDER_SCALE_MODE: RenderScaleMode = 'auto';
export const RENDER_SCALE_STORAGE_KEY = 'bf_render_scale';

export function isRenderScaleMode(value: unknown): value is RenderScaleMode {
  return (RENDER_SCALE_MODES as readonly unknown[]).includes(value);
}

/** The mode in `?scale=` of a page's query string, else the saved one, else `auto`. */
export function loadRenderScaleMode(search = ''): RenderScaleMode {
  const requested = new URLSearchParams(search).get('scale');
  if (isRenderScaleMode(requested)) return requested;
  try {
    const saved = globalThis.localStorage.getItem(RENDER_SCALE_STORAGE_KEY);
    return isRenderScaleMode(saved) ? saved : DEFAULT_RENDER_SCALE_MODE;
  } catch {
    return DEFAULT_RENDER_SCALE_MODE;
  }
}

export function saveRenderScaleMode(mode: RenderScaleMode): void {
  try {
    globalThis.localStorage.setItem(RENDER_SCALE_STORAGE_KEY, mode);
  } catch {
    // As for the preset: it then lasts for this session only.
  }
}

/** `75%`, or `Auto 80%` when the scale was chosen automatically. */
export function formatRenderScale(mode: RenderScaleMode, scale: number): string {
  return `${mode === 'auto' ? 'Auto ' : ''}${Math.round(scale * 100)}%`;
}

/** Pixel size of the 3D scene drawn for a canvas of `width` x `height`. */
export function scaledSceneSize(width: number, height: number, scale: number): { width: number; height: number } {
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/** The top rung adds MSAA, so that a busy GPU loses that before it loses resolution. */
const AUTO_SCALE_LADDER = [0.5, 0.6, 0.7, 0.8, 0.9, 1, 1] as const;
/** Below this rung a fast screen's full rate costs too much sharpness, and half of it is aimed for. */
const AUTO_LEAST_FOR_FAST = 2;
const AUTO_COOLDOWN_MS = 450;
const AUTO_SMOOTHING = 0.1;
/** Longer frames count as this, so that a single hitch does not lower the resolution. */
const AUTO_MAX_SAMPLE_MS = 33;
/** Shares of the time between two frames: above the first the GPU is about to be late, below the last it has room to spare. */
const AUTO_FULL = 0.85;
const AUTO_BUSY = 0.5;
const AUTO_IDLE = 0.55;
/** Above this share of a fast screen's time no resolution worth having would do, so half its rate is taken at once. */
const AUTO_HOPELESS = 1.4;
/** A frame is late when it took this many times what it had. Short of 1.5, where a fast screen's half rate misses by one refresh. */
const LATE = 1.4;
/** Share of late frames that shows. */
const AUTO_LATE_SHARE = 0.1;
/** Frames that lateness is judged by. */
const AUTO_WINDOW = 40;
/** Time without a late frame after which one rung up is tried, doubled each time that turns out too much. */
const AUTO_TRY_UP_MS = 4000;
const AUTO_MOST_TRY_UP_MS = 64_000;
const SLOWEST_SCREEN_MS = 1000 / 60;
const FASTEST_SCREEN_MS = 1000 / 144;
/** A longer gap is a page that was in the background. */
const PAUSE_MS = 250;

/**
 * Chooses the render scale. In `auto` it moves one rung at a time, by how long the GPU works on a frame
 * against how often the screen wants one, and by how many frames come late. The GPU's time alone does not
 * tell: one with little to do runs slower to save power, and then takes as long for a small picture as
 * for a large one.
 */
export class DynamicScaleController {
  private mode: RenderScaleMode;
  private rung = AUTO_SCALE_LADDER.length - 1;
  private smoothedMs: number | null = null;
  /** Start of the cooldown; null until the first sample. */
  private settledFrom: number | null = null;
  private lastFrame: number | null = null;
  private readonly gaps: number[] = [];
  /** Time between two frames of this screen, as far as it has shown. */
  private screenMs = SLOWEST_SCREEN_MS;
  /** Whether a fast screen's own rate has proved out of reach. */
  private halfRate = false;
  private lastLate = 0;
  private tryUpAfter = AUTO_TRY_UP_MS;
  /** When a rung up was last tried without room to spare. */
  private triedUp: number | null = null;
  /** How long half rate has to go easily before the full one is tried again, and when it last was. */
  private tryFastAfter = AUTO_TRY_UP_MS;
  private triedFast: number | null = null;
  /** Since when a frame at half rate would have fitted the full one. */
  private fitsSince: number | null = null;

  constructor(mode: RenderScaleMode = DEFAULT_RENDER_SCALE_MODE) {
    this.mode = mode;
  }

  public getMode(): RenderScaleMode {
    return this.mode;
  }

  /** Render scale to draw with, 0.5 to 1. */
  public getScale(): number {
    return this.mode === 'auto' ? AUTO_SCALE_LADDER[this.rung]! : FIXED_RENDER_SCALES[this.mode];
  }

  /** Whether to draw with MSAA, on presets that have it. */
  public getMsaa(): boolean {
    return this.mode === 'auto' ? this.rung === AUTO_SCALE_LADDER.length - 1 : this.getScale() === 1;
  }

  /** Switches mode. `auto` starts over from full resolution with MSAA. */
  public setMode(mode: RenderScaleMode): void {
    this.mode = mode;
    this.rung = AUTO_SCALE_LADDER.length - 1;
    this.halfRate = false;
    this.tryUpAfter = AUTO_TRY_UP_MS;
    this.triedUp = null;
    this.tryFastAfter = AUTO_TRY_UP_MS;
    this.triedFast = null;
    this.restart(null);
  }

  /**
   * Whether to draw at this refresh of the screen. Where a fast screen's own rate is out of reach, `auto` draws at
   * every second refresh: as fast as it goes, frames would take one, two or three refreshes in turns, which
   * looks worse than the lower rate. Ask it at every `requestAnimationFrame`, and skip the frame if it says no.
   */
  public due(nowMs: number): boolean {
    // Half of what a 90 Hz screen shows would be too few
    const paced = this.mode === 'auto' && this.halfRate && this.screenMs * 2 < SLOWEST_SCREEN_MS * 1.05;
    return !paced || this.lastFrame === null || nowMs - this.lastFrame > this.screenMs * 1.5;
  }

  /** Takes note of a frame that is drawn, at the time `nowMs` that `requestAnimationFrame` gives. Call it once for each. */
  public frame(nowMs: number): void {
    const gap = this.lastFrame === null ? 0 : nowMs - this.lastFrame;
    this.lastFrame = nowMs;
    if (gap <= 0 || gap > PAUSE_MS) return;
    this.gaps.push(gap);
    if (this.gaps.length > AUTO_WINDOW) this.gaps.shift();
    if (gap > this.frameMs() * LATE) this.lastLate = nowMs;
    if (this.gaps.length === AUTO_WINDOW && gap < this.screenMs * 0.9) {
      const quick = [...this.gaps].sort((a, b) => a - b)[AUTO_WINDOW >> 2]!;
      this.screenMs = Math.max(FASTEST_SCREEN_MS, Math.min(this.screenMs, quick));
    }
  }

  /** Feeds the GPU time of a frame finished at `nowMs`, and returns the scale for the next one. */
  public update(gpuMs: number, nowMs: number): number {
    if (this.mode !== 'auto' || !Number.isFinite(gpuMs) || gpuMs < 0) return this.getScale();
    const sample = Math.min(gpuMs, AUTO_MAX_SAMPLE_MS);
    this.smoothedMs = this.smoothedMs === null ? sample : this.smoothedMs + (sample - this.smoothedMs) * AUTO_SMOOTHING;
    this.settledFrom ??= nowMs;
    if (nowMs - this.settledFrom < AUTO_COOLDOWN_MS) return this.getScale();

    const budget = this.frameMs();
    const load = this.smoothedMs / budget;
    const late = this.gaps.filter((gap) => gap > budget * LATE).length > this.gaps.length * AUTO_LATE_SHARE;
    // Late frames of a GPU that is not busy come from elsewhere, and fewer pixels would not help
    if (load > AUTO_FULL || (late && load > AUTO_BUSY)) {
      if (this.screenMs < SLOWEST_SCREEN_MS * 0.75 && !this.halfRate && (this.rung <= AUTO_LEAST_FOR_FAST || load > AUTO_HOPELESS)) {
        this.halfRate = true;
        if (this.triedFast !== null) this.tryFastAfter = Math.min(this.tryFastAfter * 2, AUTO_MOST_TRY_UP_MS);
        this.triedFast = null;
        // With twice the time the full picture may do
        this.rung = AUTO_SCALE_LADDER.length - 1;
        this.restart(nowMs);
      } else {
        if (this.triedUp !== null && nowMs - this.triedUp < AUTO_TRY_UP_MS) this.tryUpAfter = Math.min(this.tryUpAfter * 2, AUTO_MOST_TRY_UP_MS);
        this.triedUp = null;
        this.step(-1, nowMs);
      }
    } else if (this.halfRate && this.rung === AUTO_SCALE_LADDER.length - 1) {
      // Back to the screen's own rate once the full picture has fitted it for a while
      if (this.smoothedMs > this.screenMs * AUTO_FULL || this.fitsSince === null) this.fitsSince = nowMs;
      if (nowMs - Math.max(this.fitsSince, this.lastLate) > this.tryFastAfter) {
        this.halfRate = false;
        this.triedFast = nowMs;
        this.restart(nowMs);
      }
    } else if (!late && load < AUTO_IDLE) {
      this.step(1, nowMs);
    } else if (nowMs - Math.max(this.settledFrom, this.lastLate) > this.tryUpAfter) {
      if (this.step(1, nowMs)) this.triedUp = nowMs;
    }
    return this.getScale();
  }

  /** The time there is for a frame. */
  private frameMs(): number {
    return this.halfRate ? Math.min(this.screenMs * 2, SLOWEST_SCREEN_MS) : this.screenMs;
  }

  private step(by: number, nowMs: number): boolean {
    const next = Math.min(AUTO_SCALE_LADDER.length - 1, Math.max(0, this.rung + by));
    if (next === this.rung) return false;
    this.rung = next;
    // What was measured at the old resolution says nothing about the new one
    this.restart(nowMs);
    return true;
  }

  private restart(nowMs: number | null): void {
    this.smoothedMs = null;
    this.settledFrom = nowMs;
    this.fitsSince = null;
    this.gaps.length = 0;
  }
}

/** Units from which on the presets' LOD distances hold as they are. */
const LOD_FULL_COUNT = 500;

/**
 * How much further the near models reach with `units` on the map: a small battle has triangles to spare,
 * and its units are looked at one by one. At most what `LOD_FULL_COUNT` units cost, and three times as far.
 */
export const lodStretch = (units: number): number => Math.min(3, Math.max(1, Math.sqrt(LOD_FULL_COUNT / Math.max(1, units))));
