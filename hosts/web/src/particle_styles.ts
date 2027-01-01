// The GPU's table of particle styles: everything the particles of one `ParticleLayer` have in common,
// curves included. Each particle carries the number of its row.

import { LOOK_KINDS, type Curve, type Gradient, type ParticleLayer } from './particle_effects';

/** Rows in the table, `ParticleStyle` in particles_compute.wgsl and tactical.wgsl. */
export const MAX_PARTICLE_STYLES = 256;
/** 5 vec4 of settings, 4 of size samples and 16 of colour samples. */
export const PARTICLE_STYLE_FLOATS = 100;
/** Samples a curve is baked into, evenly from birth to death. */
export const CURVE_SAMPLES = 16;
export const MAX_PARTICLE_TEXTURES = 32;

const DEGREES = Math.PI / 180;
const FACINGS = ['camera', 'ground', 'flight'] as const;
const COLLISIONS = ['none', 'bounce', 'slide', 'die'] as const;

const textureSlots = new Map<string, number>();

/** The slot of a particle texture, the same for the renderer that holds it and the styles that use it. */
export function particleTextureSlot(name: string): number {
  let slot = textureSlots.get(name);
  if (slot === undefined) {
    if (textureSlots.size >= MAX_PARTICLE_TEXTURES) throw new Error(`No room for particle texture "${name}": ${MAX_PARTICLE_TEXTURES} at most`);
    slot = textureSlots.size;
    textureSlots.set(name, slot);
  }
  return slot;
}

/** Value of component `c` of a curve's points at `t`. */
export function sampleCurve(points: ReadonlyArray<readonly number[]>, t: number, c = 1): number {
  const next = points.findIndex((p) => p[0]! >= t);
  if (next < 0) return points[points.length - 1]![c]!;
  const b = points[next]!;
  if (next === 0) return b[c]!;
  const a = points[next - 1]!;
  return a[c]! + (b[c]! - a[c]!) * ((t - a[0]!) / Math.max(1e-6, b[0]! - a[0]!));
}

const smooth = (t: number): number => t * t * (3 - 2 * t);

function defaultOpacity(look: ParticleLayer['look'], t: number): number {
  switch (look) {
    case 'smoke': return 0.9 * smooth(Math.min(1, t / 0.1)) * (1 - smooth(Math.max(0, (t - 0.3) / 0.7)));
    case 'fire': return 0.9 * (1 - smooth(Math.max(0, (t - 0.3) / 0.7)));
    case 'glow': return (1 - t) * (1 - t);
    case 'debris': return Math.min(1, (1 - t) * 6);
    default: return 1 - t * t;
  }
}

/** Smoke and fire swell fast, then slowly; the rest changes evenly. */
function defaultSize(look: ParticleLayer['look'], t: number): number {
  return look === 'smoke' || look === 'fire' ? 1 - (1 - t) ** 2.6 : t;
}

/** Whether the air carries a layer's particles unless it says otherwise. */
function floats(layer: ParticleLayer): boolean {
  return layer.look === 'smoke' || layer.look === 'fire' || (layer.look === 'spark' && layer.gravity < 0);
}

/** What a layer does where it says nothing itself. */
export function layerDefaults(layer: ParticleLayer) {
  const { look } = layer;
  const isPuff = look === 'smoke' || look === 'fire';
  return {
    wind: floats(layer) ? 1 : 0,
    turbulence: floats(layer) ? 0.55 : 0,
    turbulenceSize: 1.8,
    bounciness: 0.35,
    friction: 0.7,
    spin: isPuff ? [-25, 25] : [0, 0],
    stretch: look === 'streak' ? 0.045 : look === 'spark' ? 0.03 : 0,
    glow: look === 'debris' ? 0 : 1,
    // An explosion's fire turns to smoke before half its life
    burn: 0.45,
  } as const;
}

