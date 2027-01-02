// @ts-ignore -- bun:test is provided by the Bun test runner at runtime
import { describe, expect, test } from 'bun:test';
// @ts-ignore -- Node's files are there under the Bun test runner
import { readFileSync } from 'node:fs';
import firstExport from './first_editor_export.json';
import { findProblems } from './checks';
import { checkTerrainShape, DEFAULT_TERRAIN, decodeMap, encodeMap, MapError } from './map_file';
import { changedParts } from './history';
import { testMap } from './test_map';

const doc = testMap();
const file = encodeMap(doc);

/** The fixture's file with `change` made to it. */
function changed(change: (root: any) => void): string {
  const root = JSON.parse(file);
  change(root);
  return JSON.stringify(root);
}

describe('the map file', () => {
  test('gives back everything that was in the map, to the bit', () => {
    const back = decodeMap(file);
    expect(back).toEqual(doc);
    expect(new Uint8Array(back.terrain.heights.buffer)).toEqual(new Uint8Array(doc.terrain.heights.buffer));
    expect(encodeMap(back)).toBe(file);
    expect(findProblems(back)).toEqual([]);
  });

  test('keeps the sections the loader reads at the top, in snake_case', () => {
    const root = JSON.parse(file);
    expect(root.bfmap).toBe(1);
    expect(root.weapons[0].muzzle_speed).toBe(90);
    expect(root.map.terrain.cell_size).toBe(2);
    expect(root.map.environment.weather.snow_cover).toBe(0);
    expect(root.map.objects[4].max_health).toBe(900);
    expect(root.map.ground_layers[0].tile_size).toBe(3);
    expect(root.game_rules).toEqual({ victory: 'points' });
    expect(root.map.spawn_zones).toEqual([{ x: 1 }]);
  });

  test('has one entry and one object a line, and the same keys whatever order an edit left them in', () => {
    const lines = file.split('\n');
    expect(lines.filter((l) => l.startsWith('{"kind":'))).toHaveLength(doc.objects.length);
    expect(lines.filter((l) => l.startsWith('{"name":"gun"'))).toHaveLength(1);
    const shuffled = { ...doc, objects: doc.objects.map((o) => Object.fromEntries(Object.entries(o).reverse()) as typeof o) };
    expect(encodeMap(shuffled)).toBe(file);
  });

  test('fills in what a hand-written map leaves out', () => {
    const back = decodeMap(JSON.stringify({
      bfmap: 1,
      map: { name: 'bare', terrain: JSON.parse(file).map.terrain, objects: [] },
    }));
    expect(back.water).toBeNull();
    expect(back.paint).toBeNull();
    expect(back.groundLayers).toBeNull();
    expect(back.environment.weather.rain).toBe(0);
    expect(back.data.weapons).toEqual([]);
  });

  test('reads a plain loader document onto flat ground', () => {
    const { armors, factions } = JSON.parse(file);
    const back = decodeMap(JSON.stringify({ armors, factions, notes: 'kept' }));
    expect(back.terrain.width).toBe(DEFAULT_TERRAIN.width);
    expect(back.terrain.heights.every((h) => h === 0)).toBe(true);
    expect(back.data.factions).toHaveLength(2);
    expect(back.fileExtra).toEqual({ notes: 'kept' });
    expect(decodeMap(encodeMap(back))).toEqual(back);
  });

  test('turns the index of a recipe into the name', () => {
    const back = decodeMap(changed((r) => (r.structures[0].recipes[0].archetype = 1)));
    expect((back.data.structures[0]!.recipes as any)[0].archetype).toBe('barge');
  });

  test('reads what the first editor exports', () => {
    // What `MapEditorController.exportScenarioJson` wrote, kept since that editor is gone
    const scenario = structuredClone(firstExport) as any;
    scenario.editor_map.placed_obstacles = [{ cx: 0, cz: 0, sx: 4, sy: 2.5, sz: 4 }];
    scenario.editor_map.spawned_units = [{ archetype: 1, faction: 1, x: 1, z: 0, yaw: Math.PI }];
    const back = decodeMap(JSON.stringify(scenario, null, 2));
    expect(Array.from(back.terrain.heights)).toEqual([0, 1.25, 2, 3, 4, 5]);
    expect(back.objects).toEqual([
      { kind: 'obstacle', id: 'obstacle-1', x: 0, z: 0, size: [4, 2.5, 4] },
      { kind: 'unit', id: 'unit-1', archetype: 'ifv_recon', faction: 'Dominion', x: 1, z: 0, yaw: Math.PI },
    ]);
    // The one thing wrong with it is the exporter's own: its squad's eyes are below its hull
    expect(findProblems(back).map((p) => p.path)).toEqual(['archetypes[3].eye_height']);
    expect(decodeMap(encodeMap(back))).toEqual(back);

    scenario.editor_map.spawned_units[0].archetype = 9;
    expect(() => decodeMap(JSON.stringify(scenario))).toThrow('editor_map.spawned_units[0].archetype');
  });
});

