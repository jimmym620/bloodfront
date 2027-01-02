// What a particle effect is made of. Data only, and plain JSON: the FX editor writes it, a game loads it.
// Pass your own to `VisualParticleSystem` to change the built-in ones, or to `emit` and `play`.

// Canonical VFX primitive kinds matching `engine/render/frame.blood` verbatim:
/** A shot's or pod's kind has the metres it moved in the last tick, over `VFX_TRAVEL_UNIT`, as its fraction. */
export const VFX_TRACER = 0;
export const VFX_TRAVEL_UNIT = 1000;
export const VFX_MUZZLE = 1;
export const VFX_EXPLOSION = 2;
export const VFX_SHOCK_RING = 3;
export const VFX_SHIELD_RIPPLE = 4;
export const VFX_DROP_TRAIL = 5;
export const VFX_SKY_BEAM = 6;
export const VFX_KIND_DECAL = 7;
// Particles only, never sent by the simulation:
export const VFX_SMOKE = 8;
export const VFX_FIRE = 9;
export const VFX_DEBRIS = 10;
export const VFX_SPRITE = 11;
export const VFX_RIBBON = 12;
export const VFX_HEAT = 13;

/**
 * - `streak`: a bright line along the way it flies
 * - `spark`: a short, thin one
 * - `glow`: a soft ball of light
 * - `smoke`: a puff of smoke or dust, lit by the sun and by explosions
 * - `fire`: flame that cools into smoke of its own colour
 * - `debris`: a tumbling solid chunk
 * - `sprite`: your own picture or flipbook, see `texture`
 * - `heat`: hot air, which bends the view of what is behind it. `glow` is how strongly
 * - `ribbon`: one unbroken strip behind whatever leaves it: put it in a layer's `trail`, or in an effect
 *   for `play`, where it follows the emitter. `life` is how long each piece of it stays
 */
export type ParticleLook = 'streak' | 'spark' | 'glow' | 'smoke' | 'fire' | 'debris' | 'sprite' | 'heat' | 'ribbon';

export const LOOK_KINDS: Readonly<Record<ParticleLook, number>> = {
  streak: VFX_TRACER,
  spark: VFX_MUZZLE,
  glow: VFX_EXPLOSION,
  smoke: VFX_SMOKE,
  fire: VFX_FIRE,
  debris: VFX_DEBRIS,
  sprite: VFX_SPRITE,
  heat: VFX_HEAT,
  ribbon: VFX_RIBBON,
};

/** Lowest and highest value; each particle gets one in between. */
export type Range = readonly [min: number, max: number];
/** Points from 0 (birth) to 1 (death), in order, joined by straight lines. */
export type Curve = ReadonlyArray<readonly [at: number, value: number]>;
export type Rgb = readonly [r: number, g: number, b: number];
export type Gradient = ReadonlyArray<readonly [at: number, r: number, g: number, b: number]>;

/** Particles of one sort within an effect. Lengths, speeds and sizes are for scale 1, in metres. */
export interface ParticleLayer {
  readonly look: ParticleLook;

  // ---- How many and when ----
  /** Spawned at once when the effect starts. Grows with the scale up to `maxCount`, shrinks with distance. */
  readonly count: number;
  readonly maxCount?: number;
  /** Spawned every second while an emitter made by `play` runs. */
  readonly rate?: number;
  /** Seconds to wait before it appears. */
  readonly delay?: Range;
  /** Seconds. Grows with the square root of the scale. */
  readonly life: Range;

  // ---- Where and how fast ----
  /** Start anywhere on a disc (default), on its rim, in a ball or in a cube. */
  readonly shape?: 'disc' | 'ring' | 'ball' | 'box';
  /** Radius of the shape. */
  readonly spread?: number;
  /** Height above the origin to start at. */
  readonly height?: Range;
  /** Speed away from the middle, over the ground. */
  readonly outward?: Range;
  /** Upward speed. */
  readonly rise?: Range;
  /** Speed along the effect's direction, such as out of a barrel. */
  readonly forward?: Range;
  /** Degrees `forward` may stray from that direction. */
  readonly cone?: number;

  // ---- Forces ----
  /** Downward acceleration; negative rises. */
  readonly gravity: number;
  /** Share of the speed lost per second, roughly. */
  readonly drag: number;
  /** Share of the wind it takes on. Default: 1 for smoke, fire and rising sparks, else 0. */
  readonly wind?: number;
  /** Speed of the swirls that push it about, in m/s. Default 0.55 where `wind` is 1, else 0. */
  readonly turbulence?: number;
  /** Size of those swirls, in metres. */
  readonly turbulenceSize?: number;
  /** On meeting the ground: pass through (default), bounce, slide along it, or end there. */
  readonly collide?: 'none' | 'bounce' | 'slide' | 'die';
  /** Share of the speed kept by a bounce, off the ground and along it. */
  readonly bounciness?: number;
  readonly friction?: number;

