// The map file, in one place, since a loader in Blood is to read it too.
//
// One JSON object. At the top level: `"bfmap": 1`, the sections `engine/sim/loader.blood` reads
// (`armors`, `weapons`, `archetypes`, `factions`, `resources`, `techs`, `structures`: arrays of entries
// with the loader's own field names) and `map`. The loaders ignore sections they do not know. Keys are
// snake_case; base64 is of raw bytes.
//
//   "map": {
//     "name": text,
//     "terrain": { "width", "depth",            grid points along x and z, 2 to 4097
//                  "cell_size", "origin_x", "origin_z",                               metres
//                  "heights": base64 }          width * depth little-endian f32 metres, row by row along x
//     "water": number | null,                   height of the surface
//     "cost": base64,                           width * depth bytes, row by row along x: movement cost, 0 closed
//     "cover": base64,                          the same, percent of damage absorbed; each left out when all 1 / 0
//     "objects": [ { "kind", "id", ... } ],     `id` is unique; `yaw` is in radians
//         unit       archetype, faction (names), x, z, yaw
//         structure  structure, faction (names), x, z
//         obstacle   x, z, size: [width, height, length]; optional max_health, rubble_cover, rubble_cost, collapse_damage
//         prop       model (asset key), x, lift, z, yaw, scale
//         bridge, tunnel   from: [x,y,z], to: [x,y,z], width, thickness, headroom, max_health,
//                          model (asset key | null)
//         capture_point    x, z, radius, owner (faction name | null), capture_rate, resource (name | null),
//                          income, victory_points; the last three rates are per second. A capture
//                          under way is not kept.
//         resource_node    x, z, radius, resource (name), amount, harvest (per unit and second)
//     "paint": base64 | null,                   a `GroundPaint.save` file ("BFGP")
//     "ground_layers": null | [ { "name", "albedo", "normal", "roughness", "color", "tile_size",
//                                 "tint", "roughness_value", "bumps", "detail" } ],
//                                               a picture is a URL, or {"base64": bytes of the image file}
//     "environment": { "hours": 0..24 | null,
//                      "weather": { "rain", "snow", "fog", "wind": [x, z], "wetness", "snow_cover" } },
//     "assets": [ { "key", "name", "kind": "model" | "texture", "base64" } ]   left out for none
//   }
//
// Keys that are not listed are kept and written back. Each data entry and map object is on its own
// line, so that a diff shows what changed.
//
// Also read: a plain loader document without a map, which gets a flat terrain, and the scenario that
// the engine's first editor exported (`editor_map`).

import { type GroundLayer, MAX_GROUND_LAYERS } from '../ground_paint';
import { base64ToBytes, bytesToBase64 } from '../net';
import { CLEAR_WEATHER, type Weather } from '../weather';
import {
  CELL_GRID_KEYS, CELL_GRIDS, type CellGridKey, DATA_SECTIONS, type DataEntry, type DataSection, type MapData,
  type MapDocument, type MapEnvironment, type MapFile, type MapObject, type MapTerrain, MAP_VERSION, OBJECT_FIELDS,
  withCellGrid,
} from './map_document';

export const MAX_TERRAIN_SIDE = 4097;
/** Metres along the longer side. */
export const MAX_TERRAIN_SPAN = 32768;
/** What a document that brings no map of its own stands on. */
export const DEFAULT_TERRAIN = { width: 129, depth: 129, cellSize: 2 };

type Json = Record<string, unknown>;
/** Property name to file key; what is not listed keeps its name. */
type Keys = Readonly<Record<string, string>>;

const TERRAIN_KEYS: Keys = { cellSize: 'cell_size', originX: 'origin_x', originZ: 'origin_z' };
export const OBJECT_KEYS: Keys = {
  maxHealth: 'max_health', captureRate: 'capture_rate', victoryPoints: 'victory_points',
  rubbleCover: 'rubble_cover', rubbleCost: 'rubble_cost', collapseDamage: 'collapse_damage',
};
const LAYER_KEYS: Keys = { tileSize: 'tile_size', roughnessValue: 'roughness_value' };
const WEATHER_KEYS: Keys = { snowCover: 'snow_cover' };
const PICTURES = ['albedo', 'normal', 'roughness'] as const;

