// Object inspector parts: one builder per MapObject kind plus empty and multi-selection views.

import {
  type MapCapturePoint,
  type MapDeck,
  type MapObject,
  type MapObstacle,
  type MapProp,
  type MapResourceNode,
  type MapStructure,
  type MapUnit,
} from '../map_document';
import { type EditorSession } from '../session';
import { createNumberField, type UndoHooks } from './controls';
import { el } from './dom';
import { degToRad, objectKindLabel, objectLabel, problemsForObject, radToDeg } from './logic';

function undoHooks(session: EditorSession): UndoHooks {
  return {
    beginGroup: (label) => session.beginGroup(label),
    endGroup: () => session.endGroup(),
    cancelGroup: () => session.cancelGroup(),
  };
}

function factionNames(session: EditorSession): string[] {
  const names = session.document.data.factions.map((f) => f.name);
  return names.length > 0 ? names : ['Vanguard', 'Dominion'];
}

export function selectField(
  id: string,
  label: string,
  options: readonly string[],
  value: string,
  onChange: (next: string) => void,
  includeEmpty?: string,
): HTMLElement {
  const field = el('div', 'bfe-field');
  const lbl = el('label', 'bfe-field-label', { for: id });
  lbl.textContent = label;
  const select = el('select', 'bfe-select', { id });
  if (includeEmpty !== undefined) {
    const opt = el('option');
    opt.value = '';
    opt.textContent = includeEmpty;
    if (value === '') opt.selected = true;
    select.appendChild(opt);
  }
  const seen = new Set<string>();
  for (const name of options) {
    seen.add(name);
    const opt = el('option');
    opt.value = name;
    opt.textContent = name;
    if (name === value) opt.selected = true;
    select.appendChild(opt);
  }
  if (value && !seen.has(value)) {
    const opt = el('option');
    opt.value = value;
    opt.textContent = value;
    opt.selected = true;
    select.appendChild(opt);
  }
  select.addEventListener('change', () => onChange(select.value));
  field.append(lbl, select);
  return field;
}

function actionButtons(session: EditorSession, countLabel?: string): HTMLElement {
  const section = el('div', 'bfe-section');
  const row = el('div', 'bfe-grid-2');
  const copyBtn = el('button', 'bfe-btn', { type: 'button' });
  copyBtn.textContent = countLabel ? `Copy (${countLabel})` : 'Copy';
  copyBtn.addEventListener('click', () => session.copySelected());
  const delBtn = el('button', 'bfe-btn bfe-btn-danger', { type: 'button' });
  delBtn.textContent = countLabel ? `Delete (${countLabel})` : 'Delete';
  delBtn.addEventListener('click', () => session.deleteSelected());
  row.append(copyBtn, delBtn);
  section.appendChild(row);
  return section;
}

function renderObjectProblems(session: EditorSession, id: string): HTMLElement | null {
  const probs = problemsForObject(session.problems, id);
  if (probs.length === 0) return null;
  const banner = el('div', 'bfe-validation-banner', { role: 'alert' });
  const heading = el('strong');
  heading.textContent = probs.length === 1 ? '1 problem on this object' : `${probs.length} problems on this object`;
  const ul = el('ul');
  for (const p of probs) {
    const li = el('li');
    li.textContent = p.message;
    ul.appendChild(li);
  }
  banner.append(heading, ul);
  return banner;
}

function renderUnit(body: HTMLElement, session: EditorSession, obj: MapUnit): void {
  const undo = undoHooks(session);
  const archetypes = session.document.data.archetypes.map((a) => a.name);
  const factions = factionNames(session);

  const identity = el('div', 'bfe-section');
  identity.append(
    selectField('bfe-obj-arch', 'Archetype', archetypes, obj.archetype, (archetype) =>
      session.updateObject(obj.id, { archetype }),
    ),
    selectField('bfe-obj-fac', 'Faction', factions, obj.faction, (faction) =>
      session.updateObject(obj.id, { faction }),
    ),
  );

  const transform = el('div', 'bfe-section');
  const title = el('div', 'bfe-section-title');
  title.textContent = 'Transform';
  const xz = el('div', 'bfe-grid-2');
  xz.append(
    createNumberField({
      id: 'bfe-obj-x',
      label: 'X',
      value: obj.x,
      unit: 'm',
      step: 0.5,
      undo,
      undoLabel: 'Move unit',
      onChange: (x) => session.updateObject(obj.id, { x }),
    }).root,
    createNumberField({
      id: 'bfe-obj-z',
      label: 'Z',
      value: obj.z,
      unit: 'm',
      step: 0.5,
      undo,
      undoLabel: 'Move unit',
      onChange: (z) => session.updateObject(obj.id, { z }),
    }).root,
  );
  const rot = createNumberField({
    id: 'bfe-obj-yaw',
    label: 'Rotation',
    value: radToDeg(obj.yaw),
    unit: '°',
    step: 5,
    undo,
    undoLabel: 'Rotate unit',
    onChange: (deg) => session.updateObject(obj.id, { yaw: degToRad(deg) }),
  }).root;
  transform.append(title, xz, rot);

  body.append(identity, transform, actionButtons(session));
}