  // ---- Looks ----
  /** Half width at the start and the end of its life. */
  readonly size: Range;
  /** The way from the start size (0) to the end size (1). */
  readonly sizeCurve?: Curve;
  /** 0..1 each. Left out, the colour given to `emit`. */
  readonly color?: Rgb;
  /** How far brightness may stray from `color`, as a share. */
  readonly shade?: number;
  /** Multiplies the colour over its life. */
  readonly colorCurve?: Gradient;
  readonly opacityCurve?: Curve;
  /** Brightness of its light. For debris, how hot it starts. Default 1, debris 0. */
  readonly glow?: number;
  /** Fire: share of its life it stays alight before only smoke is left. Default 0.45, above 1 never goes out. */
  readonly burn?: number;
  /** Degrees per second. */
  readonly spin?: Range;
  /** Seconds of flight it is drawn out over. */
  readonly stretch?: number;
  /** Sprites and glows: face the camera (default), lie on the ground, or stand along the flight. */
  readonly facing?: 'camera' | 'ground' | 'flight';
  /** Sprites and ribbons: the name given to `renderer.registerParticleTexture`. */
  readonly texture?: string;
  /** Sprites: a picture made of frames, played `fps` times a second, or once over its life at 0. */
  readonly frames?: { readonly columns: number; readonly rows: number; readonly fps?: number };
  /** Sprites and ribbons: cover what is behind (default) or add light to it. */
  readonly blend?: 'cover' | 'add';
  /** Sprites and ribbons: take light from the sun, sky and explosions. */
  readonly lit?: boolean;

  // ---- What comes of it ----
  /** Particles left behind on its way, `rate` a second each, and at most one `ribbon`. */
  readonly trail?: ParticleEffect;
  /**
   * Spawned by the GPU each time it hits the ground, which needs `collide`. `forward` speeds go straight
   * off the ground. Of each layer at most 64 appear at once; `rate` is not used.
   */
  readonly onHit?: ParticleEffect;
  /** The same where its life runs out, but not when the ground ends it. `forward` is the way it flew. */
  readonly onEnd?: ParticleEffect;
}

export type ParticleEffect = readonly ParticleLayer[];

/** The effects the engine plays by itself. */
export interface ParticleEffects {
  /** An explosion. Scale 1 is a blast about 3.5 m across. */
  readonly explosion: ParticleEffect;
  /** A weapon fires; the direction is its barrel's. */
  readonly muzzle: ParticleEffect;
  /** Added when a heavy weapon fires. */
  readonly heavyMuzzle: ParticleEffect;
  /** Along a beam from orbit, many times a second. */
  readonly skyBeam: ParticleEffect;
  /** Behind something falling from orbit, many times a second. */
  readonly dropTrail: ParticleEffect;
  /** Shed by a round in flight. */
  readonly tracer: ParticleEffect;
  /** A burning wreck, for as long as it burns. Scale 1 is a wreck about 3 m wide. */
  readonly burning: ParticleEffect;
}

