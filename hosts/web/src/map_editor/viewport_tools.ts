// The mouse in the 3D view: picking, placing, moving, ground strokes, water and decks, and what is
// drawn for them. One press-drag-release is one undo step. No DOM: the page passes pointer events on.

import { type GroundBrush } from '../ground_paint';
import { FACTION_HEX } from '../hud';
import { type ShapeColor, type ShapeList, type ShapePoint } from '../shapes';
import { addObjects, type HeightRect, type NewObject, patchObjects, setCells, setHeights, setPaint } from './edits';
import { cut } from './history';
import { type LiveSession, union } from './live_session';
import { cellGrid, type MapDeck, type MapDocument, type MapObject, type MapTerrain, type ObjectId, type Vec3 } from './map_document';
import { brushCells, createPassageOverlay, passageCost } from './passage';
import { centreOf, heightAt, pickObject, propRadius, volumes } from './picking';
import { type ToolId, type ToolSettings } from './session';

export interface PointerInput {
  clientX: number;
  clientY: number;
  button: number;
  shiftKey: boolean;
}

/** Steps of a stroke a second, whatever the frame rate. */
export const STROKE_HZ = 60;
/** The most steps made up at once after the page stood still. */
const MAX_CATCH_UP = STROKE_HZ / 2;
/** Metres a second a full-strength brush raises or lowers its middle. */
const RAISE_RATE = 6;
/** How fast Flatten and Smooth close the gap, per second at full strength. */
const FLATTEN_RATE = 6;
const SMOOTH_RATE = 12;
/** Pixels the pointer may wander before a press is a drag. */
const SLOP = 5;
const HANDLE_PIXELS = 14;
/** Metres of water per pixel of vertical drag. */
const WATER_PER_PIXEL = 0.05;
const ROTATE_STEP = Math.PI / 12;

const SCULPT = new Set<ToolId>(['raise', 'lower', 'flatten', 'smooth']);
/** The tools with a round brush of `radius`, which the wheel resizes. */
const BRUSHED = new Set<ToolId>([...SCULPT, 'paint', 'passage']);

// The editor's accent, drawn over a dark outline so that it shows on light and dark ground
const ACCENT: ShapeColor = [0.3, 0.79, 0.94];
const SHADE: ShapeColor = [0.04, 0.06, 0.09];
/** A capture point nobody holds, as the minimap draws it, and a resource node. */
const UNOWNED: ShapeColor = [0.6, 0.69, 0.77];
const NODE: ShapeColor = [0.85, 0.72, 0.4];

const rgb = (hex: string): ShapeColor => {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
};

type Point = readonly [number, number, number];
type Brush = Pick<ToolSettings, 'radius' | 'strength' | 'falloff'>;

/** 1 in the middle of the brush, 0 at its rim and beyond. */
export function brushWeight(distance: number, radius: number, falloff: ToolSettings['falloff']): number {
  if (distance >= radius) return 0;
  if (falloff === 'flat') return 1;
  const t = distance / radius;
  return falloff === 'linear' ? 1 - t : 0.5 + 0.5 * Math.cos(Math.PI * t);
}

/** The mean of the four neighbours of each point of `rect`, row by row. */
function meansOf(heights: Float32Array, width: number, depth: number, { x0, z0, x1, z1 }: HeightRect): Float32Array {
  const out = new Float32Array((x1 - x0) * (z1 - z0));
  for (let z = z0, i = 0; z < z1; z++) {
    for (let x = x0; x < x1; x++, i++) {
      out[i] = (heights[z * width + Math.max(0, x - 1)]! + heights[z * width + Math.min(width - 1, x + 1)]!
        + heights[Math.max(0, z - 1) * width + x]! + heights[Math.min(depth - 1, z + 1) * width + x]!) / 4;
    }
  }
  return out;
}

