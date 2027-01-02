// Scene objects outliner with virtualized scrolling (handles 5,000+ objects smoothly).

import { type MapObject } from '../map_document';
import { type EditorSession, type SessionChange } from '../session';
import { clear, el, formatShortcut, NO_FACTION } from './dom';
import {
  computeVisibleRange,
  matchesSceneFilter,
  objectFaction,
  objectKindLabel,
  objectLabel,
  type SceneTypeFilter,
} from './logic';

const ROW_HEIGHT = 30;

const FILTER_CHIPS: readonly { id: SceneTypeFilter; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'unit', label: 'Units' },
  { id: 'structure', label: 'Buildings' },
  { id: 'prop', label: 'Props' },
  { id: 'obstacle', label: 'Obstacles' },
  { id: 'deck', label: 'Decks' },
  { id: 'zone', label: 'Zones' },
];

export interface SceneListHandle {
  root: HTMLElement;
  isCollapsed(): boolean;
  setCollapsed(collapsed: boolean): void;
  update(changes: ReadonlySet<SessionChange>): void;
  destroy(): void;
}

export function createSceneList(session: EditorSession): SceneListHandle {
  let collapsed = false;
  let typeFilter: SceneTypeFilter = 'all';
  let query = '';
  let filtered: readonly MapObject[] = [];
  let problemObjects = new Set<string>();

  const section = el('section', 'bfe-side-panel bfe-left-panel', { 'aria-label': 'Scene objects' });

  const header = el('header', 'bfe-panel-header');
  const title = el('span', 'bfe-panel-title');
  title.textContent = 'Scene objects';
  const countEl = el('span', 'bfe-panel-count');
  header.append(title, countEl);

  const body = el('div', 'bfe-panel-body-fixed');

  const search = el('input', 'bfe-input', {
    type: 'search',
    placeholder: 'Filter objects…',
    'aria-label': 'Filter scene objects',
  });

  const chipRow = el('div', 'bfe-filter-row', {
    role: 'group',
    'aria-label': 'Filter by object type',
  });
  const chipButtons = new Map<SceneTypeFilter, HTMLButtonElement>();
  for (const c of FILTER_CHIPS) {
    const btn = el('button', 'bfe-chip', { type: 'button', 'aria-pressed': String(c.id === typeFilter) });
    btn.textContent = c.label;
    if (c.id === typeFilter) btn.classList.add('bfe-active');
    btn.addEventListener('click', () => {
      typeFilter = c.id;
      for (const [id, b] of chipButtons) {
        const active = id === typeFilter;
        b.classList.toggle('bfe-active', active);
        b.setAttribute('aria-pressed', String(active));
      }
      rebuildFiltered();
      viewport.scrollTop = 0;
      renderVisibleRows();
    });
    chipButtons.set(c.id, btn);
    chipRow.appendChild(btn);
  }

  const viewport = el('div', 'bfe-vlist-viewport', {
    role: 'listbox',
    'aria-multiselectable': 'true',
    'aria-label': 'Placed objects',
  });
  const spacer = el('div', 'bfe-vlist-spacer');
  viewport.appendChild(spacer);

  const emptyEl = el('div', 'bfe-empty-state bfe-hidden');
  const emptyTitle = el('strong');
  const emptyHint = el('span');
  emptyEl.append(emptyTitle, emptyHint);

  body.append(search, chipRow, emptyEl, viewport);

  const footer = el('footer', 'bfe-panel-footer');
  const copyBtn = el('button', 'bfe-btn bfe-btn-grow', {
    type: 'button',
    title: `Copy selected (${formatShortcut('Ctrl+D')})`,
  });
  copyBtn.textContent = 'Copy';
  const delBtn = el('button', 'bfe-btn bfe-btn-grow', {
    type: 'button',
    title: `Delete selected (${formatShortcut('Del')})`,
  });
  delBtn.textContent = 'Delete';
  copyBtn.addEventListener('click', () => session.copySelected());
  delBtn.addEventListener('click', () => session.deleteSelected());
  footer.append(copyBtn, delBtn);

  section.append(header, body, footer);

  const rebuildFiltered = () => {
    const all = session.document.objects;
    filtered = all.filter((o) => matchesSceneFilter(o, typeFilter, query));
    countEl.textContent =
      filtered.length === all.length ? String(all.length) : `${filtered.length}/${all.length}`;
    problemObjects = new Set(
      session.problems.map((p) => p.object).filter((id): id is string => Boolean(id)),
    );
  };

  const renderVisibleRows = () => {
    const empty = filtered.length === 0;
    emptyEl.classList.toggle('bfe-hidden', !empty);
    viewport.classList.toggle('bfe-hidden', empty);
    if (empty) {
      const none = !session.document.objects.length;
      emptyTitle.textContent = none ? 'Nothing placed yet' : 'No matching objects';
      emptyHint.textContent = none ? 'Choose Place, then click the map.' : 'Clear the filter to see every object.';
      clear(spacer);
      return;
    }

    const viewH = viewport.clientHeight || 420;
    const range = computeVisibleRange(filtered.length, ROW_HEIGHT, viewport.scrollTop, viewH, 6);
    spacer.style.height = `${range.totalHeight}px`;
    clear(spacer);

    const factions = session.document.data.factions.map((f) => f.name);
    const frag = document.createDocumentFragment();
    for (let i = range.start; i < range.end; i++) {
      const obj = filtered[i];
      const selected = session.selection.has(obj.id);
      const row = el('button', `bfe-object-row${selected ? ' bfe-selected' : ''}`, {
        type: 'button',
        role: 'option',
        'aria-selected': String(selected),
      });
      row.style.top = `${i * ROW_HEIGHT}px`;

      const dot = el('span', 'bfe-faction-dot');
      const faction = objectFaction(obj);
      dot.style.background = faction ? session.factionColor(factions.indexOf(faction)) : NO_FACTION;
      if (faction) dot.title = faction;

      const name = el('span', 'bfe-object-row-name');
      name.textContent = objectLabel(obj);

      const type = el('span', 'bfe-object-row-type');
      type.textContent = objectKindLabel(obj.kind);

      row.append(dot, name);
      if (problemObjects.has(obj.id)) {
        row.appendChild(el('span', 'bfe-problem-dot', { title: 'Has validation problem' }));
      }
      row.appendChild(type);

      row.addEventListener('click', (e) => {
        const additive = e.shiftKey || e.metaKey || e.ctrlKey;
        session.select([obj.id], additive ? 'toggle' : 'replace');
        if (!['select', 'move', 'rotate'].includes(session.tool)) {
          session.setTool('select');
        }
      });
      row.addEventListener('dblclick', () => {
        session.focus(obj.id);
      });

      frag.appendChild(row);
    }
    spacer.appendChild(frag);
  };

  const syncFooter = () => {
    const hasSel = session.selection.size > 0;
    copyBtn.disabled = !hasSel;
    delBtn.disabled = !hasSel;
  };

  const syncVisibility = () => {
    const inMap = session.workspace === 'map';
    section.classList.toggle('bfe-hidden', !inMap);
    section.classList.toggle('bfe-collapsed', collapsed);
  };

  search.addEventListener('input', () => {
    query = search.value;
    rebuildFiltered();
    viewport.scrollTop = 0;
    renderVisibleRows();
  });

  let scrollRaf = 0;
  const onScroll = () => {
    if (scrollRaf) return;
    scrollRaf = requestAnimationFrame(() => {
      scrollRaf = 0;
      renderVisibleRows();
    });
  };
  viewport.addEventListener('scroll', onScroll, { passive: true });

  const resizeObserver =
    typeof ResizeObserver !== 'undefined'
      ? new ResizeObserver(() => renderVisibleRows())
      : null;
  resizeObserver?.observe(viewport);

  rebuildFiltered();
  renderVisibleRows();
  syncFooter();
  syncVisibility();

  return {
    root: section,
    isCollapsed: () => collapsed,
    setCollapsed(next) {
      collapsed = next;
      syncVisibility();
    },
    update(changes) {
      if (changes.has('workspace') || changes.has('play')) {
        syncVisibility();
      }
      if (changes.has('document') || changes.has('problems')) {
        rebuildFiltered();
        renderVisibleRows();
      } else if (changes.has('selection')) {
        renderVisibleRows();
      }
      if (changes.has('selection') || changes.has('document')) {
        syncFooter();
      }
    },
    destroy() {
      if (scrollRaf) cancelAnimationFrame(scrollRaf);
      viewport.removeEventListener('scroll', onScroll);
      resizeObserver?.disconnect();
    },
  };
}
