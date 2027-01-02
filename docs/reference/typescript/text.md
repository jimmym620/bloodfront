<!-- Written by scripts/gen-reference.ts from the source. Do not edit. -->

# Text in the world

From `import ... from 'bloodfront'`. [All subjects](../README.md).

[`LabelOptions`](#labeloptions) · [`PopupOptions`](#popupoptions) · [`TextHandle`](#texthandle) · [`TextStyle`](#textstyle) · [`WorldText`](#worldtext)

## LabelOptions

```ts
interface LabelOptions extends TextStyle {
  /** A place in the world; `unit` instead follows a unit. */
  at?: ShapePoint;
  /** A unit's entity id, as `sim.selectedIds` and the HUD give it. */
  unit?: bigint;
  /** Metres from `at` or from the unit's place. A unit label without one stands just over the unit. */
  offset?: ShapePoint;
}
```

## PopupOptions

```ts
interface PopupOptions extends TextStyle {
  at: ShapePoint;
  /** Metres it rises over its life. */
  rise?: number;
  seconds?: number;
  /** Size over its life, as up to four or more evenly spaced factors: `[0.6, 1.4, 1, 1]` pops up and settles. */
  scale?: readonly number[];
}
```

## TextHandle

```ts
interface TextHandle {
  /** Changes the text, and the options given; the others stay. */
  set(text: string, options?: LabelOptions): void;
  remove(): void;
}
```

## TextStyle

```ts
interface TextStyle {
  /** Height of the font, in `sizeIn`. 14 pixels by default. */
  size?: number;
  /** `'pixels'` (CSS pixels, the default) keeps its size on screen; `'metres'` shrinks with distance. */
  sizeIn?: 'metres' | 'pixels';
  color?: ShapeColor;
  /** The outline's colour, or `false` for none. Dark by default. */
  outline?: ShapeColor | false;
  /** Metres from the camera beyond which it is not drawn. */
  maxDistance?: number;
  /** What terrain, units and buildings in front of its anchor do to it. */
  occluded?: 'hide' | 'fade' | 'show';
  /** A CSS font family list. Load web fonts first: a glyph is drawn once and kept. */
  font?: string;
  /** A CSS font weight. */
  weight?: string | number;
}
```

## WorldText

```ts
class WorldText {
  constructor(
    private readonly device: GPUDevice,
    private readonly format: GPUTextureFormat,
    rasterize: Rasterize | null = null,
  );
  /** Labels and popups alive. */
  get count(): number;
  /** A line of text that stays until it is removed, or until its unit dies. */
  label(text: string, options: LabelOptions): TextHandle;
  /** A short-lived line that rises from `at` and fades, such as a damage number. */
  popup(text: string, options: PopupOptions): void;
  /** Removes the labels of units that died, by the slot tags `sim.drainDeaths` gives. */
  noteDeaths(tags: Uint32Array): void;
  /** Removes everything, as when another battle is loaded. */
  clear(): void;
  /**
   * Finds the units that labels follow among the render units just uploaded. A unit that is not there,
   * hidden by the fog, hides its label. `changed` says that the units differ from the last call's.
   */
  trackUnits(units: Float32Array, count: number, stride: number, changed: boolean): void;
  /**
   * Draws the text into `pass`, over the finished picture already in it. Returns the draw calls made.
   */
  draw(pass: GPURenderPassEncoder, view: TextView): number;
  /** Whether `draw` would draw anything; false costs nothing. */
  get active(): boolean;
  destroy(): void;
}
```

Names over units, damage numbers and labels on the map: `game.text`.