/** One step of a stroke at `(x, z)`, changing `heights` in place. Gives the grid points it may have touched. */
export function sculptStep(
  heights: Float32Array, terrain: Readonly<MapTerrain>, tool: ToolId, brush: Brush, x: number, z: number, target: number,
): HeightRect | null {
  const { width, depth, cellSize, originX, originZ } = terrain;
  const { radius, strength, falloff } = brush;
  const rect = {
    x0: Math.max(0, Math.ceil((x - radius - originX) / cellSize)),
    z0: Math.max(0, Math.ceil((z - radius - originZ) / cellSize)),
    x1: Math.min(width, Math.floor((x + radius - originX) / cellSize) + 1),
    z1: Math.min(depth, Math.floor((z + radius - originZ) / cellSize) + 1),
  };
  if (rect.x1 <= rect.x0 || rect.z1 <= rect.z0) return null;
  // Smoothing reads the neighbours as they were before this step, so it takes their means first
  const means = tool === 'smooth' ? meansOf(heights, width, depth, rect) : null;
  for (let iz = rect.z0; iz < rect.z1; iz++) {
    for (let ix = rect.x0; ix < rect.x1; ix++) {
      const weight = brushWeight(Math.hypot(originX + ix * cellSize - x, originZ + iz * cellSize - z), radius, falloff) * strength;
      if (weight <= 0) continue;
      const at = iz * width + ix;
      const h = heights[at]!;
      if (tool === 'raise') heights[at] = h + (RAISE_RATE / STROKE_HZ) * weight;
      else if (tool === 'lower') heights[at] = h - (RAISE_RATE / STROKE_HZ) * weight;
      else if (tool === 'flatten') heights[at] = h + (target - h) * Math.min(1, (FLATTEN_RATE / STROKE_HZ) * weight);
      else {
        const mean = means![(iz - rect.z0) * (rect.x1 - rect.x0) + ix - rect.x0]!;
        heights[at] = h + (mean - h) * Math.min(1, (SMOOTH_RATE / STROKE_HZ) * weight);
      }
    }
  }
  return rect;
}

const snapTo = (value: number, snap: number): number => (snap > 0 ? Math.round(value / snap) * snap : value);

const clampX = (t: Readonly<MapTerrain>, x: number): number => Math.min(t.originX + (t.width - 1) * t.cellSize, Math.max(t.originX, x));
const clampZ = (t: Readonly<MapTerrain>, z: number): number => Math.min(t.originZ + (t.depth - 1) * t.cellSize, Math.max(t.originZ, z));

const pointsOf = (o: Readonly<MapObject>): readonly (readonly [number, number])[] =>
  ('from' in o ? [[o.from[0], o.from[2]], [o.to[0], o.to[2]]] : [[o.x, o.z]]);

/** What Place puts down at `(x, z)`: the chosen thing, or the map's first unit while nothing is chosen. */
export function placedObject(doc: MapDocument, place: ToolSettings['place'], x: number, z: number): NewObject | null {
  const faction = doc.data.factions[0]?.name;
  const archetype = doc.data.archetypes[0]?.name;
  const chosen = place ?? (faction !== undefined && archetype !== undefined ? { kind: 'unit' as const, archetype, faction } : null);
  if (!chosen) return null;
  switch (chosen.kind) {
    case 'unit':
      return { kind: 'unit', archetype: chosen.archetype, faction: chosen.faction, x, z, yaw: 0 };
    case 'structure':
      return { kind: 'structure', structure: chosen.structure, faction: chosen.faction, x, z };
    case 'obstacle':
      return { kind: 'obstacle', x, z, size: chosen.size };
    case 'prop':
      return { kind: 'prop', model: chosen.model, x, lift: 0, z, yaw: 0, scale: 1 };
    // Rates to start from: five seconds to take, and one of the resource a second
    case 'capture_point':
      return {
        kind: 'capture_point', x, z, radius: chosen.radius, owner: chosen.owner,
        captureRate: 0.2, resource: chosen.resource, income: 1, victoryPoints: 1,
      };
    case 'resource_node':
      // A node must name a resource, so a map without any has nothing to place
      return chosen.resource
        ? { kind: 'resource_node', x, z, radius: chosen.radius, resource: chosen.resource, amount: 1000, harvest: 2 }
        : null;
  }
}

