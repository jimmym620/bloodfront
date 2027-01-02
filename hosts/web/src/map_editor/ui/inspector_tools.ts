// Tool-specific inspector parts: terrain sculpt, paint ground, water, bridge/tunnel, place, sky & weather.

import { type MapDeck } from '../map_document';
import { type EditorSession, type ToolSettings } from '../session';
import { createNumberField, createRangeField, type UndoHooks } from './controls';
import { el, rgbCss } from './dom';
import { selectField } from './inspector_objects';
import { formatClock, polarToWind, windToPolar } from './logic';
import { TOOL_HINTS } from './tool_rail';

function undoHooks(session: EditorSession): UndoHooks {
  return {
    beginGroup: (label) => session.beginGroup(label),
    endGroup: () => session.endGroup(),
    cancelGroup: () => session.cancelGroup(),
  };
}

export function renderTerrainSculptInspector(
  titleEl: HTMLElement,
  subEl: HTMLElement,
  body: HTMLElement,
  session: EditorSession,
): void {
  const tool = session.tool;
  titleEl.textContent = TOOL_HINTS[tool][0];
  subEl.textContent = 'Terrain';

  const s = session.settings;
  const sec = el('div', 'bfe-section');

  const radius = createRangeField({
    id: 'bfe-brush-radius',
    label: 'Brush radius',
    min: 1,
    max: 60,
    step: 1,
    value: s.radius,
    formatValue: (v) => `${v} m`,
    onChange: (v) => session.setSettings({ radius: v }),
  });

  const strength = createRangeField({
    id: 'bfe-brush-strength',
    label: 'Strength',
    min: 5,
    max: 100,
    step: 5,
    value: Math.round(s.strength * 100),
    formatValue: (v) => `${v}%`,
    onChange: (v) => session.setSettings({ strength: v / 100 }),
  });

  const falloffWrap = el('div', 'bfe-field');
  const falloffLbl = el('label', 'bfe-field-label', { for: 'bfe-brush-falloff' });
  falloffLbl.textContent = 'Falloff';
  const falloffSel = el('select', 'bfe-select', { id: 'bfe-brush-falloff' });
  const options: readonly { value: ToolSettings['falloff']; label: string }[] = [
    { value: 'soft', label: 'Soft' },
    { value: 'linear', label: 'Linear' },
    { value: 'flat', label: 'Flat' },
  ];
  for (const o of options) {
    const opt = el('option');
    opt.value = o.value;
    opt.textContent = o.label;
    if (s.falloff === o.value) opt.selected = true;
    falloffSel.appendChild(opt);
  }
  falloffSel.addEventListener('change', () => {
    session.setSettings({ falloff: falloffSel.value as ToolSettings['falloff'] });
  });
  falloffWrap.append(falloffLbl, falloffSel);

  sec.append(radius.root, strength.root, falloffWrap);

  if (tool === 'flatten') {
    const pickRow = el('label', 'bfe-inline-row');
    const pickSpan = el('span');
    pickSpan.textContent = 'Fixed target height';
    const pickCheck = el('input', undefined, { type: 'checkbox' });
    pickCheck.checked = s.flattenTo !== null;
    pickCheck.addEventListener('change', () => {
      session.setSettings({ flattenTo: pickCheck.checked ? (s.flattenTo ?? 10) : null });
    });
    pickRow.append(pickSpan, pickCheck);
    sec.appendChild(pickRow);

    if (s.flattenTo !== null) {
      const target = createNumberField({
        id: 'bfe-flatten-h',
        label: 'Target height',
        value: s.flattenTo,
        unit: 'm',
        step: 0.5,
        onChange: (flattenTo) => session.setSettings({ flattenTo }),
      });
      sec.appendChild(target.root);
    } else {
      const hint = el('p', 'bfe-field-hint');
      hint.textContent = 'Samples the ground height where each stroke begins.';
      sec.appendChild(hint);
    }
  }

  body.appendChild(sec);
}

