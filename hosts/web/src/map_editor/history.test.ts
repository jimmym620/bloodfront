// @ts-ignore -- bun:test is provided by the Bun test runner at runtime
import { describe, expect, test } from 'bun:test';
import {
  addData, addObjects, copyObjects, createMap, removeData, removeObjects, renameMap, setCells, setEnvironment, setHeights, setPaint,
  setWater, updateData, updateObjects,
} from './edits';
import { changedParts, History } from './history';
import { type MapDocument } from './map_document';
import { decodeMap, encodeMap } from './map_file';
import { testMap, testPaint } from './test_map';

/** A small seeded generator (mulberry32), so that a failure can be run again. */
function seeded(seed: number): (n: number) => number {
  let a = seed;
  return (n) => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return Math.floor((((t ^ (t >>> 14)) >>> 0) / 2 ** 32) * n);
  };
}

const LAYERS = ['road', 'dirt', 'sand', 'rock'];

function randomEdit(doc: MapDocument, random: (n: number) => number): MapDocument {
  const { width, depth } = doc.terrain;
  const id = doc.objects[random(doc.objects.length)]?.id ?? 'none';
  switch (random(13)) {
    case 0: return addObjects(doc, [{ kind: 'obstacle', x: random(16) - 8, z: random(12) - 6, size: [1, 1, 1] }]).doc;
    case 1: return removeObjects(doc, [id]);
    case 2: return updateObjects(doc, [id], { x: random(100) / 10 });
    case 3: return copyObjects(doc, [id]).doc;
    case 4: {
      const [x0, z0] = [random(width), random(depth)];
      const rect = { x0, z0, x1: x0 + 1 + random(width - x0), z1: z0 + 1 + random(depth - z0) };
      const values = Float32Array.from({ length: (rect.x1 - x0) * (rect.z1 - z0) }, () => random(1000) / 7);
      return setHeights(doc, rect, values);
    }
    case 5: return setWater(doc, random(3) ? random(10) : null);
    case 6: {
      if (!random(6)) return setPaint(doc, null);
      const strokes = Array.from({ length: 1 + random(4) }, (): [number, number, string] =>
        [random(32) - 16, random(24) - 12, LAYERS[random(4)]!]);
      return setPaint(doc, testPaint(32, 24, strokes));
    }
    case 7: return setEnvironment(doc, { hours: random(24), weather: { rain: random(2) } });
    case 8: return addData(doc, 'resources', { name: `r${random(1e9)}` });
    case 9: {
      const entries = doc.data.resources;
      return entries.length ? updateData(doc, 'resources', entries[random(entries.length)]!.name, { name: `r${random(1e9)}` }) : doc;
    }
    case 10: {
      const last = doc.data.resources.at(-1);
      const result = last && removeData(doc, 'resources', last.name);
      return result?.removed ? result.doc : doc;
    }
    case 11: {
      const [x0, z0] = [random(width), random(depth)];
      const rect = { x0, z0, x1: x0 + 1 + random(width - x0), z1: z0 + 1 + random(depth - z0) };
      // Often the untouched value, so that a grid comes and goes whole
      const [key, fill, other] = random(2) ? (['cost', 1, 0] as const) : (['cover', 0, 40] as const);
      const value = random(2) ? fill : other;
      return setCells(doc, key, rect, new Uint8Array((rect.x1 - x0) * (rect.z1 - z0)).fill(value));
    }
    default: return renameMap(doc, `map ${random(5)}`);
  }
}

