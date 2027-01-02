// Data workspace: 2-pane form editor drawn from the table of fields that the checks are made from.
// Optional field groups are folded by default. Problems appear at their field, in a top banner,
// and as a red dot on the entry in the sidebar.

import { type FieldSpec } from '../checks';
import { DATA_SECTIONS, type DataEntry, type DataSection } from '../map_document';
import { type EditorSession, type SessionChange } from '../session';
import { createNumberField, type DialogController, type UndoHooks } from './controls';
import { clear, el, isEditingInside } from './dom';
import { entryHasProblems, problemsForEntry, problemsForField } from './logic';

export type DataFieldTable = Partial<Record<DataSection, readonly FieldSpec[]>>;

const SECTION_LABELS: Readonly<Record<DataSection, string>> = {
  archetypes: 'Units',
  weapons: 'Weapons',
  armors: 'Armour',
  structures: 'Buildings',
  factions: 'Factions',
  resources: 'Resources',
  techs: 'Techs',
};

const DISPLAY_ORDER: readonly DataSection[] = [
  'archetypes',
  'weapons',
  'armors',
  'structures',
  'factions',
  'resources',
  'techs',
];

export interface DataWorkspaceHandle {
  root: HTMLElement;
  update(changes: ReadonlySet<SessionChange>): void;
}

/** What a required field starts with; optional ones are left out, and the engine takes its own default. */
function startValue(spec: FieldSpec, data: EditorSession['document']['data']): unknown {
  switch (spec.type) {
    case 'number':
    case 'count':
      return spec.rule === 'positive' ? 1 : 0;
    case 'size':
      return [1, 1, 1];
    case 'choice':
      return spec.choices?.[0] ?? '';
    case 'reference':
      return data[spec.section!][0]?.name ?? '';
    case 'costs':
      return {};
    case 'list':
      return [];
    default:
      return '';
  }
}

function startEntry(fields: readonly FieldSpec[], data: EditorSession['document']['data']): Record<string, unknown> {
  return Object.fromEntries(fields.filter((f) => f.required).map((f) => [f.name, startValue(f, data)]));
}

function defaultEntryFor(
  section: DataSection,
  fields: readonly FieldSpec[],
  existing: readonly DataEntry[],
  session: EditorSession,
): DataEntry {
  const base = section.replace(/s$/, '');
  let n = existing.length + 1;
  const used = new Set(existing.map((e) => e.name));
  while (used.has(`new_${base}_${n}`)) n += 1;
  return { ...startEntry(fields, session.document.data), name: `new_${base}_${n}` };
}