export function renderPaintInspector(
  titleEl: HTMLElement,
  subEl: HTMLElement,
  body: HTMLElement,
  session: EditorSession,
): void {
  const layers = session.groundLayers;
  titleEl.textContent = 'Paint ground';
  subEl.textContent = `${layers.length} layers`;

  const layerSec = el('div', 'bfe-section');
  const layerTitle = el('div', 'bfe-section-title');
  layerTitle.textContent = 'Texture layers';
  const list = el('div', 'bfe-layer-list');

  // Natural ground (eraser) row
  const naturalBtn = el(
    'button',
    `bfe-layer-row${session.settings.paintLayer === null ? ' bfe-active' : ''}`,
    { type: 'button' },
  );
  const natSwatch = el('span', 'bfe-layer-swatch');
  natSwatch.style.background = 'var(--surface-3)';
  const natInfo = el('span', 'bfe-layer-info');
  const natName = el('div', 'bfe-layer-info-name');
  natName.textContent = 'Natural ground';
  const natSub = el('div', 'bfe-layer-info-sub');
  natSub.textContent = 'Restore unpainted terrain';
  natInfo.append(natName, natSub);
  naturalBtn.append(natSwatch, natInfo);
  naturalBtn.addEventListener('click', () => session.setSettings({ paintLayer: null }));
  list.appendChild(naturalBtn);

  for (const l of layers) {
    const active = session.settings.paintLayer === l.name;
    const btn = el('button', `bfe-layer-row${active ? ' bfe-active' : ''}`, { type: 'button' });
    const swatch = el('span', 'bfe-layer-swatch');
    if (l.picture) {
      swatch.style.backgroundImage = `url(${l.picture})`;
    } else {
      swatch.style.background = rgbCss(l.color, 'var(--surface-3)');
    }
    const info = el('span', 'bfe-layer-info');
    const nameEl = el('div', 'bfe-layer-info-name');
    nameEl.textContent = l.name;
    const sub = el('div', 'bfe-layer-info-sub');
    sub.textContent = active ? 'Active layer' : 'Click to paint';
    info.append(nameEl, sub);
    btn.append(swatch, info);
    btn.addEventListener('click', () => session.setSettings({ paintLayer: l.name }));
    list.appendChild(btn);
  }
  layerSec.append(layerTitle, list);

  const brushSec = el('div', 'bfe-section');
  const radius = createRangeField({
    id: 'bfe-paint-radius',
    label: 'Brush radius',
    min: 1,
    max: 60,
    step: 1,
    value: session.settings.radius,
    formatValue: (v) => `${v} m`,
    onChange: (v) => session.setSettings({ radius: v }),
  });
  const opacity = createRangeField({
    id: 'bfe-paint-opacity',
    label: 'Opacity',
    min: 5,
    max: 100,
    step: 5,
    value: Math.round(session.settings.strength * 100),
    formatValue: (v) => `${v}%`,
    onChange: (v) => session.setSettings({ strength: v / 100 }),
  });
  brushSec.append(radius.root, opacity.root);

  body.append(layerSec, brushSec);
}

export function renderPassageInspector(
  titleEl: HTMLElement,
  subEl: HTMLElement,
  body: HTMLElement,
  session: EditorSession,
): void {
  const { passage, slowCost, radius } = session.settings;
  titleEl.textContent = 'Passage';
  subEl.textContent = 'Movement';

  const sec = el('div', 'bfe-section');
  sec.appendChild(selectField(
    'bfe-passage', 'Ground', ['normal', 'slow', 'blocked'], passage,
    (v) => session.setSettings({ passage: v as ToolSettings['passage'] }),
  ));
  if (passage === 'slow') {
    sec.appendChild(createNumberField({
      id: 'bfe-passage-cost',
      label: 'Movement cost',
      value: slowCost,
      min: 2,
      max: 255,
      step: 1,
      onChange: (v) => session.setSettings({ slowCost: Math.round(Math.min(255, Math.max(2, v))) }),
    }).root);
  }
  sec.appendChild(createRangeField({
    id: 'bfe-passage-radius',
    label: 'Brush radius',
    min: 1,
    max: 60,
    step: 1,
    value: radius,
    formatValue: (v) => `${v} m`,
    onChange: (v) => session.setSettings({ radius: v }),
  }).root);
  const hint = el('p', 'bfe-field-hint');
  hint.textContent = 'Blocked ground is red, slow ground amber. Routes avoid slow ground where another way is cheaper.';
  sec.appendChild(hint);
  body.appendChild(sec);
}

