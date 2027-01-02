// Bottom status bar: cursor world coordinates, selection/play tick, snap, map size, autosave age.

import { type EditorSession, type SessionChange } from '../session';
import { el, formatRelativeAge } from './dom';
import { objectLabel } from './logic';

export interface StatusBarHandle {
  root: HTMLElement;
  update(changes: ReadonlySet<SessionChange>): void;
  destroy(): void;
}

export function createStatusBar(session: EditorSession): StatusBarHandle {
  const footer = el('footer', 'bfe-statusbar', { role: 'status' });

  const left = el('div', 'bfe-status-group');
  const coordsEl = el('span', 'bfe-mono');
  const selEl = el('span', 'bfe-status-highlight');
  const problemEl = el('span', 'bfe-status-problem');
  left.append(coordsEl, selEl, problemEl);

  const right = el('div', 'bfe-status-group');
  const snapWrap = el('span');
  snapWrap.textContent = 'Snap: ';
  const snapVal = el('span', 'bfe-mono');
  snapWrap.appendChild(snapVal);

  const sizeWrap = el('span');
  sizeWrap.textContent = 'Map: ';
  const sizeVal = el('span', 'bfe-mono');
  sizeWrap.appendChild(sizeVal);

  const autosaveEl = el('span');
  right.append(snapWrap, sizeWrap, autosaveEl);

  footer.append(left, right);

  const syncCoords = () => {
    const c = session.cursor;
    coordsEl.textContent = c
      ? `X ${c.x.toFixed(1)} m  Y ${c.y.toFixed(1)} m  Z ${c.z.toFixed(1)} m`
      : 'X —  Y —  Z —';
  };

  const syncSelection = () => {
    if (session.play !== 'editing') {
      const stateLabel = session.play === 'paused' ? 'Paused' : 'Live';
      selEl.textContent = `Playing · Tick ${session.tick} · ${stateLabel}`;
      return;
    }
    const ids = session.selection;
    if (ids.size === 0) {
      selEl.textContent = 'No selection';
      return;
    }
    if (ids.size === 1) {
      const [id] = ids;
      const obj = session.document.objects.find((o) => o.id === id);
      selEl.textContent = obj ? `Selected: ${objectLabel(obj)}` : 'Selected: 1 object';
      return;
    }
    selEl.textContent = `${ids.size} objects selected`;
  };

  const syncProblems = () => {
    const [first, ...more] = session.problems;
    problemEl.textContent = first ? first.message + (more.length ? ` (+${more.length} more)` : '') : '';
    problemEl.title = session.problems.map((p) => p.message).join('\n');
  };

  const syncSnapAndSize = () => {
    const snap = session.settings.snap;
    snapVal.textContent = snap > 0 ? `${snap} m` : 'Off';
    const t = session.document.terrain;
    const w = Math.round(Math.max(0, t.width - 1) * t.cellSize);
    const d = Math.round(Math.max(0, t.depth - 1) * t.cellSize);
    sizeVal.textContent = `${w} × ${d} m`;
  };

  const syncAutosave = () => {
    autosaveEl.textContent = formatRelativeAge(session.save.autosavedAt ?? session.save.savedAt);
  };

  syncCoords();
  syncSelection();
  syncProblems();
  syncSnapAndSize();
  syncAutosave();

  const timer = window.setInterval(syncAutosave, 5000);

  return {
    root: footer,
    update(changes) {
      if (changes.has('cursor')) syncCoords();
      if (changes.has('selection') || changes.has('play') || changes.has('document')) {
        syncSelection();
      }
      if (changes.has('problems')) syncProblems();
      if (changes.has('tool') || changes.has('document')) {
        syncSnapAndSize();
      }
      if (changes.has('save')) {
        syncAutosave();
      }
    },
    destroy() {
      window.clearInterval(timer);
    },
  };
}
