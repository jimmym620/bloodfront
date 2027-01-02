<!-- Written by scripts/gen-reference.ts from the source. Do not edit. -->

# Wrecks, rubble and thrown bodies

From `import ... from 'bloodfront'`. [All subjects](../README.md).

[`Blast`](#blast) · [`Breakable`](#breakable) · [`BridgeSpan`](#bridgespan) · [`BrokenMesh`](#brokenmesh) · [`BrokenStructure`](#brokenstructure) · [`CollapseManager`](#collapsemanager) · [`DeathPose`](#deathpose) · [`DebrisInstance`](#debrisinstance) · [`FallenUnit`](#fallenunit) · [`GroundHeight`](#groundheight) · [`LooseBody`](#loosebody) · [`MAX_FALLING`](#max_falling) · [`MAX_RUBBLE`](#max_rubble) · [`MAX_WRECKS`](#max_wrecks) · [`MeshPiece`](#meshpiece) · [`PoseSource`](#posesource) · [`PropFelling`](#propfelling) · [`PropShape`](#propshape) · [`RagdollInstance`](#ragdollinstance) · [`RagdollManager`](#ragdollmanager) · [`RagdollRig`](#ragdollrig) · [`Solid`](#solid) · [`Solids`](#solids) · [`StructureBreaker`](#structurebreaker) · [`WreckManager`](#wreckmanager) · [`breakMesh`](#breakmesh) · [`buildRagdollRig`](#buildragdollrig) · [`footOf`](#footof) · [`leanToTurn`](#leantoturn) · [`looseBody`](#loosebody) · [`stepBody`](#stepbody) · [`throwBody`](#throwbody)

## Blast

```ts
interface Blast {
  x: number;
  y: number;
  z: number;
  radius: number;
}
```

A burst that throws what is near: where, and how far it reaches, in metres.

## Breakable

```ts
interface Breakable {
  /** A blast fells it within this share of the blast's radius, seen from above. 0.8 if left out. */
  reach?: number;
  /** Drawn where it stood once it is broken: a stump, the foot of a post. */
  stump?: StaticPropInstance;
  /** Takes the prop away when it breaks, for a `stump` that replaces it, in place of laying it down. */
  gone?: boolean;
}
```

What happens to a prop that may be broken. Set it as `StaticPropInstance.breakable`.

## BridgeSpan

```ts
interface BridgeSpan {
  level: number;
  /** The middle of each end of the roadway. */
  from: readonly [number, number, number];
  to: readonly [number, number, number];
  width: number;
  thickness: number;
  prop: StaticPropInstance;
}
```

A bridge as it stands: its deck, and the prop that draws it.

## BrokenMesh

```ts
interface BrokenMesh {
  geometry: UnitMeshGeometry;
  pieces: MeshPiece[];
}
```

## BrokenStructure

```ts
interface BrokenStructure {
  /** Names the broken mesh to `renderer.setDebris`. */
  source: number;
  pieces: readonly MeshPiece[];
  /** Where the origin of its mesh stood. */
  x: number;
  y: number;
  z: number;
  yaw: number;
  /** A tilt after the yaw, as in `StaticPropInstance`. */
  turn?: readonly [number, number, number, number];
  scale: readonly [number, number, number];
  primary: [number, number, number];
  accent: [number, number, number];
  /** As in `StaticPropInstance`. */
  emissiveBoost?: number;
}
```

A building as it stood, and the pieces its mesh breaks into.

## CollapseManager

```ts
class CollapseManager {
  constructor(private readonly breaker: StructureBreaker);
  /** Forgets the rubble: call it when another battle starts or loads, before or after `noteStructures`. */
  clear(): void;
  /** Pieces falling or lying about. */
  get count(): number;
  /**
   * Takes the boxes given to `renderer.uploadObstacles`, after that call and whenever they change. The
   * mesh of a new kind of building is broken up here, which takes about 2 ms per 1,000 triangles, once.
   */
  noteStructures(boxes: Float32Array): void;
  /**
   * Takes the bridges that stand, as `DeckScene.spans` has them, after `renderer.setDecks` and whenever
   * they change. The wreckage of one that stands again is cleared away.
   */
  noteBridges(spans: readonly BridgeSpan[]): void;
  /** Throws the pieces near a blast, such as `particles.blasts`. */
  throwBy(blasts: readonly Blast[]): void;
  /**
   * Starts the collapses the simulation's effects tell of, moves the pieces on by `dtSec`, and returns
   * what to pass to `renderer.setDebris`. Pieces land on each other, and with `solids` on whatever else
   * is in them too. With the height of the `water`, what falls into it splashes and sinks slowly.
   */
  step(
    dtSec: number, vfx: Float32Array, vfxCount: number, ground: GroundHeight, particles?: VisualParticleSystem,
    solids: Solids = this.ownSolids, water: number | null = null,
  ): readonly DebrisInstance[];
}
```

Watches the structure and obstacle boxes the renderer draws, and the bridges. One that vanishes as an explosion goes
off in its middle (for a bridge, anywhere along it) has been destroyed, and falls down in pieces; one
that vanishes without is only hidden by the Fog of War, or was taken off the map.

## DeathPose

```ts
interface DeathPose {
  rig: RagdollRig;
  /** World matrices of the nodes in the model's own space, as `computeNodeWorldMatrices` writes them. */
  nodeWorlds: Float32Array;
  /** Joint matrices of the same pose, as `computeGpuJointMatrices` writes them. */
  joints: Float32Array;
}
```

How a unit was drawn when it died.

## DebrisInstance

```ts
interface DebrisInstance extends StaticPropInstance {
  piece: number;
}
```

One piece to draw. It is placed as a prop would be, `meshId` being the broken mesh.

## FallenUnit

```ts
interface FallenUnit {
  meshId: number;
  tag: number;
  flags: number;
  hpFrac: number;
  recoil: number;
  x: number;
  y: number;
  z: number;
  yaw: number;
  sx: number;
  sy: number;
  sz: number;
  r: number;
  g: number;
  b: number;
  ar: number;
  ag: number;
  ab: number;
  leanX: number;
  leanZ: number;
}
```

The unit that died. `flags`, `hpFrac` and `recoil` are as in the render stream.

## GroundHeight

```ts
type GroundHeight = (x: number, z: number) => number;
```

## LooseBody

```ts
interface LooseBody {
  /** Its middle. */
  x: number;
  y: number;
  z: number;
  /** Half its size along its own axes. */
  readonly hx: number;
  readonly hy: number;
  readonly hz: number;
  /** Share of its size that is in the way of other bodies: less than 1 for rubble, whose box is part air. */
  firm: number;
  /** How it lies: unit quaternion. */
  readonly turn: [number, number, number, number];
  /** Metres per second, and radians per second about each world axis. */
  vx: number;
  vy: number;
  vz: number;
  wx: number;
  wy: number;
  wz: number;
  /** Lies still, and costs next to nothing until something moves it or the ground under it. */
  resting: boolean;
  /** Seconds it has hardly moved. */
  still: number;
  /** Seconds it has touched the ground. */
  grounded: number;
  /** Height of the ground under it when it came to rest. */
  restedOn: number;
}
```

## MAX_FALLING

```ts
const MAX_FALLING = 96
```

Most props falling at the same moment. Further ones wait their turn.

## MAX_RUBBLE

```ts
const MAX_RUBBLE = 640
```

Most pieces lying about; the oldest make way.

## MAX_WRECKS

```ts
const MAX_WRECKS = 256
```

## MeshPiece

```ts
interface MeshPiece {
  /** Middle and size of its box, in the mesh's own coordinates. */
  centre: [number, number, number];
  size: [number, number, number];
  /** What to draw of it, for each range of the mesh it was broken from that has a share in it. */
  draws: Array<IndexRange & { range: number }>;
}
```

## PoseSource

```ts
type PoseSource = (unit: FallenUnit) => DeathPose | null;
```

## PropFelling

```ts
class PropFelling {
  constructor(private readonly shapeOf: (meshId: number) => PropShape | null);
  /** Takes the props the renderer draws. Broken ones among them stay broken. */
  setProps(props: readonly StaticPropInstance[]): void;
  /** Stands everything up again, as when another battle starts. */
  reset(): StaticPropInstance[];
  /** How `prop` is drawn: itself while it stands, null once it is gone. */
  drawn(prop: StaticPropInstance): StaticPropInstance | null;
  /** The stumps of what has broken, if they changed since the last call. */
  takeStumps(): StaticPropInstance[] | null;
  /** Props on their way down, or waiting to be. */
  get fallingCount(): number;
  /** Props that have broken, falling ones included. */
  get brokenCount(): number;
  /** Fells what the blasts reach, away from each. Pass `particles.blasts`. */
  topple(blasts: readonly Blast[], ground: GroundHeight): void;
  /**
   * Knocks over what the heavy vehicles among the units drive into: those that move, stand on the ground
   * and are at least 1.6 m wide. `units` are the simulation's render records.
   */
  crush(units: Float32Array, count: number, ground: GroundHeight, stride = RENDER_UNIT_STRIDE_FLOATS): void;
  /** Moves the falling props on, and returns those whose `drawn` has changed. */
  step(dtSec: number, particles?: VisualParticleSystem): readonly StaticPropInstance[];
}
```

Keeps the breakable props in a grid, fells those a blast or a vehicle reaches, and says how each is to
be drawn. A fallen prop stays as it came to lie until `reset` or `setProps` with new objects.

## PropShape

```ts
interface PropShape {
  foot: readonly [number, number, number];
  height: number;
  radius: number;
}
```

The size of a prop's mesh in its own units: where its foot is, how tall and how wide it is.

## RagdollInstance

```ts
interface RagdollInstance {
  slot: number;
  meshId: number;
  primary: [number, number, number];
  accent: [number, number, number];
  hpFrac: number;
  /** World position of it, for the distance to the camera. */
  x: number;
  y: number;
  z: number;
}
```

One ragdoll to draw: its joint matrices are slot `slot` of the palette.

## RagdollManager

```ts
class RagdollManager {
  /** Joint matrices, `RAGDOLL_SLOT_FLOATS` a slot. */
  palette: Float32Array<ArrayBuffer>;
  /** Slots whose matrices changed since the drawing last took them. */
  readonly dirty: Set<number>;
  readonly instances: RagdollInstance[];
  /** `pose` gives how a unit was drawn when it died, or null if it cannot be a ragdoll. */
  constructor(private readonly pose: PoseSource);
  /**
   * At most `moving` ragdolls move at once, each within `distance` metres of the camera when it dies. As
   * many still corpses are kept again. 0 turns ragdolls off. A change drops those there are.
   */
  setLimits(moving: number, distance: number): void;
  /** Where the camera is. */
  setViewpoint(eye: ArrayLike<number>): void;
  get count(): number;
  /** How many still move or may move. */
  get moving(): number;
  clear(): void;
  /**
   * Makes a ragdoll of a unit that died, with the speed and spin of `push`. False if it cannot be one or
   * the limits are reached. It lives `life` seconds, sinking in the last `sinkWindow`.
   */
  spawn(unit: FallenUnit, push: LooseBody, life: number, sinkWindow: number): boolean;
  throwBy(blast: Blast, random: () => number): void;
  step(dt: number, ground?: GroundHeight, solids?: Solids): void;
}
```

The ragdolls of a battlefield. It takes the deaths `WreckManager` offers it (`setRagdolls`), moves them,
and holds their joint matrices for drawing. Beyond its limits it turns a death down, which leaves it to
the wreck as before.

## RagdollRig

```ts
interface RagdollRig {
  /** Node of each particle; `HEAD_TOP` repeats the head. */
  readonly nodes: readonly number[];
  /** For each skin joint, the frame (0..10) that moves it. */
  readonly drivers: Uint8Array;
  /** Takes the model's node positions to the space the joint matrices end in: minus this, over `span`. */
  readonly offset: readonly [number, number, number];
  readonly span: number;
}
```

What a skeleton needs to be a ragdoll: which nodes are its joints.

## Solid

```ts
interface Solid {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly hx: number;
  readonly hy: number;
  readonly hz: number;
  /** Its own axes in the world: nine numbers, its x axis first. */
  readonly axes: Float64Array;
  /** No corner is further from its middle than this. */
  readonly radius: number;
  /** The body lying there, or null for a building. */
  readonly body: LooseBody | null;
  /** The last search that found it, as it is listed in every cell it reaches into. */
  seen: number;
}
```

A box that stays where it is.

## Solids

```ts
class Solids {
  /** Forgets the bodies: call it along with `clear` of whatever tracks them here. */
  clear(): void;
  /** Takes the boxes given to `renderer.uploadObstacles`, whenever they change. */
  setBuildings(boxes: Float32Array): void;
  /** Takes the roadways of the bridges that stand, whenever they change. */
  setSlabs(slabs: readonly Pick<LooseBody, 'x' | 'y' | 'z' | 'hx' | 'hy' | 'hz' | 'turn'>[]): void;
  /** Call it after `stepBody` for a body others may land on: it is in the way while it lies still. */
  track(body: LooseBody): void;
  /** Call it for a tracked body that is gone. What lay on it falls. */
  remove(body: LooseBody): void;
  /** Lists in `out` what may be within `reach` of the point across the ground. */
  near(x: number, z: number, reach: number, out: Solid[]): Solid[];
}
```

The buildings and resting bodies of a battlefield, by where they are. Share one between
`WreckManager.step` and `CollapseManager.step`, so that wrecks lie on rubble and rubble on wrecks.

## StructureBreaker

```ts
interface StructureBreaker {
  breakStructure(box: ArrayLike<number>): BrokenStructure | null;
  /** The pieces of a prop's mesh, for bridges and for the props that stand for obstacles. */
  breakProp?(prop: StaticPropInstance): BrokenStructure | null;
  /** The props that draw the obstacle of this index, in place of its box. */
  obstacleProps?(index: number): readonly StaticPropInstance[];
}
```

What `CollapseManager` asks of the renderer.

## WreckManager

```ts
class WreckManager {
  constructor(maxWrecks = MAX_WRECKS);
  /**
   * Names the units whose wrecks fall on their side in place of staying upright, such as walking machines,
   * by the mesh ids in the unit stream: 16 and up for your own models. Soldiers always do.
   */
  setToppling(meshIds: Iterable<number>): void;
  /**
   * Soldiers whose death `ragdolls` takes fall as ragdolls and leave no wreck. It is moved, thrown and
   * cleared along with the wrecks. Null (the default) turns this off.
   */
  setRagdolls(ragdolls: RagdollManager | null): void;
  /** Clears tracked units and active wrecks (call on battle reset or snapshot reload). */
  clear(): void;
  /**
   * Reports the slot tags of units that died, such as a frame packet's `deaths`, before the
   * `ingestUnits` of the tick they are missing from. Pass an empty list when none did.
   */
  noteDeaths(tags: ArrayLike<number>): void;
  /** Number of active corpses & burning wrecks currently on the battlefield. */
  get count(): number;
  /** Latest `StaticPropInstance[]` list ready for `renderer.setWrecks(...)`. */
  get instances(): readonly StaticPropInstance[];
  /**
   * Observes the current simulation tick's unit buffer. A unit of the previous consecutive tick that
   * `noteDeaths` listed (or, without any list, that vanished) becomes a fading corpse (infantry) or
   * burning wreck (vehicle/air).
   */
  ingestUnits(
    tick: number,
    units: Float32Array,
    unitCount: number,
    stride = RENDER_UNIT_STRIDE_FLOATS,
  ): void;
  /**
   * Throws every wreck and body near a blast, such as `particles.blasts`. Call it after `ingestUnits`, so
   * that what just died is thrown by what killed it, and before `step`. Aircraft on their way down are not
   * thrown, so that they land where the simulation has them crash (`ArchetypeDef.crash_damage`).
   */
  throwBy(blasts: readonly Blast[]): void;
  /**
   * Advances active corpses & wrecks by `dtSec`, emits rising dark smoke plumes from burning
   * vehicle wrecks, and rebuilds `instances`. With `ground` they fall, tumble and come to rest on it;
   * without, each lies where its unit died. With `solids` they do not pass through what is in them.
   */
  step(dtSec: number, particles?: VisualParticleSystem, ground?: GroundHeight, solids?: Solids): readonly StaticPropInstance[];
}
```

Watches the live unit stream by stable 16-bit slot tag, spawns darkened fading corpses
for fallen infantry and smoking charred wrecks for destroyed vehicles/aircraft, and sinks them
cleanly into the terrain as they expire.

Call `noteDeaths` with the simulation's death list: a unit also leaves the stream when the Fog of
War hides it, so only a listed one leaves a wreck. A host that never calls it (a simulation build
without `bf_drain_deaths`) gets a wreck for every unit that leaves the stream.

## breakMesh

```ts
function breakMesh(
  geometry: UnitMeshGeometry,
  scale: readonly [number, number, number],
  count: number,
  ranges: readonly IndexRange[] = [{ firstIndex: 0, indexCount: geometry.indices.length }],
): BrokenMesh
```

Cuts `geometry` into at most `count` pieces. `scale` is the size it is drawn at, so that cuts go
across what is long in the world. Walls have no thickness, so each piece also gets its inner side.

## buildRagdollRig

```ts
function buildRagdollRig(asset: Rig): RagdollRig | null
```

Builds the ragdoll of a humanoid skeleton, or null if it is not one: it needs named hands, feet and a
head, each hand and foot two bones below the shoulder or hip it hangs from.

## footOf

```ts
function footOf(b: LooseBody): [number, number, number]
```

Where the middle of its underside is: the origin of a unit's mesh.

## leanToTurn

```ts
function leanToTurn(leanX: number, leanZ: number): [number, number, number, number]
```

The shortest turn that takes straight up to the up vector with this world x and z (`tip_over` in WGSL).

## looseBody

```ts
function looseBody(
  x: number, y: number, z: number,
  sx: number, sy: number, sz: number,
  turn: readonly [number, number, number, number],
): LooseBody
```

A body of this size with its middle at the point, about to fall.

## stepBody

```ts
function stepBody(b: LooseBody, dt: number, ground: GroundHeight, solids?: Solids): void
```

Moves a body on by `dt` seconds. With `solids` it does not pass through what is in them.

## throwBody

```ts
function throwBody(b: LooseBody, blast: Blast, random: () => number, heft = 1): void
```

Throws a body away from a blast and sets it spinning: light ones far, a tank hardly off the ground.
`random` gives numbers from 0 to 1. `heft` is how many times heavier it is than its size says.