export function renderWaterInspector(
  titleEl: HTMLElement,
  subEl: HTMLElement,
  body: HTMLElement,
  session: EditorSession,
): void {
  const level = session.document.water;
  const enabled = level !== null;
  const undo = undoHooks(session);

  titleEl.textContent = 'Water level';
  subEl.textContent = enabled ? `${level.toFixed(1)} m` : 'Off';

  const sec = el('div', 'bfe-section');
  const toggleRow = el('label', 'bfe-inline-row');
  const toggleText = el('span');
  toggleText.textContent = 'Show water plane';
  const toggle = el('input', undefined, { type: 'checkbox' });
  toggle.checked = enabled;
  toggle.addEventListener('change', () => {
    session.setWater(toggle.checked ? (level ?? 6) : null);
  });
  toggleRow.append(toggleText, toggle);

  const height = createRangeField({
    id: 'bfe-water-height',
    label: 'Water height',
    min: -10,
    max: 40,
    step: 0.5,
    value: level ?? 6,
    disabled: !enabled,
    formatValue: (v) => `${v.toFixed(1)} m`,
    undo,
    undoLabel: 'Set water level',
    onChange: (v) => session.setWater(v),
  });

  const hint = el('p', 'bfe-field-hint');
  hint.textContent = enabled
    ? `Ground below ${level.toFixed(1)} m is submerged. Vehicles cannot cross deep water.`
    : 'Enable water to add a water plane across the map.';

  sec.append(toggleRow, height.root, hint);
  body.appendChild(sec);
}

export function renderDeckToolInspector(
  titleEl: HTMLElement,
  subEl: HTMLElement,
  body: HTMLElement,
  session: EditorSession,
): void {
  const isBridge = session.tool === 'bridge';
  const kind = isBridge ? 'bridge' : 'tunnel';
  const decks = session.document.objects.filter((o): o is MapDeck => o.kind === kind);

  titleEl.textContent = isBridge ? 'Place bridge' : 'Place tunnel';
  subEl.textContent = `${decks.length} placed`;

  const sec = el('div', 'bfe-section');
  const hint = el('p', 'bfe-field-hint');
  hint.textContent =
    'Drag on the map from the start point to the end point. Click any placed span with Select to drag its ends.';

  const d = session.settings.deck;
  const widthField = createNumberField({
    id: 'bfe-new-deck-w',
    label: 'Width',
    value: d.width,
    unit: 'm',
    min: 2,
    max: 40,
    step: 0.5,
    onChange: (width) => session.setSettings({ deck: { ...d, width } }),
  });

  const secondField = isBridge
    ? createNumberField({
        id: 'bfe-new-deck-thick',
        label: 'Slab thickness',
        value: d.thickness,
        unit: 'm',
        min: 0.2,
        max: 10,
        step: 0.2,
        onChange: (thickness) => session.setSettings({ deck: { ...d, thickness } }),
      })
    : createNumberField({
        id: 'bfe-new-deck-head',
        label: 'Clearance height',
        value: d.headroom,
        unit: 'm',
        min: 2,
        max: 24,
        step: 0.5,
        onChange: (headroom) => session.setSettings({ deck: { ...d, headroom } }),
      });

  const hpField = createNumberField({
    id: 'bfe-new-deck-hp',
    label: 'Max health',
    value: d.maxHealth,
    unit: 'hp',
    min: 0,
    step: 50,
    integer: true,
    hint: '0 = indestructible',
    onChange: (maxHealth) => session.setSettings({ deck: { ...d, maxHealth } }),
  });

  sec.append(hint, widthField.root, secondField.root, hpField.root);

  const placedSec = el('div', 'bfe-section');
  const placedTitle = el('div', 'bfe-section-title');
  placedTitle.textContent = isBridge ? 'Placed bridges' : 'Placed tunnels';
  placedSec.appendChild(placedTitle);

  if (decks.length === 0) {
    const empty = el('p', 'bfe-field-hint');
    empty.textContent = isBridge ? 'No bridges placed yet.' : 'No tunnels placed yet.';
    placedSec.appendChild(empty);
  } else {
    const list = el('div', 'bfe-layer-list');
    for (const item of decks) {
      const row = el(
        'button',
        `bfe-layer-row${session.selection.has(item.id) ? ' bfe-active' : ''}`,
        { type: 'button' },
      );
      const info = el('div', 'bfe-layer-info');
      const name = el('div', 'bfe-layer-info-name');
      name.textContent = item.model ? `${isBridge ? 'Bridge' : 'Tunnel'} (${item.model})` : `${isBridge ? 'Bridge' : 'Tunnel'} ${item.id}`;
      const len = Math.hypot(item.to[0] - item.from[0], item.to[2] - item.from[2]);
      const sub = el('div', 'bfe-layer-info-sub');
      sub.textContent = `Width ${item.width} m · Length ${len.toFixed(1)} m`;
      info.append(name, sub);
      row.appendChild(info);
      row.addEventListener('click', () => {
        session.select([item.id], 'replace');
        session.focus(item.id);
      });
      list.appendChild(row);
    }
    placedSec.appendChild(list);
  }

  body.append(sec, placedSec);
}