function renderStructure(body: HTMLElement, session: EditorSession, obj: MapStructure): void {
  const undo = undoHooks(session);
  const structures = session.document.data.structures.map((s) => s.name);
  const factions = factionNames(session);

  const identity = el('div', 'bfe-section');
  identity.append(
    selectField('bfe-obj-struct', 'Building', structures, obj.structure, (structure) =>
      session.updateObject(obj.id, { structure }),
    ),
    selectField('bfe-obj-fac', 'Faction', factions, obj.faction, (faction) =>
      session.updateObject(obj.id, { faction }),
    ),
  );

  const transform = el('div', 'bfe-section');
  const title = el('div', 'bfe-section-title');
  title.textContent = 'Position';
  const xz = el('div', 'bfe-grid-2');
  xz.append(
    createNumberField({
      id: 'bfe-obj-x',
      label: 'X',
      value: obj.x,
      unit: 'm',
      step: 0.5,
      undo,
      undoLabel: 'Move building',
      onChange: (x) => session.updateObject(obj.id, { x }),
    }).root,
    createNumberField({
      id: 'bfe-obj-z',
      label: 'Z',
      value: obj.z,
      unit: 'm',
      step: 0.5,
      undo,
      undoLabel: 'Move building',
      onChange: (z) => session.updateObject(obj.id, { z }),
    }).root,
  );
  transform.append(title, xz);

  body.append(identity, transform, actionButtons(session));
}

/** The number fields of one object, each with its own undo step. */
function numberFields(
  session: EditorSession,
  obj: MapCapturePoint | MapResourceNode,
  fields: readonly (readonly [key: string, label: string, value: number, unit: string])[],
): HTMLElement {
  const grid = el('div', 'bfe-grid-2');
  grid.append(...fields.map(([key, label, value, unit]) => createNumberField({
    id: `bfe-obj-${key}`,
    label,
    value,
    unit,
    step: 0.5,
    ...(key === 'x' || key === 'z' ? {} : { min: 0 }),
    undo: undoHooks(session),
    undoLabel: `Edit ${objectKindLabel(obj.kind).toLowerCase()}`,
    onChange: (next) => session.updateObject(obj.id, { [key]: next }),
  }).root));
  return grid;
}

function renderZone(body: HTMLElement, session: EditorSession, obj: MapCapturePoint | MapResourceNode): void {
  const resources = session.document.data.resources.map((r) => r.name);

  const identity = el('div', 'bfe-section');
  if (obj.kind === 'capture_point') {
    const factions = session.document.data.factions.map((f) => f.name);
    identity.append(
      selectField('bfe-obj-owner', 'Owner', factions, obj.owner ?? '', (owner) =>
        session.updateObject(obj.id, { owner: owner || null }), 'Neutral'),
      selectField('bfe-obj-res', 'Resource', resources, obj.resource ?? '', (resource) =>
        session.updateObject(obj.id, { resource: resource || null }), 'None'),
    );
  } else {
    identity.appendChild(
      selectField('bfe-obj-res', 'Resource', resources, obj.resource, (resource) =>
        session.updateObject(obj.id, { resource })),
    );
  }

  const circle = el('div', 'bfe-section');
  const circleTitle = el('div', 'bfe-section-title');
  circleTitle.textContent = 'Circle';
  circle.append(circleTitle, numberFields(session, obj, [
    ['x', 'X', obj.x, 'm'], ['z', 'Z', obj.z, 'm'], ['radius', 'Radius', obj.radius, 'm'],
  ]));

  const rules = el('div', 'bfe-section');
  const rulesTitle = el('div', 'bfe-section-title');
  rulesTitle.textContent = obj.kind === 'capture_point' ? 'Capture and pay' : 'Deposit';
  rules.append(rulesTitle, numberFields(session, obj, obj.kind === 'capture_point'
    ? [
      ['captureRate', 'Capture rate', obj.captureRate, '/s'], ['income', 'Income', obj.income, '/s'],
      ['victoryPoints', 'Victory points', obj.victoryPoints, '/s'],
    ]
    : [['amount', 'Amount', obj.amount, ''], ['harvest', 'Harvest per unit', obj.harvest, '/s']]));

  body.append(identity, circle, rules, actionButtons(session));
}

