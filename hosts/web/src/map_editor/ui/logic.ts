// Pure, DOM-free UI logic so `bun test` can verify shortcuts, number stepping,
// virtualized scene rows, problem-to-field matching, and conversions directly.

import { type DataSection, type MapObject } from '../map_document';
import { type PlayState, type Problem, type ToolId, type Workspace } from '../session';

// ---- Keyboard Shortcuts (SPEC.md section 4) ----

export interface KeyEventLike {
  key: string;
  code?: string;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
}

export interface ShortcutContext {
  isMac: boolean;
  isTyping: boolean;
  workspace: Workspace;
  play: PlayState;
  hasDialogOpen: boolean;
}

export type ShortcutAction =
  | { type: 'open' }
  | { type: 'save'; as: boolean }
  | { type: 'undo' }
  | { type: 'redo' }
  | { type: 'copy' }
  | { type: 'delete' }
  | { type: 'workspace'; workspace: Workspace }
  | { type: 'tool'; tool: ToolId }
  | { type: 'play' }
  | { type: 'stop' }
  | { type: 'togglePause' }
  | { type: 'step' }
  | { type: 'escape' };

const DIGIT_TOOLS: Readonly<Record<string, ToolId>> = {
  '1': 'raise',
  '2': 'lower',
  '3': 'flatten',
  '4': 'smooth',
  '5': 'paint',
  '6': 'water',
  '7': 'bridge',
  '8': 'tunnel',
  '9': 'sky',
  '0': 'passage',
};

const LETTER_TOOLS: Readonly<Record<string, ToolId>> = {
  q: 'select',
  w: 'move',
  e: 'rotate',
  p: 'place',
};

const ALT_WORKSPACES: Readonly<Record<string, Workspace>> = {
  '1': 'map',
  '2': 'data',
  '3': 'fx',
  '4': 'rigging',
};

/**
 * Resolves a keyboard event to an editor action.
 * - On Mac, `Cmd` (`metaKey`) acts as `Ctrl`.
 * - Browsers reserve `Ctrl+N` / `Cmd+N`, so it is intentionally unbound.
 * - While typing in a text field, only `Ctrl/Cmd+S`, `F5`/`Shift+F5`, and `Escape` fire.
 */
export function matchShortcut(ev: KeyEventLike, ctx: ShortcutContext): ShortcutAction | null {
  if (ctx.hasDialogOpen) {
    return ev.key === 'Escape' ? { type: 'escape' } : null;
  }

  const mod = ctx.isMac ? ev.metaKey || ev.ctrlKey : ev.ctrlKey;
  const lower = ev.key.toLowerCase();

  if (ev.key === 'Escape') {
    return { type: 'escape' };
  }

  // Global save & playtest shortcuts stay active even while typing.
  if (mod && !ev.altKey && lower === 's') {
    return { type: 'save', as: ev.shiftKey };
  }
  if (ev.key === 'F5' && !mod && !ev.altKey) {
    return ev.shiftKey ? { type: 'stop' } : { type: 'play' };
  }

  if (ctx.isTyping) return null;

  // File & History
  if (mod && !ev.altKey) {
    if (lower === 'o' && !ev.shiftKey) return { type: 'open' };
    if (lower === 'z') return ev.shiftKey ? { type: 'redo' } : { type: 'undo' };
    if (lower === 'y' && !ev.shiftKey) return { type: 'redo' };
    if (lower === 'd' && !ev.shiftKey && ctx.workspace === 'map' && ctx.play === 'editing') {
      return { type: 'copy' };
    }
    return null;
  }

  // Workspace tabs: Alt+1..4 (match code Digit1..4 too for Mac Option+number symbols)
  if (ev.altKey && !mod && !ev.shiftKey) {
    const digit = ev.code?.startsWith('Digit') ? ev.code.slice(5) : ev.key;
    const ws = ALT_WORKSPACES[digit];
    if (ws) return { type: 'workspace', workspace: ws };
    return null;
  }

  // Playtest-only shortcuts
  if (ctx.play !== 'editing') {
    if (ev.key === ' ' && !ev.shiftKey) return { type: 'togglePause' };
    if (ev.key === '.' && !ev.shiftKey) return { type: 'step' };
    return null;
  }

  // Map-editing single-key shortcuts
  if (ctx.workspace === 'map' && !ev.shiftKey) {
    if (ev.key === 'Delete' || ev.key === 'Backspace') {
      return { type: 'delete' };
    }
    const letterTool = LETTER_TOOLS[lower];
    if (letterTool) return { type: 'tool', tool: letterTool };
    const digitTool = DIGIT_TOOLS[ev.key];
    if (digitTool) return { type: 'tool', tool: digitTool };
  }

  return null;
}