export class MapError extends Error {
  constructor(readonly path: string, reason: string) {
    super(path ? `${path}: ${reason}` : reason);
    this.name = 'MapError';
  }
}

export function fail(path: string, reason: string): never {
  throw new MapError(path, reason);
}

export const isRecord = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v) && !ArrayBuffer.isView(v);

function record(v: unknown, path: string): Json {
  return isRecord(v) ? v : fail(path, 'expected an object');
}

function array(v: unknown, path: string): unknown[] {
  return Array.isArray(v) ? v : fail(path, 'expected an array');
}

function num(v: unknown, path: string): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fail(path, v === undefined ? 'missing' : 'expected a finite number');
}

function text(v: unknown, path: string): string {
  return typeof v === 'string' ? v : fail(path, v === undefined ? 'missing' : 'expected a string');
}

function nums(v: unknown, count: number, path: string): number[] {
  const list = array(v, path);
  if (list.length !== count) fail(path, `expected ${count} numbers`);
  return list.map((n, i) => num(n, `${path}[${i}]`));
}

/** JSON writes `NaN` and infinity as `null`, so a document must not hold them anywhere. */
function checkFinite(v: unknown, path: string): void {
  if (typeof v === 'number') num(v, path);
  else if (Array.isArray(v)) v.forEach((item, i) => checkFinite(item, `${path}[${i}]`));
  else if (isRecord(v)) for (const key in v) checkFinite(v[key], `${path}.${key}`);
}

function rename(from: Json, keys: Keys): Json {
  return Object.fromEntries(Object.entries(from).map(([key, value]) => [keys[key] ?? key, value]));
}

const flip = (keys: Keys): Keys => Object.fromEntries(Object.entries(keys).map(([a, b]) => [b, a]));

// Checks of the parts of a document. Edits use them too, so that no edit makes a map that cannot be opened.

export function checkEntry(entry: unknown, path: string): DataEntry {
  const e = record(entry, path);
  if (text(e.name, `${path}.name`) === '') fail(`${path}.name`, 'must not be empty');
  checkFinite(e, path);
  return e as DataEntry;
}

export function checkSection(entries: unknown, section: DataSection): DataEntry[] {
  const names = new Set<string>();
  return array(entries, section).map((entry, i) => {
    const e = checkEntry(entry, `${section}[${i}]`);
    if (names.has(e.name)) fail(`${section}[${i}].name`, `\`${e.name}\` is already defined`);
    names.add(e.name);
    return e;
  });
}

export function checkObject(value: unknown, path: string): MapObject {
  const o = record(value, path);
  const kind = text(o.kind, `${path}.kind`);
  const fields = Object.hasOwn(OBJECT_FIELDS, kind) ? OBJECT_FIELDS[kind as MapObject['kind']] : fail(`${path}.kind`, `unknown kind \`${kind}\``);
  if (text(o.id, `${path}.id`) === '') fail(`${path}.id`, 'must not be empty');
  for (const [key, type] of Object.entries(fields)) {
    const at = `${path}.${OBJECT_KEYS[key] ?? key}`;
    if (type === 'number') num(o[key], at);
    else if (type === 'vec3') nums(o[key], 3, at);
    else if (type !== 'text_or_null' || o[key] !== null) text(o[key], at);
  }
  checkFinite(o, path);
  return o as unknown as MapObject;
}

export function checkTerrainShape(t: Omit<MapTerrain, 'heights'>, path = 'map.terrain'): void {
  for (const side of ['width', 'depth'] as const) {
    if (!Number.isInteger(t[side]) || t[side] < 2 || t[side] > MAX_TERRAIN_SIDE) {
      fail(`${path}.${side}`, `expected a whole number from 2 to ${MAX_TERRAIN_SIDE}`);
    }
  }
  if (!(num(t.cellSize, `${path}.cell_size`) > 0)) fail(`${path}.cell_size`, 'must be positive');
  if (!(Math.max(t.width, t.depth) * t.cellSize <= MAX_TERRAIN_SPAN)) fail(`${path}.cell_size`, 'the field is too large');
  num(t.originX, `${path}.origin_x`);
  num(t.originZ, `${path}.origin_z`);
}

