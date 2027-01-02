// Editor UI shell: mounts every region inside `root`, exposes `viewport` for the 3D canvas,
// handles global keyboard shortcuts and viewport asset drops, and tears everything down cleanly.

import './editor.css';
import { type EditorSession, type SessionChange } from '../session';
import { ASSET_DRAG_MIME, createAssetShelf } from './asset_shelf';
import { createDialogController, type DialogController } from './controls';
import { createDataWorkspace, type DataFieldTable } from './data_workspace';
import { detectMac, el } from './dom';
import { createInspector, type InspectorSlots } from './inspector';
import { matchShortcut } from './logic';
import { createSceneList } from './scene_list';
import { createStatusBar } from './status_bar';
import { createToolRail, TOOL_HINTS } from './tool_rail';
import { createTopBar } from './top_bar';

export type { DataFieldTable } from './data_workspace';
export type { InspectorSlots as EditorSlots } from './inspector';

export interface EditorShell {
  /** Empty container where the host mounts its 3D WebGPU canvas. */
  readonly viewport: HTMLElement;
  /** The editor's own dialogs. */
  readonly dialogs: DialogController;
  /** Removes every element, listener, observer, and timer created by the shell. */
  destroy(): void;
}

function isTypingElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag === 'INPUT') {
    const type = (target as HTMLInputElement).type;
    return type !== 'checkbox' && type !== 'radio' && type !== 'button' && type !== 'submit' && type !== 'range';
  }
  return false;
}