// ---- Number Parsing, Clamping, Stepping & Scrubbing ----

export interface NumberConstraints {
  min?: number;
  max?: number;
  step?: number;
  integer?: boolean;
}

export function clampNumber(value: number, c: NumberConstraints): number {
  let v = value;
  if (c.integer) v = Math.round(v);
  if (c.min !== undefined && v < c.min) v = c.min;
  if (c.max !== undefined && v > c.max) v = c.max;
  return Object.is(v, -0) ? 0 : v;
}

/** Parses user text into a finite clamped number, or `null` if invalid. */
export function parseNumber(raw: string, c: NumberConstraints = {}): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const n = Number(trimmed);
  if (!Number.isFinite(n)) return null;
  return clampNumber(n, c);
}

/** Steps a number up or down; Shift multiplies the step by 10. */
export function stepNumber(
  current: number,
  direction: 1 | -1,
  shift: boolean,
  c: NumberConstraints = {},
): number {
  const baseStep = c.step ?? 1;
  const delta = baseStep * (shift ? 10 : 1) * direction;
  const next = roundToPrecision(current + delta, baseStep);
  return clampNumber(next, c);
}

/** Computes a new value from horizontal pixel drag delta on a number label. */
export function dragDeltaValue(
  startValue: number,
  deltaPx: number,
  shift: boolean,
  c: NumberConstraints = {},
): number {
  const baseStep = c.step ?? 1;
  const pixelsPerStep = 4;
  const steps = Math.trunc(deltaPx / pixelsPerStep);
  const multiplier = shift ? 10 : 1;
  const next = roundToPrecision(startValue + steps * baseStep * multiplier, baseStep);
  return clampNumber(next, c);
}

export function roundToPrecision(value: number, step: number): number {
  if (!Number.isFinite(step) || step <= 0) return value;
  const decimals = Math.max(0, Math.min(6, -Math.floor(Math.log10(step))));
  const factor = 10 ** decimals;
  const rounded = Math.round(value * factor) / factor;
  return Object.is(rounded, -0) ? 0 : rounded;
}

export function formatNumber(value: number, step = 1): string {
  if (!Number.isFinite(value)) return '0';
  const rounded = roundToPrecision(value, Math.min(step, 0.01));
  return String(rounded);
}

// ---- Virtualized Scene List Window ----

export interface VisibleRange {
  start: number;
  end: number; // exclusive
  totalHeight: number;
}

export function computeVisibleRange(
  total: number,
  rowHeight: number,
  scrollTop: number,
  viewportHeight: number,
  overscan = 6,
): VisibleRange {
  const safeTotal = Math.max(0, total);
  const safeRow = Math.max(1, rowHeight);
  const totalHeight = safeTotal * safeRow;
  if (safeTotal === 0) {
    return { start: 0, end: 0, totalHeight: 0 };
  }
  const safeScroll = Math.max(0, scrollTop);
  const safeHeight = Math.max(safeRow, viewportHeight);
  const firstVisible = Math.floor(safeScroll / safeRow);
  const visibleCount = Math.ceil(safeHeight / safeRow);
  const start = Math.max(0, firstVisible - overscan);
  const end = Math.min(safeTotal, firstVisible + visibleCount + overscan);
  return { start, end, totalHeight };
}

// ---- Scene Objects Display & Filtering ----

export type SceneTypeFilter = 'all' | 'unit' | 'structure' | 'prop' | 'obstacle' | 'deck' | 'zone';

const metres = (n: number): number => Math.round(n * 10) / 10;
const span = ({ from, to }: { from: readonly number[]; to: readonly number[] }): number => Math.round(Math.hypot(to[0]! - from[0]!, to[2]! - from[2]!));

