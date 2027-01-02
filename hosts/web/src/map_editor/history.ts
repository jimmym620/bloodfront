// One undo and redo list. Documents share their parts, so a step is mostly two references; but the
// heights, cell grids and paint of a big map are megabytes, so of those it keeps only what changed. The history is
// capped by bytes, dropping the oldest steps.

import { same } from './edits';
import {
  CELL_GRID_KEYS, type CellGridKey, cellGrid, DATA_SECTIONS, type DataSection, type MapDocument, type MapObject,
  withCellGrid,
} from './map_document';

export const HISTORY_BYTES = 128 * 1024 * 1024;

/** Grid points, ends excluded. */
export interface ChangedRect {
  x0: number;
  z0: number;
  x1: number;
  z1: number;
}

export interface ChangedParts {
  name: boolean;
  /** The grid itself changed (size, cell, place): everything has to be loaded again. */
  terrain: boolean;
  /** The rectangle of heights that differs, or `null`. */
  heights: ChangedRect | null;
  /** The same for movement costs and cover. */
  cost: ChangedRect | null;
  cover: ChangedRect | null;
  water: boolean;
  paint: boolean;
  groundLayers: boolean;
  environment: boolean;
  /** The files the map brings along. */
  assets: boolean;
  data: DataSection[];
  objects: {
    added: MapObject[];
    /** As they were. */
    removed: MapObject[];
    changed: { before: MapObject; after: MapObject }[];
  };
}

/** The rectangle of the points at which `p` and `q`, grids of `width` x `depth`, differ. */
function differingRect(p: Uint32Array | Uint8Array, q: Uint32Array | Uint8Array, width: number, depth: number): ChangedRect | null {
  let [x0, z0, x1, z1] = [width, depth, 0, 0];
  for (let z = 0, i = 0; z < depth; z++) {
    for (let x = 0; x < width; x++, i++) {
      if (p[i] === q[i]) continue;
      x0 = Math.min(x0, x);
      x1 = Math.max(x1, x + 1);
      z0 = Math.min(z0, z);
      z1 = z + 1;
    }
  }
  return x1 > 0 ? { x0, z0, x1, z1 } : null;
}

const sameSize = (a: MapDocument['terrain'], b: MapDocument['terrain']): boolean => a.width === b.width && a.depth === b.depth;

const whole = ({ width, depth }: MapDocument['terrain']): ChangedRect => ({ x0: 0, z0: 0, x1: width, z1: depth });

function heightsRect(a: MapDocument['terrain'], b: MapDocument['terrain']): ChangedRect | null {
  if (a.heights === b.heights) return null;
  if (!sameSize(a, b)) return whole(b);
  // By their bits, so that an undo gives back exactly what was there, signed zeros included
  const [p, q] = [a.heights, b.heights].map((h) => new Uint32Array(h.buffer, h.byteOffset, h.length)) as [Uint32Array, Uint32Array];
  return differingRect(p, q, b.width, b.depth);
}

function cellsRect(a: MapDocument, b: MapDocument, key: CellGridKey): ChangedRect | null {
  if (a[key] === b[key]) return null;
  if (!sameSize(a.terrain, b.terrain)) return whole(b.terrain);
  return differingRect(cellGrid(a, key), cellGrid(b, key), b.terrain.width, b.terrain.depth);
}

const sameShape = (a: MapDocument['terrain'], b: MapDocument['terrain']): boolean =>
  a.width === b.width && a.depth === b.depth && a.cellSize === b.cellSize && a.originX === b.originX && a.originZ === b.originZ;

/** What differs from `a` to `b`, so that a simulation can be updated without loading everything again. */
export function changedParts(a: MapDocument, b: MapDocument): ChangedParts {
  const parts: ChangedParts = {
    name: a.name !== b.name,
    terrain: !sameShape(a.terrain, b.terrain),
    heights: heightsRect(a.terrain, b.terrain),
    cost: cellsRect(a, b, 'cost'),
    cover: cellsRect(a, b, 'cover'),
    water: a.water !== b.water,
    paint: !same(a.paint, b.paint),
    groundLayers: !same(a.groundLayers, b.groundLayers),
    environment: !same(a.environment, b.environment),
    assets: !same(a.assets ?? [], b.assets ?? []),
    data: DATA_SECTIONS.filter((s) => !same(a.data[s], b.data[s])),
    objects: { added: [], removed: [], changed: [] },
  };
  if (a.objects === b.objects) return parts;
  const before = new Map(a.objects.map((o) => [o.id, o]));
  for (const o of b.objects) {
    const old = before.get(o.id);
    before.delete(o.id);
    if (!old) parts.objects.added.push(o);
    else if (!same(old, o)) parts.objects.changed.push({ before: old, after: o });
  }
  parts.objects.removed.push(...before.values());
  return parts;
}

// What of the grids and the paint one step changed. `sides[0]` is before it and `sides[1]` after.

type Grid = Float32Array | Uint8Array;

interface GridChange<T extends Grid = Grid> {
  /** `null` when the grid has another size, and the sides are whole. */
  rect: ChangedRect | null;
  sides: [T, T];
}