describe('history', () => {
  test('undoing everything gives the first map back, and redoing everything the last', () => {
    for (let seed = 1; seed <= 12; seed++) {
      const random = seeded(seed);
      const first = testMap();
      const history = new History(first);
      const states = [encodeMap(first)];
      for (let i = 0; i < 120; i++) {
        const grouped = !random(8);
        if (grouped) history.beginGroup('drag');
        let changed = history.commit('edit', randomEdit(history.document, random));
        if (grouped) {
          changed = history.commit('edit', randomEdit(history.document, random)) || changed;
          history.endGroup();
        }
        const now = encodeMap(history.document);
        if (now !== states.at(-1)) states.push(now);
        // A step whose edits cancel each other out is still a step
        else if (changed) states.push(now);
        if (!random(15) && history.undoLabel) {
          history.undo();
          expect(encodeMap(history.document)).toBe(states.at(-2)!);
          history.redo();
        }
      }
      for (let i = states.length - 2; i >= 0; i--) {
        expect(history.undo()).toBe(true);
        expect(encodeMap(history.document)).toBe(states[i]!);
      }
      expect(history.undo()).toBe(false);
      for (let i = 1; i < states.length; i++) {
        expect(history.redo()).toBe(true);
        expect(encodeMap(history.document)).toBe(states[i]!);
      }
      expect(history.redo()).toBe(false);
    }
  });

  test('labels, a new edit after an undo, and edits that change nothing', () => {
    const history = new History(testMap());
    expect([history.undoLabel, history.redoLabel]).toEqual([null, null]);
    expect(history.commit('nothing', history.document)).toBe(false);
    history.commit('Flood', setWater(history.document, 4));
    history.undo();
    expect([history.undoLabel, history.redoLabel]).toEqual([null, 'Flood']);
    history.commit('Drain', setWater(history.document, null));
    expect([history.undoLabel, history.redoLabel]).toEqual(['Drain', null]);
  });

  test('a group undoes as one, and cancelling puts back what was there', () => {
    const first = testMap();
    const history = new History(first);
    history.commit('Flood', setWater(history.document, 4));
    history.undo();
    history.beginGroup('Slide');
    history.commit('a', setWater(history.document, 1));
    history.cancelGroup();
    expect(history.document).toEqual(first);
    expect(history.redoLabel).toBe('Flood');

    history.beginGroup('Slide');
    history.beginGroup('inner');
    history.commit('a', setWater(history.document, 1));
    history.commit('b', setWater(history.document, 2));
    history.endGroup();
    history.endGroup();
    expect(history.undoLabel).toBe('Slide');
    history.undo();
    expect(history.document.water).toBe(-1.5);
    expect(history.undo()).toBe(false);

    // A group left open is closed by an undo
    history.beginGroup('Slide');
    history.commit('a', setWater(history.document, 7));
    history.undo();
    expect(history.document.water).toBe(-1.5);
  });

  test('undo leaves alone what the step did not touch', () => {
    const history = new History(testMap());
    const { terrain, paint } = history.document;
    history.commit('Flood', setWater(history.document, 4));
    history.undo();
    expect(history.document.terrain).toBe(terrain);
    expect(history.document.paint).toBe(paint);
  });

  test('a stroke of paint costs the runs it changed, not the map', () => {
    const strokes: [number, number, string][] = [];
    for (let i = 0; i < 3000; i++) strokes.push([((i * 37) % 500) - 250, ((i * 91) % 500) - 250, LAYERS[i % 4]!]);
    const before = testPaint(512, 512, strokes);
    const after = testPaint(512, 512, [...strokes, [0, 0, 'road']]);
    const history = new History(setPaint(testMap(), before));
    history.commit('Paint', setPaint(history.document, after));
    console.log(`a paint file of ${before.length} bytes: one stroke holds ${history.bytes}`);
    expect(before.length).toBeGreaterThan(40_000);
    expect(history.bytes).toBeLessThan(before.length / 10);
    history.undo();
    expect(history.document.paint).toEqual(before);
    history.redo();
    expect(history.document.paint).toEqual(after);
  });

  test('the oldest steps are dropped at the byte cap', () => {
    const history = new History(createMap({ name: 'big', width: 101, depth: 101, cellSize: 1 }), 100_000);
    const all = { x0: 0, z0: 0, x1: 101, z1: 101 };
    for (let i = 1; i <= 10; i++) history.commit(`step ${i}`, setHeights(history.document, all, new Float32Array(101 * 101).fill(i)));
    expect(history.bytes).toBeLessThanOrEqual(100_000);
    let undone = 0;
    while (history.undo()) undone++;
    expect(undone).toBe(1);
    expect(history.document.terrain.heights[0]).toBe(9);

    // The last edit can be undone even if it alone passes the cap
    const tiny = new History(testMap(), 1);
    tiny.commit('Flood', setWater(tiny.document, 4));
    expect(tiny.undo()).toBe(true);

    // What a redo branch held is given back
    const small = new History(testMap());
    small.commit('Flood', setWater(small.document, 4));
    const one = small.bytes;
    small.undo();
    small.commit('Flood', setWater(small.document, 5));
    expect(small.bytes).toBe(one);
    small.reset(testMap());
    expect([small.bytes, small.undoLabel]).toEqual([0, null]);
  });
});

