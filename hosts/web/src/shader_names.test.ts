// CI has no GPU to compile the shaders, and git merges two branches that add the same name without a word.

// @ts-ignore -- bun:test is provided by the Bun test runner at runtime
import { expect, test } from 'bun:test';
// @ts-ignore -- as is node:fs
import { readFileSync, readdirSync } from 'node:fs';

const SHADERS = new URL('../../../engine/render/shaders/', import.meta.url);
const DECLARATION = /^(?:@[^\n]*\s)?(?:fn|struct|const|var(?:<[^>]*>)?|override|alias)\s+(\w+)/gm;

for (const file of (readdirSync(SHADERS) as string[]).filter((f) => f.endsWith('.wgsl'))) {
  test(`${file} declares every name once`, () => {
    const code: string = readFileSync(new URL(file, SHADERS), 'utf8');
    const names = Array.from(code.matchAll(DECLARATION), (m) => m[1]!);
    expect(names.length).toBeGreaterThan(3);
    expect(names.filter((name, i) => names.indexOf(name) !== i)).toEqual([]);
  });
}
