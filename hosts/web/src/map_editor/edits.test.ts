// @ts-ignore -- bun:test is provided by the Bun test runner at runtime
import { describe, expect, test } from 'bun:test';
import { findProblems } from './checks';
import {
  addData, addObjects, copyObjects, createMap, removeData, removeObjects, renameMap, setEnvironment, setHeights, setPaint,
  setWater, updateData, updateObjects, usedBy,
} from './edits';
import { decodeMap, encodeMap } from './map_file';
import { testMap, testPaint } from './test_map';

const doc = testMap();

describe('edits', () => {
  test('a new map is flat, centred and can be saved', () => {
    const fresh = createMap({ name: 'new', width: 65, depth: 33, cellSize: 4 });
    expect([fresh.terrain.originX, fresh.terrain.originZ]).toEqual([-128, -64]);
    expect(decodeMap(encodeMap(fresh))).toEqual(fresh);
    expect(() => createMap({ name: 'x', width: 1, depth: 9, cellSize: 4 })).toThrow('map.terrain.width');
  });

  test('objects are added with new ids, changed, copied and removed, sharing the rest', () => {
    const added = addObjects(doc, [{ kind: 'obstacle', x: 1, z: 1, size: [1, 1, 1] }, { kind: 'obstacle', x: 2, z: 2, size: [1, 1, 1] }]);
    expect(new Set(added.doc.objects.map((o) => o.id)).size).toBe(8);
    expect(added.doc.terrain).toBe(doc.terrain);
    expect(added.doc.data).toBe(doc.data);
    expect(added.doc.objects[0]).toBe(doc.objects[0]!);

    // Only those with the field take it
    const turned = updateObjects(doc, ['u1', 'o1', 'p1'], { yaw: 3 });
    expect(turned.objects.map((o) => ('yaw' in o ? o.yaw : null))).toEqual([3, null, null, 3, null, null]);
    expect(turned.objects[2]).toBe(doc.objects[2]!);
    expect(updateObjects(doc, ['u1'], { yaw: 1.5 })).toBe(doc);
    expect(() => updateObjects(doc, ['u1'], { x: NaN })).toThrow('map.objects[0].x');

    const copied = copyObjects(doc, ['u1', 'b1'], 1, 2);
    expect(copied.doc.objects.slice(-2)).toMatchObject([{ x: -3, z: 4.5 }, { from: [-5, 2, 2], to: [7, 2, 2] }]);
    expect(copied.ids).not.toContain('u1');

    expect(removeObjects(doc, ['u1', 'nothing']).objects).toHaveLength(5);
    expect(removeObjects(doc, ['nothing'])).toBe(doc);
  });

  test('a rectangle of heights, water, paint and the sky', () => {
    const raised = setHeights(doc, { x0: 0, z0: 0, x1: 2, z1: 2 }, new Float32Array([1, 2, 3, 4]));
    expect([0, 1, 17, 18].map((i) => raised.terrain.heights[i])).toEqual([1, 2, 3, 4]);
    expect(doc.terrain.heights[0]).toBe(0);
    expect(raised.objects).toBe(doc.objects);
    expect(setHeights(raised, { x0: 0, z0: 0, x1: 2, z1: 1 }, new Float32Array([1, 2]))).toBe(raised);
    expect(() => setHeights(doc, { x0: 16, z0: 0, x1: 18, z1: 1 }, new Float32Array(2))).toThrow('not on the terrain');
    expect(() => setHeights(doc, { x0: 0, z0: 0, x1: 2, z1: 1 }, new Float32Array(3))).toThrow('expected 2 heights');
    expect(() => setHeights(doc, { x0: 0, z0: 0, x1: 1, z1: 1 }, new Float32Array([NaN]))).toThrow('finite');

    expect(setWater(doc, null).water).toBeNull();
    expect(setWater(doc, -1.5)).toBe(doc);
    expect(setPaint(doc, testPaint())).toBe(doc);
    expect(setPaint(doc, null).paint).toBeNull();
    expect(() => setPaint(doc, new Uint8Array(4))).toThrow('map.paint');

    const dusk = setEnvironment(doc, { hours: null, weather: { snow: 1 } });
    expect(dusk.environment).toMatchObject({ hours: null, weather: { rain: 0.4, snow: 1 } });
    expect(setEnvironment(doc, {})).toBe(doc);
    expect(() => setEnvironment(doc, { weather: { fog: 5 } })).toThrow('map.environment.weather.fog');
    expect(renameMap(doc, 'other').name).toBe('other');
  });
});

