// `createGame` on a page with nothing but a canvas, running the real simulation build. Needs
// `scripts/build-wasm.sh` to have run, as the CI job that runs these tests does first.

// @ts-ignore -- bun:test is provided by the Bun test runner at runtime
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { installFakePage } from './fake_page';
import { createGame, type Game } from './game';

const wasm = new URL('../public/bloodfront_sim.wasm', import.meta.url);
// @ts-ignore -- Bun provides `file`
const built: boolean = await Bun.file(wasm).exists();

describe.skipIf(!built)('createGame', () => {
  let page: ReturnType<typeof installFakePage>;
  let game: Game;
  const seen: string[] = [];
  let shapesAtDraw = -1;

  beforeAll(async () => {
    page = installFakePage();
    game = await createGame({
      canvas: page.canvas,
      marquee: page.marquee,
      wasmUrl: wasm.href,
      sim: { useWorker: false },
      camera: { maxDistance: 60 },
      qualityProfiles: { high: { maxParticles: 123 } },
      quality: 'high',
      hooks: {
        onReady: () => seen.push('ready'),
        onHud: (hud) => {
          if (hud) seen.push('hud');
        },
        onSelectionChanged: (ids) => seen.push(`selected ${ids.length}`),
        onDraw: ({ shapes }) => {
          shapesAtDraw = shapes.lines.count;
          shapes.ring([0, 1, 0], 5, [1, 0, 0], 1);
          shapes.dome([0, 0, 0], 5, [0, 1, 0]);
        },
      },
    });
  });
  afterAll(() => {
    game.destroy();
    page.restore();
  });

  test('runs the battle, reports it through hooks and takes the options', async () => {
    await page.frames(10);
    expect(game.sim.tick).toBeGreaterThan(0);
    expect(seen).toContain('ready');
    expect(seen).toContain('hud');
    // A ring has 32 sides, and each frame starts empty.
    expect(shapesAtDraw).toBe(0);
    expect(game.renderer.shapes.lines.count).toBe(64);
    expect(game.camera.getPose().distance).toBeLessThanOrEqual(60);
    expect(game.renderer.getGraphicsProfile().maxParticles).toBe(123);
  });

  test('draws text over the battle, on units too, and drops it with the battle', async () => {
    // The page has no canvas to draw letters on
    const context = {
      measureText: (text: string) => ({
        width: 10 * text.length, actualBoundingBoxLeft: 0, actualBoundingBoxRight: 10 * text.length,
        actualBoundingBoxAscent: 20, actualBoundingBoxDescent: 0,
      }),
      fillText: () => {},
      getImageData: (_x: number, _y: number, w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4).fill(255) }),
    };
    Object.defineProperty(globalThis, 'OffscreenCanvas', { configurable: true, value: class { getContext = () => context; } });
    await game.sim.selectBox(game.camera.viewProj, -1, -1, 1, 1, false);
    await page.frames(2);
    const draw = game.text.draw.bind(game.text);
    let calls = 0;
    game.text.draw = (...args) => {
      const made = draw(...args);
      calls += made;
      return made;
    };
    const [unit] = await game.sim.selectedIds();
    expect(unit).toBeDefined();
    game.text.label('Alpha', { unit });
    await page.frames(2);
    expect(calls).toBeGreaterThan(0);
    await game.reset();
    expect(game.text.count).toBe(0);
    delete (globalThis as Record<string, unknown>).OffscreenCanvas;
  });

  test('gives orders, pauses, steps and resets', async () => {
    await game.sim.selectBox(game.camera.viewProj, -1, -1, 1, 1, false);
    game.dispatch({ kind: 'Stop' });
    game.setPaused(true);
    await page.frames(3);
    const tick = game.sim.tick;
    await page.frames(3);
    expect(game.sim.tick).toBe(tick);
    game.step();
    await page.frames(2);
    expect(game.sim.tick).toBe(tick + 1);
    await game.reset();
    expect(game.sim.tick).toBe(0);
  });

  test('selects units named by game code and reports them like a click', async () => {
    await game.sim.selectBox(game.camera.viewProj, -1, -1, 1, 1, false);
    const own = await game.sim.selectedIds();
    expect(own.length).toBeGreaterThan(1);
    expect(await game.select([own[0]!])).toBe(1);
    expect(await game.select([own[1]!, 12345n], { additive: true })).toBe(2);
    expect(await game.sim.selectedIds()).toEqual([own[0]!, own[1]!]);
    await page.frames(1);
    expect(seen).toContain('selected 2');
    expect(await game.select([])).toBe(0);
  });

  test("calls a game's own exports, and refuses changing ones in a lockstep match", async () => {
    // The engine's exports stand in for a game's: they take the battle handle in the same way.
    expect(await game.sim.queryExport('bf_unit_count')).toBeGreaterThan(0);
    const hud = await game.sim.queryExportJson('bf_write_hud_json');
    expect(hud).toHaveProperty('selected_count');
    await expect(game.sim.callExport('bf_rescue', 1)).rejects.toThrow('no export "bf_rescue"');
    await expect(game.sim.callExport('bf_step')).rejects.toThrow('takes 2 WASM parameters');

    const sim = game.sim.mainThreadSim!;
    const tick = () => sim.stateHash();
    const before = tick();
    const guard = game.sim.guard!;
    guard.locked = true;
    expect(await game.sim.callExport('bf_step', 1)).toBe(0);
    expect(tick()).toBe(before);
    expect(await game.sim.queryExport('bf_unit_count')).toBeGreaterThan(0);
    guard.locked = false;
    await game.sim.callExport('bf_step', 1);
    expect(tick()).not.toBe(before);
    await game.reset();
  });

  test('a hook that claims a key keeps it from the engine', async () => {
    const press = (code: string) => page.window.dispatchEvent(Object.assign(new Event('keydown'), { code, shiftKey: false }));
    game.setPaused(false);
    const off = game.on({ onKeyDown: (e) => e.code === 'Space' });
    press('Space');
    expect(game.paused).toBe(false);
    off();
    press('Space');
    expect(game.paused).toBe(true);

    const seen: string[] = [];
    const removals = [
      game.on({ onKeyDown: () => void seen.push('game') }),
      game.on({ onKeyDown: (e) => { seen.push('tool'); return e.code === 'KeyT'; } }, { first: true }),
    ];
    press('KeyT');
    expect(seen).toEqual(['tool']);
    press('KeyY');
    expect(seen).toEqual(['tool', 'tool', 'game']);
    for (const remove of removals) remove();
  });

  test('destroy stops the loop and the GPU', async () => {
    expect(page.running).toBe(true);
    game.destroy();
    expect(page.running).toBe(false);
    expect(page.gpu.deviceDestroyed).toBe(true);
  });
});