export function checkHeights(heights: Float32Array, path = 'map.terrain.heights'): void {
  for (let i = 0; i < heights.length; i++) {
    if (!Number.isFinite(heights[i])) fail(`${path}[${i}]`, 'expected a finite number');
  }
}

export function checkCellGrid(grid: Uint8Array, key: CellGridKey, width: number, depth: number): void {
  const path = `map.${key}`;
  if (grid.length !== width * depth) {
    fail(path, `expected ${width * depth} bytes for ${width} x ${depth} points, and there are ${grid.length}`);
  }
  const over = grid.findIndex((v) => v > CELL_GRIDS[key].most);
  if (over >= 0) fail(`${path}[${over}]`, `expected 0 to ${CELL_GRIDS[key].most}`);
}

export function checkWater(water: unknown, path = 'map.water'): number | null {
  return water === null ? null : num(water, path);
}

/** Only the header: `GroundPaint.load` checks the rest against the map and its layers, and changes nothing if it does not fit. */
export function checkPaint(paint: Uint8Array | null, path = 'map.paint'): void {
  if (paint && (paint.length < 26 || String.fromCharCode(...paint.subarray(0, 4)) !== 'BFGP' || paint[4] !== 1)) {
    fail(path, 'not a ground paint file of version 1');
  }
}

export function checkEnvironment(value: unknown, path = 'map.environment'): MapEnvironment {
  const e = record(value, path);
  const hours = e.hours === null ? null : num(e.hours, `${path}.hours`);
  if (hours !== null && (hours < 0 || hours > 24)) fail(`${path}.hours`, 'expected 0 to 24');
  const at = `${path}.weather`;
  const weather = record(e.weather, at);
  for (const key of ['rain', 'snow', 'fog', 'wetness', 'snowCover'] as const) {
    const amount = num(weather[key], `${at}.${WEATHER_KEYS[key] ?? key}`);
    if (amount < 0 || amount > 1) fail(`${at}.${WEATHER_KEYS[key] ?? key}`, 'expected 0 to 1');
  }
  nums(weather.wind, 2, `${at}.wind`);
  checkFinite(e, path);
  return e as unknown as MapEnvironment;
}

export function checkAssets(value: unknown, path = 'map.assets'): MapFile[] {
  const keys = new Set<string>();
  return array(value, path).map((item, i) => {
    const at = `${path}[${i}]`;
    const a = record(item, at);
    const key = text(a.key, `${at}.key`);
    if (key === '') fail(`${at}.key`, 'must not be empty');
    if (keys.has(key)) fail(`${at}.key`, `\`${key}\` is already defined`);
    keys.add(key);
    const kind = a.kind === 'model' || a.kind === 'texture' ? a.kind : fail(`${at}.kind`, 'expected "model" or "texture"');
    const bytes = a.bytes instanceof Uint8Array ? a.bytes : fromBase64(a.base64, `${at}.base64`);
    return { key, name: text(a.name, `${at}.name`), kind, bytes };
  });
}

function checkLayers(layers: readonly GroundLayer[], path: string): void {
  if (layers.length < 1 || layers.length > MAX_GROUND_LAYERS) fail(path, `expected 1 to ${MAX_GROUND_LAYERS} layers`);
  const names = new Set<string>();
  layers.forEach((layer, i) => {
    const name = text(layer.name, `${path}[${i}].name`);
    if (name === '') fail(`${path}[${i}].name`, 'must not be empty');
    if (names.has(name)) fail(`${path}[${i}].name`, `\`${name}\` is already defined`);
    names.add(name);
    if (layer.tileSize !== undefined && !(num(layer.tileSize, `${path}[${i}].tile_size`) > 0)) {
      fail(`${path}[${i}].tile_size`, 'must be positive');
    }
    for (const key of PICTURES) {
      if (layer[key] !== undefined && !(layer[key] instanceof Uint8Array)) text(layer[key], `${path}[${i}].${key}`);
    }
    for (const key of ['color', 'tint'] as const) if (layer[key] !== undefined) nums(layer[key], 3, `${path}[${i}].${key}`);
  });
}