function renderObstacle(body: HTMLElement, session: EditorSession, obj: MapObstacle): void {
  const undo = undoHooks(session);

  const pos = el('div', 'bfe-section');
  const posTitle = el('div', 'bfe-section-title');
  posTitle.textContent = 'Position';
  const xz = el('div', 'bfe-grid-2');
  xz.append(
    createNumberField({
      id: 'bfe-obj-x',
      label: 'X',
      value: obj.x,
      unit: 'm',
      step: 0.5,
      undo,
      undoLabel: 'Move obstacle',
      onChange: (x) => session.updateObject(obj.id, { x }),
    }).root,
    createNumberField({
      id: 'bfe-obj-z',
      label: 'Z',
      value: obj.z,
      unit: 'm',
      step: 0.5,
      undo,
      undoLabel: 'Move obstacle',
      onChange: (z) => session.updateObject(obj.id, { z }),
    }).root,
  );
  pos.append(posTitle, xz);

  const size = el('div', 'bfe-section');
  const sizeTitle = el('div', 'bfe-section-title');
  sizeTitle.textContent = 'Size';
  const dims = el('div', 'bfe-grid-3');
  dims.append(
    createNumberField({
      id: 'bfe-obs-w',
      label: 'Width',
      value: obj.size[0],
      unit: 'm',
      min: 0.5,
      step: 0.5,
      undo,
      undoLabel: 'Resize obstacle',
      onChange: (w) => session.updateObject(obj.id, { size: [w, obj.size[1], obj.size[2]] }),
    }).root,
    createNumberField({
      id: 'bfe-obs-h',
      label: 'Height',
      value: obj.size[1],
      unit: 'm',
      min: 0.5,
      step: 0.5,
      undo,
      undoLabel: 'Resize obstacle',
      onChange: (h) => session.updateObject(obj.id, { size: [obj.size[0], h, obj.size[2]] }),
    }).root,
    createNumberField({
      id: 'bfe-obs-d',
      label: 'Depth',
      value: obj.size[2],
      unit: 'm',
      min: 0.5,
      step: 0.5,
      undo,
      undoLabel: 'Resize obstacle',
      onChange: (d) => session.updateObject(obj.id, { size: [obj.size[0], obj.size[1], d] }),
    }).root,
  );
  size.append(sizeTitle, dims);

  body.append(pos, size, actionButtons(session));
}

