// Loading, updating and saving maps through `createGame`, on the real simulation build (as
// `game.test.ts`, which needs `scripts/build-wasm.sh` to have run).

// @ts-ignore -- bun:test is provided by the Bun test runner at runtime
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { installFakePage } from './fake_page';
import { createGame, type Game } from './game';
import { setCells, setHeights } from './map_editor/edits';
import { type MapDocument } from './map_editor/map_document';
import { encodeMap, MapError } from './map_editor/map_file';
import type { MapHost } from './map_editor/map_host';
import { testMap, testPaint } from './map_editor/test_map';
import { MAP_MESH_BASE } from './map_host_game';

const wasm = new URL('../public/bloodfront_sim.wasm', import.meta.url);
// @ts-ignore -- Bun provides `file`
const built: boolean = await Bun.file(wasm).exists();

/** A one-triangle binary glTF. */
function triangleGlb(): Uint8Array {
  const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
  let json = JSON.stringify({
    asset: { version: '2.0' },
    buffers: [{ byteLength: positions.byteLength }],
    bufferViews: [{ buffer: 0, byteLength: positions.byteLength }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [1, 1, 0] }],
    materials: [{ pbrMetallicRoughness: { baseColorFactor: [0.5, 0.25, 0.125, 1] } }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, material: 0 }] }],
    nodes: [{ mesh: 0 }],
    scenes: [{ nodes: [0] }],
    scene: 0,
  });
  json = json.padEnd(Math.ceil(json.length / 4) * 4, ' ');
  const out = new Uint8Array(12 + 8 + json.length + 8 + positions.byteLength);
  const view = new DataView(out.buffer);
  view.setUint32(0, 0x46546c67, true);
  view.setUint32(4, 2, true);
  view.setUint32(8, out.length, true);
  view.setUint32(12, json.length, true);
  view.setUint32(16, 0x4e4f534a, true);
  out.set(new TextEncoder().encode(json), 20);
  view.setUint32(20 + json.length, positions.byteLength, true);
  view.setUint32(24 + json.length, 0x004e4942, true);
  out.set(new Uint8Array(positions.buffer), 28 + json.length);
  return out;
}

function testDoc(): MapDocument {
  const glb = triangleGlb();
  return {
    ...testMap(),
    assets: [
      { key: 'tree', name: 'Tree', kind: 'model', bytes: glb },
      { key: 'portal', name: 'Portal', kind: 'model', bytes: glb },
    ],
  };
}

const moved = (doc: MapDocument, id: string, x: number): MapDocument =>
  ({ ...doc, objects: doc.objects.map((o) => (o.id === id ? { ...o, x } : o)) });

