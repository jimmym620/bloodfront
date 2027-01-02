// @ts-ignore -- bun:test is provided by the Bun test runner at runtime
import { describe, expect, test } from 'bun:test';
import { ShapeList } from '../shapes';
import { addObjects, createMap, setHeights } from './edits';
import { type MapDocument } from './map_document';
import { heightAt, marchGround, pickObject } from './picking';
import { testMap } from './test_map';
import { standInEditor } from './test_stand_ins';

type Editor = Awaited<ReturnType<typeof standInEditor>>;
const find = (e: Editor, id: string) => e.session.document.objects.find((o) => o.id === id) as any;
const down = (x: number, z: number) => ({ origin: [x, 500, z] as const, dir: [0, -1, 0] as const });

/** A flat map of `side` points a metre apart with the test map's rules and nothing on it. */
const field = (side = 65): MapDocument => ({ ...createMap({ name: 'Field', width: side, depth: side, cellSize: 1 }), data: testMap().data });

describe('picking', () => {
  test('finds each kind by its own volume, the nearest first', () => {
    const doc = testMap();
    expect(pickObject(doc, down(-4, 2.5))).toBe('u1');
    expect(pickObject(doc, down(8, -6))).toBe('s1');
    expect(pickObject(doc, down(1.5, 1.5))).toBe('o1');
    expect(pickObject(doc, down(3, 3.2))).toBe('p1');
    expect(pickObject(doc, down(-5, 0.5))).toBe('b1');
    expect(pickObject(doc, down(5, 8.5))).toBe('t1');
    expect(pickObject(doc, down(-14, -10))).toBeNull();
    // Over the obstacle stands a prop: from above the higher one is met first
    const both = addObjects(doc, [{ kind: 'prop', model: 'tree', x: 0, lift: 10, z: 0, yaw: 0, scale: 1 }]);
    expect(pickObject(both.doc, down(0, 0))).toBe(both.ids[0]!);
  });

  test('is quick among 5,000 objects', () => {
    const doc = addObjects(field(257), Array.from({ length: 5000 }, (_, i) => ({
      kind: 'unit' as const, archetype: 'walker', faction: 'red', x: -120 + (i % 100) * 2.4, z: -120 + Math.floor(i / 100) * 4.8, yaw: i,
    }))).doc;
    const began = performance.now();
    for (let i = 0; i < 100; i++) pickObject(doc, down(-120 + i, -120));
    const each = (performance.now() - began) / 100;
    console.log(`picking among 5,000 objects: ${each.toFixed(2)} ms`);
    expect(each).toBeLessThan(8);
  });

  test('a ray meets the ground where it is', () => {
    const at = marchGround((x) => x / 2, { origin: [0, 10, 0], dir: [Math.SQRT1_2, -Math.SQRT1_2, 0] })!;
    expect(at[0]).toBeCloseTo(20 / 3, 3);
    expect(at[1]).toBeCloseTo(10 / 3, 3);
    expect(marchGround(() => 0, { origin: [0, 10, 0], dir: [0, 1, 0] })).toBeNull();
  });
});

