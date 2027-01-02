#!/usr/bin/env bun
/**
 * `bun scripts/check-guide.ts [--keep <dir>]` builds the game of docs/guide the way a reader does:
 * a game from the packed engine, then every chapter's code blocks in order. Each block must say what
 * it is, in its fence:
 *
 *   ```blood file=units.blood   written to that file of the game
 *   ```sh run                   run in the game's folder
 *   ```sh skip                  needs a person or a long-lived server; not run
 *   ```ts skip                  shows a part of a file; not built
 *
 * After each chapter that wrote files the game must pass `bun run check` and `blood test`; at the end
 * it is built and started on a fake GPU.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

export type Block = { lang: string; file?: string; run: boolean; text: string; line: number };

/** The fenced blocks of a chapter. Throws on one that does not say what it is. */
export function parseBlocks(chapter: string, markdown: string): Block[] {
  const blocks: Block[] = [];
  const lines = markdown.split('\n');
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i]!.startsWith('```')) continue;
    const [lang = '', attr = ''] = lines[i]!.slice(3).trim().split(/\s+/);
    const line = i + 1;
    const body: string[] = [];
    for (i++; i < lines.length && lines[i] !== '```'; i++) body.push(lines[i]!);
    if (i >= lines.length) throw new Error(`${chapter}:${line}: fence is never closed`);
    const file = attr.startsWith('file=') ? attr.slice(5) : undefined;
    const run = lang === 'sh' && attr === 'run';
    if (!file && !run && attr !== 'skip') {
      throw new Error(`${chapter}:${line}: a block needs file=<path>, "skip" or "sh run"`);
    }
    blocks.push({ lang, file, run, text: `${body.join('\n')}\n`, line });
  }
  return blocks;
}

function main(): void {
  const root = resolve(import.meta.dir, '..');
  const keep = process.argv.indexOf('--keep');
  const work = keep >= 0 ? resolve(process.argv[keep + 1]!) : mkdtempSync(join(tmpdir(), 'bloodfront-guide-'));
  const game = join(work, 'hill_war');
  const env = { ...process.env, PATH: `${join(homedir(), '.blood/bin')}:${process.env.PATH}` };
  const sh = (command: string, cwd: string, what: string): string => {
    const started = Date.now();
    const done = spawnSync('bash', ['-eo', 'pipefail', '-c', command], { cwd, env, encoding: 'utf8', maxBuffer: 1 << 26 });
    if (done.status !== 0) {
      throw new Error(`${what} failed:\n$ ${command}\n${done.stdout.slice(-8000)}\n${done.stderr.slice(-8000)}`);
    }
    console.log(`  ok ${((Date.now() - started) / 1000).toFixed(1)}s  ${command.trim().split('\n').join('; ')}`);
    return done.stdout;
  };

  rmSync(game, { recursive: true, force: true });
  mkdirSync(join(work, 'engine'), { recursive: true });
  sh(`bun pm pack --destination '${join(work, 'engine')}' >/dev/null`, root, 'packing the engine');
  const tarball = readdirSync(join(work, 'engine')).find((f) => f.endsWith('.tgz'))!;
  sh(`./bloodfront new '${game}' --name hill_war --engine 'file:${join(work, 'engine', tarball)}' >/dev/null`, root, 'bloodfront new');
  sh('bun install >/dev/null', game, 'bun install');

  const guide = join(root, 'docs/guide');
  for (const chapter of readdirSync(guide).filter((f) => /^\d\d-.*\.md$/.test(f)).sort()) {
    const blocks = parseBlocks(chapter, readFileSync(join(guide, chapter), 'utf8'));
    if (!blocks.some((b) => b.file || b.run)) continue;
    console.log(chapter);
    for (const block of blocks) {
      if (block.file) {
        const path = join(game, block.file);
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, block.text);
      } else if (block.run) {
        sh(block.text, game, `${chapter}:${block.line}`);
      }
    }
    // What the reader has after this chapter holds together, whether or not the chapter says to check.
    if (blocks.some((b) => b.file)) {
      sh('bun run check >/dev/null && blood test hill_war >/dev/null', game, `after ${chapter}`);
    }
  }

  // Chapter 4 captures into aov/: a relative path means the game's folder, not the installed engine's.
  if (!existsSync(join(game, 'aov'))) throw new Error('capture --out aov did not write into the game');

  console.log('the finished game');
  sh('blood lint >/dev/null && bun run build >/dev/null', game, 'the build');
  sh(`bun '${join(root, 'scripts/smoke-game.ts')}' .`, game, 'starting the game');
  if (keep < 0) rmSync(work, { recursive: true, force: true });
}

if (import.meta.main) {
  const started = Date.now();
  main();
  console.log(`guide ok in ${((Date.now() - started) / 1000).toFixed(0)}s`);
}
