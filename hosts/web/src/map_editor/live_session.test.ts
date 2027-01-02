// @ts-ignore -- bun:test is provided by the Bun test runner at runtime
import { describe, expect, test } from 'bun:test';
import { attachEditor } from '../attach_editor';
import { readAsset } from './asset_import';
import { findProblems } from './checks';
import { createLiveSession } from './live_session';
import { decodeMap } from './map_file';
import { testMap } from './test_map';
import { memoryDrafts, memoryFiles, standInEditor, standInHost } from './test_stand_ins';

const unit = (doc: ReturnType<typeof testMap>) => doc.objects.find((o) => o.id === 'u1') as { x: number; z: number };

describe('the battle follows the document', () => {
  test('the map of the tests can be played', () => {
    expect(findProblems(testMap())).toEqual([]);
  });

  test('a slow host gets only the newest document, from what it shows', async () => {
    const { session, host } = await standInEditor();
    host.calls.length = 0;
    host.hold();
    session.updateObject('u1', { x: 1 });
    // Let the first call start before the rest come
    await new Promise((resolve) => setTimeout(resolve, 0));
    for (let x = 2; x <= 10; x++) session.updateObject('u1', { x });
    await host.release();
    await session.settled();
    // One for the first edit, one for all that came while it was under way
    expect(host.calls).toEqual(['update', 'update']);
    expect(host.shown).toBe(session.document);
    expect(unit(host.shown).x).toBe(10);
    expect(host.wrongFrom).toBe(0);
  });

  test('a refused update keeps the document, says why, and the next goes from the last that worked', async () => {
    const { session, host } = await standInEditor();
    const worked = host.shown;
    host.refuse = 'map.objects[0].x: the host will not';
    session.updateObject('u1', { x: 1 });
    await session.settled();
    expect(unit(session.document).x).toBe(1);
    expect(host.shown).toBe(worked);
    expect(session.problems.map((p) => p.message)).toEqual(['map.objects[0].x: the host will not']);
    host.calls.length = 0;
    session.setTool('move');
    await session.settled();
    expect(host.calls).toEqual([]);

    host.refuse = null;
    session.updateObject('u1', { x: 2 });
    await session.settled();
    expect(unit(host.shown).x).toBe(2);
    expect(host.wrongFrom).toBe(0);
    expect(session.problems).toEqual([]);
  });

  test('a map with problems is not sent, and Play refuses with the message', async () => {
    const { session, host, controls } = await standInEditor();
    host.calls.length = 0;
    session.updateData('weapons', 'gun', { range: -1 });
    await session.settled();
    expect(host.calls).toEqual([]);
    expect(session.problems.length).toBeGreaterThan(0);
    await expect(session.start()).rejects.toThrow('weapons[0].range');
    expect(session.play).toBe('editing');
    expect(controls.paused).toBe(true);
    session.undo();
    await session.settled();
    expect(session.problems).toEqual([]);
  });

  test('an edit that cannot be made leaves the document alone and says why', async () => {
    const { session } = await standInEditor();
    const before = session.document;
    session.addData('weapons', { name: 'gun' });
    expect(session.document).toBe(before);
    expect(session.problems[0]!.message).toContain('already defined');
  });
});

describe('Play and Stop', () => {
  test('nothing is edited while playing, and Stop loads the map as it was', async () => {
    const { session, host, controls } = await standInEditor();
    session.select(['u1']);
    session.updateObject('u1', { x: 3 });
    const document = session.document;
    session.setSpeed(2);
    await session.start();
    expect(session.play).toBe('playing');
    expect([controls.paused, controls.speed]).toEqual([false, 2]);

    session.updateObject('u1', { x: 9 });
    session.deleteSelected();
    session.undo();
    expect(session.document).toBe(document);

    controls.tick = 30;
    session.notifyTick();
    expect(session.tick).toBe(30);
    session.step();
    expect(controls.tick).toBe(30);
    session.setPaused(true);
    session.step();
    expect([session.play, controls.tick]).toEqual(['paused', 31]);

    host.calls.length = 0;
    await session.stop();
    expect(host.calls).toEqual(['load']);
    expect(host.shown).toBe(document);
    expect([session.play, session.tick, controls.paused]).toEqual(['editing', 0, true]);
    expect([...session.selection]).toEqual(['u1']);
    session.undo();
    expect(unit(session.document).x).toBe(-4);
  });

  test('the running battle is loaded as a map at once, and not again before it is played', async () => {
    const host = standInHost();
    const controls = { tick: 500, setPaused: () => {}, setSpeed: () => {}, step: () => {} };
    const view = (await standInEditor()).view;
    const session = createLiveSession(host, view, memoryFiles(), { controls });
    await session.openBattle('Running');
    expect(host.calls).toEqual(['save', 'load']);
    expect(session.document.name).toBe('Running');
    await session.start();
    expect(host.calls).toEqual(['save', 'load']);
  });
});

describe('history', () => {
  test('a group is one step, and cancelling it puts the battle back', async () => {
    const { session, host } = await standInEditor();
    session.beginGroup('Slide');
    session.setWater(1);
    session.setWater(2);
    session.endGroup();
    expect(session.undoLabel).toBe('Slide');
    session.undo();
    expect(session.document.water).toBe(-1.5);
    session.redo();
    expect(session.document.water).toBe(2);
    session.beginGroup('Slide');
    session.setWater(9);
    session.cancelGroup();
    await session.settled();
    expect(host.shown.water).toBe(2);
  });

  test('deleting, copying and renaming', async () => {
    const { session, seen } = await standInEditor();
    session.select(['u1', 'o1']);
    session.copySelected();
    expect(session.document.objects.length).toBe(8);
    expect(session.selection.size).toBe(2);
    session.deleteSelected();
    expect(session.document.objects.length).toBe(6);
    expect(session.selection.size).toBe(0);
    session.rename('Other');
    expect(session.document.name).toBe('Other');
    session.focus('u1');
    expect(seen.focused?.[0]).toBe(-4);
  });

  test('a new map keeps the rules and loses the objects', async () => {
    const { session, host } = await standInEditor();
    await session.newMap({ name: 'Blank', width: 33, depth: 17, cellSize: 1 });
    expect(session.document.objects).toEqual([]);
    expect(session.document.data.weapons.length).toBe(2);
    expect(host.shown).toBe(session.document);
    expect([session.undoLabel, session.save.dirty]).toEqual([null, false]);
  });
});