export function createEditorShell(
  root: HTMLElement,
  session: EditorSession,
  slots?: InspectorSlots,
  dataFields: DataFieldTable = {},
  options: { onClose?: () => void } = {},
): EditorShell {
  const shellRoot = el('div', 'bfe-root');
  const dialogs = createDialogController(shellRoot);

  // Regions
  const topBar = createTopBar(session, dialogs, options.onClose);
  const toolRail = createToolRail(session);
  const sceneList = createSceneList(session);
  const inspector = createInspector(session, slots);
  const statusBar = createStatusBar(session);
  const dataWorkspace = createDataWorkspace(session, dataFields, dialogs);

  // Center viewport + asset shelf
  const viewportWorkspace = el('main', 'bfe-workspace');
  const centerCol = el('section', 'bfe-center-col', { 'aria-label': 'Map viewport and assets' });
  const viewportWrap = el('div', 'bfe-viewport-wrap');
  const viewport = el('div', 'bfe-viewport');

  // Viewport top bar: tool hint pill + Scene list toggle
  const vpBar = el('div', 'bfe-vp-bar-top');
  const hintPill = el('div', 'bfe-vp-pill');
  const hintTitle = el('strong');
  const hintText = el('span');
  hintPill.append(hintTitle, hintText);

  const vpControls = el('div', 'bfe-vp-controls');
  const sceneToggleBtn = el('button', 'bfe-btn bfe-btn-active', {
    type: 'button',
    title: 'Show or hide scene list',
    'aria-pressed': 'true',
  });
  sceneToggleBtn.textContent = 'Scene list';
  sceneToggleBtn.addEventListener('click', () => {
    const next = !sceneList.isCollapsed();
    sceneList.setCollapsed(next);
    sceneToggleBtn.classList.toggle('bfe-btn-active', !next);
    sceneToggleBtn.setAttribute('aria-pressed', String(!next));
  });
  const resetViewBtn = el('button', 'bfe-btn', { type: 'button', title: 'Show the whole map from above' });
  resetViewBtn.textContent = 'Reset view';
  resetViewBtn.addEventListener('click', () => session.resetCamera());
  vpControls.append(resetViewBtn, sceneToggleBtn);
  vpBar.append(hintPill, vpControls);

  const dropBanner = el('div', 'bfe-drop-banner bfe-hidden');
  dropBanner.textContent = 'Drop on the map to place';

  viewportWrap.append(viewport, vpBar, dropBanner);

  const assetShelf = createAssetShelf(session, {
    onDragState(dragging) {
      dropBanner.classList.toggle('bfe-hidden', !dragging);
      if (!dragging) viewportWrap.classList.remove('bfe-drop-over');
    },
    getViewportCenter() {
      const rect = viewport.getBoundingClientRect();
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    },
  });

  // Viewport drag & drop
  const onDragOver = (e: DragEvent) => {
    e.preventDefault();
    viewportWrap.classList.add('bfe-drop-over');
  };
  const onDragLeave = () => {
    viewportWrap.classList.remove('bfe-drop-over');
  };
  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    viewportWrap.classList.remove('bfe-drop-over');
    dropBanner.classList.add('bfe-hidden');
    const key = e.dataTransfer?.getData(ASSET_DRAG_MIME) || e.dataTransfer?.getData('text/plain');
    if (key) {
      session.dropAsset(key, e.clientX, e.clientY);
    }
  };
  viewportWrap.addEventListener('dragover', onDragOver);
  viewportWrap.addEventListener('dragleave', onDragLeave);
  viewportWrap.addEventListener('drop', onDrop);

  centerCol.append(viewportWrap, assetShelf.root);
  viewportWorkspace.append(toolRail.root, sceneList.root, centerCol, inspector.root);
  shellRoot.append(topBar.root, viewportWorkspace, dataWorkspace.root, statusBar.root);
  root.appendChild(shellRoot);

  // Sync shell-level layout & viewport hint
  const syncShell = () => {
    const playing = session.play !== 'editing';
    shellRoot.classList.toggle('bfe-playing', playing);
    viewportWorkspace.classList.toggle('bfe-hidden', session.workspace === 'data');
    sceneToggleBtn.classList.toggle('bfe-hidden', session.workspace !== 'map');

    if (session.workspace === 'fx') {
      hintTitle.textContent = 'FX preview';
      hintText.textContent = 'Effect plays at ground centre';
    } else if (session.workspace === 'rigging') {
      hintTitle.textContent = 'Rigging preview';
      hintText.textContent = 'Inspect skeleton and animation clips';
    } else {
      const [t, h] = TOOL_HINTS[session.tool];
      hintTitle.textContent = t;
      hintText.textContent = h;
    }
  };
  syncShell();

  const unsubscribe = session.subscribe((changes: ReadonlySet<SessionChange>) => {
    if (changes.has('workspace') || changes.has('tool') || changes.has('play')) {
      syncShell();
    }
    topBar.update(changes);
    toolRail.update(changes);
    sceneList.update(changes);
    inspector.update(changes);
    assetShelf.update(changes);
    dataWorkspace.update(changes);
    statusBar.update(changes);
  });

  // Global keyboard shortcuts (SPEC.md section 4)
  const isMac = detectMac();
  const onKeyDown = (e: KeyboardEvent) => {
    const action = matchShortcut(e, {
      isMac,
      isTyping: isTypingElement(e.target),
      workspace: session.workspace,
      play: session.play,
      hasDialogOpen: dialogs.isOpen(),
    });
    if (!action) return;

    e.preventDefault();
    switch (action.type) {
      case 'escape':
        if (dialogs.isOpen()) dialogs.close();
        else topBar.closeMenus();
        break;
      case 'open':
        topBar.triggerOpen();
        break;
      case 'save':
        topBar.triggerSave(action.as);
        break;
      case 'undo':
        if (session.play === 'editing') session.undo();
        break;
      case 'redo':
        if (session.play === 'editing') session.redo();
        break;
      case 'copy':
        session.copySelected();
        break;
      case 'delete':
        session.deleteSelected();
        break;
      case 'workspace':
        if (session.play === 'editing') session.setWorkspace(action.workspace);
        break;
      case 'tool':
        session.setTool(action.tool);
        break;
      case 'play':
        topBar.triggerPlay();
        break;
      case 'stop':
        topBar.triggerStop();
        break;
      case 'togglePause':
        session.setPaused(session.play !== 'paused');
        break;
      case 'step':
        session.step();
        break;
    }
  };
  window.addEventListener('keydown', onKeyDown);

  return {
    viewport,
    dialogs,
    destroy() {
      unsubscribe();
      window.removeEventListener('keydown', onKeyDown);
      viewportWrap.removeEventListener('dragover', onDragOver);
      viewportWrap.removeEventListener('dragleave', onDragLeave);
      viewportWrap.removeEventListener('drop', onDrop);
      topBar.destroy();
      sceneList.destroy();
      statusBar.destroy();
      dialogs.destroy();
      shellRoot.remove();
    },
  };
}