/** The values of `rect` of a grid `width` points across, row by row. */
export function cut<T extends Grid>(grid: T, width: number, { x0, z0, x1, z1 }: ChangedRect): T {
  const out = new (grid.constructor as new (length: number) => T)((x1 - x0) * (z1 - z0));
  for (let z = z0; z < z1; z++) out.set(grid.subarray(z * width + x0, z * width + x1), (z - z0) * (x1 - x0));
  return out;
}

function gridChange<T extends Grid>(a: T, b: T, rect: ChangedRect | null, terrain: MapDocument['terrain']): GridChange<T> | null {
  return rect && { rect, sides: [cut(a, terrain.width, rect), cut(b, terrain.width, rect)] };
}

function heightsChange(a: MapDocument['terrain'], b: MapDocument['terrain']): GridChange<Float32Array> | null {
  if (!sameSize(a, b)) return { rect: null, sides: [a.heights, b.heights] };
  return gridChange(a.heights, b.heights, heightsRect(a, b), b);
}

function cellsChange(a: MapDocument, b: MapDocument, key: CellGridKey): GridChange<Uint8Array> | null {
  if (a[key] === b[key]) return null;
  if (!sameSize(a.terrain, b.terrain)) return { rect: null, sides: [cellGrid(a, key), cellGrid(b, key)] };
  return gridChange(cellGrid(a, key), cellGrid(b, key), cellsRect(a, b, key), b.terrain);
}

function putGrid<T extends Grid>(grid: T, width: number, { rect, sides }: GridChange<T>, side: 0 | 1): T {
  if (!rect) return sides[side];
  const out = grid.slice() as T;
  const across = rect.x1 - rect.x0;
  for (let z = rect.z0; z < rect.z1; z++) {
    out.set(sides[side].subarray((z - rect.z0) * across, (z - rect.z0 + 1) * across), z * width + rect.x0);
  }
  return out;
}

/**
 * A paint file holds each layer's runs behind their length, so a stroke changes a length and a stretch
 * of runs far after it. Compared piece by piece, only those two are kept.
 */
function pieces(paint: Uint8Array): Uint8Array[] {
  const out: Uint8Array[] = [];
  const view = new DataView(paint.buffer, paint.byteOffset, paint.byteLength);
  // "BFGP", version, grid and place, then the number of layers and their names
  let at = 26;
  for (let i = 0; i < (paint[25] ?? 0) && at < paint.length; i++) at += 1 + paint[at]!;
  let from = 0;
  while (at + 4 <= paint.length) {
    const end = at + 4 + view.getUint32(at, true);
    out.push(paint.subarray(from, at), paint.subarray(at, at + 4), paint.subarray(at + 4, end));
    from = at = Math.min(end, paint.length);
  }
  out.push(paint.subarray(from));
  return out;
}

interface PieceChange {
  /** Bytes equal at the start and at the end. */
  head: number;
  tail: number;
  sides: [Uint8Array, Uint8Array];
}

type PaintChange =
  | { whole: [Uint8Array | null, Uint8Array | null] }
  | { pieces: (PieceChange | null)[] };