describe('select, move, rotate, place', () => {
  test('click, shift, box and Escape', async () => {
    const e = await standInEditor();
    e.drag([-4, 2.5]);
    expect([...e.session.selection]).toEqual(['u1']);
    e.tools.pointerDown(e.input(8, -6, { shiftKey: true }));
    e.tools.pointerUp(e.input(8, -6, { shiftKey: true }));
    expect([...e.session.selection]).toEqual(['u1', 's1']);
    e.drag([-15, -11], [15, -1]);
    expect([...e.session.selection].sort()).toEqual(['s1']);
    expect(e.seen.marquee).toBeGreaterThan(0);
    e.tools.escape();
    expect(e.session.selection.size).toBe(0);
    expect(e.session.undoLabel).toBeNull();
  });

  test('a drag moves the selection as one shape, snapped, as one step', async () => {
    const e = await standInEditor();
    e.session.setTool('move');
    e.session.setSettings({ snap: 2 });
    e.session.select(['u1', 'p1']);
    e.drag([-4, 2.5], [-3, 3], [-1.2, 4.1], [0.9, 4.4]);
    // The unit pressed on lands on the grid, and the prop keeps its distance to it
    expect([find(e, 'u1').x, find(e, 'u1').z]).toEqual([0, 4]);
    expect([find(e, 'p1').x, find(e, 'p1').z]).toEqual([7, 4.5]);
    await e.session.settled();
    expect(e.host.shown).toBe(e.session.document);
    e.session.undo();
    expect([find(e, 'u1').x, find(e, 'p1').z]).toEqual([-4, 3]);
    expect(e.session.undoLabel).toBeNull();
  });

  test('nothing leaves the map, and a click moves nothing', async () => {
    const e = await standInEditor();
    e.session.setTool('move');
    e.session.select(['u1']);
    e.drag([-4, 2.5]);
    expect(e.session.undoLabel).toBeNull();
    e.drag([-4, 2.5], [500, 500]);
    expect([find(e, 'u1').x, find(e, 'u1').z]).toEqual([16, 12]);
    expect(e.session.problems).toEqual([]);
  });

  test('Escape, and Undo, in the middle of a drag take it back', async () => {
    const e = await standInEditor();
    e.session.setTool('move');
    const before = e.session.document;
    for (const take of [() => e.tools.escape(), () => e.session.undo()]) {
      e.tools.pointerDown(e.input(-4, 2.5));
      e.tools.pointerMove(e.input(2, 2));
      expect(e.session.document).not.toBe(before);
      take();
      expect(e.session.document).toBe(before);
      expect(e.tools.dragging).toBe(false);
    }
    await e.session.settled();
    expect(e.host.shown).toBe(before);
  });

  test('losing the pointer ends a drag and keeps it', async () => {
    const e = await standInEditor();
    e.session.setTool('move');
    e.tools.pointerDown(e.input(-4, 2.5));
    e.tools.pointerMove(e.input(2, 2));
    e.tools.end();
    expect(e.tools.dragging).toBe(false);
    expect(e.session.undoLabel).toBe('Move');
  });

  test('rotating turns around the centre, in steps with Shift', async () => {
    const e = await standInEditor();
    e.session.setTool('rotate');
    e.session.select(['u1']);
    e.tools.pointerDown(e.input(-4, -3));
    // A quarter turn and a little, which Shift rounds
    e.tools.pointerMove(e.input(0, 2.8, { shiftKey: true }));
    e.tools.pointerUp(e.input(0, 2.8, { shiftKey: true }));
    expect(find(e, 'u1').yaw).toBeCloseTo(1.5 - Math.PI / 2, 6);
    expect([find(e, 'u1').x, find(e, 'u1').z]).toEqual([-4, 2.5]);
    e.session.select(['u1', 's1']);
    e.drag([14, 11], [-14, 11]);
    expect(find(e, 's1').x).not.toBe(8);
    e.session.undo();
    e.session.undo();
    expect(find(e, 'u1').yaw).toBe(1.5);
  });

  test('placing puts down what is chosen, and stays', async () => {
    const e = await standInEditor();
    e.session.setTool('place');
    e.session.setSettings({ place: { kind: 'structure', structure: 'yard', faction: 'red' } });
    e.drag([5.2, 5.8]);
    e.drag([-9, -9]);
    const added = e.session.document.objects.slice(-2) as any[];
    expect(added.map((o) => [o.kind, o.structure, o.x, o.z])).toEqual([['structure', 'yard', 5, 6], ['structure', 'yard', -9, -9]]);
    expect(e.session.tool).toBe('place');
    e.session.undo();
    expect(e.session.document.objects.length).toBe(7);
  });
});

test('moving 5,000 objects at once is quick enough to drag', async () => {
  const map = addObjects(field(257), Array.from({ length: 5000 }, (_, i) => ({
    kind: 'unit' as const, archetype: 'walker', faction: 'red', x: -120 + (i % 100) * 2, z: -120 + Math.floor(i / 100) * 4, yaw: 0,
  }))).doc;
  const e = await standInEditor({ map });
  e.session.setTool('move');
  e.session.select(map.objects.map((o) => o.id));
  e.tools.pointerDown(e.input(-120, -120));
  const began = performance.now();
  for (let i = 1; i <= 5; i++) e.tools.pointerMove(e.input(-120 + i * 2, -120));
  const each = (performance.now() - began) / 5;
  e.tools.pointerUp(e.input(-110, -120));
  console.log(`one step of a drag of 5,000 objects: ${each.toFixed(1)} ms`);
  expect(each).toBeLessThan(200);
  expect((e.session.document.objects[0] as { x: number }).x).toBe(-110);
});