export function objectLabel(obj: MapObject): string {
  switch (obj.kind) {
    case 'unit':
      return obj.archetype;
    case 'structure':
      return obj.structure;
    case 'prop':
      return obj.model;
    case 'obstacle':
      return `Obstacle ${metres(obj.size[0])} × ${metres(obj.size[2])} m`;
    case 'bridge':
      return `${obj.model ?? 'Bridge'} ${metres(span(obj))} m`;
    case 'tunnel':
      return `${obj.model ?? 'Tunnel'} ${metres(span(obj))} m`;
    case 'capture_point':
      return `Point ${metres(obj.radius)} m`;
    case 'resource_node':
      return `${obj.resource} ${metres(obj.amount)}`;
  }
}

export function objectKindLabel(kind: MapObject['kind']): string {
  switch (kind) {
    case 'unit':
      return 'Unit';
    case 'structure':
      return 'Building';
    case 'obstacle':
      return 'Obstacle';
    case 'prop':
      return 'Prop';
    case 'bridge':
      return 'Bridge';
    case 'tunnel':
      return 'Tunnel';
    case 'capture_point':
      return 'Capture point';
    case 'resource_node':
      return 'Resource node';
  }
}

export function objectFaction(obj: MapObject): string | null {
  if (obj.kind === 'capture_point') return obj.owner;
  return obj.kind === 'unit' || obj.kind === 'structure' ? obj.faction : null;
}

export function matchesSceneFilter(
  obj: MapObject,
  typeFilter: SceneTypeFilter,
  query: string,
): boolean {
  if (typeFilter !== 'all') {
    if (typeFilter === 'deck') {
      if (obj.kind !== 'bridge' && obj.kind !== 'tunnel') return false;
    } else if (typeFilter === 'zone') {
      if (obj.kind !== 'capture_point' && obj.kind !== 'resource_node') return false;
    } else if (obj.kind !== typeFilter) {
      return false;
    }
  }
  const q = query.trim().toLowerCase();
  if (!q) return true;
  const label = objectLabel(obj).toLowerCase();
  const faction = (objectFaction(obj) ?? '').toLowerCase();
  return (
    label.includes(q)
    || obj.id.toLowerCase().includes(q)
    || faction.includes(q)
    || objectKindLabel(obj.kind).toLowerCase().includes(q)
  );
}

// ---- Problem Mapping ----

export function problemsForSection(problems: readonly Problem[], section: DataSection): Problem[] {
  return problems.filter((p) => p.section === section);
}

export function problemsForEntry(
  problems: readonly Problem[],
  section: DataSection,
  entryName: string,
): Problem[] {
  return problems.filter((p) => p.section === section && p.entry === entryName);
}

export function problemsForField(
  problems: readonly Problem[],
  section: DataSection,
  entryName: string,
  fieldKey: string,
): Problem[] {
  return problems.filter(
    (p) => p.section === section && p.entry === entryName && p.field === fieldKey,
  );
}

export function entryHasProblems(
  problems: readonly Problem[],
  section: DataSection,
  entryName: string,
): boolean {
  return problems.some((p) => p.section === section && p.entry === entryName);
}

export function problemsForObject(problems: readonly Problem[], id: string): Problem[] {
  return problems.filter((p) => p.object === id);
}

// ---- Sky & Weather Helpers ----

export function formatClock(hours: number): string {
  const wrapped = ((hours % 24) + 24) % 24;
  const hh = Math.floor(wrapped);
  const mm = Math.round((wrapped - hh) * 60);
  if (mm === 60) {
    return `${String((hh + 1) % 24).padStart(2, '0')}:00`;
  }
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

export function windToPolar(wind: readonly [number, number]): { speed: number; angleDeg: number } {
  const [x, z] = wind;
  const speed = Math.hypot(x, z);
  if (speed < 1e-6) return { speed: 0, angleDeg: 0 };
  const deg = ((Math.atan2(z, x) * 180) / Math.PI + 360) % 360;
  return { speed: roundToPrecision(speed, 0.1), angleDeg: Math.round(deg) % 360 };
}

export function polarToWind(speed: number, angleDeg: number): [number, number] {
  const s = Math.max(0, speed);
  const rad = (angleDeg * Math.PI) / 180;
  return [roundToPrecision(Math.cos(rad) * s, 0.01), roundToPrecision(Math.sin(rad) * s, 0.01)];
}

export function radToDeg(rad: number): number {
  const deg = ((rad * 180) / Math.PI) % 360;
  return roundToPrecision(deg < 0 ? deg + 360 : deg, 0.1);
}

export function degToRad(deg: number): number {
  return (deg * Math.PI) / 180;
}
