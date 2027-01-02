// What the editor's panels see of the editor: they read its state, call its methods, and draw again
// when told. Nothing here knows the DOM, and the panels know nothing of the simulation or the renderer.

import { type DataEntry, type DataSection, type MapDocument, type MapObject, type ObjectId, type ObjectWithout } from './map_document';

export type Workspace = 'map' | 'data' | 'fx' | 'rigging';

export type ToolId =
  | 'select' | 'move' | 'rotate' | 'place'
  | 'raise' | 'lower' | 'flatten' | 'smooth' | 'paint'
  | 'passage' | 'water' | 'bridge' | 'tunnel' | 'sky';

export interface ToolSettings {
  /** Metres, for the terrain tools and painting. */
  radius: number;
  /** 0 to 1. */
  strength: number;
  falloff: 'soft' | 'linear' | 'flat';
  /** Metres, for Flatten; `null` takes the height where the stroke begins. */
  flattenTo: number | null;
  /** What the Passage tool gives the ground. */
  passage: 'normal' | 'slow' | 'blocked';
  /** The movement cost of slow ground, 2 to 255: how many times as dear as normal ground routes take it for. */
  slowCost: number;
  /** Name of a ground layer, or `null` to bring back the natural ground. */
  paintLayer: string | null;
  /** What Place puts down: an object without its id and place. */
  place: { kind: 'unit'; archetype: string; faction: string }
    | { kind: 'structure'; structure: string; faction: string }
    | { kind: 'obstacle'; size: readonly [number, number, number] }
    | { kind: 'prop'; model: string }
    | { kind: 'capture_point'; radius: number; owner: string | null; resource: string | null }
    | { kind: 'resource_node'; radius: number; resource: string }
    | null;
  /** For new bridges and tunnels. */
  deck: { width: number; thickness: number; headroom: number; maxHealth: number };
  /** Metres objects snap to; 0 for none. */
  snap: number;
}

export type PlayState = 'editing' | 'playing' | 'paused';

/** Something wrong with the map, at the field or object it is about. */
export interface Problem {
  /** As the loader writes it: `weapons[2].range`. */
  path: string;
  message: string;
  section?: DataSection;
  entry?: string;
  field?: string;
  object?: ObjectId;
}

export interface AssetCard {
  key: string;
  name: string;
  kind: 'model' | 'texture';
  /** "2,140 triangles", "1024 x 1024". */
  detail: string;
  /** An image URL, when there is a picture. */
  preview: string | null;
}

export interface SaveState {
  /** Whether the document differs from what was last saved. */
  dirty: boolean;
  /** `Date.now()` of each, or `null` before the first. */
  savedAt: number | null;
  autosavedAt: number | null;
}

/** What changed since the last call, so that a panel can skip what is not its own. */
export type SessionChange =
  | 'document' | 'selection' | 'tool' | 'workspace' | 'history' | 'save' | 'play' | 'assets' | 'problems' | 'cursor';

/** The fields of an object its inspector can change; `kind` and `id` never do. */
export type ObjectPatch = MapObject extends infer T ? T extends MapObject ? Partial<ObjectWithout<'kind' | 'id', T>> : never : never;

export interface EditorSession {
  readonly document: MapDocument;
  /** What the faction at `index` of the map's factions is shown in, a CSS colour. */
  factionColor(index: number): string;
  /** Calls back after each change. Returns what ends it. */
  subscribe(listener: (changes: ReadonlySet<SessionChange>) => void): () => void;

  // Files. Each answers false when the user backed out, and rejects with a message fit to show.
  readonly save: SaveState;
  newMap(options: { name: string; width: number; depth: number; cellSize: number }): Promise<boolean>;
  open(): Promise<boolean>;
  /** `as` asks for a new file even if the map has one. */
  saveFile(as?: boolean): Promise<boolean>;
  rename(name: string): void;

  // One history for the map, its data, the sky and the weather
  readonly undoLabel: string | null;
  readonly redoLabel: string | null;
  undo(): void;
  redo(): void;
  /**
   * Edits between `beginGroup` and `endGroup` undo as one: a slider while it is dragged. `cancelGroup`
   * puts back what was there before.
   */
  beginGroup(label: string): void;
  endGroup(): void;
  cancelGroup(): void;

  readonly workspace: Workspace;
  setWorkspace(workspace: Workspace): void;
  readonly tool: ToolId;
  setTool(tool: ToolId): void;
  readonly settings: Readonly<ToolSettings>;
  setSettings(patch: Partial<ToolSettings>): void;

  readonly selection: ReadonlySet<ObjectId>;
  select(ids: Iterable<ObjectId>, mode?: 'replace' | 'add' | 'toggle'): void;
  /** Changes the selected objects that have the fields. */
  updateSelected(patch: ObjectPatch): void;
  updateObject(id: ObjectId, patch: ObjectPatch): void;
  copySelected(): void;
  deleteSelected(): void;
  /** Brings the camera to an object. */
  focus(id: ObjectId): void;
  /** Shows the whole map from above. */
  resetCamera(): void;

  setWater(level: number | null): void;
  setEnvironment(patch: { hours?: number | null; weather?: Partial<MapDocument['environment']['weather']> }): void;
  /** Names and colours of the layers that can be painted, in the order they are kept. */
  readonly groundLayers: readonly { name: string; color: readonly [number, number, number] | null; picture: string | null }[];

  addData(section: DataSection, entry: DataEntry): void;
  /** `undefined` takes an optional field out. Renaming an entry also renames it wherever it is used. */
  updateData(section: DataSection, name: string, patch: Record<string, unknown>): void;
  /** Refuses while something still uses the entry, and says what. */
  removeData(section: DataSection, name: string): { removed: true } | { removed: false; usedBy: string[] };
  /** Checked after every edit, the same way the loader checks. */
  readonly problems: readonly Problem[];

  readonly assets: readonly AssetCard[];
  importAssets(files: readonly File[]): Promise<void>;
  /** Puts an asset into the map at a point of the page, as if dropped there. */
  dropAsset(key: string, clientX: number, clientY: number): void;

  readonly play: PlayState;
  /** Ticks since Play. */
  readonly tick: number;
  /** Refuses, with a message, while the map has problems. */
  start(): Promise<void>;
  /** Puts the map back exactly as it was. */
  stop(): Promise<void>;
  setPaused(paused: boolean): void;
  step(): void;
  /** How fast Play runs. */
  readonly speed: 0.5 | 1 | 2;
  setSpeed(speed: 0.5 | 1 | 2): void;

  /** Where the pointer is on the ground. */
  readonly cursor: { x: number; y: number; z: number } | null;
}
