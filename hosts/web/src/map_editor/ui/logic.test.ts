// @ts-ignore -- bun:test is provided by the Bun test runner at runtime
import { describe, expect, it } from 'bun:test';
import type { MapObject } from '../map_document';
import { type Problem } from '../session';
import { createFakeSession } from './fake_session';
import {
  computeVisibleRange,
  dragDeltaValue,
  entryHasProblems,
  formatClock,
  matchesSceneFilter,
  matchShortcut,
  objectLabel,
  parseNumber,
  polarToWind,
  problemsForEntry,
  problemsForField,
  type ShortcutContext,
  stepNumber,
  windToPolar,
} from './logic';

const BASE_CTX: ShortcutContext = {
  isMac: false,
  isTyping: false,
  workspace: 'map',
  play: 'editing',
  hasDialogOpen: false,
};

function key(
  k: string,
  mods: Partial<{ ctrlKey: boolean; metaKey: boolean; shiftKey: boolean; altKey: boolean; code: string }> = {},
) {
  return {
    key: k,
    code: mods.code,
    ctrlKey: Boolean(mods.ctrlKey),
    metaKey: Boolean(mods.metaKey),
    shiftKey: Boolean(mods.shiftKey),
    altKey: Boolean(mods.altKey),
  };
}

describe('matchShortcut', () => {
  it('maps file, history, workspace, tool, and playtest shortcuts', () => {
    expect(matchShortcut(key('s', { ctrlKey: true }), BASE_CTX)).toEqual({ type: 'save', as: false });
    expect(matchShortcut(key('S', { ctrlKey: true, shiftKey: true }), BASE_CTX)).toEqual({ type: 'save', as: true });
    expect(matchShortcut(key('o', { ctrlKey: true }), BASE_CTX)).toEqual({ type: 'open' });
    expect(matchShortcut(key('z', { ctrlKey: true }), BASE_CTX)).toEqual({ type: 'undo' });
    expect(matchShortcut(key('Z', { ctrlKey: true, shiftKey: true }), BASE_CTX)).toEqual({ type: 'redo' });
    expect(matchShortcut(key('y', { ctrlKey: true }), BASE_CTX)).toEqual({ type: 'redo' });
    expect(matchShortcut(key('d', { ctrlKey: true }), BASE_CTX)).toEqual({ type: 'copy' });
    expect(matchShortcut(key('Delete'), BASE_CTX)).toEqual({ type: 'delete' });
    expect(matchShortcut(key('2', { altKey: true }), BASE_CTX)).toEqual({ type: 'workspace', workspace: 'data' });
    expect(matchShortcut(key('q'), BASE_CTX)).toEqual({ type: 'tool', tool: 'select' });
    expect(matchShortcut(key('5'), BASE_CTX)).toEqual({ type: 'tool', tool: 'paint' });
    expect(matchShortcut(key('9'), BASE_CTX)).toEqual({ type: 'tool', tool: 'sky' });
    expect(matchShortcut(key('F5'), BASE_CTX)).toEqual({ type: 'play' });
    expect(matchShortcut(key('F5', { shiftKey: true }), BASE_CTX)).toEqual({ type: 'stop' });
  });

  it('does not bind Ctrl+N because browsers reserve it', () => {
    expect(matchShortcut(key('n', { ctrlKey: true }), BASE_CTX)).toBeNull();
    expect(matchShortcut(key('n', { metaKey: true }), { ...BASE_CTX, isMac: true })).toBeNull();
  });

  it('supports Cmd on Mac and Option+Digit via code', () => {
    const mac = { ...BASE_CTX, isMac: true };
    expect(matchShortcut(key('s', { metaKey: true }), mac)).toEqual({ type: 'save', as: false });
    expect(matchShortcut(key('z', { metaKey: true, shiftKey: true }), mac)).toEqual({ type: 'redo' });
    expect(matchShortcut(key('™', { altKey: true, code: 'Digit2' }), mac)).toEqual({
      type: 'workspace',
      workspace: 'data',
    });
  });

  it('suppresses single-key shortcuts while typing, keeping Save and F5 active', () => {
    const typing = { ...BASE_CTX, isTyping: true };
    expect(matchShortcut(key('q'), typing)).toBeNull();
    expect(matchShortcut(key('5'), typing)).toBeNull();
    expect(matchShortcut(key('Delete'), typing)).toBeNull();
    expect(matchShortcut(key('z', { ctrlKey: true }), typing)).toBeNull();
    expect(matchShortcut(key('s', { ctrlKey: true }), typing)).toEqual({ type: 'save', as: false });
    expect(matchShortcut(key('F5'), typing)).toEqual({ type: 'play' });
    expect(matchShortcut(key('Escape'), typing)).toEqual({ type: 'escape' });
  });

  it('activates Space and dot only while playing, and blocks tools while playing', () => {
    expect(matchShortcut(key(' '), BASE_CTX)).toBeNull();
    expect(matchShortcut(key('.'), BASE_CTX)).toBeNull();
    const playing = { ...BASE_CTX, play: 'playing' as const };
    expect(matchShortcut(key(' '), playing)).toEqual({ type: 'togglePause' });
    expect(matchShortcut(key('.'), playing)).toEqual({ type: 'step' });
    expect(matchShortcut(key('q'), playing)).toBeNull();
    expect(matchShortcut(key('5'), playing)).toBeNull();
  });

  it('only allows Escape while a modal dialog is open', () => {
    const dlg = { ...BASE_CTX, hasDialogOpen: true };
    expect(matchShortcut(key('s', { ctrlKey: true }), dlg)).toBeNull();
    expect(matchShortcut(key('F5'), dlg)).toBeNull();
    expect(matchShortcut(key('Escape'), dlg)).toEqual({ type: 'escape' });
  });
});