describe('a file that is not right is refused whole, naming the place', () => {
  const cases: [string, string, (root: any) => void][] = [
    ['no version', 'bfmap: missing', (r) => delete r.bfmap],
    ['a newer version', 'bfmap: the map is of version 2', (r) => (r.bfmap = 2)],
    ['a version that is no number', 'bfmap: expected a version number', (r) => (r.bfmap = 'one')],
    ['a section that is no array', 'weapons: expected an array', (r) => (r.weapons = {})],
    ['an entry that is no object', 'armors[0]: expected an object', (r) => (r.armors[0] = 3)],
    ['an entry without a name', 'armors[0].name: missing', (r) => delete r.armors[0].name],
    ['two entries of one name', 'weapons[1].name: `gun` is already defined', (r) => (r.weapons[1].name = 'gun')],
    ['no map', 'map: expected an object', (r) => delete r.map],
    ['no name', 'map.name: missing', (r) => delete r.map.name],
    ['a grid of one point', 'map.terrain.width', (r) => (r.map.terrain.width = 1)],
    ['a huge grid', 'map.terrain.depth', (r) => (r.map.terrain.depth = 100000)],
    ['no cell size', 'map.terrain.cell_size', (r) => (r.map.terrain.cell_size = 0)],
    ['too few heights', 'map.terrain.heights: expected 234 heights', (r) => (r.map.terrain.width = 18)],
    ['heights that are no base64', 'map.terrain.heights: not base64', (r) => (r.map.terrain.heights = '!!')],
    ['a height that is not finite', 'map.terrain.heights[0]', (r) => {
      r.map.terrain.heights = btoa(String.fromCharCode(0, 0, 0x80, 0x7f) + '\0'.repeat(220 * 4));
    }],
    ['water that is no number', 'map.water', (r) => (r.map.water = 'deep')],
    ['objects that are no array', 'map.objects: expected an array', (r) => (r.map.objects = null)],
    ['an unknown kind', 'map.objects[0].kind: unknown kind `dragon`', (r) => (r.map.objects[0].kind = 'dragon')],
    ['a kind from Object', 'map.objects[0].kind: unknown kind', (r) => (r.map.objects[0].kind = 'toString')],
    ['a missing field', 'map.objects[0].yaw: missing', (r) => delete r.map.objects[0].yaw],
    ['a null coordinate', 'map.objects[2].x: expected a finite number', (r) => (r.map.objects[2].x = null)],
    ['a short point', 'map.objects[4].from: expected 3 numbers', (r) => (r.map.objects[4].from = [1, 2])],
    ['a duplicate id', 'map.objects[1].id: `u1` is already used', (r) => (r.map.objects[1].id = 'u1')],
    ['paint of something else', 'map.paint', (r) => (r.map.paint = btoa('hello'))],
    ['no layers', 'map.ground_layers: expected 1 to 8', (r) => (r.map.ground_layers = [])],
    ['two layers of one name', 'map.ground_layers[1].name', (r) => (r.map.ground_layers[1].name = 'road')],
    ['a picture that is a number', 'map.ground_layers[1].albedo', (r) => (r.map.ground_layers[1].albedo = 4)],
    ['an hour past the day', 'map.environment.hours', (r) => (r.map.environment.hours = 25)],
    ['too much rain', 'map.environment.weather.rain', (r) => (r.map.environment.weather.rain = 2)],
    ['wind of one number', 'map.environment.weather.wind', (r) => (r.map.environment.weather.wind = [1])],
  ];
  test.each(cases)('%s', (_name: string, message: string, change: (root: any) => void) => {
    const source = changed(change);
    expect(() => decodeMap(source)).toThrow(message);
    expect(() => decodeMap(source)).toThrow(MapError);
  });

  test('not a map at all', () => {
    expect(() => decodeMap('{"half":')).toThrow('not a JSON file');
    expect(() => decodeMap('[]')).toThrow('expected an object');
    expect(() => decodeMap('{"name":"a package"}')).toThrow('not a Bloodfront map');
    // Too large for a number: JSON reads it as infinity
    expect(() => decodeMap(file.replace('"range":40', '"range":1e999'))).toThrow('weapons[0].range: expected a finite number');
  });
});

