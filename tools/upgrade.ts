#!/usr/bin/env bun
/**
 * `bloodfront upgrade [version | spec]`, run inside a game: points its `bloodfront` dependency at
 * another version, installs it, and lets that engine bring the game's files up to date.
 */
import { copyFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { ENGINE_IN_GAME } from './sync';

const VERSION = /^v?(\d+)\.(\d+)\.(\d+)$/;

/** The highest `vX.Y.Z` among the lines of `git ls-remote --tags`. */
export function latestTag(refs: string): string | null {
  const tags = Array.from(refs.matchAll(/refs\/tags\/(v\d+\.\d+\.\d+)$/gm), (m) => m[1]!);
  const parts = (tag: string) => tag.slice(1).split('.').map(Number);
  tags.sort((a, b) => {
    const [x, y] = [parts(a), parts(b)];
    return x[0]! - y[0]! || x[1]! - y[1]! || x[2]! - y[2]!;
  });
  return tags.at(-1) ?? null;
}

/** The git URL behind a dependency spec, or `null` when it does not name a git repository. */
export function repositoryOf(spec: string): string | null {
  const [source] = spec.split('#');
  if (source!.startsWith('github:')) return `https://github.com/${source!.slice(7)}.git`;
  return /^git(\+|:)/.test(source!) ? source!.replace(/^git\+/, '') : null;
}

/** The dependency spec to install for `wanted`: a version, a whole spec, or nothing for the latest. */
export function nextSpec(current: string, wanted: string | undefined, latest: () => string | null): string {
  if (wanted !== undefined && !VERSION.test(wanted)) return wanted;
  if (!repositoryOf(current)) {
    if (wanted === undefined) return current;
    throw new Error(`"${current}" has no version tags; give the whole dependency spec instead of "${wanted}"`);
  }
  const tag = wanted === undefined ? latest() : `v${wanted.replace(/^v/, '')}`;
  if (!tag) throw new Error('the repository has no version tags');
  return `${current.split('#')[0]}#${tag}`;
}

function run(cmd: string[], cwd: string): string {
  const result = Bun.spawnSync(cmd, { cwd, stdout: 'pipe', stderr: 'inherit' });
  if (result.exitCode !== 0) throw new Error(`${cmd.join(' ')} failed`);
  return result.stdout.toString();
}

if (import.meta.main) {
  const game = resolve('.');
  const manifestPath = join(game, 'package.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  const current: string | undefined = manifest.dependencies?.bloodfront;
  if (!current) throw new Error('this directory does not depend on bloodfront');

  const spec = nextSpec(current, process.argv[2], () =>
    latestTag(run(['git', 'ls-remote', '--tags', repositoryOf(current)!], game)),
  );
  manifest.dependencies.bloodfront = spec;
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  console.log(`bloodfront: ${current} -> ${spec}`);
  run(['bun', 'install'], game);
  // The engine just installed syncs the game: only it knows its own layout.
  process.stdout.write(run(['bun', join(game, ENGINE_IN_GAME, 'tools/sync.ts'), game], game));
  copyFileSync(join(game, ENGINE_IN_GAME, 'package.lock'), join(game, 'package.lock'));
  process.stdout.write(run(['blood', 'pkg', 'lock'], game));
  process.stdout.write(run(['blood', 'check'], game));
}
