<!-- Written by scripts/gen-reference.ts from the source. Do not edit. -->

# Maps and the map editor

From `import ... from 'bloodfront'`. [All subjects](../README.md).

[`DraftStorage`](#draftstorage) · [`EditorFiles`](#editorfiles) · [`EditorGame`](#editorgame) · [`EditorOptions`](#editoroptions) · [`MapAsset`](#mapasset) · [`MapData`](#mapdata) · [`MapDocument`](#mapdocument) · [`MapEnvironment`](#mapenvironment) · [`MapError`](#maperror) · [`MapFile`](#mapfile) · [`MapObject`](#mapobject) · [`MapTerrain`](#mapterrain) · [`attachEditor`](#attacheditor) · [`decodeMap`](#decodemap) · [`encodeMap`](#encodemap)

## DraftStorage

```ts
interface DraftStorage {
  put(draft: Draft): Promise<void>;
  delete(key: string): Promise<void>;
  all(): Promise<Draft[]>;
}
```

## EditorFiles

```ts
interface EditorFiles {
  /** Asks for a file; `null` when the user backed out. */
  open(): Promise<{ text: string; ref: FileRef } | null>;
  /**
   * Writes `text` to `ref`, or with `null` asks where (offering `suggested`). Answers what it wrote
   * to, or `null` when the user backed out.
   */
  save(text: string, ref: FileRef | null, suggested: string): Promise<FileRef | null>;
}
```

## EditorGame

```ts
type EditorGame = Pick<
  Game,
  'canvas' | 'camera' | 'sim' | 'ground' | 'guard' | 'on' | 'paused' | 'speed' | 'setPaused' | 'setSpeed' | 'step'
  | 'sampleHeight' | 'worldToClient'
> & Partial<MapHost & Pick<Game, 'hud'>>;
```

What the editor uses of `createGame`'s game.

## EditorOptions

```ts
interface EditorOptions {
  /** The FX editor and the rigging tool: elements of the page that the inspector shows. */
  slots?: { fx?: HTMLElement; rigging?: HTMLElement };
  /** Elements of the page's own HUD to show over the map while playing; the editor covers the rest. */
  playHud?: readonly HTMLElement[];
  /** Told which workspace shows, and `null` when the editor closes: to start and stop the slots. */
  onWorkspace?: (workspace: Workspace | null) => void;
  /** Where map files are read and written; the browser's by default. */
  files?: EditorFiles;
  /** Where unsaved maps are kept; IndexedDB by default, `null` for nowhere. */
  drafts?: DraftStorage | null;
}
```

## MapAsset

```ts
interface MapAsset {
  key: string;
  name: string;
  kind: 'model' | 'texture';
  url: string;
}
```

A model or a texture a map can name by its key.

## MapData

```ts
type MapData = Record<DataSection, readonly DataEntry[]>;
```

## MapDocument

```ts
interface MapDocument {
  readonly name: string;
  readonly terrain: Readonly<MapTerrain>;
  /** Height of the water's surface, or `null` for a dry map. */
  readonly water: number | null;
  readonly objects: readonly Readonly<MapObject>[];
  /** See `CELL_GRIDS`; each is left out when every cell is untouched. Base64 in the file. */
  readonly cost?: Uint8Array;
  readonly cover?: Uint8Array;
  /** What `GroundPaint.save` gave, or `null` for unpainted ground. */
  readonly paint: Uint8Array | null;
  /** Layers of the map's own; `null` for the game's. */
  readonly groundLayers: readonly GroundLayer[] | null;
  readonly environment: Readonly<MapEnvironment>;
  readonly data: MapData;
  /** Left out for none. In the file: `"assets": [ { "key", "name", "kind", "base64" } ]` of `map`. */
  readonly assets?: readonly MapFile[];
  /** Keys of the file's `map` that this version does not know, to be written back. */
  readonly mapExtra?: Readonly<Record<string, unknown>>;
  /** Top-level sections of the file that are neither data nor the map, e.g. a game's own rules. */
  readonly fileExtra?: Readonly<Record<string, unknown>>;
}
```

Never changed in place: an edit makes a new document that shares what it did not touch.

## MapEnvironment

```ts
interface MapEnvironment {
  /** 0 to 24, or `null` for the theme's fixed sun. */
  hours: number | null;
  weather: Weather;
}
```

## MapError

```ts
class MapError extends Error {
  constructor(readonly path: string, reason: string);
}
```

## MapFile

```ts
interface MapFile {
  /** What objects name; unique among the map's own and the game's. */
  key: string;
  name: string;
  kind: 'model' | 'texture';
  bytes: Uint8Array;
}
```

A file the map brings along, so that it can be passed on as one file.

## MapObject

```ts
type MapObject = MapUnit | MapStructure | MapObstacle | MapProp | MapDeck | MapCapturePoint | MapResourceNode;
```

## MapTerrain

```ts
interface MapTerrain {
  /** Grid points, not cells. */
  width: number;
  depth: number;
  /** Metres between two points. */
  cellSize: number;
  originX: number;
  originZ: number;
  /** `width * depth` metres, row by row along x. Base64 of little-endian f32 in the file. */
  heights: Float32Array;
}
```

## attachEditor

```ts
function attachEditor(game: EditorGame, options: EditorOptions = {})
```

## decodeMap

```ts
function decodeMap(source: string): MapDocument
```

Reads a whole map or throws a `MapError` that names the place: nothing is ever half read.

## encodeMap

```ts
function encodeMap(doc: MapDocument, withHeights = true): string
```

Without `heights`, a file only a running battle can read: it keeps the ground it stands on.
