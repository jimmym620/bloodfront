// Weather a game sets and the engine blends into: rain, snow, fog, wet or snowed-over ground, wind, and
// the flash of lightning. It only draws them; a game that wants rain to slow units does that with its own
// rules. No DOM or GPU access.

import { type Atmosphere, luma, mix, times } from './sky';
import type { Rgb3 } from './theme';

/** How wet, snowy, foggy and windy it looks. Drawing only. */
export interface Weather {
  /** 0 to 1, how hard it rains. */
  rain: number;
  /** 0 to 1, how hard it snows. */
  snow: number;
  /** 0 to 1, how close the fog comes. */
  fog: number;
  /** Over the ground (x, z) in m/s. It leans rain and snow and carries smoke and dust. */
  wind: readonly [number, number];
  /** 0 to 1, ground darkened and glossy with water. */
  wetness: number;
  /** 0 to 1, how much of what faces up is white. */
  snowCover: number;
}

export const CLEAR_WEATHER: Weather = { rain: 0, snow: 0, fog: 0, wind: [0, 0], wetness: 0, snowCover: 0 };

/** What blends by itself, so that a change to one thing leaves the others on their way. */
const VALUES = ['rain', 'snow', 'fog', 'wetness', 'snowCover', 'windX', 'windZ'] as const;
type Value = (typeof VALUES)[number];

const unit = (value: number): number => (value > 0 ? Math.min(value, 1) : 0);

interface Track {
  from: number;
  to: number;
  now: number;
  elapsed: number;
  duration: number;
}

/**
 * Metres the wind has carried things, wrapped so that it stays exact in the shader: nine times the width of
 * `PRECIPITATION_BOX` in `tactical.wgsl`, which repeats, so that nothing jumps.
 */
const DRIFT_WRAP = 990;
/** Seconds after which nothing of a flash is left. */
const FLASH_SECONDS = 0.6;

/** The weather now: where it is going, and how far it has come. */
export class WeatherState {
  private readonly tracks = Object.fromEntries(
    VALUES.map((value) => [value, { from: 0, to: 0, now: 0, elapsed: 0, duration: 0 } as Track]),
  ) as Record<Value, Track>;
  public current: Weather = CLEAR_WEATHER;
  /** Set until the wind has been read after a change. */
  private windMoved = false;
  public readonly drift: [number, number] = [0, 0];
  private flashStrength = 0;
  private flashAge = 0;
  public flashDir: Rgb3 = [0, 1, 0];

  /** Blends what `changes` names over `blendSeconds`; the rest stays as it was headed. */
  public set({ wind, ...amounts }: Partial<Weather>, blendSeconds = 0): void {
    const targets: [Value, number][] = (Object.entries(amounts) as [Value, number][]).map(([key, to]) => [key, unit(to)]);
    if (wind) {
      targets.push(['windX', wind[0]], ['windZ', wind[1]]);
      this.windMoved = true;
    }
    for (const [key, to] of targets) {
      const track = this.tracks[key];
      const duration = Math.max(0, blendSeconds);
      Object.assign(track, { from: track.now, to, elapsed: 0, duration, now: duration === 0 ? to : track.now });
    }
    this.publish();
  }

  public advance(dt: number): void {
    let moved = false;
    for (const key of VALUES) {
      const track = this.tracks[key];
      if (track.elapsed >= track.duration) continue;
      track.elapsed = Math.min(track.duration, track.elapsed + dt);
      const t = track.elapsed / track.duration;
      track.now = track.from * (1 - t) + track.to * t;
      moved = true;
      if ((key === 'windX' || key === 'windZ') && track.from !== track.to) this.windMoved = true;
    }
    if (moved) this.publish();
    this.drift[0] = (this.drift[0] + this.current.wind[0] * dt) % DRIFT_WRAP;
    this.drift[1] = (this.drift[1] + this.current.wind[1] * dt) % DRIFT_WRAP;
    this.flashAge += dt;
  }

  private publish(): void {
    const { rain, snow, fog, wetness, snowCover, windX, windZ } = this.tracks;
    this.current = {
      rain: rain.now,
      snow: snow.now,
      fog: fog.now,
      wetness: wetness.now,
      snowCover: snowCover.now,
      wind: [windX.now, windZ.now],
    };
  }

  /** The wind if it has changed since last asked, else null. */
  public takeWind(): readonly [number, number] | null {
    if (!this.windMoved) return null;
    this.windMoved = false;
    return this.current.wind;
  }

  /** Lights the scene as lightning does, from `direction` (straight above without). */
  public flash(strength: number, direction: Rgb3 = [0, 1, 0]): void {
    const length = Math.hypot(...direction) || 1;
    this.flashDir = times(direction, 1 / length);
    this.flashStrength = Math.max(0, strength);
    this.flashAge = 0;
  }

  /** How bright the flash is now: a sharp stroke and a weaker second one. */
  public get flashLevel(): number {
    const t = this.flashAge;
    if (this.flashStrength === 0 || t > FLASH_SECONDS) return 0;
    return this.flashStrength * (Math.exp(-t / 0.07) + 0.6 * Math.exp(-(((t - 0.22) / 0.06) ** 2)));
  }
}

/** How closed the sky is, 0 to 1. */
export function overcastOf({ rain, snow, fog }: Weather): number {
  return Math.max(rain, snow * 0.8, fog * 0.8);
}

/** The sky under this weather: overcast takes the sun and the colour away, and a flash lights it up. */
export function weatherSky(sky: Atmosphere, weather: Weather, flash = 0): Atmosphere {
  const overcast = overcastOf(weather);
  const { fog } = weather;
  if (overcast === 0 && flash === 0) return sky;
  const { theme } = sky;
  const grey = (c: Rgb3, brightness: number): Rgb3 => times([0.94, 1, 1.07], luma(c) * brightness);
  const cloud = (c: Rgb3, brightness: number): Rgb3 => mix(c, grey(theme.skyHorizon, brightness), overcast);
  const lit = times([0.5, 0.58, 0.8], flash);
  const added = (c: Rgb3, share: number): Rgb3 => [c[0] + lit[0] * share, c[1] + lit[1] * share, c[2] + lit[2] * share];
  return {
    ...sky,
    theme: {
      ...theme,
      sunRadiance: times(theme.sunRadiance, 1 - 0.75 * overcast),
      sunWarmth: times(theme.sunWarmth, 1 - 0.85 * overcast),
      skyZenith: added(cloud(theme.skyZenith, 0.6), 0.25),
      skyHorizon: added(cloud(theme.skyHorizon, 1), 0.35),
      fogColor: added(mix(cloud(theme.fogColor, 0.55), grey(theme.skyHorizon, 1.05), fog), 0.15),
      groundBounce: added(mix(theme.groundBounce, grey(theme.groundBounce, 1), overcast), 0.12),
    },
    shadowStrength: sky.shadowStrength * (1 - 0.75 * overcast),
  };
}

/** Distances at which the scene's own fog starts and is full, brought closer by `fog`. */
export function foggedRange(start: number, end: number, fog: number): [number, number] {
  return [start + (Math.min(start, 10) - start) * fog, end + (Math.min(end, 180) - end) * fog];
}
