// Data workspace: 2-pane form editor driven by a table of field definitions (`DataFieldTable`).
// Optional field groups are folded by default. Problems appear at their field, in a top banner,
// and as a red dot on the entry in the sidebar.

import { DATA_SECTIONS, type DataEntry, type DataSection } from '../map_document';
import { type EditorSession, type SessionChange } from '../session';
import { createNumberField, type DialogController, type UndoHooks } from './controls';
import { clear, el, isEditingInside } from './dom';
import { entryHasProblems, problemsForEntry, problemsForField } from './logic';

export type DataFieldKind = 'text' | 'number' | 'integer' | 'boolean' | 'enum' | 'ref';

export interface DataFieldSpec {
  /** Key in `DataEntry` (matches `engine/sim/loader.blood`). */
  key: string;
  label: string;
  kind: DataFieldKind;
  /** Group heading in the form. */
  group: string;
  /** True when the field belongs to an optional folded group. */
  optional?: boolean;
  /** Unit suffix shown beside the input (`hp`, `m`, `m/s`, `°/s`, `ticks`, `mm`, `pop`, `cr`, `al`). */
  unit?: string;
  min?: number;
  max?: number;
  step?: number;
  /** Choices for `kind: 'enum'`. */
  options?: readonly string[];
  /** Target `DataSection` for `kind: 'ref'`. */
  refSection?: DataSection;
  /** Default value when adding a new entry. */
  defaultValue?: unknown;
  hint?: string;
}

export type DataFieldTable = Partial<Record<DataSection, readonly DataFieldSpec[]>>;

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

