import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { exportNames, renderExports } from './exports';

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');

test('generated exports and a game\'s own make up the whole ABI the demo exports', () => {
  const own = '@export("bf_create")\npub fn bf_create(seed: u64) -> u64 { 0 }\n';
  const generated = exportNames(renderExports('game', [own]));
  const demo = exportNames(read('../examples/skirmish_demo/web.blood'));
  const fixtureOnly = ['bf_create_field'];
  expect([...generated, 'bf_create'].sort()).toEqual(demo.filter((name) => !fixtureOnly.includes(name)).sort());
});

test('a game keeps its own version of an export, and its rules run on every step', () => {
  const own = [
    'namespace game\n\npub fn rules() -> bfground.GameRules { bfground.GameRules.none() }\n',
    'namespace game\n\n@export("bf_tick")\npub fn bf_tick(handle: u64) -> u64 { 0 }\n',
  ];
  const text = renderExports('game', own);
  expect(text.startsWith('namespace game\n')).toBe(true);
  expect(exportNames(text)).not.toContain('bf_tick');
  expect(text).toContain('bfweb.step(handle, steps, rules())');
  expect(text).toContain('bfweb.step_fast(handle, steps, rules())');
  expect(renderExports('game', [])).toContain('bfweb.step(handle, steps) }');
});
