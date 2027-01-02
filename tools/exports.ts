#!/usr/bin/env bun
/**
 * `bloodfront exports [game-dir]` writes `abi_exports.blood`: the `bf_*` functions the web host
 * calls, forwarding to the installed engine. A game lists only what it does its own way (always
 * `bf_create`), in any other `.blood` file of its package, and that export is left out here.
 */
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const EXPORTS_FILE = 'abi_exports.blood';
const TEMPLATE = fileURLToPath(new URL('../hosts/web/abi/exports.blood.in', import.meta.url));
const EXPORT_NAME = /^\s*@export\("(bf_\w+)"\)/gm;

export function exportNames(source: string): string[] {
  return Array.from(source.matchAll(EXPORT_NAME), (m) => m[1]!);
}

/** The generated file for a package `namespace` whose own sources are `own`. */
export function renderExports(namespace: string, own: readonly string[], template = readFileSync(TEMPLATE, 'utf8')): string {
  const taken = new Set(own.flatMap(exportNames));
  // A game with rules of its own must have every step run them.
  const rules = own.some((source) => /^\s*(pub\s+)?fn\s+rules\s*\(\s*\)/m.test(source));
  const forwarders = template
    .split(/\n\n+/)
    .filter((block) => exportNames(block).some((name) => !taken.has(name)))
    .map((block) => (rules ? block.replace(/bfweb\.(step|step_fast)\(handle, steps\)/, 'bfweb.$1(handle, steps, rules())') : block));
  return [
    `namespace ${namespace}`,
    '// Written by `bloodfront exports`; do not edit. To do one of these your own way, export the same',
    '// name from another file of this package and run it again.',
    ...forwarders,
  ].join('\n\n').trimEnd() + '\n';
}

/** Writes a game's exports file and returns the names that it did not have before. */
export function writeExports(gameDir: string): string[] {
  const sources = readdirSync(gameDir)
    .filter((file) => file.endsWith('.blood') && file !== EXPORTS_FILE)
    .map((file) => readFileSync(join(gameDir, file), 'utf8'));
  const namespace = sources.map((s) => /^namespace\s+(\w+)/m.exec(s)?.[1]).find(Boolean);
  if (!namespace) throw new Error(`no Blood sources in ${gameDir}`);
  const path = join(gameDir, EXPORTS_FILE);
  const before = new Set(existsSync(path) ? exportNames(readFileSync(path, 'utf8')) : []);
  const text = renderExports(namespace, sources);
  writeFileSync(path, text);
  return exportNames(text).filter((name) => !before.has(name));
}

if (import.meta.main) {
  const dir = resolve(process.argv[2] ?? '.');
  const added = writeExports(dir);
  console.log(`${join(dir, EXPORTS_FILE)}: ${added.length} export(s) added`);
}
