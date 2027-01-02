#!/usr/bin/env bun
/**
 * `bun scripts/smoke-game.ts <game-dir>` starts a built game's battle from the engine installed in
 * it, on a fake GPU and its own WASM build, and fails if no tick runs.
 */
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { installFakePage } from '../hosts/web/src/fake_page';

const game = resolve(process.argv[2] ?? '.');
const { createGame } = await import(resolve(game, 'node_modules/bloodfront/hosts/web/src/sdk.ts'));

const page = installFakePage();
const running = await createGame({
  canvas: page.canvas,
  marquee: page.marquee,
  wasmUrl: pathToFileURL(resolve(game, 'dist/bloodfront_sim.wasm')).href,
  sim: { useWorker: false },
});
await page.frames(20);
assert.ok(running.sim.tick > 0, 'no tick ran');
assert.ok(running.sim.unitCount > 0, 'the battle has no units');
console.log(`game smoke ok: ${running.sim.unitCount} units at tick ${running.sim.tick}`);
running.destroy();
page.restore();
