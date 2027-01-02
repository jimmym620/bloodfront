// Top bar region: File menu, Save, Undo/Redo, Map title & unsaved state, Workspace tabs, Play/Stop.

import { type EditorSession, type SessionChange, type Workspace } from '../session';
import { type DialogController, createNumberField } from './controls';
import { el, formatShortcut } from './dom';
import { createIcon } from './icons';

export interface TopBarHandle {
  root: HTMLElement;
  update(changes: ReadonlySet<SessionChange>): void;
  closeMenus(): void;
  triggerNew(): void;
  triggerOpen(): void;
  triggerSave(as: boolean): void;
  triggerPlay(): void;
  triggerStop(): void;
  destroy(): void;
}

const WORKSPACES: readonly { id: Workspace; label: string; title: string; key: string }[] = [
  { id: 'map', label: 'Map', title: 'Map and terrain editor', key: 'Alt+1' },
  { id: 'data', label: 'Data', title: 'Units, weapons, armour and buildings', key: 'Alt+2' },
  { id: 'fx', label: 'FX', title: 'Particle effect editor', key: 'Alt+3' },
  { id: 'rigging', label: 'Rigging', title: 'Model rigging and animation', key: 'Alt+4' },
];

export function createTopBar(
  session: EditorSession,
  dialogs: DialogController,
  /** Adds "Close editor" to the File menu. */
  onClose?: () => void,
): TopBarHandle {
  const header = el('header', 'bfe-topbar', { role: 'banner' });

  // ---- Left group ----
  const left = el('div', 'bfe-topbar-left');

  const brand = el('div', 'bfe-brand-mark');
  brand.append(el('span', 'bfe-brand-bar', { 'aria-hidden': 'true' }));
  const brandText = el('span');
  brandText.textContent = 'Bloodfront';
  brand.appendChild(brandText);

  // File menu
  const menuWrap = el('div', 'bfe-menu-wrap');
  const fileBtn = el('button', 'bfe-btn bfe-btn-ghost', {
    type: 'button',
    'aria-haspopup': 'menu',
    'aria-expanded': 'false',
    title: 'File menu (New, Open, Save, Save as)',
  });
  const fileLabel = el('span');
  fileLabel.textContent = 'File';
  fileBtn.append(fileLabel, createIcon('chevronDown'));

  const menu = el('div', 'bfe-menu-popover bfe-hidden', {
    role: 'menu',
    'aria-label': 'File actions',
  });

  const makeMenuItem = (label: string, shortcut: string | null, onSelect: () => void): HTMLButtonElement => {
    const item = el('button', 'bfe-menu-item', { role: 'menuitem', type: 'button' });
    const l = el('span');
    l.textContent = label;
    item.appendChild(l);
    if (shortcut) {
      const sc = el('span', 'bfe-shortcut');
      sc.textContent = formatShortcut(shortcut);
      item.appendChild(sc);
    }
    item.addEventListener('click', () => {
      closeMenus();
      onSelect();
    });
    return item;
  };

  let menuOpen = false;
  const setMenuOpen = (open: boolean) => {
    menuOpen = open;
    menu.classList.toggle('bfe-hidden', !open);
    fileBtn.setAttribute('aria-expanded', String(open));
    if (open) {
      menu.querySelector<HTMLButtonElement>('.bfe-menu-item')?.focus();
    }
  };
  const closeMenus = () => {
    if (menuOpen) setMenuOpen(false);
  };

  const showError = (title: string, err: unknown) => {
    const msg = err instanceof Error ? err.message : String(err);
    dialogs.open({
      title,
      body: msg,
      buttons: [{ label: 'Close', variant: 'primary', onClick: () => dialogs.close() }],
    });
  };

  const confirmDiscardIfDirty = (actionLabel: string, proceed: () => void) => {
    if (!session.save.dirty) {
      proceed();
      return;
    }
    dialogs.open({
      title: 'Unsaved changes',
      body: `"${session.document.name}" has unsaved changes. Save before continuing?`,
      buttons: [
        { label: 'Cancel', onClick: () => dialogs.close() },
        {
          label: `Discard and ${actionLabel}`,
          variant: 'danger',
          onClick: () => {
            dialogs.close();
            proceed();
          },
        },
        {
          label: 'Save first',
          variant: 'primary',
          onClick: () => {
            dialogs.close();
            void session.saveFile(false).then((ok) => {
              if (ok) proceed();
            }, (err) => showError('Could not save map', err));
          },
        },
      ],
    });
  };

  const openNewMapDialog = () => {
    let name = 'Untitled map';
    let width = 129;
    let depth = 129;
    let cellSize = 2;

    const form = el('div', 'bfe-section');
    const nameField = el('div', 'bfe-field');
    const nameLbl = el('label', 'bfe-field-label', { for: 'bfe-new-name' });
    nameLbl.textContent = 'Map name';
    const nameInput = el('input', 'bfe-input', { id: 'bfe-new-name', type: 'text' });
    nameInput.value = name;
    nameInput.addEventListener('input', () => {
      name = nameInput.value.trim() || 'Untitled map';
    });
    nameField.append(nameLbl, nameInput);

    const grid = el('div', 'bfe-grid-3');
    const wField = createNumberField({
      id: 'bfe-new-width',
      label: 'Width pts',
      value: width,
      min: 17,
      max: 1025,
      step: 16,
      integer: true,
      onChange: (v) => { width = v; },
    });
    const dField = createNumberField({
      id: 'bfe-new-depth',
      label: 'Depth pts',
      value: depth,
      min: 17,
      max: 1025,
      step: 16,
      integer: true,
      onChange: (v) => { depth = v; },
    });
    const cField = createNumberField({
      id: 'bfe-new-cell',
      label: 'Cell size',
      value: cellSize,
      unit: 'm',
      min: 0.5,
      max: 16,
      step: 0.5,
      onChange: (v) => { cellSize = v; },
    });
    grid.append(wField.root, dField.root, cField.root);
    form.append(nameField, grid);

    dialogs.open({
      title: 'New map',
      body: form,
      buttons: [
        { label: 'Cancel', onClick: () => dialogs.close() },
        {
          label: 'Create map',
          variant: 'primary',
          onClick: () => {
            dialogs.close();
            void session.newMap({ name, width, depth, cellSize }).catch((err) => showError('Could not create map', err));
          },
        },
      ],
    });
  };

  const triggerNew = () => {
    confirmDiscardIfDirty('create new map', openNewMapDialog);
  };

  const triggerOpen = () => {
    confirmDiscardIfDirty('open another map', () => {
      void session.open().catch((err) => showError('Could not open map', err));
    });
  };

  const triggerSave = (as: boolean) => {
    void session.saveFile(as).catch((err) => showError('Could not save map', err));
  };

  // Browsers reserve Ctrl+N, so New map is offered without promising a key.
  const itemNew = makeMenuItem('New map', null, triggerNew);
  const itemOpen = makeMenuItem('Open map…', 'Ctrl+O', triggerOpen);
  const itemSave = makeMenuItem('Save', 'Ctrl+S', () => triggerSave(false));
  const itemSaveAs = makeMenuItem('Save as…', 'Ctrl+Shift+S', () => triggerSave(true));
  menu.append(itemNew, itemOpen, el('div', 'bfe-menu-sep'), itemSave, itemSaveAs);
  if (onClose) menu.append(el('div', 'bfe-menu-sep'), makeMenuItem('Close editor', null, onClose));
  menuWrap.append(fileBtn, menu);

  fileBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    setMenuOpen(!menuOpen);
  });

  menu.addEventListener('keydown', (e) => {
    const items = Array.from(menu.querySelectorAll<HTMLButtonElement>('.bfe-menu-item:not(:disabled)'));
    const idx = items.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      items[(idx + 1) % items.length]?.focus();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      items[(idx - 1 + items.length) % items.length]?.focus();
    } else if (e.key === 'Home') {
      e.preventDefault();
      items[0]?.focus();
    } else if (e.key === 'End') {
      e.preventDefault();
      items[items.length - 1]?.focus();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      closeMenus();
      fileBtn.focus();
    }
  });

  const onDocClick = (e: MouseEvent) => {
    if (menuOpen && !menuWrap.contains(e.target as Node)) {
      closeMenus();
    }
  };
  document.addEventListener('click', onDocClick);

  // Save button
  const saveBtn = el('button', 'bfe-btn bfe-btn-ghost', {
    type: 'button',
    title: `Save map (${formatShortcut('Ctrl+S')})`,
  });
  const saveSpan = el('span');
  saveSpan.textContent = 'Save';
  saveBtn.append(createIcon('save'), saveSpan);
  saveBtn.addEventListener('click', () => triggerSave(false));

  // Undo / Redo
  const undoBtn = el('button', 'bfe-btn bfe-btn-ghost bfe-btn-icon', {
    type: 'button',
    'aria-label': 'Undo',
  });
  undoBtn.appendChild(createIcon('undo'));
  undoBtn.addEventListener('click', () => session.undo());

  const redoBtn = el('button', 'bfe-btn bfe-btn-ghost bfe-btn-icon', {
    type: 'button',
    'aria-label': 'Redo',
  });
  redoBtn.appendChild(createIcon('redo'));
  redoBtn.addEventListener('click', () => session.redo());

  // Document title + inline rename + unsaved state
  const docStatus = el('div', 'bfe-doc-status');
  const docNameBtn = el('button', 'bfe-doc-name', {
    type: 'button',
    title: 'Click to rename map',
  });
  const docNameInput = el('input', 'bfe-doc-name-input bfe-hidden', {
    type: 'text',
    'aria-label': 'Map name',
  });
  const unsavedDot = el('span', 'bfe-unsaved-dot', { title: 'Unsaved changes' });
  const saveStateEl = el('span', 'bfe-doc-save-state');
  docStatus.append(docNameBtn, docNameInput, unsavedDot, saveStateEl);

  const startRename = () => {
    if (session.play !== 'editing') return;
    docNameInput.value = session.document.name;
    docNameBtn.classList.add('bfe-hidden');
    docNameInput.classList.remove('bfe-hidden');
    docNameInput.focus();
    docNameInput.select();
  };
  const finishRename = (commit: boolean) => {
    if (docNameInput.classList.contains('bfe-hidden')) return;
    const next = docNameInput.value.trim();
    docNameInput.classList.add('bfe-hidden');
    docNameBtn.classList.remove('bfe-hidden');
    if (commit && next && next !== session.document.name) {
      session.rename(next);
    }
  };
  docNameBtn.addEventListener('click', startRename);
  docNameInput.addEventListener('blur', () => finishRename(true));
  docNameInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      finishRename(true);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      finishRename(false);
    }
  });

  left.append(
    brand,
    menuWrap,
    saveBtn,
    el('div', 'bfe-sep', { 'aria-hidden': 'true' }),
    undoBtn,
    redoBtn,
    el('div', 'bfe-sep', { 'aria-hidden': 'true' }),
    docStatus,
  );

  // ---- Center: Workspace tabs ----
  const center = el('nav', 'bfe-topbar-center', { 'aria-label': 'Editor workspaces' });
  const tabList = el('div', 'bfe-workspace-tabs', { role: 'tablist' });
  const tabButtons = new Map<Workspace, HTMLButtonElement>();
  for (const ws of WORKSPACES) {
    const btn = el('button', 'bfe-ws-tab', {
      role: 'tab',
      type: 'button',
      'aria-selected': 'false',
      title: `${ws.title} (${formatShortcut(ws.key)})`,
    });
    btn.textContent = ws.label;
    btn.addEventListener('click', () => {
      if (session.play === 'editing') session.setWorkspace(ws.id);
    });
    tabButtons.set(ws.id, btn);
    tabList.appendChild(btn);
  }
  tabList.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    const order = WORKSPACES.map((w) => w.id);
    const cur = order.indexOf(session.workspace);
    const next = order[(cur + (e.key === 'ArrowRight' ? 1 : -1) + order.length) % order.length];
    if (session.play === 'editing') {
      session.setWorkspace(next);
      tabButtons.get(next)?.focus();
    }
  });
  center.appendChild(tabList);

  // ---- Right: Play / Stop controls ----
  const right = el('div', 'bfe-topbar-right');
  const editPlayBar = el('div', 'bfe-play-controls');
  const playBtn = el('button', 'bfe-btn bfe-btn-primary', {
    type: 'button',
    title: 'Play map from current state (F5)',
  });
  const playLbl = el('span');
  playLbl.textContent = 'Play';
  playBtn.append(createIcon('play'), playLbl);
  editPlayBar.appendChild(playBtn);

  const livePlayBar = el('div', 'bfe-play-controls bfe-hidden');
  const playNotice = el('span', 'bfe-play-notice');
  playNotice.textContent = 'Testing map · edits revert on Stop';
  const pauseBtn = el('button', 'bfe-btn', {
    type: 'button',
    title: 'Pause or resume simulation (Space)',
  });
  const stepBtn = el('button', 'bfe-btn', {
    type: 'button',
    title: 'Advance one simulation tick (.)',
  });
  stepBtn.textContent = '+1 tick';
  const stopBtn = el('button', 'bfe-btn bfe-btn-danger', {
    type: 'button',
    title: 'Stop playtest and restore editor state (Shift+F5)',
  });
  const stopLbl = el('span');
  stopLbl.textContent = 'Stop';
  stopBtn.append(createIcon('stop'), stopLbl);
  const speedSelect = el('select', 'bfe-select bfe-speed', { 'aria-label': 'Playtest speed', title: 'Playtest speed' });
  for (const speed of [0.5, 1, 2]) {
    const option = el('option', undefined, { value: String(speed) });
    option.textContent = `${speed}×`;
    speedSelect.appendChild(option);
  }
  speedSelect.addEventListener('change', () => session.setSpeed(Number(speedSelect.value) as 0.5 | 1 | 2));
  livePlayBar.append(playNotice, speedSelect, pauseBtn, stepBtn, stopBtn);

  const triggerPlay = () => {
    if (session.play !== 'editing') return;
    void session.start().catch((err) => showError('Cannot play map', err));
  };
  const triggerStop = () => {
    if (session.play === 'editing') return;
    void session.stop().catch((err) => showError('Could not stop playtest', err));
  };

  playBtn.addEventListener('click', triggerPlay);
  pauseBtn.addEventListener('click', () => session.setPaused(session.play !== 'paused'));
  stepBtn.addEventListener('click', () => session.step());
  stopBtn.addEventListener('click', triggerStop);

  right.append(editPlayBar, livePlayBar);
  header.append(left, center, right);

  const sync = () => {
    // Document name & dirty state
    docNameBtn.textContent = session.document.name;
    unsavedDot.classList.toggle('bfe-hidden', !session.save.dirty);
    saveStateEl.textContent = session.save.dirty ? 'Unsaved changes' : session.save.savedAt === null ? '' : 'Saved';
    saveStateEl.classList.toggle('bfe-unsaved', session.save.dirty);

    // History
    const playing = session.play !== 'editing';
    undoBtn.disabled = playing || session.undoLabel === null;
    redoBtn.disabled = playing || session.redoLabel === null;
    undoBtn.title = session.undoLabel
      ? `Undo ${session.undoLabel} (${formatShortcut('Ctrl+Z')})`
      : `Nothing to undo (${formatShortcut('Ctrl+Z')})`;
    redoBtn.title = session.redoLabel
      ? `Redo ${session.redoLabel} (${formatShortcut('Ctrl+Shift+Z')})`
      : `Nothing to redo (${formatShortcut('Ctrl+Shift+Z')})`;

    // Workspaces
    for (const [id, btn] of tabButtons) {
      const active = session.workspace === id;
      btn.classList.toggle('bfe-active', active);
      btn.setAttribute('aria-selected', String(active));
      btn.tabIndex = active ? 0 : -1;
      btn.disabled = playing && !active;
    }

    // Play controls
    editPlayBar.classList.toggle('bfe-hidden', playing);
    livePlayBar.classList.toggle('bfe-hidden', !playing);
    pauseBtn.textContent = session.play === 'paused' ? 'Resume' : 'Pause';
    pauseBtn.classList.toggle('bfe-btn-active', session.play === 'paused');
    stepBtn.disabled = session.play !== 'paused';
    speedSelect.value = String(session.speed);
  };

  sync();

  return {
    root: header,
    update(changes) {
      if (
        changes.has('save')
        || changes.has('history')
        || changes.has('workspace')
        || changes.has('play')
        || changes.has('document')
      ) {
        sync();
      }
    },
    closeMenus,
    triggerNew,
    triggerOpen,
    triggerSave,
    triggerPlay,
    triggerStop,
    destroy() {
      document.removeEventListener('click', onDocClick);
    },
  };
}