export function createDataWorkspace(
  session: EditorSession,
  fieldTable: DataFieldTable,
  dialogs: DialogController,
): DataWorkspaceHandle {
  const sections = DISPLAY_ORDER.filter(
    (s) => (fieldTable[s]?.length ?? 0) > 0 || session.document.data[s].length > 0,
  );
  const activeSections = sections.length > 0 ? sections : [...DATA_SECTIONS];

  let activeSection: DataSection = activeSections[0];
  const selectedBySection = new Map<DataSection, string>();
  const openOptionalGroups = new Set<string>();

  const main = el('main', 'bfe-data-workspace bfe-hidden', { 'aria-label': 'Game data editor' });

  // ---- Sidebar ----
  const sidebar = el('aside', 'bfe-data-sidebar');
  const catRow = el('div', 'bfe-data-cats', { role: 'tablist', 'aria-label': 'Data categories' });
  const catBtns = new Map<DataSection, HTMLButtonElement>();

  for (const sec of activeSections) {
    const btn = el('button', 'bfe-chip', {
      type: 'button',
      role: 'tab',
      'aria-selected': String(sec === activeSection),
    });
    btn.textContent = SECTION_LABELS[sec];
    btn.addEventListener('click', () => {
      activeSection = sec;
      renderAll(true);
    });
    catBtns.set(sec, btn);
    catRow.appendChild(btn);
  }

  const listWrap = el('div', 'bfe-data-list-wrap', { role: 'listbox', 'aria-label': 'Data entries' });

  const footer = el('footer', 'bfe-panel-footer');
  const addBtn = el('button', 'bfe-btn bfe-btn-grow', { type: 'button' });
  addBtn.textContent = 'Add new';
  const copyBtn = el('button', 'bfe-btn bfe-btn-grow', { type: 'button' });
  copyBtn.textContent = 'Copy';
  footer.append(addBtn, copyBtn);

  sidebar.append(catRow, listWrap, footer);

  // ---- Right Form Pane ----
  const formPane = el('section', 'bfe-data-main');
  main.append(sidebar, formPane);

  const undo: UndoHooks = {
    beginGroup: (label) => session.beginGroup(label),
    endGroup: () => session.endGroup(),
    cancelGroup: () => session.cancelGroup(),
  };

  const currentEntry = (): DataEntry | null => {
    const entries = session.document.data[activeSection];
    if (entries.length === 0) return null;
    const wanted = selectedBySection.get(activeSection);
    const found = wanted ? entries.find((e) => e.name === wanted) : undefined;
    const chosen = found ?? entries[0];
    selectedBySection.set(activeSection, chosen.name);
    return chosen;
  };

  addBtn.addEventListener('click', () => {
    const entries = session.document.data[activeSection];
    const fields = fieldTable[activeSection] ?? [];
    const created = defaultEntryFor(activeSection, fields, entries, session);
    session.addData(activeSection, created);
    selectedBySection.set(activeSection, created.name);
    renderAll(true);
  });

  copyBtn.addEventListener('click', () => {
    const cur = currentEntry();
    if (!cur) return;
    const entries = session.document.data[activeSection];
    const used = new Set(entries.map((e) => e.name));
    let copyName = `${cur.name}_copy`;
    let n = 2;
    while (used.has(copyName)) {
      copyName = `${cur.name}_copy_${n++}`;
    }
    const clone: DataEntry = { ...cur, name: copyName };
    session.addData(activeSection, clone);
    selectedBySection.set(activeSection, clone.name);
    renderAll(true);
  });

  const renderSidebar = () => {
    for (const [sec, btn] of catBtns) {
      const active = sec === activeSection;
      btn.classList.toggle('bfe-active', active);
      btn.setAttribute('aria-selected', String(active));
    }

    const entries = session.document.data[activeSection];
    const chosen = currentEntry();
    copyBtn.disabled = !chosen;
    clear(listWrap);

    if (entries.length === 0) {
      const empty = el('div', 'bfe-empty-state');
      const strong = el('strong');
      strong.textContent = 'No entries yet';
      const hint = el('span');
      hint.textContent = 'Click Add new to create one.';
      empty.append(strong, hint);
      listWrap.appendChild(empty);
      return;
    }

    const frag = document.createDocumentFragment();
    for (const entry of entries) {
      const selected = chosen?.name === entry.name;
      const item = el('button', `bfe-data-item${selected ? ' bfe-selected' : ''}`, {
        type: 'button',
        role: 'option',
        'aria-selected': String(selected),
      });
      const nameSpan = el('span', 'bfe-data-item-name bfe-mono');
      nameSpan.textContent = entry.name;
      item.appendChild(nameSpan);

      if (entryHasProblems(session.problems, activeSection, entry.name)) {
        item.appendChild(el('span', 'bfe-problem-dot', { title: 'Has validation problems' }));
      }
      item.addEventListener('click', () => {
        selectedBySection.set(activeSection, entry.name);
        renderAll(true);
      });
      frag.appendChild(item);
    }
    listWrap.appendChild(frag);
  };

  /** One input for a value. `commit(undefined)` leaves the field out. */
  const control = (
    spec: FieldSpec,
    value: unknown,
    id: string,
    label: string,
    undoLabel: string,
    commit: (next: unknown) => void,
    errorMsg?: string,
  ): HTMLElement => {
    const numberField = (key: string, text: string, current: number, onChange: (v: number) => void, hint?: string) =>
      createNumberField({
        id: key,
        label: text,
        value: current,
        unit: spec.unit,
        min: spec.rule ? 0 : undefined,
        step: spec.type === 'count' ? 1 : 0.1,
        integer: spec.type === 'count',
        hint,
        error: errorMsg,
        undo,
        undoLabel,
        onChange,
      }).root;

    if (spec.type === 'number' || spec.type === 'count') {
      const current = typeof value === 'number' && Number.isFinite(value) ? value : spec.default ?? 0;
      const seconds = spec.unit === 'ticks' ? `${(current / 30).toFixed(2)} s at 30 Hz` : undefined;
      return numberField(id, label, current, commit, seconds);
    }

    const wrap = el('div', 'bfe-field');
    const lbl = el('label', 'bfe-field-label', { for: id });
    lbl.textContent = label;

    if (spec.type === 'flag') {
      const box = el('input', errorMsg ? 'bfe-error' : '', { id, type: 'checkbox' });
      box.checked = typeof value === 'boolean' ? value : spec.on ?? false;
      box.addEventListener('change', () => commit(box.checked === (spec.on ?? false) ? undefined : box.checked));
      wrap.append(lbl, box);
    } else if (spec.type === 'size') {
      const size = Array.isArray(value) ? value : [0, 0, 0];
      wrap.className = 'bfe-data-nested';
      const row = el('div', 'bfe-grid-3');
      ['width', 'height', 'length'].forEach((axis, i) => {
        row.appendChild(numberField(`${id}-${axis}`, `${label}: ${axis}`, Number(size[i]) || 0, (v) =>
          commit([0, 1, 2].map((j) => (j === i ? v : Number(size[j]) || 0)))));
      });
      wrap.appendChild(row);
    } else if (spec.type === 'choice' || spec.type === 'reference') {
      const sel = el('select', `bfe-select${errorMsg ? ' bfe-error' : ''}`, { id });
      const choices = spec.type === 'choice' ? (spec.choices ?? []) : session.document.data[spec.section!].map((e) => e.name);
      const current = typeof value === 'string' ? value : '';
      const add = (v: string, text: string) => {
        const option = el('option');
        option.value = v;
        option.textContent = text;
        option.selected = v === current;
        sel.appendChild(option);
      };
      if (!spec.required) add('', 'None');
      for (const choice of choices) add(choice, choice);
      if (current && !choices.includes(current)) add(current, `${current} (missing)`);
      sel.addEventListener('change', () => commit(!spec.required && sel.value === '' ? undefined : sel.value));
      wrap.append(lbl, sel);
    } else if (spec.type === 'text') {
      const inp = el('input', `bfe-input${errorMsg ? ' bfe-error' : ''}`, { id, type: 'text', autocomplete: 'off', spellcheck: 'false' });
      inp.value = typeof value === 'string' ? value : '';
      const initial = inp.value;
      const take = () => {
        if (inp.value !== initial) commit(!spec.required && inp.value.trim() === '' ? undefined : inp.value);
      };
      inp.addEventListener('blur', take);
      inp.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          take();
        } else if (e.key === 'Escape') {
          e.preventDefault();
          inp.value = initial;
          inp.blur();
        }
      });
      wrap.append(lbl, inp);
    } else if (spec.type === 'costs') {
      // One amount for each resource; nothing at all leaves the field out
      const costs = (typeof value === 'object' && value !== null ? value : {}) as Record<string, number>;
      wrap.className = 'bfe-data-nested';
      wrap.appendChild(lbl);
      const grid = el('div', 'bfe-form-group-grid');
      const resources = session.document.data[spec.section!].map((e) => e.name);
      for (const name of new Set([...resources, ...Object.keys(costs)])) {
        grid.appendChild(numberField(`${id}-${name}`, name, Number(costs[name]) || 0, (v) => {
          const next = { ...costs, [name]: v };
          if (!v) delete next[name];
          commit(Object.keys(next).length ? next : undefined);
        }));
      }
      if (!grid.childElementCount) {
        const hint = el('p', 'bfe-field-hint');
        hint.textContent = 'Add a resource first.';
        grid.appendChild(hint);
      }
      wrap.appendChild(grid);
    } else {
      const items = (Array.isArray(value) ? value : []) as Record<string, unknown>[];
      wrap.className = 'bfe-data-nested';
      wrap.appendChild(lbl);
      items.forEach((item, i) => {
        const card = el('div', 'bfe-data-item-card');
        const grid = el('div', 'bfe-form-group-grid');
        for (const inner of spec.fields!) {
          grid.appendChild(control(inner, item[inner.name], `${id}-${i}-${inner.name}`, inner.label, undoLabel, (v) => {
            const next = { ...item, [inner.name]: v };
            if (v === undefined) delete next[inner.name];
            commit(items.map((other, j) => (j === i ? next : other)));
          }));
        }
        const remove = el('button', 'bfe-btn bfe-btn-danger', { type: 'button' });
        remove.textContent = 'Remove';
        remove.addEventListener('click', () => commit(items.filter((_, j) => j !== i)));
        card.append(grid, remove);
        wrap.appendChild(card);
      });
      const more = el('button', 'bfe-btn', { type: 'button' });
      more.textContent = 'Add';
      more.addEventListener('click', () => commit([...items, startEntry(spec.fields!, session.document.data)]));
      wrap.appendChild(more);
    }

    if (errorMsg) {
      const errEl = el('div', 'bfe-field-error');
      errEl.textContent = errorMsg;
      wrap.appendChild(errEl);
    }
    return wrap;
  };

  const renderField = (entry: DataEntry, spec: FieldSpec): HTMLElement => {
    const errors = problemsForField(session.problems, activeSection, entry.name, spec.name);
    const commit = (next: unknown) => {
      if (spec.name === 'name') {
        const trimmed = String(next ?? '').trim();
        if (trimmed && trimmed !== entry.name) {
          selectedBySection.set(activeSection, trimmed);
          session.updateData(activeSection, entry.name, { name: trimmed });
        }
        return;
      }
      session.updateData(activeSection, entry.name, { [spec.name]: next });
    };
    return control(
      spec,
      entry[spec.name],
      `bfe-data-${activeSection}-${spec.name}`,
      spec.label,
      `Edit ${entry.name}.${spec.name}`,
      commit,
      errors.length > 0 ? errors.map((p) => p.message).join(' ') : undefined,
    );
  };

  let pendingFormRender = false;
  let lastEntryKey = '';

  const renderForm = (force: boolean) => {
    const entry = currentEntry();
    const key = `${activeSection}|${entry?.name ?? ''}`;
    if (!force && key === lastEntryKey && isEditingInside(formPane)) {
      pendingFormRender = true;
      return;
    }
    pendingFormRender = false;
    lastEntryKey = key;

    clear(formPane);
    if (!entry) {
      const empty = el('div', 'bfe-empty-state');
      const strong = el('strong');
      strong.textContent = `No ${SECTION_LABELS[activeSection].toLowerCase()} defined`;
      const span = el('span');
      span.textContent = 'Click Add new in the sidebar to create an entry.';
      empty.append(strong, span);
      formPane.appendChild(empty);
      return;
    }

    const card = el('div', 'bfe-data-form-card');

    // Header + Delete
    const header = el('div', 'bfe-data-form-header');
    const h2 = el('h2', 'bfe-mono');
    h2.textContent = entry.name;
    const delBtn = el('button', 'bfe-btn bfe-btn-danger', { type: 'button' });
    delBtn.textContent = 'Delete';
    delBtn.addEventListener('click', () => {
      const res = session.removeData(activeSection, entry.name);
      if (!res.removed) {
        dialogs.open({
          title: `Cannot delete "${entry.name}"`,
          body: `Still referenced by: ${res.usedBy.join(', ')}. Update or remove those references first.`,
          buttons: [{ label: 'Close', variant: 'primary', onClick: () => dialogs.close() }],
        });
      }
    });
    header.append(h2, delBtn);
    card.appendChild(header);

    // Validation banner at top
    const entryProbs = problemsForEntry(session.problems, activeSection, entry.name);
    if (entryProbs.length > 0) {
      const banner = el('div', 'bfe-validation-banner', { role: 'alert' });
      const title = el('strong');
      title.textContent =
        entryProbs.length === 1
          ? '1 validation problem must be fixed before playing'
          : `${entryProbs.length} validation problems must be fixed before playing`;
      const ul = el('ul');
      for (const p of entryProbs) {
        const li = el('li');
        li.textContent = p.field ? `${p.field}: ${p.message}` : p.message;
        ul.appendChild(li);
      }
      banner.append(title, ul);
      card.appendChild(banner);
    }

    // Group fields by `group` preserving declaration order.
    const fields = fieldTable[activeSection] ?? [];
    const groups = new Map<string, { optional: boolean; fields: FieldSpec[] }>();
    for (const f of fields) {
      const existing = groups.get(f.group);
      if (existing) {
        existing.fields.push(f);
        if (f.required) existing.optional = false;
      } else {
        groups.set(f.group, { optional: !f.required, fields: [f] });
      }
    }

    for (const [groupName, info] of groups) {
      const grid = el('div', 'bfe-form-group-grid');
      let groupHasProblem = false;
      for (const f of info.fields) {
        if (problemsForField(session.problems, activeSection, entry.name, f.name).length > 0) {
          groupHasProblem = true;
        }
        grid.appendChild(renderField(entry, f));
      }

      if (info.optional) {
        const groupKey = `${activeSection}:${groupName}`;
        const details = el('details', 'bfe-form-group-details');
        if (openOptionalGroups.has(groupKey) || groupHasProblem) {
          details.open = true;
        }
        details.addEventListener('toggle', () => {
          if (details.open) openOptionalGroups.add(groupKey);
          else openOptionalGroups.delete(groupKey);
        });
        const summary = el('summary', 'bfe-form-group-summary');
        const lbl = el('span');
        lbl.textContent = `${groupName} (optional)`;
        const meta = el('span', 'bfe-panel-count');
        meta.textContent = `${info.fields.length} fields`;
        summary.append(lbl, meta);
        const bodyWrap = el('div', 'bfe-form-group-details-body');
        bodyWrap.appendChild(grid);
        details.append(summary, bodyWrap);
        card.appendChild(details);
      } else {
        const groupEl = el('div', 'bfe-form-group');
        const titleEl = el('div', 'bfe-form-group-title');
        titleEl.textContent = groupName;
        groupEl.append(titleEl, grid);
        card.appendChild(groupEl);
      }
    }

    formPane.appendChild(card);
  };

  formPane.addEventListener('focusout', () => {
    if (pendingFormRender) {
      queueMicrotask(() => {
        if (pendingFormRender && !isEditingInside(formPane)) {
          renderForm(true);
        }
      });
    }
  });

  const renderAll = (forceForm: boolean) => {
    const visible = session.workspace === 'data';
    main.classList.toggle('bfe-hidden', !visible);
    if (!visible) return;
    renderSidebar();
    renderForm(forceForm);
  };

  renderAll(true);

  return {
    root: main,
    update(changes) {
      if (changes.has('workspace')) {
        renderAll(true);
        return;
      }
      if (session.workspace !== 'data') return;
      if (changes.has('document') || changes.has('problems')) {
        renderSidebar();
        renderForm(false);
      }
    },
  };
}