// Writing

/** An array with one item a line. */
const lines = (items: readonly unknown[]): string =>
  items.length ? `[\n${items.map((item) => JSON.stringify(item)).join(',\n')}\n]` : '[]';

const block = (entries: readonly (readonly [string, string])[]): string =>
  `{\n${entries.map(([key, value]) => `${JSON.stringify(key)}: ${value}`).join(',\n')}\n}`;

const rest = (extra: Readonly<Json> | undefined): [string, string][] =>
  Object.entries(extra ?? {}).map(([key, value]) => [key, JSON.stringify(value)]);

// Every host the engine runs on is little-endian, so the bytes of the array are the file's.
const heightBytes = (heights: Float32Array): Uint8Array => new Uint8Array(heights.buffer, heights.byteOffset, heights.byteLength);

/** The keys of `table` first and in its order, whatever order an edit left the object in. */
function ordered(value: Json, table: readonly string[]): Json {
  const out: Json = {};
  for (const key of table) if (value[key] !== undefined) out[key] = value[key];
  return { ...out, ...value };
}

/** Without `heights`, a file only a running battle can read: it keeps the ground it stands on. */
export function encodeMap(doc: MapDocument, withHeights = true): string {
  const { terrain, environment } = doc;
  const { heights, ...shape } = terrain;
  const objects = doc.objects.map((o) => rename(ordered(o as unknown as Json, ['kind', 'id', ...Object.keys(OBJECT_FIELDS[o.kind])]), OBJECT_KEYS));
  const layers = doc.groundLayers?.map((layer) => {
    const out: Json = { ...layer };
    for (const key of PICTURES) {
      const picture = layer[key];
      if (picture instanceof Uint8Array) out[key] = { base64: bytesToBase64(picture) };
    }
    return rename(out, LAYER_KEYS);
  });
  const map: [string, string][] = [
    ['name', JSON.stringify(doc.name)],
    ['terrain', JSON.stringify({
      ...rename(ordered(shape as unknown as Json, ['width', 'depth', 'cellSize', 'originX', 'originZ']), TERRAIN_KEYS),
      ...(withHeights ? { heights: bytesToBase64(heightBytes(heights)) } : {}),
    })],
    ['water', JSON.stringify(doc.water)],
    ['objects', lines(objects)],
    ['paint', JSON.stringify(doc.paint && bytesToBase64(doc.paint))],
    ...CELL_GRID_KEYS.flatMap((key): [string, string][] => {
      const grid = withCellGrid(doc, key, doc[key])[key];
      return grid ? [[key, JSON.stringify(bytesToBase64(grid))]] : [];
    }),
    ['ground_layers', layers ? lines(layers) : 'null'],
    ['environment', JSON.stringify({
      ...environment,
      weather: rename(ordered(environment.weather as unknown as Json, Object.keys(CLEAR_WEATHER)), WEATHER_KEYS),
    })],
    ...(doc.assets?.length
      ? [['assets', lines(doc.assets.map(({ key, name, kind, bytes }) => ({ key, name, kind, base64: bytesToBase64(bytes) })))] as [string, string]]
      : []),
    ...rest(doc.mapExtra),
  ];
  return `${block([
    ['bfmap', String(MAP_VERSION)],
    ...DATA_SECTIONS.map((section): [string, string] => [section, lines(doc.data[section])]),
    ...rest(doc.fileExtra),
    ['map', block(map)],
  ])}\n`;
}

// Reading

function fromBase64(v: unknown, path: string): Uint8Array {
  try {
    return base64ToBytes(text(v, path));
  } catch (error) {
    if (error instanceof MapError) throw error;
    return fail(path, 'not base64');
  }
}

function readData(root: Json): MapData {
  const data = Object.fromEntries(DATA_SECTIONS.map((section) =>
    [section, checkSection(root[section] === undefined ? [] : root[section], section)])) as unknown as MapData;
  return nameRecipes(data);
}

/**
 * A recipe may give its archetype as an index. Here it is always the name, so that taking an archetype
 * out cannot make a factory train another one.
 */
