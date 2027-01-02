<!-- Written by scripts/gen-reference.ts from the source. Do not edit. -->

# Painted ground, water and bridges

From `import ... from 'bloodfront'`. [All subjects](../README.md).

[`DEFAULT_GROUND_LAYERS`](#default_ground_layers) · [`DeckMaterial`](#deckmaterial) · [`DeckMaterials`](#deckmaterials) · [`GroundArea`](#groundarea) · [`GroundBrush`](#groundbrush) · [`GroundLayer`](#groundlayer) · [`GroundPaint`](#groundpaint) · [`GroundScarOptions`](#groundscaroptions) · [`GroundScars`](#groundscars) · [`GroundSnapshot`](#groundsnapshot) · [`MAX_GROUND_LAYERS`](#max_ground_layers) · [`MapDeck`](#mapdeck) · [`MapLayers`](#maplayers) · [`MapPiers`](#mappiers) · [`NO_LAYERS`](#no_layers) · [`bridgeLevelAt`](#bridgelevelat) · [`decodeLayers`](#decodelayers) · [`inTunnel`](#intunnel) · [`pickBridge`](#pickbridge)

## DEFAULT_GROUND_LAYERS

```ts
const DEFAULT_GROUND_LAYERS: readonly GroundLayer[]
```

Plain-colour layers, so that painting works with no art at all.

## DeckMaterial

```ts
interface DeckMaterial {
  albedo: string | Uint8Array;
  /** glTF-style normal map (green up). */
  normal?: string | Uint8Array;
  /** Ambient occlusion, roughness and metalness in red, green and blue, as Poly Haven's `arm` and glTF have them. */
  orm?: string | Uint8Array;
  /** Metres one copy of the pictures covers, 3 if left out. */
  tileSize?: number;
}
```

Pictures for a surface of the built-in bridges and tunnel portals, by URL or as file bytes.

## DeckMaterials

```ts
interface DeckMaterials {
  /** The roadway. */
  road?: DeckMaterial;
  /** Kerbs, sides, underside, piers and portals. */
  concrete?: DeckMaterial;
}
```

For `renderer.setDeckMaterials`. A surface left out keeps its plain colour.

## GroundArea

```ts
interface GroundArea {
  x0: number;
  z0: number;
  x1: number;
  z1: number;
}
```

A rectangle of world metres, `x0 <= x1`, `z0 <= z1`.

## GroundBrush

```ts
interface GroundBrush {
  x: number;
  z: number;
  radius: number;
  /** How far one call moves the ground to the layer, 0..1. */
  strength?: number;
  /** Share of the radius over which the brush fades out, 0 (hard edge) to 1. */
  falloff?: number;
}
```

## GroundLayer

```ts
interface GroundLayer {
  /** What `paint` and saved paint know the layer by. */
  name: string;
  /** The colour picture, by URL or as file bytes (PNG, JPEG...). Without one the layer is `color`. */
  albedo?: string | Uint8Array;
  /** glTF-style normal map (green up). */
  normal?: string | Uint8Array;
  /** Roughness in the green channel, as in a glTF metallic-roughness map; a grey picture works too. */
  roughness?: string | Uint8Array;
  /** Plain colour in sRGB, 0..1, shown with the engine's own detail. Ignored with `albedo`. */
  color?: GroundColor;
  /** Metres one copy of the pictures covers. */
  tileSize?: number;
  /** Multiplies the colour, 0..1 per channel. */
  tint?: GroundColor;
  /** Roughness without a roughness picture, 0 (mirror) to 1 (matte). */
  roughnessValue?: number;
  /** How much of the natural ground's small bumps stay under this layer, 0..1. */
  bumps?: number;
  /** The engine's detail on a plain colour: size of its patches in metres, how strongly they show, and how deep the grit is. */
  detail?: { grain?: number; contrast?: number; relief?: number };
}
```

## GroundPaint

```ts
class GroundPaint {
  /** Weights of layers 0 to 3 and of 4 to 7, four bytes a texel; the rest of 255 is natural ground. */
  planes: [Uint8Array, Uint8Array];
  /** Texels across and down. */
  width: number;
  depth: number;
  texel: number;
  map: GroundMap | null;
  layers: readonly GroundLayer[];
  /** What `loadArt` returned for `layers`, until the renderer takes it. */
  art: unknown;
  /** Go up when the grid or the layers are replaced. */
  mapVersion: number;
  layersVersion: number;
  constructor(private readonly loadArt: GroundArtLoader | null = null, private readonly freeArt: (art: unknown) => void = () => {});
  /** Whether any paint shows. */
  get active(): boolean;
  /** The renderer calls this with each terrain it is given. Paint stays for the same ground and is dropped for another. */
  setMap(map: GroundMap): void;
  /**
   * Replaces the layers. Paint follows its layer by name, and paint of a layer that is gone is dropped.
   * Await this before painting with the new names.
   */
  async setLayers(layers: readonly GroundLayer[]): Promise<void>;
  /** Blends `layer`, a name or an index, over the ground under the brush. */
  paint(brush: GroundBrush & { layer: string | number }): void;
  /** Brings back the natural ground under the brush. */
  erase(brush: GroundBrush): void;
  /** Paints the whole map with one layer, or with `null` brings back the natural ground everywhere. */
  fill(layer: string | number | null): void;
  /** Whether any of the ground is painted with this layer. */
  isUsed(layer: string): boolean;
  /** What is painted at a world point, strongest first; the weights add up to 1 at most. Empty on natural ground. */
  sample(x: number, z: number): Array<{ layer: string; weight: number }>;
  /** The paint of the texels that touch `area`, e.g. a brush's square before it paints. */
  snapshot(area?: GroundArea): GroundSnapshot;
  restore(snapshot: GroundSnapshot): void;
  /**
   * The paint as a file: "BFGP", version, texel grid and place, layer names, then each layer's weights
   * run-length encoded as (count, value) byte pairs behind their byte length.
   */
  save(): Uint8Array;
  /** Replaces all paint with a file of `save`. Throws, and changes nothing, if the file does not fit this map and its layers. */
  load(bytes: Uint8Array): void;
  /** The texels changed since the last call. */
  takeDirty(): TexelRect | null;
}
```

Layers painted on the ground, for looks only: `game.ground`.

## GroundScarOptions

```ts
interface GroundScarOptions {
  /** Name of the ground layer that shelled ground turns into. `mud` if left out, which the engine's layers have. */
  layer?: string;
  /** How far one blast at its centre moves the ground to that layer, 0 to 1. 0.45 if left out. */
  strength?: number;
  /** Radius of the scar as a share of the blast's. 0.65 if left out. */
  reach?: number;
}
```

What `GroundScars` paints.

## GroundScars

```ts
class GroundScars {
  constructor(private readonly ground: GroundPaint, private readonly options: GroundScarOptions = {});
  /** Takes the blasts of a frame, such as `particles.blasts`: those near the ground will scar it. */
  note(blasts: readonly Blast[], height: GroundHeight): void;
  /**
   * Paints one of the waiting blasts: call it once a frame. One at a time keeps what is sent to the GPU
   * to the ground around it.
   */
  step(): void;
  /** Takes the scars away, as when another battle starts. Paint of the game's own over them goes too. */
  clear(): void;
}
```

## GroundSnapshot

```ts
interface GroundSnapshot extends TexelRect {
  /** Which map and layers it was taken from. */
  readonly key: string;
  /** Eight weights a texel. */
  data: Uint8Array;
}
```

The paint of one rectangle, to put back with `restore`.

## MAX_GROUND_LAYERS

```ts
const MAX_GROUND_LAYERS = 8
```

## MapDeck

```ts
interface MapDeck {
  from: Vec3;
  to: Vec3;
  width: number;
  thickness: number;
  /** Clear height inside a tunnel; 0 for a bridge. */
  headroom: number;
  /** The game's own mesh (see `decks.ts`), or 0 for the built-in one. */
  mesh: number;
  /** False once it has been destroyed. */
  standing: boolean;
  /** Whether `from` and `to` meet the ground, rather than another deck. */
  open: readonly [boolean, boolean];
  /** No rows for a tunnel. */
  piers: MapPiers;
}
```

A bridge or tunnel, as `Deck` of `engine/ground/deck.blood`.

## MapLayers

```ts
interface MapLayers {
  /** Height of the water's surface, or `null` when the simulation has none and the theme may draw its own. */
  water: number | null;
  /** The deck of level `n` is `decks[n - 1]`; level 0 is the ground. */
  decks: readonly MapDeck[];
}
```

## MapPiers

```ts
interface MapPiers {
  /** Rows along the bridge: the first `first` metres from `from`, each next one `spacing` further. */
  rows: number;
  first: number;
  spacing: number;
  /** Columns in a row, the outer two `reach` metres to either side of the middle. */
  columns: number;
  reach: number;
  /** A column's size across the bridge, and along it. */
  width: number;
  depth: number;
}
```

Where the columns under a bridge stand, as `Piers` of `engine/ground/deck.blood` lays them out.

## NO_LAYERS

```ts
const NO_LAYERS: MapLayers
```

## bridgeLevelAt

```ts
function bridgeLevelAt(decks: readonly MapDeck[], point: Readonly<Vec3>): number
```

The level of the bridge whose roadway `point` lies on, or 0.

## decodeLayers

```ts
function decodeLayers(floats: Float32Array): MapLayers
```

Reads what `write_layers` of `engine/render/layers.blood` wrote.

## inTunnel

```ts
function inTunnel(decks: readonly MapDeck[], x: number, y: number, z: number): boolean
```

Whether `(x, y, z)` is inside a tunnel.

## pickBridge

```ts
function pickBridge(decks: readonly MapDeck[], origin: Readonly<Vec3>, dir: Readonly<Vec3>): Vec3 | null
```

Where a ray first meets a bridge, as the point of its roadway over or under there, or `null`.