function defaultEntryFor(
  section: DataSection,
  fields: readonly DataFieldSpec[],
  existing: readonly DataEntry[],
  session: EditorSession,
): DataEntry {
  const base = section.replace(/s$/, '');
  let n = existing.length + 1;
  let name = `new_${base}_${n}`;
  const used = new Set(existing.map((e) => e.name));
  while (used.has(name)) {
    n += 1;
    name = `new_${base}_${n}`;
  }
  const entry: DataEntry = { name };
  for (const f of fields) {
    if (f.key === 'name' || f.optional) continue;
    if (f.defaultValue !== undefined) {
      entry[f.key] = f.defaultValue;
    } else if (f.kind === 'number' || f.kind === 'integer') {
      entry[f.key] = f.min !== undefined ? Math.max(0, f.min) : 0;
    } else if (f.kind === 'boolean') {
      entry[f.key] = false;
    } else if (f.kind === 'enum') {
      entry[f.key] = f.options?.[0] ?? '';
    } else if (f.kind === 'ref' && f.refSection) {
      entry[f.key] = session.document.data[f.refSection][0]?.name ?? '';
    } else {
      entry[f.key] = '';
    }
  }
  return entry;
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

  const renderField = (entry: DataEntry, field: DataFieldSpec): HTMLElement => {
    const fieldProbs = problemsForField(session.problems, activeSection, entry.name, field.key);
    const errorMsg = fieldProbs.length > 0 ? fieldProbs.map((p) => p.message).join(' ') : undefined;
    const rawVal = entry[field.key];
    const fieldId = `bfe-data-${activeSection}-${field.key}`;

    const commit = (next: unknown) => {
      if (field.key === 'name' && typeof next === 'string') {
        const trimmed = next.trim();
        if (trimmed && trimmed !== entry.name) {
          selectedBySection.set(activeSection, trimmed);
          session.updateData(activeSection, entry.name, { name: trimmed });
        }
        return;
      }
      session.updateData(activeSection, entry.name, { [field.key]: next });
    };

    if (field.kind === 'number' || field.kind === 'integer') {
      const numVal = typeof rawVal === 'number' && Number.isFinite(rawVal) ? rawVal : 0;
      const hintParts: string[] = [];
      if (field.unit === 'ticks') {
        hintParts.push(`${(numVal / 30).toFixed(2)} s at 30 Hz`);
      }
      if (field.hint) hintParts.push(field.hint);

      return createNumberField({
        id: fieldId,
        label: field.label,
        value: numVal,
        unit: field.unit,
        min: field.min,
        max: field.max,
        step: field.step ?? (field.kind === 'integer' ? 1 : 0.1),
        integer: field.kind === 'integer',
        hint: hintParts.length > 0 ? hintParts.join(' · ') : undefined,
        error: errorMsg,
        undo,
        undoLabel: `Edit ${entry.name}.${field.key}`,
        onChange: (v) => commit(v),
      }).root;
    }

    const wrap = el('div', 'bfe-field');

    if (field.kind === 'boolean') {
      const row = el('label', 'bfe-inline-row', { for: fieldId });
      const span = el('span');
      span.textContent = field.label;
      const cb = el('input', undefined, { id: fieldId, type: 'checkbox' });
      cb.checked = Boolean(rawVal);
      cb.addEventListener('change', () => commit(cb.checked));
      row.append(span, cb);
      wrap.appendChild(row);
    } else if (field.kind === 'enum' || field.kind === 'ref') {
      const lbl = el('label', 'bfe-field-label', { for: fieldId });
      lbl.textContent = field.label;
      const sel = el('select', `bfe-select${errorMsg ? ' bfe-error' : ''}`, { id: fieldId });
      const choices =
        field.kind === 'enum'
          ? (field.options ?? [])
          : field.refSection
            ? session.document.data[field.refSection].map((e) => e.name)
            : [];
      const curStr = typeof rawVal === 'string' ? rawVal : '';
      if (field.optional) {
        const emptyOpt = el('option');
        emptyOpt.value = '';
        emptyOpt.textContent = 'None';
        if (!curStr) emptyOpt.selected = true;
        sel.appendChild(emptyOpt);
      }
      const seen = new Set<string>();
      for (const optVal of choices) {
        seen.add(optVal);
        const opt = el('option');
        opt.value = optVal;
        opt.textContent = optVal;
        if (optVal === curStr) opt.selected = true;
        sel.appendChild(opt);
      }
      if (curStr && !seen.has(curStr)) {
        const opt = el('option');
        opt.value = curStr;
        opt.textContent = `${curStr} (missing)`;
        opt.selected = true;
        sel.appendChild(opt);
      }
      sel.addEventListener('change', () => {
        commit(field.optional && sel.value === '' ? undefined : sel.value);
      });
      wrap.append(lbl, sel);
    } else {
      const lbl = el('label', 'bfe-field-label', { for: fieldId });
      lbl.textContent = field.label;
      const inp = el('input', `bfe-input${errorMsg ? ' bfe-error' : ''}`, {
        id: fieldId,
        type: 'text',
        autocomplete: 'off',
        spellcheck: 'false',
      });
      inp.value = typeof rawVal === 'string' ? rawVal : '';
      const initial = inp.value;
      inp.addEventListener('blur', () => {
        if (inp.value !== initial) {
          commit(field.optional && inp.value.trim() === '' ? undefined : inp.value);
        }
      });
      inp.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          commit(field.optional && inp.value.trim() === '' ? undefined : inp.value);
        } else if (e.key === 'Escape') {
          e.preventDefault();
          inp.value = initial;
          inp.blur();
        }
      });
      wrap.append(lbl, inp);
    }

    if (field.hint) {
      const hintEl = el('p', 'bfe-field-hint');
      hintEl.textContent = field.hint;
      wrap.appendChild(hintEl);
    }
    if (errorMsg) {
      const errEl = el('div', 'bfe-field-error');
      errEl.textContent = errorMsg;
      wrap.appendChild(errEl);
    }
    return wrap;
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
    const groups = new Map<string, { optional: boolean; fields: DataFieldSpec[] }>();
    for (const f of fields) {
      const existing = groups.get(f.group);
      if (existing) {
        existing.fields.push(f);
        if (!f.optional) existing.optional = false;
      } else {
        groups.set(f.group, { optional: Boolean(f.optional), fields: [f] });
      }
    }

    for (const [groupName, info] of groups) {
      const grid = el('div', 'bfe-form-group-grid');
      let groupHasProblem = false;
      for (const f of info.fields) {
        if (problemsForField(session.problems, activeSection, entry.name, f.key).length > 0) {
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