function pieceChange(a: Uint8Array, b: Uint8Array): PieceChange | null {
  const most = Math.min(a.length, b.length);
  let head = 0;
  while (head < most && a[head] === b[head]) head++;
  if (head === a.length && head === b.length) return null;
  let tail = 0;
  while (tail < most - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  return { head, tail, sides: [a.slice(head, a.length - tail), b.slice(head, b.length - tail)] };
}

function paintChange(a: Uint8Array | null, b: Uint8Array | null): PaintChange | null {
  if (same(a, b)) return null;
  if (a && b) {
    const [p, q] = [pieces(a), pieces(b)];
    if (p.length === q.length) return { pieces: p.map((piece, i) => pieceChange(piece, q[i]!)) };
  }
  return { whole: [a, b] };
}

function putPaint(paint: Uint8Array | null, change: PaintChange, side: 0 | 1): Uint8Array | null {
  if ('whole' in change) return change.whole[side];
  const parts = pieces(paint!).map((piece, i) => {
    const c = change.pieces[i];
    return c ? [piece.subarray(0, c.head), c.sides[side], piece.subarray(piece.length - c.tail)] : [piece];
  }).flat();
  const out = new Uint8Array(parts.reduce((sum, p) => sum + p.length, 0));
  parts.reduce((at, p) => (out.set(p, at), at + p.length), 0);
  return out;
}

const NO_HEIGHTS = new Float32Array(0);

interface Step {
  label: string;
  /** The documents before and after, without their grids and paint. */
  shells: [MapDocument, MapDocument];
  grid: GridChange<Float32Array> | null;
  cells: Record<CellGridKey, GridChange<Uint8Array> | null>;
  paint: PaintChange | null;
  bytes: number;
}

const shellOf = (doc: MapDocument): MapDocument => {
  const shell = { ...doc, terrain: { ...doc.terrain, heights: NO_HEIGHTS }, paint: null };
  return CELL_GRID_KEYS.reduce((out, key) => withCellGrid(out, key, undefined), shell as MapDocument);
};

/** A rough count of what a step holds that nothing else shares. */
function weigh(a: MapDocument, b: MapDocument, grids: readonly (GridChange | null)[], paint: PaintChange | null): number {
  let bytes = 500;
  for (const grid of grids) if (grid) bytes += grid.sides[0].byteLength + grid.sides[1].byteLength;
  if (paint) {
    const held = 'whole' in paint ? paint.whole : paint.pieces.flatMap((p) => p?.sides ?? []);
    bytes += held.reduce((sum, side) => sum + (side?.length ?? 0), 0);
  }
  if (a.objects !== b.objects) {
    const before = new Set(a.objects);
    const touched = b.objects.reduce((n, o) => n + (before.has(o) ? 0 : 1), Math.max(0, a.objects.length - b.objects.length));
    // Each list is an array of references, and each object it does not share a few hundred bytes
    bytes += 8 * (a.objects.length + b.objects.length) + 300 * touched;
  }
  for (const s of DATA_SECTIONS) if (a.data[s] !== b.data[s]) bytes += 2 * JSON.stringify(b.data[s]).length;
  if (a.groundLayers !== b.groundLayers) {
    for (const layer of b.groundLayers ?? []) {
      for (const picture of [layer.albedo, layer.normal, layer.roughness]) bytes += picture?.length ?? 0;
    }
  }
  if (a.assets !== b.assets) {
    for (const file of b.assets ?? []) if (!a.assets?.includes(file)) bytes += file.bytes.length;
  }
  return bytes;
}

export class History {
  private current: MapDocument;
  private past: Step[] = [];
  private future: Step[] = [];
  private group: { label: string; from: MapDocument; depth: number } | null = null;
  /** What the steps hold, by `weigh`. */
  bytes = 0;

  constructor(document: MapDocument, private readonly capBytes = HISTORY_BYTES) {
    this.current = document;
  }

  get document(): MapDocument {
    return this.current;
  }

  get undoLabel(): string | null {
    return this.group?.label ?? this.past.at(-1)?.label ?? null;
  }

  get redoLabel(): string | null {
    return this.future.at(-1)?.label ?? null;
  }

  /** Another map: its history starts empty. */
  reset(document: MapDocument): void {
    this.current = document;
    this.past = [];
    this.future = [];
    this.group = null;
    this.bytes = 0;
  }

  /** Takes the result of an edit. Answers false when it changed nothing. */
  commit(label: string, next: MapDocument): boolean {
    if (next === this.current) return false;
    const from = this.current;
    this.current = next;
    if (!this.group) this.push(label, from);
    return true;
  }

  beginGroup(label: string): void {
    if (this.group) this.group.depth++;
    else this.group = { label, from: this.current, depth: 1 };
  }

  endGroup(): void {
    if (!this.group || --this.group.depth > 0) return;
    const { label, from } = this.group;
    this.group = null;
    if (from !== this.current) this.push(label, from);
  }

  cancelGroup(): void {
    if (!this.group) return;
    this.current = this.group.from;
    this.group = null;
  }

  /** An undo in the middle of a group ends the group first. */
  undo(): boolean {
    return this.step(this.past, this.future, 0);
  }

  redo(): boolean {
    return this.step(this.future, this.past, 1);
  }

  private step(from: Step[], to: Step[], side: 0 | 1): boolean {
    while (this.group) this.endGroup();
    const step = from.pop();
    if (!step) return false;
    to.push(step);
    const now = this.current;
    const shell = step.shells[side];
    const { grid, paint } = step;
    const heights = grid ? putGrid(now.terrain.heights, now.terrain.width, grid, side) : now.terrain.heights;
    const terrain = !grid && sameShape(shell.terrain, now.terrain) ? now.terrain : { ...shell.terrain, heights };
    this.current = CELL_GRID_KEYS.reduce((doc, key) => {
      const change = step.cells[key];
      return withCellGrid(doc, key, change ? putGrid(cellGrid(now, key), now.terrain.width, change, side) : now[key]);
    }, { ...shell, terrain, paint: paint ? putPaint(now.paint, paint, side) : now.paint } as MapDocument);
    return true;
  }

  private push(label: string, from: MapDocument): void {
    const to = this.current;
    const grid = heightsChange(from.terrain, to.terrain);
    const cells = { cost: cellsChange(from, to, 'cost'), cover: cellsChange(from, to, 'cover') };
    const paint = paintChange(from.paint, to.paint);
    const bytes = weigh(from, to, [grid, cells.cost, cells.cover], paint);
    const step: Step = { label, shells: [shellOf(from), shellOf(to)], grid, cells, paint, bytes };
    for (const dropped of this.future) this.bytes -= dropped.bytes;
    this.future = [];
    this.past.push(step);
    this.bytes += step.bytes;
    // The newest step stays whatever its size, so that the last edit can always be undone
    let drop = 0;
    while (this.bytes > this.capBytes && drop < this.past.length - 1) this.bytes -= this.past[drop++]!.bytes;
    if (drop) this.past.splice(0, drop);
  }
}
