// The four minutes of the show: what hour it is, what the weather does and where the camera looks.
// Everything follows the battle's own clock, so pausing or slowing the battle does the same to the show.

import type { Game, TextHandle } from '../../../../hosts/web/src/sdk';
import type { Scenery } from './scenery';

export const TICKS_PER_SECOND = 30;
export const SHOW_SECONDS = 240;
/** When the rules of the battle blow the bridge (`BLOW_TICK` in `rules.blood`). */
export const BRIDGE_SECONDS = 110;

type Key = readonly [seconds: number, value: number];

const HOURS: readonly Key[] = [[0, 6.8], [16, 7.2], [32, 7.9], [47, 8.9], [74, 11], [90, 14.5], [104, 16.3], [126, 17.1], [150, 18.1], [176, 19.6], [240, 23.5]];
const RAIN: readonly Key[] = [[120, 0], [132, 0.28], [164, 0.25], [178, 0]];
const WETNESS: readonly Key[] = [[122, 0], [140, 0.5], [166, 0.45], [190, 0.12], [240, 0.06]];
const FOG: readonly Key[] = [[0, 0.1], [26, 0.05], [118, 0.05], [134, 0.32], [170, 0.22], [200, 0.1]];
const WIND: readonly Key[] = [[0, 1.5], [118, 2.5], [134, 11], [168, 9], [190, 2]];

export type WeatherName = 'show' | 'clear' | 'rain' | 'fog' | 'snow';
const FIXED_WEATHER = {
  clear: { rain: 0, snow: 0, fog: 0.04, wetness: 0, snowCover: 0, wind: [2, 1] },
  rain: { rain: 0.9, snow: 0, fog: 0.3, wetness: 0.55, snowCover: 0, wind: [8, 4] },
  fog: { rain: 0, snow: 0, fog: 0.75, wetness: 0.3, snowCover: 0, wind: [1, 0] },
  snow: { rain: 0, snow: 0.9, fog: 0.3, wetness: 0, snowCover: 0.85, wind: [4, 2] },
} as const;

interface View {
  x: number;
  z: number;
  yaw: number;
  pitch: number;
  distance: number;
}
/** One cut: the camera glides from `from` to `to` in the time until the next one starts. */
interface Shot {
  at: number;
  from: View;
  to: View;
}
const view = (x: number, z: number, yaw: number, pitch: number, distance: number): View => ({ x, z, yaw, pitch, distance });

// North is up the river, with Azure on the left and Ember on the right. The assaults follow `tide` in `rules.blood`.
const SHOTS: readonly Shot[] = [
  // Into the sunrise
  { at: 0, from: view(14, -26, -0.8, 0.16, 146), to: view(0, 0, -0.22, 0.3, 185) },
  { at: 16, from: view(-22, -112, 0.95, 0.44, 125), to: view(6, -117, 0.55, 0.4, 104) },
  { at: 32, from: view(24, 112, -0.9, 0.44, 128), to: view(-4, 117, -0.45, 0.4, 106) },
  { at: 47, from: view(0, 0, 0.62, 0.27, 104), to: view(0, 0, 0.2, 0.22, 84) },
  { at: 60, from: view(-92, -24, -1.35, 0.36, 128), to: view(-44, -10, -1.05, 0.26, 112) },
  { at: 74, from: view(0, 10, 0.2, 0.72, 235), to: view(0, 0, -0.2, 0.6, 205) },
  { at: 86, from: view(-34, -118, -0.35, 0.34, 120), to: view(-12, -118, 0.1, 0.36, 110) },
  { at: 100, from: view(-10, 2, 0.55, 0.28, 118), to: view(0, 0, 0.34, 0.22, 92) },
  { at: 118, from: view(0, 0, 0.35, 0.5, 125), to: view(0, 0, -0.1, 0.52, 175) },
  { at: 134, from: view(-20, 112, 0.8, 0.42, 122), to: view(10, 117, 0.45, 0.4, 106) },
  { at: 149, from: view(92, 20, 1.3, 0.36, 128), to: view(50, 6, 1.0, 0.38, 116) },
  { at: 165, from: view(-20, -112, 0.75, 0.44, 124), to: view(8, -117, 0.4, 0.4, 104) },
  { at: 180, from: view(20, 112, -0.8, 0.42, 124), to: view(-8, 117, -0.4, 0.4, 104) },
  { at: 197, from: view(0, 0, -0.3, 0.46, 130), to: view(0, 10, -0.1, 0.5, 165) },
  { at: 214, from: view(0, 10, -0.1, 0.5, 165), to: view(0, 30, 0.3, 0.24, 240) },
];

function valueAt(keys: readonly Key[], t: number): number {
  let i = keys.findIndex(([at]) => at > t);
  if (i === 0) return keys[0]![1];
  if (i < 0) i = keys.length;
  const [t0, v0] = keys[i - 1]!;
  const next = keys[i];
  return next ? v0 + (next[1] - v0) * ((t - t0) / (next[0] - t0)) : v0;
}

/** Charges along the deck: metres from its middle, and seconds after the first. */
const CHARGES: readonly (readonly [number, number])[] = [[-16, 0], [16, 0.12], [0, 0.3], [-34, 0.45], [32, 0.6], [6, 0.8]];