describe('ground strokes', () => {
  /** Holds the button for a second at `fps` frames a second. */
  const held = async (fps: number, tool: 'raise' | 'lower' | 'flatten' | 'smooth') => {
    let map = field();
    map = setHeights(map, { x0: 30, z0: 30, x1: 34, z1: 34 }, new Float32Array(16).fill(4));
    const e = await standInEditor({ map });
    e.session.setTool(tool);
    e.tools.pointerDown(e.input(0, 0));
    for (let i = 1; i <= fps; i++) {
      e.clock.ms = 1000 + (i * 1000) / fps;
      e.tools.update();
    }
    e.tools.pointerUp(e.input(0, 0));
    await e.session.settled();
    return e;
  };

  test('act while held still, the same at every frame rate', async () => {
    for (const tool of ['raise', 'lower', 'flatten', 'smooth'] as const) {
      const [slow, fast] = [await held(30, tool), await held(144, tool)];
      expect(Array.from(slow.session.document.terrain.heights)).toEqual(Array.from(fast.session.document.terrain.heights));
    }
    const raised = await held(60, 'raise');
    // Half strength, six metres a second
    expect(heightAt(raised.session.document.terrain, -10, 0)).toBe(0);
    expect(heightAt(raised.session.document.terrain, 5, 0)).toBeGreaterThan(1);
  });

  test('send the touched rectangle, are one step, and leave the battle as the document', async () => {
    const e = await held(30, 'raise');
    expect(e.host.calls).toContain('heights');
    expect(Array.from(e.host.shown.terrain.heights)).toEqual(Array.from(e.session.document.terrain.heights));
    expect(e.host.wrongFrom).toBe(0);
    expect(e.session.undoLabel).toBe('Raise ground');
    e.session.undo();
    await e.session.settled();
    expect(e.session.undoLabel).toBeNull();
    expect(heightAt(e.host.shown.terrain, 5, 0)).toBe(0);
  });

  test('a cancelled stroke gives the battle its ground back', async () => {
    const e = await standInEditor({ map: field() });
    const before = e.session.document;
    e.session.setTool('raise');
    e.tools.pointerDown(e.input(0, 0));
    e.clock.ms += 500;
    e.tools.update();
    await e.session.settled();
    expect(heightAt(e.host.shown.terrain, 0, 0)).toBeGreaterThan(1);
    e.tools.escape();
    await e.session.settled();
    expect(e.session.document).toBe(before);
    expect(heightAt(e.host.shown.terrain, 0, 0)).toBe(0);
  });

  test('over a slow host wait and send only the newest', async () => {
    const e = await standInEditor({ map: field() });
    e.session.setTool('raise');
    e.host.calls.length = 0;
    e.host.hold();
    e.tools.pointerDown(e.input(0, 0));
    await new Promise((resolve) => setTimeout(resolve, 0));
    for (let i = 0; i < 20; i++) {
      e.clock.ms += 33;
      e.tools.update();
    }
    e.tools.pointerUp(e.input(0, 0));
    await e.host.release();
    await e.session.settled();
    expect(e.host.calls).toEqual(['heights', 'heights', 'update']);
    expect(Array.from(e.host.shown.terrain.heights)).toEqual(Array.from(e.session.document.terrain.heights));
  });

  test('stay in the battle when the map cannot be sent, and undo there too', async () => {
    const e = await standInEditor({ map: field() });
    e.session.updateData('weapons', 'gun', { range: -1 });
    e.session.setTool('raise');
    e.drag([0, 0]);
    await e.session.settled();
    expect(heightAt(e.host.shown.terrain, 0, 0)).toBeGreaterThan(0);
    e.session.undo();
    await e.session.settled();
    expect(heightAt(e.host.shown.terrain, 0, 0)).toBe(0);
    e.session.undo();
    await e.session.settled();
    expect(e.host.wrongFrom).toBe(0);
  });

  test('painting changes the ground at once and the document at the end', async () => {
    const e = await standInEditor({ map: { ...field(), paint: null } });
    e.session.setTool('paint');
    e.session.setSettings({ paintLayer: e.ground.layers[0]!.name });
    const before = e.session.document;
    e.tools.pointerDown(e.input(0, 0));
    expect(e.ground.sample(0, 0).length).toBe(1);
    expect(e.session.document).toBe(before);
    e.tools.pointerUp(e.input(0, 0));
    expect(e.session.document.paint).not.toBeNull();
    e.session.undo();
    expect(e.session.document.paint).toBeNull();
    expect(e.ground.sample(0, 0)).toEqual([]);
    e.session.redo();
    expect(e.ground.sample(0, 0).length).toBe(1);
    e.tools.pointerDown(e.input(10, 10));
    e.tools.escape();
    expect(e.ground.sample(10, 10)).toEqual([]);
    expect(e.ground.sample(0, 0).length).toBe(1);
  });

  test('the wheel sizes the brush of the ground tools only', async () => {
    const e = await standInEditor();
    expect(e.tools.wheel(-200)).toBe(false);
    e.session.setTool('raise');
    expect(e.tools.wheel(-200)).toBe(true);
    expect(e.session.settings.radius).toBeGreaterThan(10);
  });
});