interface Drag {
  /** The pointer moved, or a frame was drawn. */
  move(input: PointerInput): void;
  frame?(now: number): void;
  end(input: PointerInput): void;
  cancel(): void;
}

export interface ViewportToolsOptions {
  /** Milliseconds, as `performance.now`. */
  now?: () => number;
}

export function createViewportTools(session: LiveSession, options: ViewportToolsOptions = {}) {
  const now = options.now ?? (() => performance.now());
  const { view } = session;
  let drag: Drag | null = null;
  let last: PointerInput = { clientX: 0, clientY: 0, button: 0, shiftKey: false };
  /** The ground under the pointer. */
  let hover: Vec3 | null = null;
  /** The deck being dragged out. */
  let span: { from: Vec3; to: Vec3 } | null = null;
  /** The movement costs as a stroke under way has them, and how often it has changed them. */
  let brushed: Uint8Array | null = null;
  let brushes = 0;
  const showPassage = createPassageOverlay();

  const doc = (): MapDocument => session.document;
  const pick = (input: PointerInput): ObjectId | null =>
    pickObject(doc(), view.rayAt(input.clientX, input.clientY), ground(input));
  const isCircle = (id: ObjectId): boolean => {
    const kind = doc().objects.find((o) => o.id === id)?.kind;
    return kind === 'capture_point' || kind === 'resource_node';
  };
  const ground = (input: PointerInput): Vec3 | null => view.groundAt(input.clientX, input.clientY);

  /** Finishes the drag under way, keeping or taking back what it did. */
  const finish = (keep: boolean): void => {
    const current = drag;
    if (!current) return;
    drag = null;
    session.setGesture(null);
    if (keep) current.end(last);
    else current.cancel();
  };

  const begin = (next: Drag): void => {
    drag = next;
    session.setGesture({ end: () => finish(true), cancel: () => finish(false) });
  };

  /** A drag whose moves edit the document, all of them one step of the history. */
  const grouped = (label: string, move: (input: PointerInput) => void): void => {
    session.beginGroup(label);
    begin({ move, end: () => session.endGroup(), cancel: () => session.cancelGroup() });
  };

  /** A press that does something when released where it was. */
  const click = (down: PointerInput, act: () => void): void => {
    let moved = false;
    const track = (input: PointerInput): void => {
      moved ||= Math.hypot(input.clientX - down.clientX, input.clientY - down.clientY) > SLOP;
    };
    begin({
      move: track,
      end: (up) => {
        track(up);
        if (!moved) act();
      },
      cancel: () => {},
    });
  };

  // Select, Move, Rotate

  /** A drag selects what is in the box; a press let go where it was selects `under`, or nothing. */
  const boxSelect = (down: PointerInput, under: ObjectId | null): void => {
    let boxed = false;
    const box = (input: PointerInput) => ({
      x0: Math.min(down.clientX, input.clientX),
      y0: Math.min(down.clientY, input.clientY),
      x1: Math.max(down.clientX, input.clientX),
      y1: Math.max(down.clientY, input.clientY),
    });
    const track = (input: PointerInput): void => {
      boxed ||= Math.hypot(input.clientX - down.clientX, input.clientY - down.clientY) > SLOP;
      if (boxed) view.marquee(box(input));
    };
    begin({
      move: track,
      end: (up) => {
        track(up);
        view.marquee(null);
        if (!boxed) {
          if (under !== null) session.select([under], down.shiftKey ? 'add' : 'replace');
          else if (!down.shiftKey) session.select([]);
          return;
        }
        const { x0, y0, x1, y1 } = box(up);
        const inside = doc().objects.filter((o) => {
          const at = view.toPage(...centreOf(doc(), o));
          return at && at[0] >= x0 && at[0] <= x1 && at[1] >= y0 && at[1] <= y1;
        });
        session.select(inside.map((o) => o.id), down.shiftKey ? 'add' : 'replace');
      },
      cancel: () => view.marquee(null),
    });
  };

  /** An end of the other decks within reach of `(x, z)`, so that spans join. */
  const snapEnd = (x: number, z: number, except: ObjectId | null): Vec3 | null => {
    let best: Vec3 | null = null;
    let near = Math.max(3, session.settings.snap);
    for (const o of doc().objects) {
      if (!('from' in o) || o.id === except) continue;
      for (const end of [o.from, o.to]) {
        const distance = Math.hypot(end[0] - x, end[2] - z);
        if (distance <= near) {
          near = distance;
          best = end;
        }
      }
    }
    return best;
  };

  /** Where a deck's end goes for a pointer on the ground at `at`. */
  const deckEnd = (at: Vec3, except: ObjectId | null): Vec3 => {
    const t = doc().terrain;
    const { snap } = session.settings;
    const [x, z] = [clampX(t, snapTo(at[0], snap)), clampZ(t, snapTo(at[2], snap))];
    return snapEnd(at[0], at[2], except) ?? [x, heightAt(t, x, z), z];
  };

  /** The deck that is selected alone, whose ends can be dragged. */
  const handled = (): MapDeck | null => {
    if (session.tool !== 'select' || session.selection.size !== 1) return null;
    const [id] = session.selection;
    const o = doc().objects.find((o) => o.id === id);
    return o && 'from' in o ? o : null;
  };

  const grabHandle = (input: PointerInput): boolean => {
    const deck = handled();
    if (!deck) return false;
    const away = (end: 'from' | 'to'): number => {
      const at = view.toPage(...deck[end]);
      return at ? Math.hypot(at[0] - input.clientX, at[1] - input.clientY) : Infinity;
    };
    const end = away('from') < away('to') ? 'from' : 'to';
    if (away(end) > HANDLE_PIXELS) return false;
    grouped(`Move ${deck.kind} end`, (next) => {
      const at = ground(next);
      if (at) session.updateObject(deck.id, { [end]: deckEnd(at, deck.id) });
    });
    return true;
  };

  /** Moves the selection by the drag, its shape kept: one object of it lands on the snap grid. */
  const moveSelection = (down: PointerInput, anchorId: ObjectId | null): void => {
    const from = ground(down);
    const start = doc();
    const moving = start.objects.filter((o) => session.selection.has(o.id));
    if (!from || !moving.length) return;
    const anchor = pointsOf(moving.find((o) => o.id === anchorId) ?? moving[0]!)[0]!;
    const all = moving.flatMap(pointsOf);
    const t = start.terrain;
    // As far as the outermost may go before it leaves the map
    const low = [t.originX - Math.min(...all.map((p) => p[0])), t.originZ - Math.min(...all.map((p) => p[1]))] as const;
    const high = [
      t.originX + (t.width - 1) * t.cellSize - Math.max(...all.map((p) => p[0])),
      t.originZ + (t.depth - 1) * t.cellSize - Math.max(...all.map((p) => p[1])),
    ] as const;
    let moved = false;
    grouped('Move', (input) => {
      moved ||= Math.hypot(input.clientX - down.clientX, input.clientY - down.clientY) > SLOP;
      const at = ground(input);
      if (!at || !moved) return;
      const { snap } = session.settings;
      const dx = Math.min(high[0], Math.max(low[0], snapTo(anchor[0] + at[0] - from[0], snap) - anchor[0]));
      const dz = Math.min(high[1], Math.max(low[1], snapTo(anchor[1] + at[2] - from[2], snap) - anchor[1]));
      // Ends of decks keep their height over the ground
      const carry = ([x, y, z]: Vec3): Vec3 => [x + dx, y + heightAt(t, x + dx, z + dz) - heightAt(t, x, z), z + dz];
      transform('Move', moving, (o) => ('from' in o ? { from: carry(o.from), to: carry(o.to) } : { x: o.x + dx, z: o.z + dz }));
    });
  };

  /** Gives each object of `moving`, as it was when the drag began, its new place, in one edit. */
  const transform = (label: string, moving: readonly MapObject[], place: (o: MapObject) => Record<string, unknown>): void => {
    const places = new Map(moving.map((o) => [o.id, place(o)]));
    session.commit(label, patchObjects(doc(), (o) => places.get(o.id)));
  };

  const rotateSelection = (down: PointerInput): void => {
    const from = ground(down);
    const start = doc();
    const turning = start.objects.filter((o) => session.selection.has(o.id));
    if (!from || !turning.length) return;
    const all = turning.flatMap(pointsOf);
    const cx = all.reduce((sum, p) => sum + p[0], 0) / all.length;
    const cz = all.reduce((sum, p) => sum + p[1], 0) / all.length;
    const heading = (at: Vec3): number => Math.atan2(at[0] - cx, at[2] - cz);
    const first = heading(from);
    grouped('Rotate', (input) => {
      const at = ground(input);
      if (!at) return;
      let turn = heading(at) - first;
      if (input.shiftKey) turn = Math.round(turn / ROTATE_STEP) * ROTATE_STEP;
      const [sin, cos] = [Math.sin(turn), Math.cos(turn)];
      const round = (x: number, z: number): [number, number] =>
        [cx + (x - cx) * cos + (z - cz) * sin, cz - (x - cx) * sin + (z - cz) * cos];
      const end = ([x, y, z]: Vec3): Vec3 => {
        const [nx, nz] = round(x, z);
        return [nx, y, nz];
      };
      transform('Rotate', turning, (o) => {
        if ('from' in o) return { from: end(o.from), to: end(o.to) };
        const [x, z] = round(o.x, o.z);
        return 'yaw' in o ? { x, z, yaw: o.yaw + turn } : { x, z };
      });
    });
  };

  const ghost = (): NewObject | null => {
    if (!hover) return null;
    const t = doc().terrain;
    const { snap, place } = session.settings;
    return placedObject(doc(), place, clampX(t, snapTo(hover[0], snap)), clampZ(t, snapTo(hover[2], snap)));
  };

  // Ground strokes

  /** Acts on the ground `STROKE_HZ` times a second for as long as the button is held. */
  const stroke = (down: PointerInput, act: (at: Vec3) => void, end: () => void, cancel: () => void): void => {
    const began = now();
    let done = 0;
    let at = ground(down);
    const run = (time: number): void => {
      const due = Math.floor(((time - began) / 1000) * STROKE_HZ + 1e-6) + 1;
      done = Math.max(done, due - MAX_CATCH_UP);
      for (; done < due; done++) if (at) act(at);
    };
    run(began);
    begin({
      move: (input) => {
        // What was due before the pointer moved happened where it was
        run(now());
        at = ground(input);
      },
      frame: run,
      end: () => {
        run(now());
        end();
      },
      cancel,
    });
  };

  const sculpt = (down: PointerInput, tool: ToolId): void => {
    const start = doc();
    const { terrain } = start;
    const heights = terrain.heights.slice();
    const under = ground(down);
    if (!under) return;
    const target = session.settings.flattenTo ?? under[1];
    let total: HeightRect | null = null;
    stroke(down, (at) => {
      const rect = sculptStep(heights, terrain, tool, session.settings, at[0], at[2], target);
      if (!rect) return;
      total = union(total, rect);
      session.strokeHeights(rect, heights);
    }, () => {
      if (total) {
        session.commit(`${tool[0]!.toUpperCase()}${tool.slice(1)} ground`, setHeights(doc(), total, cut(heights, terrain.width, total)));
      }
      session.endStroke(true);
    }, () => session.endStroke(false));
  };

  const paint = (down: PointerInput): void => {
    const painted = session.ground;
    const layer = session.settings.paintLayer;
    if (!painted?.map) return;
    const before = doc().paint;
    stroke(down, (at) => {
      const { radius, strength, falloff } = session.settings;
      const brush: GroundBrush = {
        x: at[0], z: at[2], radius,
        // A stroke builds up: full strength covers in about a quarter of a second
        strength: Math.min(1, strength * 0.25),
        falloff: falloff === 'flat' ? 0.05 : falloff === 'linear' ? 0.5 : 1,
      };
      // A layer that was only just added may not be there yet
      if (layer !== null && !painted.layers.some((l) => l.name === layer)) return;
      if (layer === null) painted.erase(brush);
      else painted.paint({ ...brush, layer });
    }, () => {
      session.commit('Paint ground', setPaint(doc(), painted.active ? painted.save() : null));
    }, () => {
      if (before) painted.load(before);
      else painted.fill(null);
    });
  };

  /** Brushes movement costs. The battle is given them when the stroke ends; until then only the tint moves. */
  const passage = (down: PointerInput): void => {
    const { terrain } = doc();
    const cells = cellGrid(doc(), 'cost').slice();
    let total: HeightRect | null = null;
    let from: Vec3 | null = null;
    const brush = (input: PointerInput): void => {
      const at = ground(input);
      if (!at) return;
      const [x, , z] = from ?? at;
      total = union(total, brushCells(cells, terrain, session.settings.radius, x, z, at[0], at[2], passageCost(session.settings)));
      from = at;
      brushed = cells;
      brushes++;
    };
    brush(down);
    begin({
      move: brush,
      end: (up) => {
        brush(up);
        brushed = null;
        if (total) session.commit('Passage', setCells(doc(), 'cost', total, cut(cells, terrain.width, total)));
      },
      cancel: () => {
        brushed = null;
      },
    });
  };

  // Water and decks

  const dragWater = (down: PointerInput): void => {
    const at = ground(down);
    const from = doc().water ?? (at ? at[1] : null);
    if (from === null) return;
    grouped('Water level', (input) => {
      const level = from + (down.clientY - input.clientY) * WATER_PER_PIXEL;
      if (input.clientY !== down.clientY) session.setWater(Math.round(level * 10) / 10);
    });
  };

  const dragDeck = (down: PointerInput, kind: MapDeck['kind']): void => {
    const at = ground(down);
    if (!at) return;
    const from = deckEnd(at, null);
    span = { from, to: from };
    const track = (input: PointerInput): void => {
      const to = ground(input);
      if (to) span = { from, to: deckEnd(to, null) };
    };
    begin({
      move: track,
      end: (up) => {
        track(up);
        const { to } = span!;
        span = null;
        if (Math.hypot(to[0] - from[0], to[2] - from[2]) < 1) return;
        const { width, thickness, headroom, maxHealth } = session.settings.deck;
        const bridge = kind === 'bridge';
        const added = addObjects(doc(), [{
          kind, from, to, width, maxHealth, model: null,
          thickness: bridge ? thickness : 0,
          headroom: bridge ? 0 : headroom,
        }]);
        session.commit(`Place ${kind}`, added.doc);
      },
      cancel: () => {
        span = null;
      },
    });
  };

  // Events

  const pointerDown = (input: PointerInput): void => {
    if (session.play !== 'editing' || session.workspace !== 'map') return;
    // A second button while one is held changes nothing
    if (drag || input.button !== 0) return;
    last = input;
    hover = ground(input);
    const { tool } = session;
    if (tool === 'select') {
      if (grabHandle(input)) return;
      const id = pick(input);
      // A circle covers much ground, and a box has to be able to start on it
      if (id === null || isCircle(id)) boxSelect(input, id);
      else click(input, () => session.select([id], input.shiftKey ? 'add' : 'replace'));
    } else if (tool === 'move' || tool === 'rotate') {
      const under = pick(input);
      // Ground inside a circle is still ground to drag a selection by
      const id = under !== null && session.selection.size && isCircle(under) ? null : under;
      if (id !== null && !session.selection.has(id)) session.select([id], input.shiftKey ? 'add' : 'replace');
      if (tool === 'move') moveSelection(input, id);
      else rotateSelection(input);
    } else if (tool === 'place') {
      click(input, () => {
        hover = ground(last);
        const object = ghost();
        if (!object) return;
        const added = addObjects(doc(), [object]);
        if (session.commit('Place', added.doc)) session.select(added.ids);
      });
    } else if (SCULPT.has(tool)) {
      sculpt(input, tool);
    } else if (tool === 'paint') {
      paint(input);
    } else if (tool === 'passage') {
      passage(input);
    } else if (tool === 'water') {
      dragWater(input);
    } else if (tool === 'bridge' || tool === 'tunnel') {
      dragDeck(input, tool);
    }
  };

  const pointerMove = (input: PointerInput): void => {
    last = input;
    hover = ground(input);
    session.setCursor(hover);
    drag?.move(input);
  };

  const pointerUp = (input: PointerInput): void => {
    if (input.button !== 0 || !drag) return;
    last = input;
    finish(true);
  };

  // Drawing

  const onGround = (x: number, z: number, lift = 0.15): ShapePoint => [x, heightAt(doc().terrain, x, z) + lift, z];

  /** A line in the accent over a wider dark one. */
  const line = (shapes: ShapeList, a: ShapePoint, b: ShapePoint, alpha = 1): void => {
    shapes.line([a[0], a[1] - 0.06, a[2]], [b[0], b[1] - 0.06, b[2]], SHADE, alpha * 0.8);
    shapes.line(a, b, ACCENT, alpha);
  };

  /** A circle that follows the ground. */
  const ring = (shapes: ShapeList, x: number, z: number, radius: number, alpha = 1, segments = 32, colour = ACCENT): void => {
    const around = (r: number, colour: ShapeColor, a: number): void => {
      let from = onGround(x + r, z);
      for (let i = 1; i <= segments; i++) {
        const angle = (i / segments) * Math.PI * 2;
        const to = onGround(x + Math.cos(angle) * r, z + Math.sin(angle) * r);
        shapes.line(from, to, colour, a);
        from = to;
      }
    };
    around(radius + Math.max(0.08, radius * 0.015), SHADE, alpha * 0.8);
    around(radius, colour, alpha);
  };

  /** The circle of a capture point, in its owner's colour, or of a resource node. */
  const zone = (shapes: ShapeList, o: Extract<NewObject, { radius: number }>, alpha = 1): void => {
    const owner = o.kind === 'capture_point' ? doc().data.factions.findIndex((f) => f.name === o.owner) : -1;
    const colour = o.kind === 'resource_node' ? NODE : owner < 0 ? UNOWNED : rgb(FACTION_HEX[owner % FACTION_HEX.length]!);
    ring(shapes, o.x, o.z, o.radius, alpha, 48, colour);
  };

  /** The edges of a box standing on `base`, turned by `yaw`. */
  const box = (shapes: ShapeList, base: Point, [w, h, l]: Vec3, yaw: number, alpha: number): void => {
    const [sin, cos] = [Math.sin(yaw), Math.cos(yaw)];
    const corner = (right: number, fwd: number, up: number): ShapePoint =>
      [base[0] + right * cos + fwd * sin, base[1] + up, base[2] - right * sin + fwd * cos];
    const rim = [[-w / 2, -l / 2], [w / 2, -l / 2], [w / 2, l / 2], [-w / 2, l / 2]] as const;
    rim.forEach(([r, f], i) => {
      const [nr, nf] = rim[(i + 1) % 4]!;
      line(shapes, corner(r, f, 0.1), corner(nr, nf, 0.1), alpha);
      line(shapes, corner(r, f, h), corner(nr, nf, h), alpha);
      line(shapes, corner(r, f, 0.1), corner(r, f, h), alpha);
    });
  };

  /** The footprint of a deck at the height of its ends. */
  const footprint = (shapes: ShapeList, from: Vec3, to: Vec3, width: number, alpha: number): void => {
    const length = Math.hypot(to[0] - from[0], to[2] - from[2]) || 1;
    const [sx, sz] = [(-(to[2] - from[2]) / length) * (width / 2), ((to[0] - from[0]) / length) * (width / 2)];
    const side = (p: Vec3, s: number): ShapePoint => [p[0] + sx * s, p[1] + 0.15, p[2] + sz * s];
    line(shapes, side(from, 1), side(to, 1), alpha);
    line(shapes, side(from, -1), side(to, -1), alpha);
    line(shapes, side(from, 1), side(from, -1), alpha);
    line(shapes, side(to, 1), side(to, -1), alpha);
  };

  const outline = (shapes: ShapeList, sizes: ReturnType<typeof volumes>, o: NewObject | MapObject, alpha = 1): void => {
    if ('from' in o) return footprint(shapes, o.from, o.to, o.width, alpha);
    switch (o.kind) {
      case 'unit': {
        const [w, , l] = sizes.unitSize(o.archetype);
        const radius = Math.hypot(w, l) / 2;
        ring(shapes, o.x, o.z, radius, alpha, 24);
        // Which way it faces
        line(shapes, onGround(o.x, o.z), onGround(o.x + Math.sin(o.yaw) * radius * 1.4, o.z + Math.cos(o.yaw) * radius * 1.4), alpha);
        break;
      }
      case 'structure':
        ring(shapes, o.x, o.z, sizes.structureRadius(o.structure), alpha, 24);
        break;
      case 'obstacle':
        box(shapes, onGround(o.x, o.z, 0), o.size, 0, alpha);
        break;
      case 'prop':
        ring(shapes, o.x, o.z, propRadius(o.scale), alpha, 24);
        break;
      case 'capture_point':
      case 'resource_node':
        zone(shapes, o, alpha);
        // Outside its own circle, which keeps its colour
        ring(shapes, o.x, o.z, o.radius + Math.max(0.4, o.radius * 0.04), alpha, 48);
        break;
    }
  };

  /** Adds the editor's shapes for this frame. */
  const draw = (shapes: ShapeList): void => {
    if (session.play !== 'editing' || session.workspace !== 'map') return;
    const { tool, selection, settings } = session;
    const document = doc();
    const sizes = volumes(document);
    const costs = brushed ?? document.cost;
    if (tool === 'passage' && costs) showPassage(shapes, costs, document.terrain, brushes);
    // Nothing else draws these, so they all show, selected or not
    for (const o of document.objects) {
      if ((o.kind === 'capture_point' || o.kind === 'resource_node') && !selection.has(o.id)) zone(shapes, o);
    }
    if (selection.size) for (const o of document.objects) if (selection.has(o.id)) outline(shapes, sizes, o);
    const deck = handled();
    if (deck) for (const [x, y, z] of [deck.from, deck.to]) shapes.ring([x, y + 0.3, z], 1.2, ACCENT, 1, 16);
    if (span) footprint(shapes, span.from, span.to, settings.deck.width, 1);
    if (!hover) return;
    if (BRUSHED.has(tool)) ring(shapes, hover[0], hover[2], settings.radius, 1, 48);
    else if (tool === 'place') {
      const object = ghost();
      if (object) outline(shapes, sizes, object, 0.7);
    } else if ((tool === 'bridge' || tool === 'tunnel') && !span) {
      const end = deckEnd(hover, null);
      ring(shapes, end[0], end[2], 1, 1, 16);
    }
  };

  return {
    pointerDown,
    pointerMove,
    pointerUp,
    /** The pointer left the window or lost capture: keeps what the drag did. */
    end: (): void => finish(true),
    /** The pointer is no longer over the view. */
    leave(): void {
      if (drag) return;
      hover = null;
      session.setCursor(null);
    },
    /** Cancels the drag, or else clears the selection. Answers whether there was a drag. */
    escape(): boolean {
      if (drag) {
        finish(false);
        return true;
      }
      if (session.play === 'editing') session.select([]);
      return false;
    },
    /** The wheel over the view. Answers whether it resized the brush rather than being the camera's. */
    wheel(deltaY: number): boolean {
      if (session.play !== 'editing' || session.workspace !== 'map' || !BRUSHED.has(session.tool)) return false;
      const radius = session.settings.radius * Math.exp(-deltaY * 0.001);
      session.setSettings({ radius: Math.round(Math.min(100, Math.max(1, radius)) * 10) / 10 });
      return true;
    },
    /** Call every frame: strokes act while the button is held still. */
    update(): void {
      drag?.frame?.(now());
    },
    draw,
    get dragging(): boolean {
      return drag !== null;
    },
  };
}