describe('number parsing, stepping, and scrubbing', () => {
  it('parses and clamps numbers cleanly', () => {
    expect(parseNumber(' 42.5 ', { min: 0, max: 100 })).toBe(42.5);
    expect(parseNumber('-5', { min: 0 })).toBe(0);
    expect(parseNumber('12.6', { integer: true })).toBe(13);
    expect(parseNumber('abc')).toBeNull();
    expect(parseNumber('')).toBeNull();
  });

  it('steps by step or 10x with Shift', () => {
    expect(stepNumber(10, 1, false, { step: 0.5 })).toBe(10.5);
    expect(stepNumber(10, 1, true, { step: 0.5 })).toBe(15);
    expect(stepNumber(1, -1, true, { step: 1, min: 0 })).toBe(0);
  });

  it('computes scrubbed value from horizontal pointer delta', () => {
    expect(dragDeltaValue(10, 16, false, { step: 0.5 })).toBe(12);
    expect(dragDeltaValue(10, 8, true, { step: 0.5 })).toBe(20);
    expect(dragDeltaValue(10, -100, false, { step: 1, min: 0 })).toBe(0);
  });
});

describe('computeVisibleRange', () => {
  it('keeps only a small window of rows for 5,000 objects', () => {
    const r = computeVisibleRange(5000, 30, 0, 450, 6);
    expect(r.totalHeight).toBe(150_000);
    expect(r.start).toBe(0);
    expect(r.end).toBe(21);

    const mid = computeVisibleRange(5000, 30, 75_000, 450, 6);
    expect(mid.start).toBe(2494);
    expect(mid.end).toBe(2521);
    expect(mid.end - mid.start).toBeLessThan(35);
  });

  it('handles empty list', () => {
    expect(computeVisibleRange(0, 30, 0, 400)).toEqual({ start: 0, end: 0, totalHeight: 0 });
  });
});

