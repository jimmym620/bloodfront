// Minimal DOM creation and focus helpers for the editor panels.

export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  attrs?: Record<string, string>,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (attrs) {
    for (const [key, value] of Object.entries(attrs)) {
      node.setAttribute(key, value);
    }
  }
  return node;
}

export function clear(node: HTMLElement): void {
  while (node.firstChild) node.removeChild(node.firstChild);
}

/** True when the user's keyboard focus is currently on an editable field inside `container`. */
export function isEditingInside(container: HTMLElement): boolean {
  const active = document.activeElement;
  if (!active || !container.contains(active)) return false;
  const tag = active.tagName;
  if (tag === 'TEXTAREA') return true;
  if (tag === 'INPUT') {
    const type = (active as HTMLInputElement).type;
    return type !== 'range' && type !== 'checkbox' && type !== 'button' && type !== 'submit';
  }
  return false;
}

export function detectMac(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent || '');
}

/** Formats a shortcut label for the current platform, e.g. `Ctrl+S` -> `Cmd+S` on Mac. */
export function formatShortcut(shortcut: string, mac = detectMac()): string {
  if (!mac) return shortcut;
  return shortcut.replace(/\bCtrl\b/g, 'Cmd').replace(/\bAlt\b/g, 'Option').replace(/\bDel\b/g, 'Backspace');
}

/** Deterministic colour for a faction name or neutral objects. */
export function factionDotColor(faction: string | null): string {
  if (!faction) return '#7f93a8';
  const palette = ['#4cc9f0', '#e06c5a', '#6bc484', '#e5b55c', '#a98be8', '#52b8a8'];
  let hash = 0;
  for (let i = 0; i < faction.length; i++) {
    hash = (hash * 31 + faction.charCodeAt(i)) | 0;
  }
  return palette[Math.abs(hash) % palette.length];
}

export function rgbCss(rgb: readonly [number, number, number] | null, fallback = '#4c5c6e'): string {
  if (!rgb) return fallback;
  const r = Math.round(Math.max(0, Math.min(1, rgb[0])) * 255);
  const g = Math.round(Math.max(0, Math.min(1, rgb[1])) * 255);
  const b = Math.round(Math.max(0, Math.min(1, rgb[2])) * 255);
  return `rgb(${r}, ${g}, ${b})`;
}

export function formatRelativeAge(timestampMs: number | null, nowMs = Date.now()): string {
  if (timestampMs === null) return 'Not saved yet';
  const seconds = Math.max(0, Math.floor((nowMs - timestampMs) / 1000));
  if (seconds < 5) return 'Autosaved just now';
  if (seconds < 60) return `Autosaved ${seconds}s ago`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `Autosaved ${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  return `Autosaved ${hours}h ago`;
}
