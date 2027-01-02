<!-- Written by scripts/gen-reference.ts from the source. Do not edit. -->

# Particles

From `import ... from 'bloodfront'`. [All subjects](../README.md).

[`DEFAULT_PARTICLE_EFFECTS`](#default_particle_effects) · [`GPU_MAX_PARTICLES`](#gpu_max_particles) · [`GPU_PARTICLE_FLOATS`](#gpu_particle_floats) · [`GpuParticleFrame`](#gpuparticleframe) · [`LAYER_LIMITS`](#layer_limits) · [`MAX_DECALS`](#max_decals) · [`MAX_PARTICLES`](#max_particles) · [`PARTICLE_TEXTURE_SIZE`](#particle_texture_size) · [`ParticleEditor`](#particleeditor) · [`ParticleEditorHooks`](#particleeditorhooks) · [`ParticleEffect`](#particleeffect) · [`ParticleEffects`](#particleeffects) · [`ParticleEmitter`](#particleemitter) · [`ParticleLayer`](#particlelayer) · [`ParticleLook`](#particlelook) · [`VFX_DROP_TRAIL`](#vfx_drop_trail) · [`VFX_EXPLOSION`](#vfx_explosion) · [`VFX_FIRE`](#vfx_fire) · [`VFX_KIND_DECAL`](#vfx_kind_decal) · [`VFX_MUZZLE`](#vfx_muzzle) · [`VFX_SHIELD_RIPPLE`](#vfx_shield_ripple) · [`VFX_SHOCK_RING`](#vfx_shock_ring) · [`VFX_SKY_BEAM`](#vfx_sky_beam) · [`VFX_SMOKE`](#vfx_smoke) · [`VFX_TRACER`](#vfx_tracer) · [`VisualParticleSystem`](#visualparticlesystem) · [`blastShake`](#blastshake) · [`effectFromJson`](#effectfromjson) · [`effectToJson`](#effecttojson) · [`parseParticleEffect`](#parseparticleeffect)

## DEFAULT_PARTICLE_EFFECTS

```ts
const DEFAULT_PARTICLE_EFFECTS: ParticleEffects
```

## GPU_MAX_PARTICLES

```ts
const GPU_MAX_PARTICLES = 131072
```

Slots in the GPU particle ring; once full, new particles replace the oldest.

## GPU_PARTICLE_FLOATS

```ts
const GPU_PARTICLE_FLOATS = 16
```

GPU particle layout (16 x 4 bytes), identical to `GpuParticle` in particles_compute.wgsl:
[0..2]: x, y, z          [3]:  age
[4..6]: vx, vy, vz       [7]:  life
[8]:    startSize        [9]:  endSize
[10]:   gravity          [11]: drag
[12]:   rgba8unorm color [13]: kind (`LOOK_KINDS`)
[14]:   u32 `packLink`   [15]: angle
An age below 0 is a particle still waiting to appear.

## GpuParticleFrame

```ts
interface GpuParticleFrame {
  /** CPU copy of the ring; only the newly spawned slots below need uploading. */
  data: Float32Array;
  /** First new slot. The new slots wrap around the end of the ring. */
  spawnStart: number;
  spawnCount: number;
  /** Slots `0..slotCount` may hold live particles; the rest need no compute or drawing. */
  slotCount: number;
  /** Length of the ring in use, where spawned slots wrap. */
  capacity: number;
  liveCount: number;
  /** Seconds to advance the particles by. */
  dt: number;
  /** One particle for each emitter with a ribbon, to upload whole. */
  leaders: Float32Array;
  leaderCount: number;
  /** Ribbons `0..ribbonCount` of `MAX_RIBBONS` may be in view. */
  ribbonCount: number;
  /** Whether particles born on the GPU, by `onHit` or `onEnd`, may be alive. */
  births: boolean;
  /** Whether hot air may be in view. */
  heat: boolean;
  /** Changes when all is gone: what is left in the GPU's own slots is then void. */
  epoch: number;
  /** The table of `ParticleStyleTable`; rows `[stylesFrom, stylesTo)` have changed. */
  styles: Float32Array;
  stylesFrom: number;
  stylesTo: number;
}
```

What the renderer needs to advance and draw the GPU particles for one frame.

## LAYER_LIMITS

```ts
const LAYER_LIMITS: { readonly count: readonly [0, 4096]; readonly maxCount: readonly [0, 4096]; readonly rate: readonly [0, 20000]; readonly delay: readonly [0, 20]; readonly life: readonly [0.02, 30]; readonly spread: readonly [0, 200]; readonly height: readonly [-100, 200]; ... 17 more ...; readonly stretch: readonly [...]; }
```

Limits of every numeric field, for the checks below and the editor's sliders.

## MAX_DECALS

```ts
const MAX_DECALS = 256
```

## MAX_PARTICLES

```ts
const MAX_PARTICLES = GPU_MAX_PARTICLES
```

## PARTICLE_TEXTURE_SIZE

```ts
const PARTICLE_TEXTURE_SIZE = 512
```

Pictures for sprites are kept at this size, with mips down to 8.

## ParticleEditor

```ts
class ParticleEditor {
  constructor(
    private readonly panel: HTMLElement,
    private readonly particles: VisualParticleSystem,
    private readonly hooks: ParticleEditorHooks,
  );
  isOpen(): boolean;
  setOpen(open: boolean): void;
  /** Call every frame: replays the effect while it loops. */
  step(dt: number): void;
}
```

## ParticleEditorHooks

```ts
interface ParticleEditorHooks {
  /** Where to play the effect: a point on the ground in view. */
  getSpot: () => readonly [x: number, y: number, z: number];
  onToast: (message: string, ms?: number) => void;
  download: (data: string, type: string, filename: string) => void;
  /** Hands a picture to the renderer under a name. */
  registerTexture: (name: string, picture: ImageBitmapSource) => Promise<void>;
}
```

## ParticleEffect

```ts
type ParticleEffect = readonly ParticleLayer[];
```

## ParticleEffects

```ts
interface ParticleEffects {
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
```

The effects the engine plays by itself.

## ParticleEmitter

```ts
class ParticleEmitter {
  /** Seconds left; runs until `stop` by default. */
  secondsLeft: number;
  /** Where it was when it last spawned. */
  readonly from: [number, number, number];
  /** Parts of a particle owed by each layer's rate. */
  readonly owed: number[];
  constructor(
    public readonly effect: ParticleEffect,
    public x: number, public y: number, public z: number,
    public readonly options: EmitOptions,
    seconds: number,
  );
  moveTo(x: number, y: number, z: number): void;
  get playing(): boolean;
  /** Spawns no more. What is already in the air lives on. */
  stop(): void;
}
```

An effect that keeps going, made by `VisualParticleSystem.play`. Move it freely; it leaves no gaps.

## ParticleLayer

```ts
interface ParticleLayer {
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
```

Particles of one sort within an effect. Lengths, speeds and sizes are for scale 1, in metres.

## ParticleLook

```ts
type ParticleLook = 'streak' | 'spark' | 'glow' | 'smoke' | 'fire' | 'debris' | 'sprite' | 'heat' | 'ribbon';
```

- `streak`: a bright line along the way it flies
- `spark`: a short, thin one
- `glow`: a soft ball of light
- `smoke`: a puff of smoke or dust, lit by the sun and by explosions
- `fire`: flame that cools into smoke of its own colour
- `debris`: a tumbling solid chunk
- `sprite`: your own picture or flipbook, see `texture`
- `heat`: hot air, which bends the view of what is behind it. `glow` is how strongly
- `ribbon`: one unbroken strip behind whatever leaves it: put it in a layer's `trail`, or in an effect
  for `play`, where it follows the emitter. `life` is how long each piece of it stays

## VFX_DROP_TRAIL

```ts
const VFX_DROP_TRAIL = 5
```

## VFX_EXPLOSION

```ts
const VFX_EXPLOSION = 2
```

## VFX_FIRE

```ts
const VFX_FIRE = 9
```

## VFX_KIND_DECAL

```ts
const VFX_KIND_DECAL = 7
```

## VFX_MUZZLE

```ts
const VFX_MUZZLE = 1
```

## VFX_SHIELD_RIPPLE

```ts
const VFX_SHIELD_RIPPLE = 4
```

## VFX_SHOCK_RING

```ts
const VFX_SHOCK_RING = 3
```

## VFX_SKY_BEAM

```ts
const VFX_SKY_BEAM = 6
```

## VFX_SMOKE

```ts
const VFX_SMOKE = 8
```

Particles only, never sent by the simulation:

## VFX_TRACER

```ts
const VFX_TRACER = 0
```

Canonical VFX primitive kinds matching `engine/render/frame.blood` verbatim:
 A shot's or pod's kind has the metres it moved in the last tick, over `VFX_TRAVEL_UNIT`, as its fraction.

## VisualParticleSystem

```ts
class VisualParticleSystem {
  /** The explosions that went off in the last `reactToSimVfx`, for `WreckManager.throwBy`. */
  readonly blasts: Blast[];
  /** `effects` replaces some or all of the engine's own. */
  constructor(effects: Partial<ParticleEffects> = {});
  /** The effects it plays by itself. */
  getEffects(): ParticleEffects;
  /** Replaces some of them from now on. */
  setEffects(effects: Partial<ParticleEffects>): void;
  /** Returns everything the GPU has not seen yet. The result is reused by the next call. */
  takeGpuFrame(): GpuParticleFrame;
  /**
   * Leaves a scorch mark that lasts. Where one is already, that one is renewed: marks piled on each
   * other look no different, but each costs as much to draw. At most `MAX_DECALS`; the oldest goes first.
   */
  spawnDecal(
    x: number,
    y: number,
    z: number,
    radius: number,
    r = 0.040,
    g = 0.033,
    b = 0.028,
    alpha = 0.85,
    life = 36.0,
  ): void;
  /** Spawns a tracer ribbon particle stretched along its velocity vector. */
  spawnTracer(
    x: number, y: number, z: number,
    vx: number, vy: number, vz: number,
    r = 1.0, g = 0.82, b = 0.35,
    width = 0.14, life = 0.28,
  ): void;
  /** Spawns an alpha-blended dark battle smoke or dust puff (rendered in the non-additive smoke pass). */
  spawnSmokePuff(
    x: number, y: number, z: number,
    vx = 0, vy = 2.2, vz = 0,
    r = 0.20, g = 0.19, b = 0.18,
    startSize = 1.0, endSize = 3.8,
    life = 1.6, gravity = -0.65, drag = 0.9,
  ): void;
  /** Spawns an effect's `count`s at a point, once. For effects that keep going, see `play`. */
  emit(effect: ParticleEffect, x: number, y: number, z: number, options: EmitOptions = {}): void;
  /**
   * Starts an effect that keeps going: its `count`s at once, then its `rate`s for `seconds` or until
   * the emitter is stopped. `reactToSimVfx` moves it on, so call that every frame.
   */
  play(
    effect: ParticleEffect,
    x: number, y: number, z: number,
    options: EmitOptions & { seconds?: number } = {},
  ): ParticleEmitter;
  /** Plays the explosion effect and, near the ground, leaves a scorch mark. */
  spawnExplosionBurst(
    x: number, y: number, z: number,
    scale = 1.0,
    spawnGroundDecal = true,
    groundY = y,
    detail = 1,
  ): void;
  /**
   * Watches Blood's VFX array for fresh muzzle flashes, explosions, shock rings, drop trails & beams,
   * emits their particle bursts, and ages the particle clock & persistent ground decals. Each event
   * plays its effect once, however many frames show it. Effects far from `viewer` have fewer particles.
   * Also moves on the emitters made by `play`.
   */
  reactToSimVfx(
    vfxData: Float32Array,
    vfxCount: number,
    dt: number,
    sampleGroundHeight?: (x: number, z: number) => number,
    viewer?: ArrayLike<number>,
  ): void;
  /**
   * Merges Blood VFX + persistent ground decals into a pre-allocated
   * contiguous Float32Array (ZERO per-frame allocations). Particles are not included: the GPU
   * draws those from its own buffer (see `takeGpuFrame`).
   */
  mergeWithSimVfx(
    simVfx: Float32Array,
    simCount: number,
    tracerInterpAlpha = 1.0,
  ): { data: Float32Array; count: number };
  getCounts(): { particles: number; decals: number };
  /** Limits how many particles can be alive. Changing the limit drops the live ones, not the decals. */
  setCapacity(maxParticles: number): void;
  clear(): void;
}
```

Turns what happens in the battle into particles: `game.particles`.

## blastShake

```ts
function blastShake(vfxData: Float32Array, vfxCount: number, eye: ArrayLike<number>): number
```

Camera trauma per second that the effects in `vfxData` cause now, for a camera at `eye`: that of the
strongest one, where distance weakens each. Give it to `TacticalCamera.addBlast` once a frame.

## effectFromJson

```ts
function effectFromJson(text: string): { name: string; effect: ParticleEffect }
```

Reads an effect file, or a bare list of layers. Throws with the reason if it is not one.

## effectToJson

```ts
function effectToJson(name: string, effect: ParticleEffect): string
```

What an effect file holds.

## parseParticleEffect

```ts
function parseParticleEffect(data: unknown, name = 'effect'): ParticleEffect
```

Checks an effect read from outside and returns it, or throws saying which field is wrong.
