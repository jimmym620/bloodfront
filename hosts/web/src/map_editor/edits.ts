// Edits: each takes a document and gives a new one that shares what it did not touch, or the same one
// when there is nothing to change. What would make a map that cannot be saved and opened again throws.

import { DATA_FIELDS, type FieldSpec } from './checks';
import {
  CELL_GRIDS, type CellGridKey, cellGrid, DATA_SECTIONS, type DataEntry, type DataSection, type MapData, type MapDocument,
  type MapTerrain, type ObjectId, type ObjectWithout, OBJECT_FIELDS, type MapFile, withCellGrid,
} from './map_document';
import {
  checkEnvironment, checkObject, checkPaint, checkSection, checkWater, clearEnvironment, fail, flatTerrain, isRecord, nameRecipes,
} from './map_file';
import { type EditorSession, type ObjectPatch } from './session';

/** Grid points, ends excluded. */
export interface HeightRect {
  x0: number;
  z0: number;
  x1: number;
  z1: number;
}

export type NewObject = ObjectWithout<'id'>;

/** `width` and `depth` are grid points. The map starts flat, dry, empty and centred on the origin. */
export function createMap({ name, width, depth, cellSize }: { name: string; width: number; depth: number; cellSize: number }): MapDocument {
  return {
    name, terrain: flatTerrain(width, depth, cellSize), water: null, objects: [], paint: null, groundLayers: null,
    environment: clearEnvironment(),
    data: Object.fromEntries(DATA_SECTIONS.map((s) => [s, []])) as unknown as MapData,
  };
}

export function renameMap(doc: MapDocument, name: string): MapDocument {
  return name === doc.name ? doc : { ...doc, name };
}

/** Random rather than counted, so that the id of a deleted object is not given out again. */
export function newObjectId(): ObjectId {
  return Array.from(crypto.getRandomValues(new Uint8Array(10)), (b) => (b % 36).toString(36)).join('');
}

export function addObjects(doc: MapDocument, objects: readonly NewObject[]): { doc: MapDocument; ids: ObjectId[] } {
  if (!objects.length) return { doc, ids: [] };
  const added = objects.map((o, i) => checkObject({ ...structuredClone(o), id: newObjectId() }, `map.objects[${doc.objects.length + i}]`));
  return { doc: { ...doc, objects: [...doc.objects, ...added] }, ids: added.map((o) => o.id) };
}

/** Gives each object the fields of `patchOf` it that its kind has, in one pass over them all. */
export function patchObjects(doc: MapDocument, patchOf: (o: MapDocument['objects'][number]) => object | undefined): MapDocument {
  let changed = false;
  const objects = doc.objects.map((o, i) => {
    const patch = patchOf(o);
    if (!patch) return o;
    const entries = Object.entries(patch).filter(([key, value]) =>
      value !== undefined && Object.hasOwn(OBJECT_FIELDS[o.kind], key) && !same(value, (o as unknown as Record<string, unknown>)[key]));
    if (!entries.length) return o;
    changed = true;
    return checkObject({ ...o, ...structuredClone(Object.fromEntries(entries)) }, `map.objects[${i}]`);
  });
  return changed ? { ...doc, objects } : doc;
}

/** Gives each object of `ids` the fields of `patch` that its kind has. */
export function updateObjects(doc: MapDocument, ids: Iterable<ObjectId>, patch: ObjectPatch): MapDocument {
  const wanted = new Set(ids);
  return patchObjects(doc, (o) => (wanted.has(o.id) ? patch : undefined));
}

export function removeObjects(doc: MapDocument, ids: Iterable<ObjectId>): MapDocument {
  const gone = new Set(ids);
  const objects = doc.objects.filter((o) => !gone.has(o.id));
  return objects.length === doc.objects.length ? doc : { ...doc, objects };
}

/** Copies of the objects of `ids`, moved by `dx`, `dz`. */
export function copyObjects(doc: MapDocument, ids: Iterable<ObjectId>, dx = 2, dz = 2): { doc: MapDocument; ids: ObjectId[] } {
  const wanted = new Set(ids);
  return addObjects(doc, doc.objects.filter((o) => wanted.has(o.id)).map((o) => {
    const copy: Record<string, unknown> = { ...o };
    delete copy.id;
    if ('from' in o) {
      copy.from = [o.from[0] + dx, o.from[1], o.from[2] + dz];
      copy.to = [o.to[0] + dx, o.to[1], o.to[2] + dz];
    } else {
      copy.x = o.x + dx;
      copy.z = o.z + dz;
    }
    return copy as unknown as NewObject;
  }));
}