describe('problem-to-field matching', () => {
  const problems: Problem[] = [
    { path: 'archetypes[0].max_health', message: 'Must be > 0', section: 'archetypes', entry: 'mbt', field: 'max_health' },
    { path: 'weapons[1].range', message: 'Range too short', section: 'weapons', entry: 'cannon', field: 'range' },
  ];

  it('matches problems by section, entry, and field', () => {
    expect(entryHasProblems(problems, 'archetypes', 'mbt')).toBe(true);
    expect(entryHasProblems(problems, 'archetypes', 'ifv')).toBe(false);
    expect(problemsForEntry(problems, 'archetypes', 'mbt')).toHaveLength(1);
    expect(problemsForField(problems, 'archetypes', 'mbt', 'max_health')).toHaveLength(1);
    expect(problemsForField(problems, 'archetypes', 'mbt', 'speed')).toHaveLength(0);
  });
});

describe('conversions and filtering', () => {
  it('formats clock and converts wind vectors', () => {
    expect(formatClock(6.5)).toBe('06:30');
    expect(formatClock(22.75)).toBe('22:45');
    const w = polarToWind(10, 90);
    expect(w[0]).toBeCloseTo(0, 2);
    expect(w[1]).toBeCloseTo(10, 2);
    const polar = windToPolar(w);
    expect(polar.speed).toBeCloseTo(10, 1);
    expect(polar.angleDeg).toBe(90);
  });

  it('filters scene objects by type and query', () => {
    const unit = { kind: 'unit' as const, id: 'u1', archetype: 'mbt_vanguard', faction: 'Vanguard', x: 0, z: 0, yaw: 0 };
    expect(objectLabel(unit)).toBe('mbt_vanguard');
    expect(matchesSceneFilter(unit, 'unit', 'vanguard')).toBe(true);
    expect(matchesSceneFilter(unit, 'prop', 'vanguard')).toBe(false);
  });

  it('names what has no name of its own by its size', () => {
    const deck = { id: 'x8k2', from: [0, 5, 0], to: [30, 9, 40], width: 8, thickness: 1, maxHealth: 1 } as const;
    expect(objectLabel({ ...deck, kind: 'bridge', headroom: 0, model: null } as unknown as MapObject)).toBe('Bridge 50 m');
    expect(objectLabel({ ...deck, kind: 'tunnel', headroom: 4, model: 'metro' } as unknown as MapObject)).toBe('metro 50 m');
    expect(objectLabel({ kind: 'obstacle', id: 'q1', x: 0, z: 0, yaw: 0, size: [8, 4, 2.5] } as unknown as MapObject)).toBe('Obstacle 8 × 2.5 m');
  });
});

describe('fake_session invariants', () => {
  it('groups slider/drag edits into a single undo step and supports cancelGroup', () => {
    const s = createFakeSession();
    const initialWater = s.document.water;
    s.beginGroup('Adjust water');
    s.setWater(8);
    s.setWater(10);
    s.setWater(12);
    s.endGroup();
    expect(s.document.water).toBe(12);
    s.undo();
    expect(s.document.water).toBe(initialWater);

    s.beginGroup('Cancelled water');
    s.setWater(20);
    s.cancelGroup();
    expect(s.document.water).toBe(initialWater);
  });

  it('blocks play while validation problems exist and refuses deleting referenced data', async () => {
    const s = createFakeSession();
    const delRef = s.removeData('armors', 'composite_heavy');
    expect(delRef.removed).toBe(false);

    s.updateData('archetypes', 'mbt_vanguard', { max_health: 0 });
    expect(s.problems.length).toBeGreaterThan(0);
    await expect(s.start()).rejects.toThrow(/validation problem/);

    s.updateData('archetypes', 'mbt_vanguard', { max_health: 220 });
    expect(s.problems.length).toBe(0);
    await s.start();
    expect(s.play).toBe('playing');
    await s.stop();
    expect(s.play).toBe('editing');
  });
});