describe('files and drafts', () => {
  test('save, dirty and open', async () => {
    const { session, files, host } = await standInEditor();
    session.rename('Mine');
    expect(session.save.dirty).toBe(true);
    files.saveAs = '';
    expect(await session.saveFile()).toBe(false);
    files.saveAs = 'mine.json';
    expect(await session.saveFile()).toBe(true);
    expect([session.save.dirty, session.save.savedAt !== null]).toEqual([false, true]);
    expect(decodeMap(files.written.get('mine.json')!).name).toBe('Mine');
    session.rename('Changed');
    session.undo();
    expect(session.save.dirty).toBe(false);

    expect(await session.open()).toBe(false);
    files.written.set('broken.json', '{');
    files.opening = 'broken.json';
    await expect(session.open()).rejects.toThrow('not a JSON file');
    expect(session.document.name).toBe('Mine');
    files.opening = 'mine.json';
    host.refuse = 'no room';
    await expect(session.open()).rejects.toThrow('no room');
    host.refuse = null;
    expect(await session.open()).toBe(true);
    expect(host.shown).toBe(session.document);
    expect(session.undoLabel).toBe(null);
  });

  test('what was not saved is offered after a reload and recovered', async () => {
    const drafts = memoryDrafts();
    const first = await standInEditor({ drafts, autosaveDelayMs: 5 });
    first.session.rename('Unsaved work');
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(first.session.save.autosavedAt).not.toBeNull();

    const second = await standInEditor({ drafts });
    const [draft] = await second.session.drafts();
    expect(draft!.name).toBe('Unsaved work');
    await second.session.recoverDraft(draft!);
    expect(second.session.document.name).toBe('Unsaved work');
    expect(second.session.save.dirty).toBe(true);
    expect(second.host.shown).toBe(second.session.document);
    await second.session.saveFile();
    await second.session.flushDraft();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(drafts.drafts.size).toBe(0);
  });
});

describe('assets', () => {
  const bytes = new TextEncoder().encode('not really a model');

  test('imports become assets of the map with keys of their own', async () => {
    const { session } = await standInEditor();
    await session.importAssets([new File([bytes], 'tree.glb'), new File([bytes], 'sand.png')]);
    expect(session.document.assets!.map((a) => [a.key, a.kind])).toEqual([['tree-2', 'model'], ['sand', 'texture']]);
    expect(session.assets.map((a) => a.key)).toEqual(['tree', 'tree-2', 'sand']);
    await expect(session.importAssets([new File([bytes], 'notes.txt')])).rejects.toThrow('not a model or a texture');
    session.undo();
    expect(session.document.assets).toBeUndefined();
  });

  test('a glTF that names other files is refused', () => {
    const gltf = (uri: string) => new TextEncoder().encode(JSON.stringify({ buffers: [{ uri }] }));
    expect(() => readAsset('a.gltf', gltf('a.bin'), new Set())).toThrow('a.bin');
    expect(readAsset('a.gltf', gltf('data:application/octet-stream;base64,AA=='), new Set()).kind).toBe('model');
  });

  test('a dropped model stands where it was dropped, a dropped texture is painted with', async () => {
    const { session } = await standInEditor();
    session.dropAsset('tree', 3.2, -4.4);
    const prop = session.document.objects.at(-1)!;
    expect(prop).toMatchObject({ kind: 'prop', model: 'tree', x: 3, z: -4 });
    expect([...session.selection]).toEqual([prop.id]);

    await session.importAssets([new File([bytes], 'sand.png')]);
    session.dropAsset('sand', 0, 0);
    expect(session.tool).toBe('paint');
    expect(session.settings.paintLayer).toBe('sand');
    expect(session.groundLayers.map((l) => l.name)).toEqual(['road', 'moss', 'sand']);
  });

  test('a texture for a full list of layers takes the place of one nothing is painted with', async () => {
    const { session, ground } = await standInEditor();
    const drop = async (name: string): Promise<void> => {
      await session.importAssets([new File([bytes], `${name}.png`)]);
      session.dropAsset(name, 0, 0);
    };
    for (const name of ['a', 'b', 'c', 'd', 'e', 'f']) await drop(name);
    const used = new Set(['road', 'b', 'f']);
    ground.isUsed = (layer) => used.has(layer);
    await drop('g');
    expect(session.groundLayers.map((l) => l.name)).toEqual(['road', 'moss', 'a', 'b', 'c', 'd', 'g', 'f']);
    ground.isUsed = () => true;
    await drop('h');
    expect(session.groundLayers.map((l) => l.name)).not.toContain('h');
    expect(session.problems.map((p) => p.message).join()).toContain('All 8 ground layers');
  });
});

test('a game whose build cannot load maps is told so when the editor opens', async () => {
  const editor = attachEditor({} as never);
  expect(editor.session).toBeNull();
  await expect(editor.open()).rejects.toThrow('cannot load maps');
  expect(editor.isOpen).toBe(false);
});
