#!/usr/bin/env bun
/**
 * `bloodfront sync [game-dir]` brings the files a game takes from its installed engine up to date:
 * the engine members of `workspace.blood` and its toolchain pin, and the generated WASM exports.
 * `bloodfront new` and `bloodfront upgrade` both finish with it.
 */
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeExports } from './exports';

export const ENGINE_ROOT = fileURLToPath(new URL('..', import.meta.url));
/** Where a game's package manager puts the engine, relative to the game. */
export const ENGINE_IN_GAME = 'node_modules/bloodfront';

export function toolchainVersion(engineRoot = ENGINE_ROOT): string {
  return readFileSync(join(engineRoot, 'scripts/BLOOD_VERSION'), 'utf8').trim();
}

/** The engine's Blood packages that a game's workspace lists. */
export function engineMembers(engineRoot = ENGINE_ROOT): string[] {
  const engine = readdirSync(join(engineRoot, 'engine')).map((dir) => `engine/${dir}`);
  return [...engine, 'hosts/native', 'hosts/web/abi', 'tools/cli']
    .filter((dir) => existsSync(join(engineRoot, dir, 'package.blood')))
    .sort();
}

/**
 * `workspace.blood` with the engine's members and pin replaced; members of the game's own stay. A
 * copy of the engine under `vendor/bloodfront` is dropped in favour of the installed one.
 */
export function renderWorkspace(current: string | null, members: readonly string[], toolchain: string): string {
  const listed = Array.from(/members:\s*\[([^\]]*)\]/.exec(current ?? '')?.[1]?.matchAll(/"([^"]*)"/g) ?? [], (m) => m[1]!);
  const own = listed.filter((m) => !m.startsWith(`${ENGINE_IN_GAME}/`) && !m.startsWith('vendor/bloodfront/'));
  const all = [...(own.length > 0 ? own : ['.']), ...members.map((m) => `${ENGINE_IN_GAME}/${m}`)];
  return `Workspace {
    members: [
${all.map((m) => `        "${m}"`).join('\n')}
    ]
    toolchain: "${toolchain}"
}
`;
}

/** Returns the names of the WASM exports the game gained. */
export function syncGame(gameDir: string, engineRoot = ENGINE_ROOT): string[] {
  const path = join(gameDir, 'workspace.blood');
  const current = existsSync(path) ? readFileSync(path, 'utf8') : null;
  writeFileSync(path, renderWorkspace(current, engineMembers(engineRoot), toolchainVersion(engineRoot)));
  return writeExports(gameDir);
}

if (import.meta.main) {
  const dir = resolve(process.argv[2] ?? '.');
  const added = syncGame(dir);
  if (added.length > 0) console.log(`New WASM exports: ${added.join(', ')}`);
  console.log(`Synced ${dir} with the installed engine.`);
}