describe('water and decks', () => {
  test('dragging changes the water level, as one step', async () => {
    const e = await standInEditor();
    e.session.setTool('water');
    e.drag([0, 100], [0, 60], [0, 40]);
    expect(e.session.document.water).toBe(1.5);
    e.session.undo();
    expect(e.session.document.water).toBe(-1.5);
  });

  test('a bridge is dragged from end to end, ends joining others', async () => {
    const e = await standInEditor();
    e.session.setTool('bridge');
    e.drag([6.5, 0.8], [13, 9]);
    const bridge = e.session.document.objects.at(-1) as any;
    expect(bridge).toMatchObject({ kind: 'bridge', from: [6, 2, 0], width: 8, headroom: 0, model: null });
    expect(bridge.to).toEqual([13, 0, 9]);
    e.session.setTool('tunnel');
    e.drag([-14, -10], [-14, -9.9]);
    expect(e.session.document.objects.at(-1)!.id).toBe(bridge.id);
  });

  test('the ends of a selected deck are handles', async () => {
    const e = await standInEditor();
    e.session.select(['b1']);
    e.drag([6, 0], [10, -2]);
    expect(find(e, 'b1').to).toEqual([10, 0, -2]);
    expect(find(e, 'b1').from).toEqual([-6, 2, 0]);
    e.session.undo();
    expect(find(e, 'b1').to).toEqual([6, 2, 0]);
  });
});

test('draws the selection, the brush, the ghost and a deck under way, and nothing while playing', async () => {
  const e = await standInEditor();
  const count = (): number => {
    const shapes = new ShapeList();
    e.tools.draw(shapes);
    return shapes.lines.count;
  };
  expect(count()).toBe(0);
  e.session.select(['u1', 'o1', 'b1']);
  const selected = count();
  expect(selected).toBeGreaterThan(0);
  e.tools.pointerMove(e.input(0, 0));
  for (const tool of ['raise', 'place', 'bridge'] as const) {
    e.session.setTool(tool);
    expect(count()).toBeGreaterThan(selected);
  }
  e.tools.pointerDown(e.input(0, 0));
  e.tools.pointerMove(e.input(8, 8));
  expect(count()).toBeGreaterThan(selected);
  e.tools.escape();
  await e.session.start();
  expect(count()).toBe(0);
});

test('capture points and resource nodes are placed, picked by their circle, drawn and undone', async () => {
  const e = await standInEditor();
  e.session.setTool('place');
  e.session.setSettings({ place: { kind: 'capture_point', radius: 6, owner: 'red', resource: null } });
  e.drag([-10, -8]);
  e.session.setSettings({ place: { kind: 'resource_node', radius: 2, resource: 'ore' } });
  e.drag([-12, -8]);
  const [point, node] = e.session.document.objects.slice(-2) as any[];
  expect([point.kind, point.owner, point.resource, point.radius]).toEqual(['capture_point', 'red', null, 6]);
  expect([node.kind, node.resource, node.x, node.z]).toEqual(['resource_node', 'ore', -12, -8]);
  await e.session.settled();
  expect(e.host.shown.objects.length).toBe(e.session.document.objects.length);

  // The smallest circle under the pointer, and a unit in a circle before the circle
  const doc = e.session.document;
  const under = (x: number, z: number) => pickObject(doc, down(x, z), [x, 0, z]);
  expect(under(-12, -8)).toBe(node.id);
  expect(under(-6, -8)).toBe(point.id);
  expect(pickObject(doc, down(-6, -8))).toBeNull();
  const unit = addObjects(doc, [{ kind: 'unit', archetype: 'walker', faction: 'red', x: -12, z: -8, yaw: 0 }]);
  expect(pickObject(unit.doc, down(-12, -8), [-12, 0, -8])).toBe(unit.ids[0]!);

  // A click selects the circle; a drag that starts on it draws a box
  e.session.setTool('select');
  e.drag([-6, -8]);
  expect([...e.session.selection]).toEqual([point.id]);
  e.session.select([]);
  e.drag([-6, -8], [15, -1]);
  expect([...e.session.selection]).toEqual(['s1']);

  // Move drags what is selected, also by ground inside a circle
  const at = (id: string) => { const o = e.session.document.objects.find((v) => v.id === id) as any; return [o.x, o.z]; };
  const before = at('s1');
  e.session.setTool('move');
  e.drag([-6, -8], [-6, 0]);
  expect(at('s1')).toEqual([before[0], before[1] + 8]);
  expect(at(point.id)).toEqual([-10, -8]);
  e.session.undo();
  e.session.select([point.id]);
  e.drag([-6, -8], [-6, 0]);
  expect(at(point.id)).toEqual([-10, 0]);
  e.session.undo();
  e.session.setTool('select');

  const shapes = new ShapeList();
  e.tools.draw(shapes);
  expect(shapes.lines.count).toBeGreaterThan(0);

  e.session.undo();
  e.session.undo();
  expect(e.session.document.objects.some((o) => o.id === point.id || o.id === node.id)).toBe(false);
});