export const DEFAULT_PARTICLE_EFFECTS: ParticleEffects = {
  explosion: [
    // The fireball: thrown out fast and stopped by the air, so it billows, then cools to smoke
    { look: 'fire', count: 9, maxCount: 20, spread: 0.45, height: [0.2, 1.0], outward: [0.5, 5.5], rise: [1.2, 6.5], size: [0.55, 1.75], life: [0.7, 1.35], color: [0.36, 0.34, 0.32], shade: 0.25, gravity: -1.1, drag: 3.2 },
    // Smoke that stays and drifts off
    { look: 'smoke', count: 3, maxCount: 7, spread: 0.6, height: [0.6, 1.6], outward: [0.2, 1.4], rise: [1.4, 3.6], size: [0.9, 2.5], life: [1.4, 2.8], color: [0.34, 0.33, 0.32], shade: 0.3, gravity: -0.45, drag: 1.1 },
    // Dust racing along the ground
    { look: 'smoke', count: 6, maxCount: 14, spread: 0.7, height: [0.1, 0.35], outward: [4.5, 9.5], rise: [0.1, 0.9], size: [0.35, 1.6], life: [0.7, 1.4], color: [0.50, 0.44, 0.36], shade: 0.2, gravity: 0.0, drag: 3.6, collide: 'slide' },
    { look: 'spark', count: 9, maxCount: 20, spread: 0.3, height: [0.3, 0.7], outward: [4, 15], rise: [5, 15], size: [0.16, 0.05], life: [0.45, 1.05], color: [1.0, 0.74, 0.30], shade: 0.2, gravity: 17, drag: 0.7, collide: 'bounce' },
    { look: 'streak', count: 3, maxCount: 7, spread: 0.2, height: [0.4, 0.7], outward: [8, 19], rise: [7, 16], size: [0.10, 0.03], life: [0.35, 0.75], color: [1.0, 0.70, 0.26], shade: 0.15, gravity: 18, drag: 1.0, collide: 'bounce' },
    // Embers carried off by the smoke
    { look: 'spark', count: 4, maxCount: 9, spread: 0.8, height: [0.5, 1.4], outward: [0.5, 2.5], rise: [2.0, 5.0], size: [0.11, 0.05], life: [1.2, 2.6], color: [1.0, 0.44, 0.12], shade: 0.2, gravity: -0.5, drag: 1.2 },
    // Chunks that come down and lie there for a while
    { look: 'debris', count: 5, maxCount: 14, spread: 0.4, height: [0.2, 0.7], outward: [2.5, 8], rise: [5, 12], size: [0.09, 0.09], life: [2.2, 3.8], color: [0.34, 0.31, 0.28], shade: 0.35, gravity: 16, drag: 0.25, collide: 'bounce', bounciness: 0.3, friction: 0.55, spin: [-700, 700], glow: 0.45 },
    // A few burning ones, each with a tail of smoke
    {
      look: 'debris', count: 1, maxCount: 4, spread: 0.3, height: [0.4, 0.8], outward: [4, 8], rise: [8, 13], size: [0.13, 0.13], life: [1.1, 1.7], color: [0.30, 0.27, 0.25], gravity: 15, drag: 0.2, collide: 'bounce', bounciness: 0.25, friction: 0.5, spin: [-500, 500], glow: 0.9,
      trail: [
        { look: 'fire', count: 0, rate: 26, spread: 0.04, rise: [0, 0.4], size: [0.13, 0.42], life: [0.5, 0.95], color: [0.34, 0.32, 0.30], shade: 0.2, gravity: -0.5, drag: 2 },
        { look: 'ribbon', count: 1, size: [0.1, 0.42], life: [1.0, 1.0], color: [0.27, 0.26, 0.25], gravity: -0.5, drag: 1.5, lit: true, opacityCurve: [[0, 0.7], [0.5, 0.45], [1, 0]] },
      ],
      onHit: [
        { look: 'smoke', count: 1, outward: [0.3, 1.0], rise: [0.4, 1.1], size: [0.2, 0.8], life: [0.6, 1.0], color: [0.50, 0.44, 0.36], shade: 0.2, gravity: 0, drag: 2.5 },
        { look: 'spark', count: 3, maxCount: 5, forward: [2, 6], cone: 65, size: [0.07, 0.03], life: [0.2, 0.5], color: [1.0, 0.70, 0.30], gravity: 12, drag: 0.5 },
      ],
    },
    // The air over the fire
    { look: 'heat', count: 1, maxCount: 2, spread: 0.3, height: [0.8, 1.4], rise: [1.0, 2.2], size: [1.4, 2.8], life: [0.9, 1.5], gravity: -0.4, drag: 1.0 },
  ],
  muzzle: [
    { look: 'spark', count: 2, maxCount: 4, forward: [7, 16], outward: [0, 2.5], rise: [0.5, 3.5], size: [0.11, 0.03], life: [0.2, 0.45], color: [1.0, 0.74, 0.32], gravity: 18, drag: 1.0, collide: 'bounce' },
  ],
  heavyMuzzle: [
    { look: 'fire', count: 2, spread: 0.1, forward: [5, 11], outward: [0, 0.8], rise: [0.0, 0.6], size: [0.22, 0.85], life: [0.35, 0.6], color: [0.40, 0.38, 0.36], shade: 0.2, gravity: -0.6, drag: 5.0 },
    { look: 'smoke', count: 2, spread: 0.15, forward: [2, 6], outward: [0.2, 1.0], rise: [0.2, 0.9], size: [0.3, 1.3], life: [0.8, 1.5], color: [0.44, 0.42, 0.40], shade: 0.2, gravity: -0.5, drag: 3.0 },
    { look: 'heat', count: 1, forward: [3, 5], size: [0.5, 1.3], life: [0.35, 0.6], gravity: -0.5, drag: 3.0 },
  ],
  skyBeam: [
    { look: 'streak', count: 1, spread: 1.1, outward: [1.5, 5], rise: [12, 30], size: [0.14, 0.04], life: [0.35, 0.8], gravity: -6, drag: 0.8 },
    { look: 'spark', count: 1, spread: 1.1, outward: [1.5, 5], rise: [12, 30], size: [0.22, 0.04], life: [0.35, 0.8], gravity: -6, drag: 0.8 },
  ],
  dropTrail: [
    { look: 'fire', count: 1, spread: 0.5, outward: [0.2, 1.2], rise: [1.5, 4.0], size: [0.45, 1.5], life: [0.7, 1.3], color: [0.34, 0.32, 0.30], shade: 0.2, gravity: -0.4, drag: 1.4 },
    { look: 'spark', count: 2, spread: 0.9, outward: [2, 6.5], rise: [3.5, 11], size: [0.16, 0.05], life: [0.32, 0.68], color: [1.0, 0.62, 0.24], gravity: 3.5, drag: 1.1 },
  ],
  tracer: [
    { look: 'spark', count: 1, rise: [0.4, 0.8], size: [0.1, 0.02], life: [0.3, 0.4], gravity: 2, drag: 0.5 },
  ],
  burning: [
    { look: 'fire', count: 2, rate: 13, spread: 0.55, height: [0.0, 0.3], outward: [0, 0.3], rise: [1.6, 3.4], size: [0.6, 0.3], life: [0.6, 1.1], color: [0.24, 0.23, 0.22], shade: 0.2, gravity: -1.6, drag: 1.0, glow: 0.7, burn: 1.0, sizeCurve: [[0, 0.6], [0.25, 0], [1, 1]] },
    { look: 'smoke', count: 1, rate: 4, spread: 0.4, height: [0.9, 1.5], outward: [0, 0.3], rise: [1.8, 3.0], size: [0.55, 2.0], life: [1.6, 2.8], color: [0.26, 0.25, 0.24], shade: 0.3, gravity: -0.5, drag: 0.7, opacityCurve: [[0, 0], [0.15, 0.6], [0.4, 0.5], [1, 0]] },
    { look: 'spark', count: 0, rate: 3, spread: 0.6, height: [0.2, 0.8], outward: [0.2, 1.0], rise: [1.5, 4.0], size: [0.08, 0.03], life: [0.8, 1.8], color: [1.0, 0.46, 0.13], gravity: -0.6, drag: 0.9 },
    { look: 'heat', count: 0, rate: 2, spread: 0.3, height: [0.8, 1.4], rise: [1.2, 2.0], size: [0.9, 1.5], life: [0.9, 1.5], gravity: -0.5, drag: 0.8 },
  ],
};