export function nameRecipes(data: MapData): MapData {
  let changed = false;
  const structures = data.structures.map((structure) => {
    const recipes = structure.recipes;
    if (!Array.isArray(recipes) || !recipes.some((r) => typeof r?.archetype === 'number' && data.archetypes[r.archetype])) return structure;
    changed = true;
    return {
      ...structure,
      recipes: recipes.map((r) => typeof r?.archetype === 'number' && data.archetypes[r.archetype]
        ? { ...r, archetype: data.archetypes[r.archetype]!.name }
        : r),
    };
  });
  return changed ? { ...data, structures } : data;
}

export function flatTerrain(width: number, depth: number, cellSize: number): MapTerrain {
  const shape = { width, depth, cellSize, originX: -((width - 1) * cellSize) / 2, originZ: -((depth - 1) * cellSize) / 2 };
  checkTerrainShape(shape);
  return { ...shape, heights: new Float32Array(width * depth) };
}

export const clearEnvironment = (): MapEnvironment => ({ hours: null, weather: CLEAR_WEATHER });

function readTerrain(value: unknown): MapTerrain {
  const { heights, ...shape } = rename(record(value, 'map.terrain'), flip(TERRAIN_KEYS));
  const t = shape as unknown as Omit<MapTerrain, 'heights'>;
  checkTerrainShape(t);
  const bytes = fromBase64(heights, 'map.terrain.heights');
  if (bytes.length !== t.width * t.depth * 4) {
    fail('map.terrain.heights', `expected ${t.width * t.depth} heights for ${t.width} x ${t.depth} points, and there are ${bytes.length / 4}`);
  }
  // A fresh copy starts at offset 0, as a view of f32 has to
  const out = new Float32Array(bytes.slice().buffer);
  checkHeights(out);
  return { ...t, heights: out };
}

function readLayers(value: unknown): GroundLayer[] {
  const layers = array(value, 'map.ground_layers').map((item, i) => {
    const path = `map.ground_layers[${i}]`;
    const layer = rename(record(item, path), flip(LAYER_KEYS));
    for (const key of PICTURES) {
      const picture = layer[key];
      if (isRecord(picture)) layer[key] = fromBase64(picture.base64, `${path}.${key}.base64`);
    }
    return layer as unknown as GroundLayer;
  });
  checkLayers(layers, 'map.ground_layers');
  return layers;
}

function checkIds(objects: readonly MapObject[]): void {
  const ids = new Set<string>();
  objects.forEach((o, i) => {
    if (ids.has(o.id)) fail(`map.objects[${i}].id`, `\`${o.id}\` is already used`);
    ids.add(o.id);
  });
}

function readMap(value: unknown, data: MapData): MapDocument {
  const {
    name, terrain, water, objects, paint, cost, cover, ground_layers: layers, environment, assets, ...mapExtra
  } = record(value, 'map');
  const list = array(objects, 'map.objects').map((o, i) => checkObject(rename(record(o, `map.objects[${i}]`), flip(OBJECT_KEYS)), `map.objects[${i}]`));
  checkIds(list);
  const paintBytes = paint === null || paint === undefined ? null : fromBase64(paint, 'map.paint');
  checkPaint(paintBytes);
  let sky = clearEnvironment();
  if (environment !== undefined) {
    const e = record(environment, 'map.environment');
    const weather = { ...CLEAR_WEATHER, ...rename(e.weather === undefined ? {} : record(e.weather, 'map.environment.weather'), flip(WEATHER_KEYS)) } as Weather;
    sky = checkEnvironment({ hours: null, ...e, weather });
  }
  const doc: MapDocument = {
    name: text(name, 'map.name'),
    terrain: readTerrain(terrain),
    water: water === undefined ? null : checkWater(water),
    objects: list,
    paint: paintBytes,
    groundLayers: layers === null || layers === undefined ? null : readLayers(layers),
    environment: sky,
    data,
    ...(assets === undefined ? {} : { assets: checkAssets(assets) }),
    ...(Object.keys(mapExtra).length ? { mapExtra } : {}),
  };
  const grids = { cost, cover };
  return CELL_GRID_KEYS.reduce((out, key) => {
    if (grids[key] === null || grids[key] === undefined) return out;
    const grid = fromBase64(grids[key], `map.${key}`);
    checkCellGrid(grid, key, out.terrain.width, out.terrain.depth);
    return withCellGrid(out, key, grid);
  }, doc);
}