describe.skipIf(!built)('maps in createGame', () => {
  let page: ReturnType<typeof installFakePage>;
  let game: Game;
  const doc = testDoc();

  beforeAll(async () => {
    page = installFakePage();
    game = await createGame({
      canvas: page.canvas, marquee: page.marquee, wasmUrl: wasm.href, sim: { useWorker: false },
      map: encodeMap(doc),
    });
    game.setPaused(true);
  });
  afterAll(() => {
    game.destroy();
    page.restore();
  });

  /** The hash of the battle after loading `map` into it from nothing. */
  const hashOf = async (map: MapDocument): Promise<bigint> => {
    await game.loadMap(map);
    return game.sim.stateHash;
  };

  test('starts on the map it is given, and offers the editor what its contract names', async () => {
    const host: MapHost = game;
    expect(host.mapAssets).toEqual([]);
    expect([game.sim.gridWidth, game.sim.gridDepth]).toEqual([17, 13]);
    expect(game.sim.unitCount).toBe(1);
    expect(game.ground.active).toBe(true);
    expect(game.renderer.getTimeOfDay()).toBe(17.5);
    await page.frames(3);
    expect(game.sim.tick).toBe(0);
  });

  test('updating gives the battle that loading the result would', async () => {
    await game.loadMap(doc);
    const shifted = moved(doc, 'u1', -2);
    await game.updateMap(doc, shifted);
    const afterMove = game.sim.stateHash;
    expect(await hashOf(shifted)).toBe(afterMove);

    const raised = setHeights(shifted, { x0: 1, z0: 1, x1: 4, z1: 3 }, new Float32Array([1, 2, 3, 1, 2, 3]));
    await game.updateMap(shifted, raised);
    await page.frames(2);
    const afterBrush = game.sim.stateHash;
    expect(afterBrush).not.toBe(afterMove);
    expect(await hashOf(raised)).toBe(afterBrush);
  });

  test('a stroke of heights leaves updateMap nothing to do', async () => {
    await game.loadMap(doc);
    const rect = { x0: 1, z0: 1, x1: 3, z1: 3 };
    const values = new Float32Array([2, 2, 2, 2]);
    await game.setMapHeights(rect, values);
    await page.frames(2);
    const stroked = game.sim.stateHash;
    const next = setHeights(doc, rect, values);
    await game.updateMap(doc, next);
    expect(game.sim.stateHash).toBe(stroked);
    expect(await hashOf(next)).toBe(stroked);
  });

  test('costs and cover reach the battle, live or by a load, and come back in what is saved', async () => {
    await game.loadMap(doc);
    const plain = game.sim.stateHash;
    const rect = { x0: 2, z0: 2, x1: 5, z1: 3 };
    const costed = setCells(doc, 'cost', rect, new Uint8Array([0, 5, 0]));
    // Live: the same grid, no load
    await game.updateMap(doc, costed);
    await page.frames(2);
    const live = game.sim.stateHash;
    expect(live).not.toBe(plain);
    expect(await hashOf(costed)).toBe(live);
    const covered = setCells(costed, 'cover', rect, new Uint8Array([10, 20, 30]));
    await game.updateMap(costed, covered);
    const saved = await game.saveMap('saved');
    expect(saved.cost).toEqual(covered.cost!);
    expect(saved.cover).toEqual(covered.cover!);
    await game.updateMap(covered, doc);
    await page.frames(2);
    expect(game.sim.stateHash).toBe(plain);
  });

  test('several updates asked for at once end on the last one', async () => {
    await game.loadMap(doc);
    const [a, b, c] = [moved(doc, 'u1', -3), moved(doc, 'u1', -2), moved(doc, 'u1', -1)];
    await Promise.all([game.updateMap(doc, a), game.updateMap(a, b), game.updateMap(b, c)]);
    const updated = game.sim.stateHash;
    expect(await hashOf(c)).toBe(updated);
  });

  test('another size of ground takes the grid and camera with it', async () => {
    await game.loadMap(doc);
    const { terrain } = doc;
    const wide: MapDocument = {
      ...doc, paint: null,
      terrain: { ...terrain, width: 33, depth: 25, originX: -32, originZ: -24, heights: new Float32Array(33 * 25) },
    };
    await game.updateMap(doc, wide);
    expect([game.sim.gridWidth, game.sim.worldWidth]).toEqual([33, 64]);
    expect(game.ground.map).toEqual({ originX: -32, originZ: -24, width: 64, depth: 48 });
    await page.frames(2);
  });

  test('a refused map leaves the battle alone', async () => {
    await game.loadMap(doc);
    const before = game.sim.stateHash;
    const bad: MapDocument = { ...doc, objects: doc.objects.map((o) => (o.id === 'u1' ? { ...o, archetype: 'nobody' } : o)) };
    const error = await game.updateMap(doc, bad).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(MapError);
    expect((error as MapError).path).toBe('map.objects[0].archetype');
    await expect(game.loadMap('{')).rejects.toThrow('not a JSON file');
    await expect(game.loadMap({ ...doc, paint: testPaint(8, 8) })).rejects.toThrow('map.paint');
    expect(game.sim.stateHash).toBe(before);
    expect(game.sim.gridWidth).toBe(17);
  });

  test('saves the battle as a map, with what only the picture has', async () => {
    await game.loadMap(doc);
    const saved = await game.saveMap('Saved');
    expect(saved.name).toBe('Saved');
    expect(saved.objects.filter((o) => o.kind === 'prop')).toHaveLength(1);
    expect(saved.objects.find((o) => o.kind === 'tunnel')).toMatchObject({ model: 'portal' });
    expect(JSON.stringify(saved.objects)).not.toContain(String(MAP_MESH_BASE));
    expect(saved.assets).toEqual(doc.assets);
    expect(saved.environment.hours).toBe(17.5);
    expect(saved.paint).toEqual(doc.paint);
    const hash = game.sim.stateHash;
    expect(await hashOf(saved)).toBe(hash);
  });

  test('a reset takes the map off the picture again', async () => {
    await game.loadMap(doc);
    await game.reset();
    expect(game.renderer.getTimeOfDay()).toBeNull();
    expect(game.sim.gridWidth).not.toBe(17);
  });
});
