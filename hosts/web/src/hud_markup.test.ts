// @ts-ignore -- bun:test is provided by the Bun test runner at runtime
import { expect, test } from 'bun:test';
import { HUD_PANELS, KEYS_MODAL_HTML } from './hud_markup';

// @ts-ignore -- Bun provides `file`
const demo: string = await Bun.file(new URL('../index.html', import.meta.url)).text();
const ids = (html: string): string[] => Array.from(html.matchAll(/\sid="([^"]+)"/g), (m) => m[1]!);

test('a page without its own HUD gets every element the demo page has for it', () => {
  const mounted = ids(HUD_PANELS.map(([, html]) => html).join('') + KEYS_MODAL_HTML);
  const inDemo = new Set(ids(demo));
  expect(mounted.filter((id) => !inDemo.has(id))).toEqual([]);
  for (const [id, html] of HUD_PANELS) expect(ids(html)).toContain(id);
  // Every id `TacticalHud` looks up.
  const needed = [
    'minimap-canvas', 'faction-switcher', 'rts-panel', 'profiler-panel', 'selection-card', 'ability-slots',
    'orbital-status', 'mode-banner', 'toast-banner', 'keys-modal', 'keys-list', 'btn-keys-reset', 'btn-keys-close',
  ];
  expect(needed.filter((id) => !mounted.includes(id))).toEqual([]);
});