// ---------------------------------------------------------------------------------------------------
// Checking effects from outside: a file, the editor, a mod
// ---------------------------------------------------------------------------------------------------

/** Limits of every numeric field, for the checks below and the editor's sliders. */
export const LAYER_LIMITS = {
  count: [0, 4096], maxCount: [0, 4096], rate: [0, 20000], delay: [0, 20], life: [0.02, 30],
  spread: [0, 200], height: [-100, 200], outward: [-100, 200], rise: [-100, 200], forward: [-100, 400], cone: [0, 180],
  gravity: [-100, 100], drag: [0, 50], wind: [0, 4], turbulence: [0, 50], turbulenceSize: [0.1, 200],
  bounciness: [0, 1], friction: [0, 1],
  size: [0, 100], color: [0, 1], shade: [0, 1], glow: [0, 50], burn: [0.05, 4], spin: [-3600, 3600], stretch: [0, 2],
} as const satisfies Partial<Record<keyof ParticleLayer, Range>>;

const CHOICES = {
  look: Object.keys(LOOK_KINDS),
  shape: ['disc', 'ring', 'ball', 'box'],
  collide: ['none', 'bounce', 'slide', 'die'],
  facing: ['camera', 'ground', 'flight'],
  blend: ['cover', 'add'],
} as const;
export const LAYER_CHOICES: Readonly<Record<keyof typeof CHOICES, readonly string[]>> = CHOICES;

const PAIRS: ReadonlySet<string> = new Set(['delay', 'life', 'height', 'outward', 'rise', 'forward', 'size', 'spin']);
const REQUIRED = ['look', 'count', 'life', 'gravity', 'drag', 'size'] as const;
const MAX_LAYERS = 32;
/** How deep `onHit` and `onEnd` may sit within each other. */
export const MAX_EFFECT_DEPTH = 3;
const MAX_CURVE_POINTS = 32;

/** Checks an effect read from outside and returns it, or throws saying which field is wrong. */
export function parseParticleEffect(data: unknown, name = 'effect'): ParticleEffect {
  return parseLayers(data, name, false, 0);
}