function renderProp(body: HTMLElement, session: EditorSession, obj: MapProp): void {
  const undo = undoHooks(session);
  const models = session.assets.filter((a) => a.kind === 'model').map((a) => a.key);

  const identity = el('div', 'bfe-section');
  identity.appendChild(
    selectField('bfe-prop-model', 'Model', models, obj.model, (model) =>
      session.updateObject(obj.id, { model }),
    ),
  );

  const transform = el('div', 'bfe-section');
  const title = el('div', 'bfe-section-title');
  title.textContent = 'Transform';
  const xyz = el('div', 'bfe-grid-3');
  xyz.append(
    createNumberField({
      id: 'bfe-obj-x',
      label: 'X',
      value: obj.x,
      unit: 'm',
      step: 0.5,
      undo,
      undoLabel: 'Move prop',
      onChange: (x) => session.updateObject(obj.id, { x }),
    }).root,
    createNumberField({
      id: 'bfe-obj-lift',
      label: 'Lift',
      value: obj.lift,
      unit: 'm',
      step: 0.25,
      undo,
      undoLabel: 'Lift prop',
      onChange: (lift) => session.updateObject(obj.id, { lift }),
    }).root,
    createNumberField({
      id: 'bfe-obj-z',
      label: 'Z',
      value: obj.z,
      unit: 'm',
      step: 0.5,
      undo,
      undoLabel: 'Move prop',
      onChange: (z) => session.updateObject(obj.id, { z }),
    }).root,
  );
  const rs = el('div', 'bfe-grid-2');
  rs.append(
    createNumberField({
      id: 'bfe-obj-yaw',
      label: 'Rotation',
      value: radToDeg(obj.yaw),
      unit: '°',
      step: 5,
      undo,
      undoLabel: 'Rotate prop',
      onChange: (deg) => session.updateObject(obj.id, { yaw: degToRad(deg) }),
    }).root,
    createNumberField({
      id: 'bfe-obj-scale',
      label: 'Scale',
      value: obj.scale,
      unit: '×',
      min: 0.1,
      max: 20,
      step: 0.1,
      undo,
      undoLabel: 'Scale prop',
      onChange: (scale) => session.updateObject(obj.id, { scale }),
    }).root,
  );
  transform.append(title, xyz, rs);

  body.append(identity, transform, actionButtons(session));
}

function renderDeck(body: HTMLElement, session: EditorSession, obj: MapDeck): void {
  const undo = undoHooks(session);
  const isBridge = obj.kind === 'bridge';
  const models = session.assets.filter((a) => a.kind === 'model').map((a) => a.key);
  const patchDeck = (patch: Partial<Omit<MapDeck, 'kind' | 'id'>>) => session.updateObject(obj.id, patch);

  const dims = el('div', 'bfe-section');
  const dimTitle = el('div', 'bfe-section-title');
  dimTitle.textContent = isBridge ? 'Bridge span' : 'Tunnel span';
  const hint = el('p', 'bfe-field-hint');
  hint.textContent = 'Drag either end handle in the map to adjust endpoints.';

  const row1 = el('div', 'bfe-grid-2');
  row1.append(
    createNumberField({
      id: 'bfe-deck-width',
      label: 'Width',
      value: obj.width,
      unit: 'm',
      min: 2,
      max: 40,
      step: 0.5,
      undo,
      undoLabel: `Resize ${obj.kind}`,
      onChange: (width) => patchDeck({ width }),
    }).root,
    isBridge
      ? createNumberField({
          id: 'bfe-deck-thick',
          label: 'Slab thickness',
          value: obj.thickness,
          unit: 'm',
          min: 0.2,
          max: 10,
          step: 0.2,
          undo,
          undoLabel: 'Resize bridge',
          onChange: (thickness) => patchDeck({ thickness }),
        }).root
      : createNumberField({
          id: 'bfe-deck-head',
          label: 'Clearance',
          value: obj.headroom,
          unit: 'm',
          min: 2,
          max: 24,
          step: 0.5,
          undo,
          undoLabel: 'Resize tunnel',
          onChange: (headroom) => patchDeck({ headroom }),
        }).root,
  );

  const row2 = el('div', 'bfe-grid-2');
  row2.append(
    createNumberField({
      id: 'bfe-deck-hp',
      label: 'Max health',
      value: obj.maxHealth,
      unit: 'hp',
      min: 0,
      step: 50,
      integer: true,
      hint: '0 = indestructible',
      undo,
      undoLabel: `Edit ${obj.kind} health`,
      onChange: (maxHealth) => patchDeck({ maxHealth }),
    }).root,
    selectField(
      'bfe-deck-model',
      'Model',
      models,
      obj.model ?? '',
      (val) => patchDeck({ model: val || null }),
      'Engine default',
    ),
  );
  dims.append(dimTitle, hint, row1, row2);

  // Endpoints
  const ends = el('div', 'bfe-section');
  const endsTitle = el('div', 'bfe-section-title');
  endsTitle.textContent = 'Endpoints';
  const fromGrid = el('div', 'bfe-grid-3');
  fromGrid.append(
    createNumberField({
      id: 'bfe-deck-fx',
      label: 'Start X',
      value: obj.from[0],
      unit: 'm',
      step: 0.5,
      undo,
      undoLabel: `Move ${obj.kind}`,
      onChange: (x) => patchDeck({ from: [x, obj.from[1], obj.from[2]] }),
    }).root,
    createNumberField({
      id: 'bfe-deck-fy',
      label: 'Start Y',
      value: obj.from[1],
      unit: 'm',
      step: 0.25,
      undo,
      undoLabel: `Move ${obj.kind}`,
      onChange: (y) => patchDeck({ from: [obj.from[0], y, obj.from[2]] }),
    }).root,
    createNumberField({
      id: 'bfe-deck-fz',
      label: 'Start Z',
      value: obj.from[2],
      unit: 'm',
      step: 0.5,
      undo,
      undoLabel: `Move ${obj.kind}`,
      onChange: (z) => patchDeck({ from: [obj.from[0], obj.from[1], z] }),
    }).root,
  );
  const toGrid = el('div', 'bfe-grid-3');
  toGrid.append(
    createNumberField({
      id: 'bfe-deck-tx',
      label: 'End X',
      value: obj.to[0],
      unit: 'm',
      step: 0.5,
      undo,
      undoLabel: `Move ${obj.kind}`,
      onChange: (x) => patchDeck({ to: [x, obj.to[1], obj.to[2]] }),
    }).root,
    createNumberField({
      id: 'bfe-deck-ty',
      label: 'End Y',
      value: obj.to[1],
      unit: 'm',
      step: 0.25,
      undo,
      undoLabel: `Move ${obj.kind}`,
      onChange: (y) => patchDeck({ to: [obj.to[0], y, obj.to[2]] }),
    }).root,
    createNumberField({
      id: 'bfe-deck-tz',
      label: 'End Z',
      value: obj.to[2],
      unit: 'm',
      step: 0.5,
      undo,
      undoLabel: `Move ${obj.kind}`,
      onChange: (z) => patchDeck({ to: [obj.to[0], obj.to[1], z] }),
    }).root,
  );
  ends.append(endsTitle, fromGrid, toGrid);

  body.append(dims, ends, actionButtons(session));
}