test('capture points and resource nodes, from the file the Blood loader is tested with', () => {
  const source = readFileSync(new URL('../../../../engine/ground/map_file_tests.blood', import.meta.url), 'utf8');
  const shared = source.split('priv const MF_FILE: str = """\n')[1]!.split('\n"""')[0]!;
  const back = decodeMap(shared);
  const zones = back.objects.filter((o) => o.kind === 'capture_point' || o.kind === 'resource_node');
  expect(zones).toEqual([
    { kind: 'capture_point', id: 'c1', x: 1, z: -1, radius: 2, owner: 'blue', captureRate: 0.2, resource: 'ore', income: 3, victoryPoints: 1 },
    { kind: 'capture_point', id: 'c2', x: -2, z: 2, radius: 1, owner: null, captureRate: 0.5, resource: null, income: 0, victoryPoints: 0 },
    { kind: 'resource_node', id: 'n1', x: -1, z: 1, radius: 1.5, resource: 'ore', amount: 500, harvest: 2 },
  ]);
  expect(findProblems(back).filter((p) => zones.some((o) => o.id === p.object))).toEqual([]);
  // Written as the loader read them, to the byte
  const lines = (text: string) => text.split('\n').filter((l) => /^\{"kind":"(capture_point|resource_node)"/.test(l));
  expect(lines(encodeMap(back))).toEqual(lines(shared));
});

test('a map carries its own files, and only sound ones', () => {
  const doc = { ...testMap(), assets: [{ key: 'tree', name: 'Tree é', kind: 'model' as const, bytes: new Uint8Array([0, 1, 254, 255]) }] };
  const text = encodeMap(doc);
  expect(decodeMap(text).assets).toEqual(doc.assets);
  expect(encodeMap(decodeMap(text))).toBe(text);
  expect(encodeMap(testMap())).not.toContain('"assets"');
  expect(changedParts(testMap(), doc).assets).toBe(true);
  expect(changedParts(doc, decodeMap(text)).assets).toBe(false);

  const withAssets = (assets: unknown): string => {
    const file = JSON.parse(text);
    file.map.assets = assets;
    return JSON.stringify(file);
  };
  const one = { key: 'a', name: 'A', kind: 'texture', base64: '' };
  expect(() => decodeMap(withAssets([one, one]))).toThrow('map.assets[1].key: `a` is already defined');
  expect(() => decodeMap(withAssets([{ ...one, kind: 'sound' }]))).toThrow('map.assets[0].kind');
  expect(() => decodeMap(withAssets([{ ...one, base64: 5 }]))).toThrow('map.assets[0].base64');
});

test('the rules the loader in Blood has', () => {
  expect(() => checkTerrainShape({ width: 4097, depth: 3, cellSize: 9, originX: 0, originZ: 0 })).toThrow('map.terrain.cell_size: the field is too large');
  const doc = testMap();
  const flat = { ...doc, objects: [{ kind: 'obstacle' as const, id: 'o1', x: 0, z: 0, size: [4, 0, 4] as const }] };
  expect(findProblems(flat).map((p) => `${p.path}: ${p.message}`)).toContain('map.objects[0].size: must be positive');
});