export function renderPlaceToolInspector(
  titleEl: HTMLElement,
  subEl: HTMLElement,
  body: HTMLElement,
  session: EditorSession,
): void {
  titleEl.textContent = 'Place object';
  subEl.textContent = 'Click map';

  const archetypes = session.document.data.archetypes.map((a) => a.name);
  const structures = session.document.data.structures.map((s) => s.name);
  const factions = session.document.data.factions.map((f) => f.name);
  const models = session.assets.filter((a) => a.kind === 'model').map((a) => a.key);
  const defaultFaction = factions[0] ?? 'Vanguard';
  const resources = session.document.data.resources.map((r) => r.name);

  const cur = session.settings.place ?? {
    kind: 'unit' as const,
    archetype: archetypes[0] ?? 'mbt_vanguard',
    faction: defaultFaction,
  };

  const sec = el('div', 'bfe-section');

  // Kind selector
  const kindField = el('div', 'bfe-field');
  const kindLbl = el('label', 'bfe-field-label', { for: 'bfe-place-kind' });
  kindLbl.textContent = 'Kind';
  const kindSel = el('select', 'bfe-select', { id: 'bfe-place-kind' });
  const kinds: readonly { value: NonNullable<ToolSettings['place']>['kind']; label: string }[] = [
    { value: 'unit', label: 'Unit' },
    { value: 'structure', label: 'Building' },
    { value: 'prop', label: 'Prop' },
    { value: 'obstacle', label: 'Obstacle' },
    { value: 'capture_point', label: 'Capture point' },
    { value: 'resource_node', label: 'Resource node' },
  ];
  for (const k of kinds) {
    const opt = el('option');
    opt.value = k.value;
    opt.textContent = k.label;
    if (cur.kind === k.value) opt.selected = true;
    kindSel.appendChild(opt);
  }
  kindSel.addEventListener('change', () => {
    const next = kindSel.value as NonNullable<ToolSettings['place']>['kind'];
    if (next === 'unit') {
      session.setSettings({
        place: { kind: 'unit', archetype: archetypes[0] ?? 'mbt_vanguard', faction: defaultFaction },
      });
    } else if (next === 'structure') {
      session.setSettings({
        place: { kind: 'structure', structure: structures[0] ?? 'war_factory', faction: defaultFaction },
      });
    } else if (next === 'prop') {
      session.setSettings({
        place: { kind: 'prop', model: models[0] ?? 'pine_cluster.glb' },
      });
    } else if (next === 'capture_point') {
      session.setSettings({
        place: { kind: 'capture_point', radius: 12, owner: null, resource: resources[0] ?? null },
      });
    } else if (next === 'resource_node') {
      session.setSettings({
        place: { kind: 'resource_node', radius: 8, resource: resources[0] ?? '' },
      });
    } else {
      session.setSettings({
        place: { kind: 'obstacle', size: [4, 2, 4] },
      });
    }
  });
  kindField.append(kindLbl, kindSel);
  sec.appendChild(kindField);

  if (cur.kind === 'unit' || cur.kind === 'structure') {
    const list = cur.kind === 'unit' ? archetypes : structures;
    const currentKey = cur.kind === 'unit' ? cur.archetype : cur.structure;
    const assetField = el('div', 'bfe-field');
    const assetLbl = el('label', 'bfe-field-label', { for: 'bfe-place-asset' });
    assetLbl.textContent = cur.kind === 'unit' ? 'Archetype' : 'Building';
    const assetSel = el('select', 'bfe-select', { id: 'bfe-place-asset' });
    for (const name of list) {
      const opt = el('option');
      opt.value = name;
      opt.textContent = name;
      if (name === currentKey) opt.selected = true;
      assetSel.appendChild(opt);
    }
    assetSel.addEventListener('change', () => {
      if (cur.kind === 'unit') {
        session.setSettings({ place: { ...cur, archetype: assetSel.value } });
      } else {
        session.setSettings({ place: { ...cur, structure: assetSel.value } });
      }
    });
    assetField.append(assetLbl, assetSel);

    const facField = el('div', 'bfe-field');
    const facLbl = el('label', 'bfe-field-label', { for: 'bfe-place-fac' });
    facLbl.textContent = 'Faction';
    const facSel = el('select', 'bfe-select', { id: 'bfe-place-fac' });
    for (const name of factions.length > 0 ? factions : ['Vanguard', 'Dominion']) {
      const opt = el('option');
      opt.value = name;
      opt.textContent = name;
      if (name === cur.faction) opt.selected = true;
      facSel.appendChild(opt);
    }
    facSel.addEventListener('change', () => {
      session.setSettings({ place: { ...cur, faction: facSel.value } });
    });
    facField.append(facLbl, facSel);
    sec.append(assetField, facField);
  } else if (cur.kind === 'prop') {
    const modelField = el('div', 'bfe-field');
    const modelLbl = el('label', 'bfe-field-label', { for: 'bfe-place-model' });
    modelLbl.textContent = 'Model';
    const modelSel = el('select', 'bfe-select', { id: 'bfe-place-model' });
    for (const m of models) {
      const opt = el('option');
      opt.value = m;
      opt.textContent = m;
      if (m === cur.model) opt.selected = true;
      modelSel.appendChild(opt);
    }
    modelSel.addEventListener('change', () => {
      session.setSettings({ place: { kind: 'prop', model: modelSel.value } });
    });
    modelField.append(modelLbl, modelSel);
    sec.appendChild(modelField);
  } else if (cur.kind === 'capture_point' || cur.kind === 'resource_node') {
    sec.appendChild(
      createNumberField({
        id: 'bfe-place-radius',
        label: 'Radius',
        value: cur.radius,
        unit: 'm',
        min: 0.5,
        step: 0.5,
        onChange: (radius) => session.setSettings({ place: { ...cur, radius } }),
      }).root,
    );
    if (cur.kind === 'capture_point') {
      sec.append(
        selectField('bfe-place-owner', 'Owner', factions, cur.owner ?? '', (owner) =>
          session.setSettings({ place: { ...cur, owner: owner || null } }), 'Neutral'),
        selectField('bfe-place-res', 'Resource', resources, cur.resource ?? '', (resource) =>
          session.setSettings({ place: { ...cur, resource: resource || null } }), 'None'),
      );
    } else if (resources.length > 0) {
      sec.appendChild(
        selectField('bfe-place-res', 'Resource', resources, cur.resource, (resource) =>
          session.setSettings({ place: { ...cur, resource } })),
      );
    } else {
      const hint = el('div', 'bfe-field-label');
      hint.textContent = 'Add a resource in the Data workspace to place a node.';
      sec.appendChild(hint);
    }
  } else {
    const dims = el('div', 'bfe-grid-3');
    dims.append(
      createNumberField({
        id: 'bfe-place-ow',
        label: 'Width',
        value: cur.size[0],
        unit: 'm',
        min: 0.5,
        step: 0.5,
        onChange: (w) => session.setSettings({ place: { kind: 'obstacle', size: [w, cur.size[1], cur.size[2]] } }),
      }).root,
      createNumberField({
        id: 'bfe-place-oh',
        label: 'Height',
        value: cur.size[1],
        unit: 'm',
        min: 0.5,
        step: 0.5,
        onChange: (h) => session.setSettings({ place: { kind: 'obstacle', size: [cur.size[0], h, cur.size[2]] } }),
      }).root,
      createNumberField({
        id: 'bfe-place-od',
        label: 'Depth',
        value: cur.size[2],
        unit: 'm',
        min: 0.5,
        step: 0.5,
        onChange: (d) => session.setSettings({ place: { kind: 'obstacle', size: [cur.size[0], cur.size[1], d] } }),
      }).root,
    );
    sec.appendChild(dims);
  }

  const snapField = createNumberField({
    id: 'bfe-place-snap',
    label: 'Grid snap',
    value: session.settings.snap,
    unit: 'm',
    min: 0,
    max: 32,
    step: 0.5,
    hint: '0 = free placement',
    onChange: (snap) => session.setSettings({ snap }),
  });

  const hint = el('p', 'bfe-field-hint');
  hint.textContent = 'Click anywhere on the map to place, or drag models from Project assets below.';
  sec.append(snapField.root, hint);
  body.appendChild(sec);
}