describe('what changed between two maps', () => {
  const doc = testMap();

  test('nothing', () => {
    expect(changedParts(doc, testMap())).toEqual({
      name: false, terrain: false, heights: null, cost: null, cover: null, water: false, paint: false, groundLayers: false, environment: false, assets: false,
      data: [], objects: { added: [], removed: [], changed: [] },
    });
  });

  test('objects that came, went or changed', () => {
    const added = addObjects(updateObjects(removeObjects(doc, ['o1']), ['u1'], { x: 5 }), [{ kind: 'obstacle', x: 1, z: 1, size: [1, 1, 1] }]);
    const parts = changedParts(doc, added.doc);
    expect(parts.objects.added.map((o) => o.id)).toEqual(added.ids);
    expect(parts.objects.removed.map((o) => o.id)).toEqual(['o1']);
    expect(parts.objects.changed).toEqual([{ before: doc.objects[0]!, after: added.doc.objects[0]! }]);
    expect(parts.heights).toBeNull();
  });

  test('the rectangle of heights, and the other parts', () => {
    let next = setHeights(doc, { x0: 4, z0: 6, x1: 5, z1: 7 }, new Float32Array([9]));
    next = setHeights(next, { x0: 10, z0: 8, x1: 11, z1: 9 }, new Float32Array([9]));
    next = setEnvironment(setPaint(setWater(next, null), null), { hours: 1 });
    next = renameMap(addData(next, 'resources', { name: 'gas' }), 'other');
    expect(changedParts(doc, next)).toMatchObject({
      name: true, terrain: false, heights: { x0: 4, z0: 6, x1: 11, z1: 9 }, water: true, paint: true, environment: true,
      data: ['resources'],
    });
    const other = createMap({ name: 'x', width: 5, depth: 5, cellSize: 1 });
    expect(changedParts(doc, other)).toMatchObject({ terrain: true, heights: { x0: 0, z0: 0, x1: 5, z1: 5 }, groundLayers: true });
  });
});

describe('a map of 1025 x 1025 points', () => {
  const big = createMap({ name: 'big', width: 1025, depth: 1025, cellSize: 1 });

  test('one brush stroke costs little', () => {
    const history = new History(big);
    const rect = { x0: 500, z0: 500, x1: 517, z1: 517 };
    history.beginGroup('Raise');
    for (let i = 1; i <= 20; i++) history.commit('Raise', setHeights(history.document, rect, new Float32Array(17 * 17).fill(i / 4)));
    let start = performance.now();
    history.endGroup();
    const ended = performance.now() - start;
    console.log(`1025 x 1025: a brush stroke of 17 x 17 points holds ${history.bytes} bytes, taking it in ${ended.toFixed(1)} ms`);
    expect(history.bytes).toBeLessThan(5_000);
    start = performance.now();
    history.undo();
    console.log(`1025 x 1025: undo ${(performance.now() - start).toFixed(1)} ms`);
    expect(history.document.terrain.heights.every((h) => h === 0)).toBe(true);
  });

  test('is written and read in time', () => {
    const heights = Float32Array.from({ length: 1025 * 1025 }, (_, i) => Math.sin(i / 91) * 20);
    const hilly = setHeights(big, { x0: 0, z0: 0, x1: 1025, z1: 1025 }, heights);
    let start = performance.now();
    const file = encodeMap(hilly);
    const encoded = performance.now() - start;
    start = performance.now();
    const back = decodeMap(file);
    console.log(`1025 x 1025: encodeMap ${encoded.toFixed(0)} ms, decodeMap ${(performance.now() - start).toFixed(0)} ms, ${file.length} characters`);
    expect(new Uint32Array(back.terrain.heights.buffer)).toEqual(new Uint32Array(heights.buffer));
    expect(encoded).toBeLessThan(2000);
  });
});
