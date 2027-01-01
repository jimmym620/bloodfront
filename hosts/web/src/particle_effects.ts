// What the particle effects are made of. Data only: a game passes its own to `VisualParticleSystem`
// to change how explosions and the like look, or to `emit` for effects of its own.

// Canonical VFX primitive kinds matching `engine/render/frame.blood` verbatim:
export const VFX_TRACER = 0;
export const VFX_MUZZLE = 1;
export const VFX_EXPLOSION = 2;
export const VFX_SHOCK_RING = 3;
export const VFX_SHIELD_RIPPLE = 4;
export const VFX_DROP_TRAIL = 5;
export const VFX_SKY_BEAM = 6;
export const VFX_KIND_DECAL = 7;
/** A puff of smoke or dust, lit by the sun and by explosions. Particles only. */
export const VFX_SMOKE = 8;
/** A puff that starts as fire and cools to smoke of its own colour. Particles only. */
export const VFX_FIRE = 9;

/** Lowest and highest value; each particle gets one in between. */
export type Range = readonly [min: number, max: number];

/** Particles of one sort within an effect. Lengths, speeds and sizes are for scale 1. */
export interface ParticleLayer {
  /** `VFX_TRACER` (streak), `VFX_MUZZLE` (spark), `VFX_EXPLOSION` (glow), `VFX_SMOKE` or `VFX_FIRE`. */
  readonly kind: number;
  /** Particles at scale 1. Grows with the scale up to `maxCount`, and shrinks with distance. */
  readonly count: number;
  readonly maxCount?: number;
  /** Farthest start from the origin over the ground, in metres. */
  readonly spread?: number;
  /** Height above the origin to start at. */
  readonly height?: Range;
  /** Speed away from the middle, over the ground. */
  readonly outward?: Range;
  /** Upward speed. */
  readonly rise?: Range;
  /** Speed along the effect's direction, such as out of a barrel. */
  readonly forward?: Range;
  /** Half width at the start and the end of its life. */
  readonly size: readonly [start: number, end: number];
  /** Seconds. Grows with the square root of the scale. */
  readonly life: Range;
  /** 0..1 each. Left out, the colour given to `emit`. */
  readonly color?: readonly [number, number, number];
  /** How far brightness may stray from `color`, as a share. */
  readonly shade?: number;
  /** Downward acceleration; negative rises. */
  readonly gravity: number;
  /** Share of the speed lost per second, roughly. */
  readonly drag: number;
  /** Bounces off the ground. */
  readonly bounces?: boolean;
}

export type ParticleEffect = readonly ParticleLayer[];

/** The effects the engine plays for the simulation's VFX events. */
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
}

export const DEFAULT_PARTICLE_EFFECTS: ParticleEffects = {
  explosion: [
    // The fireball: thrown out fast and stopped by the air, so it billows, then cools to smoke
    { kind: VFX_FIRE, count: 9, maxCount: 20, spread: 0.45, height: [0.2, 1.0], outward: [0.5, 5.5], rise: [1.2, 6.5], size: [0.55, 1.75], life: [0.7, 1.35], color: [0.36, 0.34, 0.32], shade: 0.25, gravity: -1.1, drag: 3.2 },
    // Smoke that stays and drifts off
    { kind: VFX_SMOKE, count: 3, maxCount: 7, spread: 0.6, height: [0.6, 1.6], outward: [0.2, 1.4], rise: [1.4, 3.6], size: [0.9, 2.5], life: [1.4, 2.8], color: [0.34, 0.33, 0.32], shade: 0.3, gravity: -0.45, drag: 1.1 },
    // Dust racing along the ground
    { kind: VFX_SMOKE, count: 6, maxCount: 14, spread: 0.7, height: [0.1, 0.35], outward: [4.5, 9.5], rise: [0.1, 0.9], size: [0.35, 1.6], life: [0.7, 1.4], color: [0.50, 0.44, 0.36], shade: 0.2, gravity: 0.0, drag: 3.6 },
    { kind: VFX_MUZZLE, count: 9, maxCount: 20, spread: 0.3, height: [0.3, 0.7], outward: [4, 15], rise: [5, 15], size: [0.16, 0.05], life: [0.45, 1.05], color: [1.0, 0.74, 0.30], shade: 0.2, gravity: 17, drag: 0.7, bounces: true },
    { kind: VFX_TRACER, count: 3, maxCount: 7, spread: 0.2, height: [0.4, 0.7], outward: [8, 19], rise: [7, 16], size: [0.10, 0.03], life: [0.35, 0.75], color: [1.0, 0.70, 0.26], shade: 0.15, gravity: 18, drag: 1.0, bounces: true },
    // Embers carried off by the smoke
    { kind: VFX_MUZZLE, count: 4, maxCount: 9, spread: 0.8, height: [0.5, 1.4], outward: [0.5, 2.5], rise: [2.0, 5.0], size: [0.11, 0.05], life: [1.2, 2.6], color: [1.0, 0.44, 0.12], shade: 0.2, gravity: -0.5, drag: 1.2 },
  ],
  muzzle: [
    { kind: VFX_MUZZLE, count: 2, maxCount: 4, forward: [7, 16], outward: [0, 2.5], rise: [0.5, 3.5], size: [0.11, 0.03], life: [0.2, 0.45], color: [1.0, 0.74, 0.32], gravity: 18, drag: 1.0, bounces: true },
  ],
  heavyMuzzle: [
    { kind: VFX_FIRE, count: 2, spread: 0.1, forward: [5, 11], outward: [0, 0.8], rise: [0.0, 0.6], size: [0.22, 0.85], life: [0.35, 0.6], color: [0.40, 0.38, 0.36], shade: 0.2, gravity: -0.6, drag: 5.0 },
    { kind: VFX_SMOKE, count: 2, spread: 0.15, forward: [2, 6], outward: [0.2, 1.0], rise: [0.2, 0.9], size: [0.3, 1.3], life: [0.8, 1.5], color: [0.44, 0.42, 0.40], shade: 0.2, gravity: -0.5, drag: 3.0 },
  ],
  skyBeam: [
    { kind: VFX_TRACER, count: 1, spread: 1.1, outward: [1.5, 5], rise: [12, 30], size: [0.14, 0.04], life: [0.35, 0.8], gravity: -6, drag: 0.8 },
    { kind: VFX_MUZZLE, count: 1, spread: 1.1, outward: [1.5, 5], rise: [12, 30], size: [0.22, 0.04], life: [0.35, 0.8], gravity: -6, drag: 0.8 },
  ],
  dropTrail: [
    { kind: VFX_FIRE, count: 1, spread: 0.5, outward: [0.2, 1.2], rise: [1.5, 4.0], size: [0.45, 1.5], life: [0.7, 1.3], color: [0.34, 0.32, 0.30], shade: 0.2, gravity: -0.4, drag: 1.4 },
    { kind: VFX_MUZZLE, count: 2, spread: 0.9, outward: [2, 6.5], rise: [3.5, 11], size: [0.16, 0.05], life: [0.32, 0.68], color: [1.0, 0.62, 0.24], gravity: 3.5, drag: 1.1 },
  ],
  tracer: [
    { kind: VFX_MUZZLE, count: 1, rise: [0.4, 0.8], size: [0.1, 0.02], life: [0.3, 0.4], gravity: 2, drag: 0.5 },
  ],
};
