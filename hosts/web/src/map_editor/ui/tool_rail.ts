// Left vertical tool rail (Map workspace only).
// Per DECISIONS.md: shows short labels next to icons at >= 1440px, tooltips with shortcuts below.

import { type EditorSession, type SessionChange, type ToolId } from '../session';
import { el } from './dom';
import { createIcon, type IconName } from './icons';

interface ToolItem {
  id: ToolId;
  icon: IconName;
  shortLabel: string;
  description: string;
  shortcut: string;
}

const TOOL_GROUPS: readonly (readonly ToolItem[])[] = [
  [
    { id: 'select', icon: 'select', shortLabel: 'Select', description: 'Select objects', shortcut: 'Q' },
    { id: 'move', icon: 'move', shortLabel: 'Move', description: 'Move selected', shortcut: 'W' },
    { id: 'rotate', icon: 'rotate', shortLabel: 'Rotate', description: 'Rotate selected', shortcut: 'E' },
    { id: 'place', icon: 'place', shortLabel: 'Place', description: 'Place object', shortcut: 'P' },
  ],
  [
    { id: 'raise', icon: 'raise', shortLabel: 'Raise', description: 'Raise ground', shortcut: '1' },
    { id: 'lower', icon: 'lower', shortLabel: 'Lower', description: 'Lower ground', shortcut: '2' },
    { id: 'flatten', icon: 'flatten', shortLabel: 'Flatten', description: 'Flatten ground', shortcut: '3' },
    { id: 'smooth', icon: 'smooth', shortLabel: 'Smooth', description: 'Smooth ground', shortcut: '4' },
    { id: 'paint', icon: 'paint', shortLabel: 'Paint', description: 'Paint ground', shortcut: '5' },
    { id: 'passage', icon: 'passage', shortLabel: 'Passage', description: 'Slow or block ground', shortcut: '0' },
  ],
  [
    { id: 'water', icon: 'water', shortLabel: 'Water', description: 'Water level', shortcut: '6' },
    { id: 'bridge', icon: 'bridge', shortLabel: 'Bridge', description: 'Place bridge', shortcut: '7' },
    { id: 'tunnel', icon: 'tunnel', shortLabel: 'Tunnel', description: 'Place tunnel', shortcut: '8' },
  ],
  [
    { id: 'sky', icon: 'sky', shortLabel: 'Sky', description: 'Sky and weather', shortcut: '9' },
  ],
];

export const TOOL_HINTS: Readonly<Record<ToolId, readonly [title: string, hint: string]>> = {
  select: ['Select', 'Click to select · Shift+click to add · Click bridge/tunnel ends to adjust'],
  move: ['Move', 'Drag selected objects on the ground'],
  rotate: ['Rotate', 'Drag around selected objects to rotate'],
  place: ['Place object', 'Click on the map to place'],
  raise: ['Raise ground', 'Hold left button to raise · Scroll to resize brush'],
  lower: ['Lower ground', 'Hold left button to lower · Scroll to resize brush'],
  flatten: ['Flatten ground', 'Hold left button to flatten to target height'],
  smooth: ['Smooth ground', 'Hold left button to smooth slopes'],
  paint: ['Paint ground', 'Hold left button to paint active texture layer'],
  passage: ['Passage', 'Hold left button to brush · Scroll to resize brush'],
  water: ['Water level', 'Drag up or down, or set the height in the inspector'],
  bridge: ['Place bridge', 'Drag start to end on the map'],
  tunnel: ['Place tunnel', 'Drag start to end on the map'],
  sky: ['Sky and weather', 'Adjust time of day and weather in the inspector'],
};

export interface ToolRailHandle {
  root: HTMLElement;
  update(changes: ReadonlySet<SessionChange>): void;
}

export function createToolRail(session: EditorSession): ToolRailHandle {
  const rail = el('aside', 'bfe-tool-rail', {
    role: 'toolbar',
    'aria-label': 'Map tools',
    'aria-orientation': 'vertical',
  });

  const buttons = new Map<ToolId, HTMLButtonElement>();

  TOOL_GROUPS.forEach((group, groupIdx) => {
    if (groupIdx > 0) {
      rail.appendChild(el('div', 'bfe-rail-sep', { 'aria-hidden': 'true' }));
    }
    for (const item of group) {
      const btn = el('button', 'bfe-rail-btn', {
        type: 'button',
        title: `${item.description} (${item.shortcut})`,
        'aria-label': `${item.description} (${item.shortcut})`,
        'aria-pressed': 'false',
      });
      const label = el('span', 'bfe-rail-label');
      label.textContent = item.shortLabel;
      btn.append(createIcon(item.icon), label);
      btn.addEventListener('click', () => {
        if (session.play === 'editing') session.setTool(item.id);
      });
      buttons.set(item.id, btn);
      rail.appendChild(btn);
    }
  });

  const sync = () => {
    const visible = session.workspace === 'map';
    rail.classList.toggle('bfe-hidden', !visible);
    for (const [id, btn] of buttons) {
      const active = session.tool === id;
      btn.classList.toggle('bfe-active', active);
      btn.setAttribute('aria-pressed', String(active));
    }
  };

  sync();

  return {
    root: rail,
    update(changes) {
      if (changes.has('tool') || changes.has('workspace') || changes.has('play')) {
        sync();
      }
    },
  };
}