export function renderSkyInspector(
  titleEl: HTMLElement,
  subEl: HTMLElement,
  body: HTMLElement,
  session: EditorSession,
): void {
  const env = session.document.environment;
  const w = env.weather;
  const undo = undoHooks(session);

  titleEl.textContent = 'Sky and weather';
  subEl.textContent = env.hours === null ? 'Theme sun' : formatClock(env.hours);

  // ---- Time of day ----
  const timeSec = el('div', 'bfe-section');
  const timeTitle = el('div', 'bfe-section-title');
  timeTitle.textContent = 'Time of day';

  const fixedRow = el('label', 'bfe-inline-row');
  const fixedLbl = el('span');
  fixedLbl.textContent = 'Use time-of-day sun';
  const fixedCheck = el('input', undefined, { type: 'checkbox' });
  fixedCheck.checked = env.hours !== null;
  fixedCheck.addEventListener('change', () => {
    session.setEnvironment({ hours: fixedCheck.checked ? 14.5 : null });
  });
  fixedRow.append(fixedLbl, fixedCheck);

  const clock = createRangeField({
    id: 'bfe-sky-hours',
    label: 'Clock',
    min: 0,
    max: 23.75,
    step: 0.25,
    value: env.hours ?? 14.5,
    disabled: env.hours === null,
    formatValue: (v) => formatClock(v),
    undo,
    undoLabel: 'Set time of day',
    onChange: (hours) => session.setEnvironment({ hours }),
  });

  const presets = el('div', 'bfe-filter-row');
  const presetItems: readonly { label: string; hours: number }[] = [
    { label: 'Dawn', hours: 6.5 },
    { label: 'Noon', hours: 13 },
    { label: 'Dusk', hours: 18.5 },
    { label: 'Night', hours: 22.5 },
  ];
  for (const p of presetItems) {
    const active = env.hours !== null && Math.abs(env.hours - p.hours) < 1;
    const chip = el('button', `bfe-chip${active ? ' bfe-active' : ''}`, { type: 'button' });
    chip.textContent = p.label;
    chip.addEventListener('click', () => session.setEnvironment({ hours: p.hours }));
    presets.appendChild(chip);
  }
  timeSec.append(timeTitle, fixedRow, clock.root, presets);

  // ---- Weather ----
  const weatherSec = el('div', 'bfe-section');
  const weatherTitle = el('div', 'bfe-section-title');
  weatherTitle.textContent = 'Weather';

  const condPresets = el('div', 'bfe-filter-row');
  const conds: readonly { label: string; patch: Partial<typeof w> }[] = [
    { label: 'Clear', patch: { rain: 0, snow: 0, fog: 0, wetness: 0, snowCover: 0 } },
    { label: 'Overcast', patch: { rain: 0, snow: 0, fog: 0.35, wetness: 0.15, snowCover: 0 } },
    { label: 'Rain', patch: { rain: 0.75, snow: 0, fog: 0.3, wetness: 0.8, snowCover: 0 } },
    { label: 'Fog', patch: { rain: 0, snow: 0, fog: 0.85, wetness: 0.2, snowCover: 0 } },
    { label: 'Snow', patch: { rain: 0, snow: 0.7, fog: 0.25, wetness: 0, snowCover: 0.75 } },
  ];
  for (const c of conds) {
    const chip = el('button', 'bfe-chip', { type: 'button' });
    chip.textContent = c.label;
    chip.addEventListener('click', () => session.setEnvironment({ weather: c.patch }));
    condPresets.appendChild(chip);
  }

  const rain = createRangeField({
    id: 'bfe-w-rain',
    label: 'Rain',
    min: 0,
    max: 100,
    step: 5,
    value: Math.round(w.rain * 100),
    formatValue: (v) => `${v}%`,
    undo,
    undoLabel: 'Set rain',
    onChange: (v) => session.setEnvironment({ weather: { rain: v / 100 } }),
  });

  const snow = createRangeField({
    id: 'bfe-w-snow',
    label: 'Snow',
    min: 0,
    max: 100,
    step: 5,
    value: Math.round(w.snow * 100),
    formatValue: (v) => `${v}%`,
    undo,
    undoLabel: 'Set snow',
    onChange: (v) => session.setEnvironment({ weather: { snow: v / 100 } }),
  });

  const fog = createRangeField({
    id: 'bfe-w-fog',
    label: 'Fog',
    min: 0,
    max: 100,
    step: 5,
    value: Math.round(w.fog * 100),
    formatValue: (v) => `${v}%`,
    undo,
    undoLabel: 'Set fog',
    onChange: (v) => session.setEnvironment({ weather: { fog: v / 100 } }),
  });

  const wetness = createRangeField({
    id: 'bfe-w-wet',
    label: 'Wet ground',
    min: 0,
    max: 100,
    step: 5,
    value: Math.round(w.wetness * 100),
    formatValue: (v) => `${v}%`,
    undo,
    undoLabel: 'Set wetness',
    onChange: (v) => session.setEnvironment({ weather: { wetness: v / 100 } }),
  });

  const snowCover = createRangeField({
    id: 'bfe-w-snowcover',
    label: 'Snow cover',
    min: 0,
    max: 100,
    step: 5,
    value: Math.round(w.snowCover * 100),
    formatValue: (v) => `${v}%`,
    undo,
    undoLabel: 'Set snow cover',
    onChange: (v) => session.setEnvironment({ weather: { snowCover: v / 100 } }),
  });

  const polar = windToPolar(w.wind);
  const windRow = el('div', 'bfe-grid-2');
  windRow.append(
    createNumberField({
      id: 'bfe-w-wind-s',
      label: 'Wind speed',
      value: polar.speed,
      unit: 'm/s',
      min: 0,
      max: 40,
      step: 0.5,
      undo,
      undoLabel: 'Set wind',
      onChange: (speed) => {
        const cur = windToPolar(session.document.environment.weather.wind);
        session.setEnvironment({ weather: { wind: polarToWind(speed, cur.angleDeg) } });
      },
    }).root,
    createNumberField({
      id: 'bfe-w-wind-d',
      label: 'Direction',
      value: polar.angleDeg,
      unit: '°',
      min: 0,
      max: 360,
      step: 5,
      undo,
      undoLabel: 'Set wind',
      onChange: (angleDeg) => {
        const cur = windToPolar(session.document.environment.weather.wind);
        session.setEnvironment({ weather: { wind: polarToWind(cur.speed, angleDeg) } });
      },
    }).root,
  );

  weatherSec.append(
    weatherTitle,
    condPresets,
    rain.root,
    snow.root,
    fog.root,
    wetness.root,
    snowCover.root,
    windRow,
  );
  body.append(timeSec, weatherSec);
}
