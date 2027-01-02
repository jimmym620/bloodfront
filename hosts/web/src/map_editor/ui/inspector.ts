// Right-hand Inspector panel: switches between object inspector, tool inspector, and FX / Rigging slots.

import { type EditorSession, type SessionChange } from '../session';
import { clear, el, isEditingInside } from './dom';
import { renderObjectInspector } from './inspector_objects';
import {
  renderDeckToolInspector,
  renderPaintInspector, renderPassageInspector,
  renderPlaceToolInspector,
  renderSkyInspector,
  renderTerrainSculptInspector,
  renderWaterInspector,
} from './inspector_tools';

export interface InspectorSlots {
  fx?: HTMLElement;
  rigging?: HTMLElement;
}

export interface InspectorHandle {
  root: HTMLElement;
  update(changes: ReadonlySet<SessionChange>): void;
}

export function createInspector(session: EditorSession, slots?: InspectorSlots): InspectorHandle {
  const aside = el('aside', 'bfe-side-panel bfe-right-panel', { 'aria-label': 'Inspector' });

  const header = el('header', 'bfe-panel-header');
  const titleEl = el('span', 'bfe-panel-title');
  const subEl = el('span', 'bfe-panel-count');
  header.append(titleEl, subEl);

  const body = el('div', 'bfe-panel-body');
  const fxHost = el('div', 'bfe-slot-host bfe-hidden');
  const rigHost = el('div', 'bfe-slot-host bfe-hidden');

  if (slots?.fx) {
    fxHost.appendChild(slots.fx);
  } else {
    const empty = el('div', 'bfe-panel-body');
    const box = el('div', 'bfe-empty-state');
    const s = el('strong');
    s.textContent = 'FX editor not attached';
    const p = el('span');
    p.textContent = 'Provide slots.fx when creating the editor shell.';
    box.append(s, p);
    empty.appendChild(box);
    fxHost.appendChild(empty);
  }

  if (slots?.rigging) {
    rigHost.appendChild(slots.rigging);
  } else {
    const empty = el('div', 'bfe-panel-body');
    const box = el('div', 'bfe-empty-state');
    const s = el('strong');
    s.textContent = 'Rigging tool not attached';
    const p = el('span');
    p.textContent = 'Provide slots.rigging when creating the editor shell.';
    box.append(s, p);
    empty.appendChild(box);
    rigHost.appendChild(empty);
  }

  aside.append(header, body, fxHost, rigHost);

  // Track last rendered context so we never rebuild DOM while the user is typing in an input.
  let pendingRender = false;
  let lastContextKey = '';

  const contextKey = (): string => {
    const selKey = Array.from(session.selection).sort().join(',');
    return `${session.workspace}|${session.tool}|${selKey}`;
  };

  const render = (force: boolean) => {
    const ws = session.workspace;
    aside.classList.toggle('bfe-hidden', ws === 'data');
    if (ws === 'data') return;

    if (ws === 'fx') {
      titleEl.textContent = 'FX editor';
      subEl.textContent = '';
      body.classList.add('bfe-hidden');
      fxHost.classList.remove('bfe-hidden');
      rigHost.classList.add('bfe-hidden');
      return;
    }

    if (ws === 'rigging') {
      titleEl.textContent = 'Rigging tool';
      subEl.textContent = '';
      body.classList.add('bfe-hidden');
      fxHost.classList.add('bfe-hidden');
      rigHost.classList.remove('bfe-hidden');
      return;
    }

    fxHost.classList.add('bfe-hidden');
    rigHost.classList.add('bfe-hidden');
    body.classList.remove('bfe-hidden');

    const key = contextKey();
    if (!force && key === lastContextKey && isEditingInside(body)) {
      pendingRender = true;
      return;
    }
    pendingRender = false;
    lastContextKey = key;

    clear(body);
    const tool = session.tool;
    if (tool === 'raise' || tool === 'lower' || tool === 'flatten' || tool === 'smooth') {
      renderTerrainSculptInspector(titleEl, subEl, body, session);
    } else if (tool === 'paint') {
      renderPaintInspector(titleEl, subEl, body, session);
    } else if (tool === 'passage') {
      renderPassageInspector(titleEl, subEl, body, session);
    } else if (tool === 'water') {
      renderWaterInspector(titleEl, subEl, body, session);
    } else if (tool === 'bridge' || tool === 'tunnel') {
      renderDeckToolInspector(titleEl, subEl, body, session);
    } else if (tool === 'place') {
      renderPlaceToolInspector(titleEl, subEl, body, session);
    } else if (tool === 'sky') {
      renderSkyInspector(titleEl, subEl, body, session);
    } else {
      renderObjectInspector(titleEl, subEl, body, session);
    }
  };

  body.addEventListener('focusout', () => {
    if (pendingRender) {
      queueMicrotask(() => {
        if (pendingRender && !isEditingInside(body)) {
          render(true);
        }
      });
    }
  });

  render(true);

  return {
    root: aside,
    update(changes) {
      if (
        changes.has('workspace')
        || changes.has('tool')
        || changes.has('selection')
        || changes.has('document')
        || changes.has('problems')
        || changes.has('assets')
      ) {
        const structural = changes.has('workspace') || changes.has('tool') || changes.has('selection');
        render(structural);
      }
    },
  };
}