/** `grid` with `values`, row by row, in `rect`, or `null` when they are there already. */
function putRect<T extends Float32Array | Uint8Array>(
  grid: T, { width, depth }: Readonly<MapTerrain>, rect: HeightRect, values: T, path: string, noun: string,
): T | null {
  const { x0, z0, x1, z1 } = rect;
  if (![x0, z0, x1, z1].every(Number.isInteger) || x0 < 0 || z0 < 0 || x1 > width || z1 > depth || x1 < x0 || z1 < z0) {
    fail(path, 'the rectangle is not on the terrain');
  }
  const across = x1 - x0;
  if (values.length !== across * (z1 - z0)) fail(path, `expected ${across * (z1 - z0)} ${noun}`);
  let changed = false;
  for (let i = 0; i < values.length; i++) {
    if (!Number.isFinite(values[i])) fail(path, 'expected a finite number');
    changed ||= !Object.is(values[i], grid[(z0 + Math.floor(i / across)) * width + x0 + (i % across)]);
  }
  if (!changed) return null;
  const next = grid.slice() as T;
  for (let z = z0; z < z1; z++) next.set(values.subarray((z - z0) * across, (z - z0 + 1) * across), z * width + x0);
  return next;
}

/** Puts `values`, row by row, into `rect` of the heights. */
export function setHeights(doc: MapDocument, rect: HeightRect, values: Float32Array): MapDocument {
  const heights = putRect(doc.terrain.heights, doc.terrain, rect, values, 'map.terrain.heights', 'heights');
  return heights ? { ...doc, terrain: { ...doc.terrain, heights } } : doc;
}

/** Puts `values`, row by row, into `rect` of the movement costs or the cover. */
export function setCells(doc: MapDocument, key: CellGridKey, rect: HeightRect, values: Uint8Array): MapDocument {
  if (values.some((v) => v > CELL_GRIDS[key].most)) fail(`map.${key}`, `expected 0 to ${CELL_GRIDS[key].most}`);
  const next = putRect(cellGrid(doc, key), doc.terrain, rect, values, `map.${key}`, 'values');
  return next ? withCellGrid(doc, key, next) : doc;
}

export function setWater(doc: MapDocument, water: number | null): MapDocument {
  return checkWater(water) === doc.water ? doc : { ...doc, water };
}

/** `paint` is what `GroundPaint.save` gave, and is not to be changed afterwards. */
export function setPaint(doc: MapDocument, paint: Uint8Array | null): MapDocument {
  checkPaint(paint);
  return same(paint, doc.paint) ? doc : { ...doc, paint };
}

export function setEnvironment(doc: MapDocument, patch: Parameters<EditorSession['setEnvironment']>[0]): MapDocument {
  const { environment } = doc;
  const next = {
    ...environment,
    ...(patch.hours !== undefined ? { hours: patch.hours } : {}),
    weather: { ...environment.weather, ...structuredClone(patch.weather ?? {}) },
  };
  return same(next, environment) ? doc : { ...doc, environment: checkEnvironment(next) };
}

/** Whether two parts of a document hold the same. */
export function same(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || !a || !b) return false;
  if (ArrayBuffer.isView(a) || ArrayBuffer.isView(b)) {
    const [x, y] = [a as Uint8Array, b as Uint8Array];
    return x.constructor === y.constructor && x.length === y.length && x.every((v, i) => Object.is(v, y[i]));
  }
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length
    && keys.every((key) => Object.hasOwn(b, key) && same((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]));
}

/** Files the map brings along. Their keys must be new to it. */
export function addAssets(doc: MapDocument, files: readonly MapFile[]): MapDocument {
  if (!files.length) return doc;
  const keys = new Set(doc.assets?.map((a) => a.key));
  for (const { key } of files) {
    if (keys.has(key)) fail('map.assets', `\`${key}\` is already used`);
    keys.add(key);
  }
  return { ...doc, assets: [...(doc.assets ?? []), ...files] };
}

// Data entries

const ONE: Record<DataSection, string> = {
  armors: 'armour', weapons: 'weapon', archetypes: 'archetype', factions: 'faction',
  resources: 'resource', techs: 'research', structures: 'structure',
};

