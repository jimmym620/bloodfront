// Movement costs and cover in the editor's map: the file, the edits, the Passage brush and its tint.

// @ts-ignore -- bun:test is provided by the Bun test runner at runtime
import { describe, expect, test } from 'bun:test';
import { ShapeList } from '../shapes';
import { findProblems } from './checks';
import { createMap, setCells } from './edits';
import { changedParts, History } from './history';
import { decodeMap, encodeMap } from './map_file';
import { brushCells, passageQuads } from './passage';
import { testMap } from './test_map';
import { standInEditor } from './test_stand_ins';

const map = testMap();
const at = (x: number, z: number): number => z * map.terrain.width + x;

describe('cell grids in the map file', () => {
  const rect = { x0: 2, z0: 3, x1: 4, z1: 4 };
  const doc = setCells(setCells(map, 'cost', rect, new Uint8Array([0, 5])), 'cover', rect, new Uint8Array([40, 100]));

  test('are kept, as base64 of a byte a grid point', () => {
    const file = encodeMap(doc);
    const root = JSON.parse(file);
    expect(atob(root.map.cost)).toHaveLength(17 * 13);
    expect(atob(root.map.cover).charCodeAt(at(3, 3))).toBe(100);
    const back = decodeMap(file);
    expect(back).toEqual(doc);
    expect(encodeMap(back)).toBe(file);
    expect(findProblems(back)).toEqual([]);
  });

  test('are left out when nothing is set, so that such a map is as it was', () => {
    const cleared = setCells(setCells(doc, 'cost', rect, new Uint8Array([1, 1])), 'cover', rect, new Uint8Array([0, 0]));
    expect(cleared).toEqual(map);
    expect(encodeMap(cleared)).toBe(encodeMap(map));
    expect(encodeMap({ ...map, cost: new Uint8Array(17 * 13).fill(1) })).toBe(encodeMap(map));
    expect(setCells(map, 'cost', rect, new Uint8Array([1, 1]))).toBe(map);
  });

  test('of the wrong size or out of range are refused with their place', () => {
    const file = (cost: number[]) => {
      const root = JSON.parse(encodeMap(doc));
      root.map.cover = btoa(String.fromCharCode(...cost));
      return JSON.stringify(root);
    };
    expect(() => decodeMap(file([1, 2]))).toThrow('map.cover: expected 221 bytes for 17 x 13 points, and there are 2');
    expect(() => decodeMap(file(Array.from({ length: 221 }, (_, i) => (i === 7 ? 101 : 0))))).toThrow('map.cover[7]: expected 0 to 100');
    expect(() => setCells(map, 'cover', rect, new Uint8Array([101, 0]))).toThrow('expected 0 to 100');
    expect(() => setCells(map, 'cost', rect, new Uint8Array(3))).toThrow('expected 2 values');
    expect(findProblems({ ...map, cost: new Uint8Array(4) })[0]!.path).toBe('map.cost');
  });

  test('undo to the bit, keeping only the rectangle that changed', () => {
    const big = createMap({ name: 'big', width: 1025, depth: 1025, cellSize: 1 });
    const history = new History(big);
    history.commit('Passage', setCells(big, 'cost', rect, new Uint8Array([0, 0])));
    const painted = history.document;
    expect(changedParts(big, painted).cost).toEqual(rect);
    expect(changedParts(big, painted).cover).toBeNull();
    expect(history.bytes).toBeLessThan(2000);
    history.undo();
    expect(history.document).toEqual(big);
    history.redo();
    expect(history.document).toEqual(painted);
  });
});

describe('the Passage tool', () => {
  const costAt = (cost: Uint8Array | undefined, width: number, x: number, z: number): number => cost?.[z * width + x] ?? 1;

  test('brushes a strip without gaps as one step, gives it to the host, and undoes', async () => {
    const e = await standInEditor();
    e.session.setTool('passage');
    e.session.setSettings({ radius: 1 });
    // One long move, as a quick drag gives: grid row 6 is z = 0
    e.drag([-8, 0], [8, 0]);
    const { cost } = e.session.document;
    for (let x = 4; x <= 12; x++) expect(costAt(cost, 17, x, 6)).toBe(0);
    expect([costAt(cost, 17, 3, 6), costAt(cost, 17, 8, 5)]).toEqual([1, 1]);
    await e.session.settled();
    expect(e.host.shown.cost).toEqual(cost!);
    expect(e.session.undoLabel).toBe('Passage');
    e.session.undo();
    expect(e.session.document.cost).toBeUndefined();

    e.session.setSettings({ passage: 'slow', slowCost: 4 });
    e.drag([0, 0]);
    expect(costAt(e.session.document.cost, 17, 8, 6)).toBe(4);
    e.session.setSettings({ passage: 'normal' });
    e.drag([0, 0]);
    expect(e.session.document.cost).toBeUndefined();
  });

  test('gives up a stroke that is cancelled, and tints what is slow or blocked', async () => {
    const e = await standInEditor();
    e.session.setTool('passage');
    const drawn = (): number => {
      const shapes = new ShapeList();
      e.tools.draw(shapes);
      return shapes.triangles.count;
    };
    expect(drawn()).toBe(0);
    e.tools.pointerDown(e.input(0, 0));
    // Shown while the stroke is under way, though nothing is in the map yet
    expect(drawn()).toBeGreaterThan(0);
    expect(e.session.document.cost).toBeUndefined();
    expect(e.tools.escape()).toBe(true);
    expect(e.session.document.cost).toBeUndefined();
    expect(drawn()).toBe(0);
    e.drag([0, 0]);
    expect(drawn()).toBeGreaterThan(0);
    e.session.setTool('select');
    expect(drawn()).toBe(0);
  });

  test('tints a whole big map with a bounded number of quads', () => {
    const terrain = createMap({ name: 'big', width: 1025, depth: 1025, cellSize: 1 }).terrain;
    const cells = new Uint8Array(1025 * 1025).fill(1);
    brushCells(cells, terrain, 2000, 0, 0, 0, 0, 0);
    let began = performance.now();
    expect(passageQuads(cells, terrain).length).toBeLessThanOrEqual(12000);
    console.log(`tint of a wholly blocked 1025 x 1025 map: ${(performance.now() - began).toFixed(0)} ms`);
    const small = new Uint8Array(cells.length).fill(1);
    brushCells(small, terrain, 10, 0, 0, 0, 0, 3);
    began = performance.now();
    const quads = passageQuads(small, terrain);
    console.log(`tint of one brush stamp on it: ${(performance.now() - began).toFixed(0)} ms, ${quads.length} quads`);
    expect(quads.length).toBe(small.filter((v) => v === 3).length);
  });
});
