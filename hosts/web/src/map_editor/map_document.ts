// What a map file holds. It is one JSON document: the sections `engine/sim/loader.blood` reads (`data`
// here, at the top level of the file) next to `map`, so that a game can read its rules and its map from
// the same file. Large grids are base64 inside it.

import { type GroundLayer } from '../ground_paint';
import { type Weather } from '../weather';

export const MAP_VERSION = 1;

/** Unique within one map, and never used again after its object is deleted. */
export type ObjectId = string;
export type Vec3 = readonly [x: number, y: number, z: number];

export interface MapTerrain {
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

/**
 * A byte for every grid point, row by row along x: its movement cost (0 closes it) and the percent of
 * damage units on foot shrug off there. `untouched` is what ground nobody has changed holds.
 */
export const CELL_GRIDS = { cost: { untouched: 1, most: 255 }, cover: { untouched: 0, most: 100 } } as const;
export type CellGridKey = keyof typeof CELL_GRIDS;
export const CELL_GRID_KEYS = Object.keys(CELL_GRIDS) as readonly CellGridKey[];

/** The grid `key` of a map whether or not the map keeps one. Not to be changed. */
export function cellGrid(doc: MapDocument, key: CellGridKey): Uint8Array {
  return doc[key] ?? new Uint8Array(doc.terrain.width * doc.terrain.depth).fill(CELL_GRIDS[key].untouched);
}

/** `doc` with `grid` as its `key`. A map keeps no grid that says nothing, so that it reads as before. */
export function withCellGrid(doc: MapDocument, key: CellGridKey, grid: Uint8Array | undefined): MapDocument {
  const { [key]: _old, ...others } = doc;
  return grid?.some((v) => v !== CELL_GRIDS[key].untouched) ? { ...others, [key]: grid } : others;
}

export interface MapUnit {
  kind: 'unit';
  id: ObjectId;
  /** By name, so that reordering `data.archetypes` breaks nothing. */
  archetype: string;
  faction: string;
  x: number;
  z: number;
  /** Radians. */
  yaw: number;
}

export interface MapStructure {
  kind: 'structure';
  id: ObjectId;
  structure: string;
  faction: string;
  x: number;
  z: number;
}

/** A box that blocks movement, sight and shells, standing on the ground. */
export interface MapObstacle {
  kind: 'obstacle';
  id: ObjectId;
  x: number;
  z: number;
  size: Vec3;
  /** Left out, nothing can destroy it. The rest says what it leaves when it falls. */
  maxHealth?: number;
  rubbleCover?: number;
  rubbleCost?: number;
  collapseDamage?: number;
}

/** A model that is only drawn. */
export interface MapProp {
  kind: 'prop';
  id: ObjectId;
  /** Key of the game's asset list. */
  model: string;
  x: number;
  /** Metres above the ground. */
  lift: number;
  z: number;
  yaw: number;
  scale: number;
}

/** A bridge or a tunnel. Several that share an end make a bend or a fork. */
export interface MapDeck {
  kind: 'bridge' | 'tunnel';
  id: ObjectId;
  from: Vec3;
  to: Vec3;
  width: number;
  /** Bridges: how thick the slab is. */
  thickness: number;
  /** Tunnels: from floor to ceiling. 0 for a bridge. */
  headroom: number;
  /** 0 for one that nothing can destroy. */
  maxHealth: number;
  /** Key of the game's asset list, or `null` for the engine's own look. */
  model: string | null;
}

/** Ground that changes hands when one faction alone stands on it, and pays whoever holds it. It starts uncaptured by anyone new. */
export interface MapCapturePoint {
  kind: 'capture_point';
  id: ObjectId;
  x: number;
  z: number;
  radius: number;
  /** Faction name, or `null` for none. */
  owner: string | null;
  /** How much of a capture is made in a second; 1 takes it. */
  captureRate: number;
  /** Resource name, or `null` for one that pays none. */
  resource: string | null;
  /** Of `resource`, a second. */
  income: number;
  /** A second. */
  victoryPoints: number;
}

/** A deposit that the units standing on it empty. */
export interface MapResourceNode {
  kind: 'resource_node';
  id: ObjectId;
  x: number;
  z: number;
  radius: number;
  resource: string;
  /** What is left in it. */
  amount: number;
  /** What one unit takes a second. */
  harvest: number;
}

export type MapObject = MapUnit | MapStructure | MapObstacle | MapProp | MapDeck | MapCapturePoint | MapResourceNode;

/** The fields of `T`, one kind at a time, without `K`. `Omit` of the union would keep only what all share. */
export type ObjectWithout<K extends string, T = MapObject> = T extends MapObject ? Omit<T, K> : never;

export type ObjectFieldType = 'text' | 'text_or_null' | 'number' | 'vec3';
const AT = { x: 'number', z: 'number' } as const;
const DECK = { from: 'vec3', to: 'vec3', width: 'number', thickness: 'number', headroom: 'number', maxHealth: 'number', model: 'text_or_null' } as const;
/** The fields of each kind besides `kind` and `id`, in the order a file keeps them. */
export const OBJECT_FIELDS: Record<MapObject['kind'], Readonly<Record<string, ObjectFieldType>>> = {
  unit: { archetype: 'text', faction: 'text', ...AT, yaw: 'number' },
  structure: { structure: 'text', faction: 'text', ...AT },
  obstacle: { ...AT, size: 'vec3' },
  prop: { model: 'text', x: 'number', lift: 'number', z: 'number', yaw: 'number', scale: 'number' },
  bridge: DECK,
  tunnel: DECK,
  capture_point: {
    ...AT, radius: 'number', owner: 'text_or_null', captureRate: 'number', resource: 'text_or_null', income: 'number', victoryPoints: 'number',
  },
  resource_node: { ...AT, radius: 'number', resource: 'text', amount: 'number', harvest: 'number' },
};

export interface MapEnvironment {
  /** 0 to 24, or `null` for the theme's fixed sun. */
  hours: number | null;
  weather: Weather;
}

/** One entry of a data section, with the loader's own field names. */
export type DataEntry = Record<string, unknown> & { name: string };
export const DATA_SECTIONS = ['armors', 'weapons', 'archetypes', 'factions', 'resources', 'techs', 'structures'] as const;
export type DataSection = (typeof DATA_SECTIONS)[number];
export type MapData = Record<DataSection, readonly DataEntry[]>;

/** A file the map brings along, so that it can be passed on as one file. */
export interface MapFile {
  /** What objects name; unique among the map's own and the game's. */
  key: string;
  name: string;
  kind: 'model' | 'texture';
  bytes: Uint8Array;
}

/** Never changed in place: an edit makes a new document that shares what it did not touch. */
export interface MapDocument {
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