/** Which fields of a map object name an entry of which section. */
const OBJECT_REFERENCES: Partial<Record<DataSection, readonly string[]>> = {
  archetypes: ['archetype'], structures: ['structure'], factions: ['faction', 'owner'], resources: ['resource'],
};

/**
 * `value` with every reference to `from` in `section`, as `fields` describes them, now naming `to`.
 * Gives `value` itself when there is none.
 */
function renameIn(value: Record<string, unknown>, fields: readonly FieldSpec[], section: DataSection, from: string, to: string): Record<string, unknown> {
  let out = value;
  for (const spec of fields) {
    const held = value[spec.name];
    let next = held;
    if (spec.type === 'reference' && spec.section === section && held === from) {
      next = to;
    } else if (spec.type === 'costs' && spec.section === section && isRecord(held) && Object.hasOwn(held, from)) {
      next = Object.fromEntries(Object.entries(held).map(([key, cost]) => [key === from ? to : key, cost]));
    } else if (spec.type === 'list' && Array.isArray(held)) {
      const items = held.map((item) => (isRecord(item) ? renameIn(item, spec.fields!, section, from, to) : item));
      if (items.some((item, i) => item !== held[i])) next = items;
    }
    if (next !== held) out = { ...out, [spec.name]: next };
  }
  return out;
}

/** What names the entry, in words for the user. */
export function usedBy(doc: MapDocument, section: DataSection, name: string): string[] {
  const out: string[] = [];
  for (const other of DATA_SECTIONS) {
    for (const entry of doc.data[other]) {
      // A trial rename finds the same references a real one would change
      if (renameIn(entry, DATA_FIELDS[other], section, name, `${name}\0`) !== entry) out.push(`${ONE[other]} ${entry.name}`);
    }
  }
  const keys = OBJECT_REFERENCES[section];
  if (keys) {
    for (const o of doc.objects) {
      if (!keys.some((key) => (o as unknown as Record<string, unknown>)[key] === name)) continue;
      const { x, z } = o as { x: number; z: number };
      out.push(`${o.kind.replace('_', ' ')} at (${Math.round(x)}, ${Math.round(z)})`);
    }
  }
  return out;
}

function withSection(doc: MapDocument, section: DataSection, entries: readonly DataEntry[]): MapDocument {
  return { ...doc, data: nameRecipes({ ...doc.data, [section]: checkSection(entries, section) }) };
}

function indexOf(doc: MapDocument, section: DataSection, name: string): number {
  const at = doc.data[section].findIndex((e) => e.name === name);
  return at >= 0 ? at : fail(section, `there is no \`${name}\``);
}

export function addData(doc: MapDocument, section: DataSection, entry: DataEntry): MapDocument {
  return withSection(doc, section, [...doc.data[section], structuredClone(entry)]);
}

/** `undefined` takes a field out. A new `name` is followed by every reference. */
export function updateData(doc: MapDocument, section: DataSection, name: string, patch: Record<string, unknown>): MapDocument {
  const at = indexOf(doc, section, name);
  const old = doc.data[section][at]!;
  const entry: Record<string, unknown> = { ...old };
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) delete entry[key];
    else entry[key] = structuredClone(value);
  }
  if (same(entry, old)) return doc;
  const next = withSection(doc, section, doc.data[section].map((e, i) => (i === at ? (entry as DataEntry) : e)));
  const to = entry.name as string;
  if (to === name) return next;

  const data = { ...next.data } as Record<DataSection, readonly DataEntry[]>;
  for (const other of DATA_SECTIONS) {
    const entries = data[other].map((e) => renameIn(e, DATA_FIELDS[other], section, name, to) as DataEntry);
    if (entries.some((e, i) => e !== data[other][i])) data[other] = entries;
  }
  const keys = OBJECT_REFERENCES[section] ?? [];
  const objects = next.objects.map((o) => {
    const key = keys.find((k) => (o as unknown as Record<string, unknown>)[k] === name);
    return key ? { ...o, [key]: to } : o;
  });
  return { ...next, data, objects: objects.some((o, i) => o !== next.objects[i]) ? objects : next.objects };
}

/** Refuses while something still uses the entry, and says what. */
export function removeData(doc: MapDocument, section: DataSection, name: string):
  { removed: true; doc: MapDocument } | { removed: false; usedBy: string[] } {
  const at = indexOf(doc, section, name);
  const users = usedBy(doc, section, name);
  if (users.length) return { removed: false, usedBy: users };
  return { removed: true, doc: withSection(doc, section, doc.data[section].filter((_, i) => i !== at)) };
}