/** `depth` counts the `onHit`s and `onEnd`s it is in. */
function parseLayers(data: unknown, name: string, isTrail: boolean, depth: number): ParticleEffect {
  if (!Array.isArray(data)) throw new Error(`${name} must be a list of layers`);
  if (data.length > MAX_LAYERS) throw new Error(`${name} has more than ${MAX_LAYERS} layers`);
  return data.map((layer: unknown, i) => parseLayer(layer, `${name}[${i}]`, isTrail, depth));
}

function parseLayer(data: unknown, at: string, isTrail: boolean, depth: number): ParticleLayer {
  if (typeof data !== 'object' || data === null) throw new Error(`${at} must be an object`);
  const given = data as Record<string, unknown>;
  const numbers = (key: string, value: unknown, length: number, [low, high]: Range): number[] => {
    if (!Array.isArray(value) || value.length !== length) throw new Error(`${at}.${key} must be ${length} numbers`);
    return value.map((v: unknown) => number(key, v, [low, high]));
  };
  const number = (key: string, value: unknown, [low, high]: Range): number => {
    if (typeof value !== 'number' || !(value >= low && value <= high)) throw new Error(`${at}.${key} must be a number from ${low} to ${high}`);
    return value;
  };
  const points = (key: string, value: unknown, length: number): number[][] => {
    if (!Array.isArray(value) || value.length === 0 || value.length > MAX_CURVE_POINTS) throw new Error(`${at}.${key} must have 1 to ${MAX_CURVE_POINTS} points`);
    const parsed = value.map((point: unknown) => numbers(key, point, length, [-100, 100]));
    if (parsed.some((p, i) => p[0]! < 0 || p[0]! > 1 || (i > 0 && p[0]! < parsed[i - 1]![0]!))) throw new Error(`${at}.${key} must run from 0 to 1 in order`);
    return parsed;
  };

  const layer: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(given)) {
    if (value === undefined) continue;
    if (Object.hasOwn(CHOICES, key)) {
      const choices = CHOICES[key as keyof typeof CHOICES] as readonly string[];
      if (!choices.includes(value as string)) throw new Error(`${at}.${key} must be one of ${choices.join(', ')}`);
      layer[key] = value;
    } else if (key === 'color') {
      layer[key] = numbers(key, value, 3, LAYER_LIMITS.color);
    } else if (Object.hasOwn(LAYER_LIMITS, key)) {
      const limits = LAYER_LIMITS[key as keyof typeof LAYER_LIMITS];
      layer[key] = PAIRS.has(key) ? numbers(key, value, 2, limits) : number(key, value, limits);
    } else if (key === 'sizeCurve' || key === 'opacityCurve') {
      layer[key] = points(key, value, 2);
    } else if (key === 'colorCurve') {
      layer[key] = points(key, value, 4);
    } else if (key === 'lit') {
      layer[key] = value === true;
    } else if (key === 'texture') {
      if (typeof value !== 'string' || value.length > 64) throw new Error(`${at}.texture must be a name`);
      layer[key] = value;
    } else if (key === 'frames') {
      const f = value as Record<string, unknown>;
      if (typeof value !== 'object' || value === null) throw new Error(`${at}.frames must be an object`);
      const whole = (k: string): number => Math.round(number(`frames.${k}`, f[k], [1, 32]));
      layer[key] = { columns: whole('columns'), rows: whole('rows'), fps: number('frames.fps', f.fps ?? 0, [0, 240]) };
    } else if (key === 'trail') {
      if (isTrail) throw new Error(`${at}.trail: a trail cannot have a trail of its own`);
      const trail = parseLayers(value, `${at}.trail`, true, depth);
      const ribbons = trail.filter((l) => l.look === 'ribbon').length;
      if (ribbons > 1) throw new Error(`${at}.trail has more than one ribbon`);
      if (depth > 0 && ribbons < trail.length) throw new Error(`${at}.trail: in onHit and onEnd it can only be a ribbon`);
      layer[key] = trail;
    } else if (key === 'onHit' || key === 'onEnd') {
      if (depth === MAX_EFFECT_DEPTH) throw new Error(`${at}.${key} is more than ${MAX_EFFECT_DEPTH} effects deep`);
      layer[key] = parseLayers(value, `${at}.${key}`, false, depth + 1);
    } else {
      throw new Error(`${at}.${key} is not a field of a layer`);
    }
  }
  for (const key of REQUIRED) if (!(key in layer)) throw new Error(`${at}.${key} is missing`);
  return layer as unknown as ParticleLayer;
}