describe('data entries', () => {
  test('are added, changed and removed', () => {
    const more = addData(doc, 'resources', { name: 'gas' });
    expect(more.data.resources.map((r) => r.name)).toEqual(['ore', 'gas']);
    expect(more.data.weapons).toBe(doc.data.weapons);
    expect(() => addData(doc, 'resources', { name: 'ore' })).toThrow('already defined');
    expect(() => addData(doc, 'resources', { name: '' })).toThrow('must not be empty');
    const changed = updateData(doc, 'weapons', 'mortar', { min_range: undefined, damage: 31 });
    expect(changed.data.weapons[1]).not.toHaveProperty('min_range');
    expect(changed.data.weapons[1]!.damage).toBe(31);
    expect(changed.data.weapons[0]).toBe(doc.data.weapons[0]!);
    expect(updateData(doc, 'weapons', 'gun', { damage: 5 })).toBe(doc);
    expect(() => updateData(doc, 'weapons', 'gun', { damage: Infinity })).toThrow('finite');
    expect(() => updateData(doc, 'weapons', 'gun', { name: 'mortar' })).toThrow('already defined');
    expect(() => updateData(doc, 'weapons', 'axe', {})).toThrow('there is no `axe`');
    expect(removeData(doc, 'weapons', 'mortar')).toMatchObject({ removed: true });
  });

  test('a rename follows every reference', () => {
    let next = updateData(doc, 'armors', 'plate', { name: 'hide' });
    next = updateData(next, 'weapons', 'gun', { name: 'bow' });
    next = updateData(next, 'archetypes', 'walker', { name: 'scout' });
    next = updateData(next, 'factions', 'red', { name: 'green' });
    next = updateData(next, 'factions', 'blue', { name: 'gold' });
    next = updateData(next, 'resources', 'ore', { name: 'iron' });
    next = updateData(next, 'techs', 'first', { name: 'one' });
    next = updateData(next, 'techs', 'second', { name: 'two' });
    next = updateData(next, 'structures', 'yard', { name: 'dock' });
    expect(findProblems(next)).toEqual([]);
    const text = encodeMap({ ...next, fileExtra: undefined, paint: null, groundLayers: null });
    for (const old of ['plate', 'gun', 'walker', 'red', 'blue', 'ore', 'first', 'second', 'yard']) {
      expect(text).not.toContain(`"${old}"`);
    }
    expect(next.data.structures[0]!.costs).toEqual({ iron: 50 });
    expect(next.objects.slice(0, 2)).toMatchObject([{ archetype: 'scout', faction: 'green' }, { structure: 'dock', faction: 'gold' }]);
    expect(next.objects[2]).toBe(doc.objects[2]!);
    // A faction no entry refers to leaves the lists as they were
    expect(updateData(doc, 'weapons', 'mortar', { name: 'lobber' }).objects).toBe(doc.objects);
  });

  test('what is in use is not removed, and says by what', () => {
    expect(usedBy(doc, 'armors', 'plate')).toEqual(['archetype walker', 'archetype barge']);
    expect(usedBy(doc, 'archetypes', 'walker')).toEqual(['structure yard', 'unit at (-4, 3)']);
    expect(usedBy(doc, 'resources', 'ore')).toEqual(['research first', 'structure yard']);
    expect(usedBy(doc, 'techs', 'first')).toEqual(['research second', 'structure yard']);
    expect(usedBy(doc, 'factions', 'blue')).toEqual(['structure at (8, -6)']);
    expect(removeData(doc, 'weapons', 'gun')).toEqual({ removed: false, usedBy: ['archetype walker'] });
  });
});

test('capture points and resource nodes follow a rename and protect what they name', () => {
  const start = createMap({ name: 'm', width: 17, depth: 17, cellSize: 1 });
  const data = { ...start.data, factions: [{ name: 'red', alliance: 0 }], resources: [{ name: 'ore' }] };
  const { doc } = addObjects({ ...start, data }, [
    { kind: 'capture_point', x: 1, z: 2, radius: 3, owner: 'red', captureRate: 0.2, resource: 'ore', income: 1, victoryPoints: 1 },
    { kind: 'resource_node', x: -4, z: 0, radius: 2, resource: 'ore', amount: 10, harvest: 1 },
  ]);
  expect(usedBy(doc, 'factions', 'red')).toEqual(['capture point at (1, 2)']);
  expect(usedBy(doc, 'resources', 'ore')).toEqual(['capture point at (1, 2)', 'resource node at (-4, 0)']);
  expect(removeData(doc, 'resources', 'ore').removed).toBe(false);
  expect(removeData(doc, 'factions', 'red').removed).toBe(false);
  const renamed = updateData(updateData(doc, 'factions', 'red', { name: 'crimson' }), 'resources', 'ore', { name: 'iron' });
  expect(renamed.objects.map((o: any) => [o.owner, o.resource])).toEqual([['crimson', 'iron'], [undefined, 'iron']]);
});
