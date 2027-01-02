// The elements `TacticalHud` draws into, added to a page that has none of its own. The demo page
// (`index.html`) lays them out beside its other panels; `hud_markup.test.ts` holds the two alike.

/** Panels of the HUD, each with the id that shows the page already has it. */
export const HUD_PANELS: ReadonlyArray<readonly [id: string, html: string]> = [
  [
    'faction-switcher',
    `<section class="panel panel-telemetry">
      <div id="faction-switcher" class="faction-switcher" aria-label="Active Command Faction"></div>
    </section>`,
  ],
  ['rts-panel', '<section id="rts-panel" class="panel panel-rts hidden" aria-label="RTS Economy and Production"></section>'],
  [
    'mode-banner',
    `<div class="top-banners">
      <div id="mode-banner" class="mode-banner hidden"></div>
      <div id="toast-banner" class="toast-banner hidden"></div>
    </div>`,
  ],
  ['profiler-panel', '<section id="profiler-panel" class="panel panel-profiler hidden" aria-label="Performance Profiler"></section>'],
  [
    'minimap-canvas',
    `<section class="panel panel-minimap" aria-label="Tactical Radar Minimap">
      <div class="subpanel-header"><span>TACTICAL RADAR</span><span class="subpanel-hint">LMB pan · RMB move</span></div>
      <canvas id="minimap-canvas" width="196" height="156"></canvas>
    </section>`,
  ],
  ['selection-card', '<section id="selection-card" class="panel panel-selection" aria-label="Selected Unit Card"></section>'],
  [
    'ability-slots',
    `<section class="panel panel-orbital" aria-label="Orbital Support Bar">
      <div id="orbital-status" class="orbital-status"></div>
      <div id="ability-slots" class="ability-slots"></div>
    </section>`,
  ],
];

export const KEYS_MODAL_HTML = `<div id="keys-modal" class="keys-overlay hidden" role="dialog" aria-modal="true" aria-labelledby="keys-modal-title">
  <div class="keys-card panel">
    <header class="keys-header">
      <div class="title-badge"><span class="title-accent"></span><h2 id="keys-modal-title" class="keys-title">KEYBINDINGS</h2></div>
      <div class="keys-header-actions">
        <button id="btn-keys-reset" class="ctrl-btn" type="button">RESET DEFAULTS</button>
        <button id="btn-keys-close" class="ctrl-btn ctrl-btn-primary" type="button"><span>CLOSE</span> <kbd>Esc</kbd></button>
      </div>
    </header>
    <p class="keys-subtitle">Click any action badge to rebind. Changes persist immediately.</p>
    <div id="keys-list" class="keys-list"></div>
  </div>
</div>`;

export function mountHudMarkup(): void {
  const missing = HUD_PANELS.filter(([id]) => !document.getElementById(id));
  if (missing.length > 0) {
    let hud = document.getElementById('hud');
    if (!hud) {
      hud = document.createElement('div');
      hud.id = 'hud';
      hud.className = 'hud';
      hud.setAttribute('aria-live', 'polite');
      document.body.appendChild(hud);
    }
    for (const [, html] of missing) hud.insertAdjacentHTML('beforeend', html);
  }
  if (!document.getElementById('keys-modal')) document.body.insertAdjacentHTML('beforeend', KEYS_MODAL_HTML);
}