/** The `editor_map` that the first editor exported: heights as numbers, units by index. */
function readScenario(value: unknown, data: MapData): MapDocument {
  const m = record(value, 'editor_map');
  const shape = {
    width: num(m.grid_width, 'editor_map.grid_width'),
    depth: num(m.grid_depth, 'editor_map.grid_depth'),
    cellSize: num(m.cell_size, 'editor_map.cell_size'),
    originX: num(m.origin_x, 'editor_map.origin_x'),
    originZ: num(m.origin_z, 'editor_map.origin_z'),
  };
  checkTerrainShape(shape, 'editor_map');
  const heights = Float32Array.from(nums(m.heights, shape.width * shape.depth, 'editor_map.heights'));
  checkHeights(heights, 'editor_map.heights');
  const named = (section: 'archetypes' | 'factions', index: unknown, path: string): string =>
    data[section][num(index, path)]?.name ?? fail(path, `there is no entry ${String(index)} in \`${section}\``);
  const obstacles = array(m.placed_obstacles ?? [], 'editor_map.placed_obstacles').map((item, i): MapObject => {
    const path = `editor_map.placed_obstacles[${i}]`;
    const o = record(item, path);
    return checkObject({ kind: 'obstacle', id: `obstacle-${i + 1}`, x: o.cx, z: o.cz, size: [o.sx, o.sy, o.sz] }, path);
  });
  const units = array(m.spawned_units ?? [], 'editor_map.spawned_units').map((item, i): MapObject => {
    const path = `editor_map.spawned_units[${i}]`;
    const u = record(item, path);
    return checkObject({
      kind: 'unit', id: `unit-${i + 1}`,
      archetype: named('archetypes', u.archetype, `${path}.archetype`),
      faction: named('factions', u.faction, `${path}.faction`),
      x: u.x, z: u.z, yaw: u.yaw,
    }, path);
  });
  return {
    name: 'Imported scenario', terrain: { ...shape, heights }, water: null, objects: [...obstacles, ...units],
    paint: null, groundLayers: null, environment: clearEnvironment(), data,
  };
}

/** Reads a whole map or throws a `MapError` that names the place: nothing is ever half read. */
export function decodeMap(source: string): MapDocument {
  let parsed: unknown;
  try {
    parsed = JSON.parse(source);
  } catch (error) {
    fail('', `not a JSON file (${(error as Error).message})`);
  }
  const root = record(parsed, '');
  const { bfmap, map, editor_map: scenario, ...others } = root;
  if (bfmap !== undefined) {
    if (typeof bfmap !== 'number' || !Number.isInteger(bfmap) || bfmap < 1) fail('bfmap', 'expected a version number');
    if (bfmap > MAP_VERSION) fail('bfmap', `the map is of version ${bfmap}, made by a newer editor (this one reads ${MAP_VERSION})`);
  } else if (map !== undefined) {
    fail('bfmap', 'missing');
  } else if (scenario === undefined && !DATA_SECTIONS.some((section) => Array.isArray(root[section]))) {
    fail('', 'not a Bloodfront map: it has neither a map nor any data');
  }

  const data = readData(root);
  const fileExtra = Object.fromEntries(Object.entries(others).filter(([key]) => !DATA_SECTIONS.includes(key as DataSection)));
  const extra = Object.keys(fileExtra).length ? { fileExtra } : {};
  if (bfmap !== undefined) return { ...readMap(map, data), ...extra };
  if (scenario !== undefined) return { ...readScenario(scenario, data), ...extra };
  const { width, depth, cellSize } = DEFAULT_TERRAIN;
  return {
    name: 'Untitled', terrain: flatTerrain(width, depth, cellSize), water: null, objects: [],
    paint: null, groundLayers: null, environment: clearEnvironment(), data, ...extra,
  };
}