export function renderObjectInspector(
  titleEl: HTMLElement,
  subEl: HTMLElement,
  body: HTMLElement,
  session: EditorSession,
): void {
  const selected: MapObject[] = [];
  for (const obj of session.document.objects) {
    if (session.selection.has(obj.id)) selected.push(obj);
  }

  if (selected.length === 0) {
    titleEl.textContent = 'Inspector';
    subEl.textContent = '';
    const empty = el('div', 'bfe-empty-state');
    const strong = el('strong');
    strong.textContent = 'Nothing selected';
    const span = el('span');
    span.textContent = 'Click an object on the map or in Scene objects to view and edit its properties.';
    empty.append(strong, span);
    body.appendChild(empty);
    return;
  }

  if (selected.length > 1) {
    titleEl.textContent = 'Multiple selection';
    subEl.textContent = `${selected.length} items`;
    const hasFactioned = selected.some((o) => o.kind === 'unit' || o.kind === 'structure');
    if (hasFactioned) {
      const sec = el('div', 'bfe-section');
      const factions = factionNames(session);
      const common = new Set(
        selected
          .filter((o): o is MapUnit | MapStructure => o.kind === 'unit' || o.kind === 'structure')
          .map((o) => o.faction),
      );
      const current = common.size === 1 ? Array.from(common)[0] : '';
      sec.appendChild(
        selectField(
          'bfe-multi-fac',
          'Set faction for all',
          factions,
          current,
          (faction) => {
            if (faction) session.updateSelected({ faction });
          },
          'Mixed',
        ),
      );
      body.appendChild(sec);
    }
    body.appendChild(actionButtons(session, String(selected.length)));
    return;
  }

  const obj = selected[0];
  titleEl.textContent = objectLabel(obj);
  subEl.textContent = objectKindLabel(obj.kind);

  const probBanner = renderObjectProblems(session, obj.id);
  if (probBanner) body.appendChild(probBanner);

  switch (obj.kind) {
    case 'unit':
      renderUnit(body, session, obj);
      break;
    case 'structure':
      renderStructure(body, session, obj);
      break;
    case 'obstacle':
      renderObstacle(body, session, obj);
      break;
    case 'capture_point':
    case 'resource_node':
      renderZone(body, session, obj);
      break;
    case 'prop':
      renderProp(body, session, obj);
      break;
    case 'bridge':
    case 'tunnel':
      renderDeck(body, session, obj);
      break;
  }
}
