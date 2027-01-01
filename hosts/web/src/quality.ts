// Live graphics quality presets and their `localStorage` persistence. No DOM or GPU access.

import { GPU_MAX_PARTICLES } from './particles';

export type GraphicsQuality = 'low' | 'medium' | 'high';

export interface GraphicsQualityProfile {
  /** Side of one shadow cascade, in texels. The atlas holds two side by side. */
  shadowTileSize: number;
  bloomEnabled: boolean;
  /** Cap on device pixels per CSS pixel. */
  maxDpr: number;
  /** Units farther than this many metres draw LOD1, and past `lod1Dist` LOD2. */
  lod0Dist: number;
  lod1Dist: number;
  maxParticles: number;
  /** Half-resolution ambient occlusion computed from the depth buffer. */
  ssaoEnabled: boolean;
  /** Rotates the shadow filter per pixel, which trades banding for fine grain. */
  softShadows: boolean;
  /** Share of the environment rocks and foliage that is drawn, 0..1. */
  boulderDensity: number;
  foliageDensity: number;
}

export const GRAPHICS_QUALITIES: readonly GraphicsQuality[] = ['low', 'medium', 'high'];

export const GRAPHICS_QUALITY_LABELS: Readonly<Record<GraphicsQuality, string>> = {
  low: 'LOW',
  medium: 'MED',
  high: 'HIGH',
};

export const GRAPHICS_QUALITY_PROFILES: Readonly<Record<GraphicsQuality, Readonly<GraphicsQualityProfile>>> = {
  low: {
    shadowTileSize: 256, bloomEnabled: false, maxDpr: 1.0, lod0Dist: 35, lod1Dist: 85, maxParticles: 4096,
    ssaoEnabled: false, softShadows: false, boulderDensity: 80 / 220, foliageDensity: 0,
  },
  medium: {
    shadowTileSize: 512, bloomEnabled: true, maxDpr: 1.25, lod0Dist: 55, lod1Dist: 125, maxParticles: 16384,
    ssaoEnabled: true, softShadows: true, boulderDensity: 0.5, foliageDensity: 0.5,
  },
  high: {
    shadowTileSize: 1024, bloomEnabled: true, maxDpr: 2.0, lod0Dist: 75, lod1Dist: 165, maxParticles: GPU_MAX_PARTICLES,
    ssaoEnabled: true, softShadows: true, boulderDensity: 1, foliageDensity: 1,
  },
};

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
