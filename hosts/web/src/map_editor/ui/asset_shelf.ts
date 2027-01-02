// Bottom project assets shelf: Models & Textures, search, import, drag-to-viewport.

import { type AssetCard, type EditorSession, type SessionChange } from '../session';
import { clear, el } from './dom';
import { createAssetPlaceholder, createIcon } from './icons';

export const ASSET_DRAG_MIME = 'application/x-bloodfront-asset';

type AssetFilter = 'all' | 'model' | 'texture';

export interface AssetShelfHandle {
  root: HTMLElement;
  update(changes: ReadonlySet<SessionChange>): void;
}

export function createAssetShelf(
  session: EditorSession,
  callbacks: {
    onDragState: (dragging: boolean) => void;
    getViewportCenter: () => { x: number; y: number };
  },
): AssetShelfHandle {
  let category: AssetFilter = 'all';
  let query = '';
  let collapsed = false;

  const drawer = el('section', 'bfe-asset-drawer', { 'aria-label': 'Project assets' });

  const header = el('header', 'bfe-asset-header');
  const headerLeft = el('div', 'bfe-asset-header-left');
  const title = el('span', 'bfe-panel-title');
  title.textContent = 'Project assets';

  const filterRow = el('div', 'bfe-filter-row', {
    role: 'group',
    'aria-label': 'Filter asset type',
  });
  const filterBtns = new Map<AssetFilter, HTMLButtonElement>();
  const cats: readonly { id: AssetFilter; label: string }[] = [
    { id: 'all', label: 'All' },
    { id: 'model', label: 'Models' },
    { id: 'texture', label: 'Textures' },
  ];
  for (const c of cats) {
    const btn = el('button', `bfe-chip${c.id === category ? ' bfe-active' : ''}`, {
      type: 'button',
      'aria-pressed': String(c.id === category),
    });
    btn.textContent = c.label;
    btn.addEventListener('click', () => {
      category = c.id;
      for (const [id, b] of filterBtns) {
        const active = id === category;
        b.classList.toggle('bfe-active', active);
        b.setAttribute('aria-pressed', String(active));
      }
      renderCards();
    });
    filterBtns.set(c.id, btn);
    filterRow.appendChild(btn);
  }
  headerLeft.append(title, filterRow);

  const headerRight = el('div', 'bfe-asset-header-right');
  const search = el('input', 'bfe-input bfe-asset-search', {
    type: 'search',
    placeholder: 'Search assets…',
    'aria-label': 'Search project assets',
  });
  search.addEventListener('input', () => {
    query = search.value;
    renderCards();
  });

  const fileInput = el('input', 'bfe-hidden', { type: 'file', multiple: 'true' });
  fileInput.addEventListener('change', () => {
    if (fileInput.files && fileInput.files.length > 0) {
      void session.importAssets(Array.from(fileInput.files));
      fileInput.value = '';
    }
  });
  const importBtn = el('button', 'bfe-btn bfe-btn-sm', {
    type: 'button',
    title: 'Import models or textures',
  });
  const importLbl = el('span');
  importLbl.textContent = 'Import';
  importBtn.append(createIcon('upload'), importLbl);
  importBtn.addEventListener('click', () => fileInput.click());

  const toggleBtn = el('button', 'bfe-btn bfe-btn-ghost bfe-btn-icon', {
    type: 'button',
    title: 'Collapse or expand project assets',
    'aria-label': 'Toggle project assets',
    'aria-expanded': 'true',
  });
  const updateToggleIcon = () => {
    clear(toggleBtn);
    toggleBtn.appendChild(createIcon(collapsed ? 'chevronUp' : 'chevronDown'));
    toggleBtn.setAttribute('aria-expanded', String(!collapsed));
  };
  updateToggleIcon();
  toggleBtn.addEventListener('click', () => {
    collapsed = !collapsed;
    drawer.classList.toggle('bfe-collapsed', collapsed);
    updateToggleIcon();
  });

  headerRight.append(search, importBtn, fileInput, toggleBtn);
  header.append(headerLeft, headerRight);

  const grid = el('div', 'bfe-asset-grid');
  drawer.append(header, grid);

  const renderCard = (asset: AssetCard): HTMLElement => {
    const card = el('div', 'bfe-asset-card', {
      draggable: 'true',
      tabindex: '0',
      title:
        asset.kind === 'texture'
          ? `Drag ${asset.name} onto the map or double-click to paint`
          : `Drag ${asset.name} onto the map or double-click to place`,
    });

    const thumb = el('div', 'bfe-asset-thumb');
    if (asset.preview) {
      const img = el('img', undefined, { src: asset.preview, alt: '' });
      thumb.appendChild(img);
    } else {
      thumb.appendChild(createAssetPlaceholder(asset.kind, 'var(--accent-cyan)'));
    }

    const name = el('div', 'bfe-asset-name');
    name.textContent = asset.name;
    const meta = el('div', 'bfe-asset-meta');
    meta.textContent = asset.detail;
    card.append(thumb, name, meta);

    card.addEventListener('dragstart', (e) => {
      e.dataTransfer?.setData(ASSET_DRAG_MIME, asset.key);
      e.dataTransfer?.setData('text/plain', asset.key);
      callbacks.onDragState(true);
    });
    card.addEventListener('dragend', () => {
      callbacks.onDragState(false);
    });

    const activate = () => {
      const pt = callbacks.getViewportCenter();
      session.dropAsset(asset.key, pt.x, pt.y);
    };
    card.addEventListener('dblclick', activate);
    card.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        activate();
      }
    });

    return card;
  };

  const renderCards = () => {
    clear(grid);
    const q = query.trim().toLowerCase();
    const items = session.assets.filter((a) => {
      if (category !== 'all' && a.kind !== category) return false;
      if (q && !a.name.toLowerCase().includes(q) && !a.key.toLowerCase().includes(q)) return false;
      return true;
    });

    if (items.length === 0) {
      const empty = el('div', 'bfe-empty-state');
      empty.style.flex = '1';
      const strong = el('strong');
      const none = session.assets.length === 0;
      strong.textContent = none ? 'No assets yet' : 'No assets found';
      const span = el('span');
      span.textContent = none ? 'Import models (.glb) and textures, then drag them onto the map.' : 'Try another search term or import new files.';
      empty.append(strong, span);
      grid.appendChild(empty);
      return;
    }

    const frag = document.createDocumentFragment();
    for (const item of items) {
      frag.appendChild(renderCard(item));
    }
    grid.appendChild(frag);
  };

  const syncVisibility = () => {
    drawer.classList.toggle('bfe-hidden', session.workspace !== 'map');
  };

  renderCards();
  syncVisibility();

  return {
    root: drawer,
    update(changes) {
      if (changes.has('workspace') || changes.has('play')) {
        syncVisibility();
      }
      if (changes.has('assets')) {
        renderCards();
      }
    },
  };
}