export function packParticleStyle(layer: ParticleLayer, out: Float32Array, at: number): void {
  const { look } = layer;
  const usual = layerDefaults(layer);
  const [spinLow, spinHigh] = layer.spin ?? usual.spin;
  out.set([
    // air: wind share, turbulence speed, swirls per metre, collision
    layer.wind ?? usual.wind,
    layer.turbulence ?? usual.turbulence,
    1 / (layer.turbulenceSize ?? usual.turbulenceSize),
    COLLISIONS.indexOf(layer.collide ?? 'none'),
    // touch: bounciness, friction, slowest and fastest spin
    layer.bounciness ?? usual.bounciness, layer.friction ?? usual.friction, spinLow * DEGREES, spinHigh * DEGREES,
    // look: facing, stretch, brightness, texture
    FACINGS.indexOf(layer.facing ?? 'camera'),
    layer.stretch ?? usual.stretch,
    layer.glow ?? usual.glow,
    layer.texture === undefined ? -1 : particleTextureSlot(layer.texture),
    // frames: columns, rows, frames per second, share added instead of covering
    layer.frames?.columns ?? 1, layer.frames?.rows ?? 1, layer.frames?.fps ?? 0, layer.blend === 'add' ? 1 : 0,
    // light: lit, heat that fire loses over its life
    layer.lit ? 1 : 0, 1.035 / (layer.burn ?? usual.burn), 0, 0,
  ], at);

  const sizeCurve: Curve | undefined = layer.sizeCurve;
  const colorCurve: Gradient | undefined = layer.colorCurve;
  for (let i = 0; i < CURVE_SAMPLES; i++) {
    const t = i / (CURVE_SAMPLES - 1);
    out[at + 20 + i] = sizeCurve ? sampleCurve(sizeCurve, t) : defaultSize(look, t);
    const c = at + 36 + i * 4;
    for (let k = 0; k < 3; k++) out[c + k] = colorCurve ? Math.max(0, sampleCurve(colorCurve, t, k + 1)) : 1;
    const opacity = layer.opacityCurve ? sampleCurve(layer.opacityCurve, t) : defaultOpacity(look, t);
    out[c + 3] = Math.min(1, Math.max(0, opacity));
  }
}

/** Gives layers their rows, and takes back those whose particles are all gone when it runs out. */
export class ParticleStyleTable {
  public readonly data = new Float32Array(MAX_PARTICLE_STYLES * PARTICLE_STYLE_FLOATS);
  /** Rows changed since `takeDirty`. */
  private dirtyFrom = MAX_PARTICLE_STYLES;
  private dirtyTo = 0;
  private readonly rows = new Map<ParticleLayer, number>();
  private readonly owners: ParticleLayer[] = [];
  private readonly busyUntil = new Float64Array(MAX_PARTICLE_STYLES);

  /** Row of a layer whose new particles will be gone at `until`. */
  public rowOf(layer: ParticleLayer, until: number): number {
    let row = this.rows.get(layer);
    if (row === undefined) {
      row = this.owners.length;
      if (row === MAX_PARTICLE_STYLES) {
        // The one whose particles are gone longest, or will be first
        row = 0;
        for (let i = 1; i < MAX_PARTICLE_STYLES; i++) if (this.busyUntil[i]! < this.busyUntil[row]!) row = i;
        this.rows.delete(this.owners[row]!);
      }
      this.rows.set(layer, row);
      this.owners[row] = layer;
      this.busyUntil[row] = 0;
      packParticleStyle(layer, this.data, row * PARTICLE_STYLE_FLOATS);
      this.dirtyFrom = Math.min(this.dirtyFrom, row);
      this.dirtyTo = Math.max(this.dirtyTo, row + 1);
    }
    this.busyUntil[row] = Math.max(this.busyUntil[row]!, until);
    return row;
  }

  /** Rows `[from, to)` to upload; empty when nothing changed. */
  public takeDirty(): [from: number, to: number] {
    const range: [number, number] = [this.dirtyFrom, this.dirtyTo];
    this.dirtyFrom = MAX_PARTICLE_STYLES;
    this.dirtyTo = 0;
    return range[0] < range[1] ? range : [0, 0];
  }

  /** The clock starts again at 0: no row is in use. */
  public resetClock(): void {
    this.busyUntil.fill(0);
  }

  /** What the particles of a row are drawn as, for tests and tools. */
  public kindOf(row: number): number | undefined {
    const owner = this.owners[row];
    return owner && LOOK_KINDS[owner.look];
  }
}