const PLACES = [
  ['Larkfield', -97, 34, 43], ['Hollin', 90, 24, -24], ['The bridge', 0, 20, 0], ['North ford', 16, 10, -117], ['South ford', 16, 10, 117],
] as const;

const mix = (a: number, b: number, t: number): number => a + (b - a) * t;

export class Show {
  /** An hour chosen by the viewer, in place of the show's. */
  public hour: number | null = null;
  private weatherName: WeatherName = 'show';
  private nextFlash = 0;
  private following = true;
  private names: TextHandle[] = [];
  /** Charges gone off since the bridge fell. */
  private charges = CHARGES.length;
  private bridgeFell = 0;
  /** A show that starts after the bridge fell has nothing to blow up. */
  private wasDown = true;
  private lastSeconds = 0;

  constructor(private readonly game: Game, private readonly scenery: Scenery) {}

  /** Seconds since the battle began. */
  public get seconds(): number {
    return this.game.sim.tick / TICKS_PER_SECOND;
  }

  public get hours(): number {
    return this.hour ?? valueAt(HOURS, Math.min(this.seconds, SHOW_SECONDS));
  }

  /** The camera follows the shots. Any move of the viewer's own ends it, and then places have names. */
  public get directed(): boolean {
    return this.following;
  }

  public set directed(on: boolean) {
    if (on === this.following) return;
    this.following = on;
    for (const name of this.names) name.remove();
    this.names = on ? [] : PLACES.map(([text, x, y, z]) => this.game.text.label(text, { at: [x, y, z], size: 15, color: [0.96, 0.93, 0.84], maxDistance: 420 }));
  }

  /** Whether the rules of the battle have brought the bridge down (`WORD_BLOWN` in `rules.blood`). */
  public get bridgeDown(): boolean {
    return (this.game.hud?.gameWords?.[0] ?? 0n) !== 0n;
  }

  public get weather(): WeatherName {
    return this.weatherName;
  }

  public set weather(name: WeatherName) {
    this.weatherName = name;
    if (name !== 'show') this.game.renderer.setWeather(FIXED_WEATHER[name], 4);
  }

  /** Back to the start, with everything as the show has it. */
  public async restart(): Promise<void> {
    this.hour = null;
    this.weatherName = 'show';
    this.directed = true;
    this.nextFlash = 0;
    this.charges = CHARGES.length;
    this.wasDown = true;
    await this.game.reset();
  }

  /** Call once a frame. `seconds` runs on between ticks. */
  public update(seconds: number): void {
    const { renderer, camera } = this.game;
    const t = Math.min(seconds, SHOW_SECONDS);
    const hours = this.hours;
    renderer.setTimeOfDay(hours);
    this.scenery.light(hours);

    if (this.weatherName === 'show') {
      const wind = valueAt(WIND, t);
      renderer.setWeather({
        rain: valueAt(RAIN, t), wetness: valueAt(WETNESS, t), fog: valueAt(FOG, t), wind: [wind, wind * 0.4], snow: 0, snowCover: 0,
      });
    }
    if (renderer.getWeather().rain > 0.2 && performance.now() > this.nextFlash) {
      // Not before the first wait, or every storm would open with lightning.
      if (this.nextFlash > 0) renderer.flash(1.1 + Math.random() * 0.9, [Math.random() - 0.5, 0.7, Math.random() - 0.5]);
      this.nextFlash = performance.now() + 2500 + Math.random() * 6000;
    }

    const down = this.bridgeDown;
    if (down && !this.wasDown && seconds > this.lastSeconds) {
      this.charges = 0;
      this.bridgeFell = seconds;
    }
    this.wasDown = down;
    this.lastSeconds = seconds;
    for (let charge = CHARGES[this.charges]; charge && seconds >= this.bridgeFell + charge[1]; charge = CHARGES[++this.charges]) {
      const x = charge[0];
      const y = Math.abs(x) < 20 ? 7 : 4;
      this.game.particles.spawnExplosionBurst(x, y, (this.charges % 3) * 3 - 3, 2.6);
      const lift = Math.max(0, 1 - camera.getPose().distance / 400);
      camera.addTrauma(0.35 * lift);
      renderer.flash(0.5, [0, 1, 0.3]);
    }

    if (!this.directed) return;
    let i = SHOTS.length - 1;
    while (i > 0 && SHOTS[i]!.at > t) i--;
    const shot = SHOTS[i]!;
    const length = (SHOTS[i + 1]?.at ?? SHOW_SECONDS) - shot.at;
    const k = Math.min(1, (t - shot.at) / length);
    const x = mix(shot.from.x, shot.to.x, k);
    const z = mix(shot.from.z, shot.to.z, k);
    camera.setPose({
      targetX: x, targetZ: z, targetY: Math.max(2, this.game.sampleHeight(x, z)) + 1.5,
      yaw: mix(shot.from.yaw, shot.to.yaw, k), pitch: mix(shot.from.pitch, shot.to.pitch, k), distance: mix(shot.from.distance, shot.to.distance, k),
    });
  }
}
