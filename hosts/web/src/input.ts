// Configurable Input Action Map for `hosts/web`.
// Maps logical tactical RTS actions to keyboard event codes with runtime rebinding,
// JSON import/export, and optional `localStorage` persistence.

export type InputAction =
  | 'panUp'
  | 'panDown'
  | 'panLeft'
  | 'panRight'
  | 'orbitLeft'
  | 'orbitRight'
  | 'pause'
  | 'step'
  | 'attackMove'
  | 'stop'
  | 'focus'
  | 'toggleLos'
  | 'toggleOrders'
  | 'toggleFog'
  | 'toggleProfiler'
  | 'toggleMute'
  | 'saveSnapshot'
  | 'resetSim'
  | 'ability1'
  | 'ability2'
  | 'ability3'
  | 'ability4'
  | 'tiltUp'
  | 'tiltDown'
  | 'zoomIn'
  | 'zoomOut'
  | 'cursorSelect'
  | 'cursorOrder'
  | 'cursorCancel';

export type InputBindingMap = Record<InputAction, string[]>;

// `Pad<n>` is a button and `PadAxis<n>+`/`-` half a stick of a controller with the standard mapping
// (see `gamepad.ts`). Keys and pad codes share an action, so both are rebound and stored alike.
export const DEFAULT_INPUT_BINDINGS: Readonly<Record<InputAction, readonly string[]>> = {
  panUp: ['KeyW', 'ArrowUp', 'PadAxis1-'],
  panDown: ['KeyS', 'ArrowDown', 'PadAxis1+'],
  panLeft: ['KeyA', 'ArrowLeft', 'PadAxis0-'],
  panRight: ['KeyD', 'ArrowRight', 'PadAxis0+'],
  orbitLeft: ['KeyQ', 'PadAxis2-'],
  orbitRight: ['KeyE', 'PadAxis2+'],
  pause: ['Space', 'Pad9'],
  step: ['Period'],
  attackMove: ['KeyX', 'Pad4'],
  stop: ['KeyH', 'Pad5'],
  focus: ['KeyF', 'Pad3'],
  toggleLos: ['KeyL', 'Pad8'],
  toggleOrders: ['KeyO', 'Pad10'],
  toggleFog: ['KeyG'],
  toggleProfiler: ['Backquote', 'F3'],
  toggleMute: ['KeyM'],
  saveSnapshot: ['F5'],
  resetSim: ['KeyR', 'Pad11'],
  ability1: ['Digit1', 'Pad12'],
  ability2: ['Digit2', 'Pad15'],
  ability3: ['Digit3', 'Pad13'],
  ability4: ['Digit4', 'Pad14'],
  tiltUp: ['PadAxis3-'],
  tiltDown: ['PadAxis3+'],
  zoomIn: ['Pad7'],
  zoomOut: ['Pad6'],
  cursorSelect: ['Pad0'],
  cursorOrder: ['Pad2'],
  cursorCancel: ['Pad1'],
};

/** Whether `code` is a controller button or stick rather than a keyboard key. */
export function isPadCode(code: string): boolean {
  return code.startsWith('Pad');
}

const ALL_ACTIONS = Object.keys(DEFAULT_INPUT_BINDINGS) as InputAction[];
const ACTION_SET = new Set<string>(ALL_ACTIONS);
const DEFAULT_STORAGE_KEY = 'bloodfront.input_map.v1';

export interface InputActionMapOptions {
  /** `localStorage` key for automatic persistence. Pass `null` to disable persistence. */
  storageKey?: string | null;
  /** Initial overrides applied after defaults (and after loading persisted bindings). */
  overrides?: Partial<Record<InputAction, string | string[]>>;
}

function normalizeCodes(code: string | readonly string[]): string[] {
  const arr = Array.isArray(code) ? code : [code];
  const out: string[] = [];
  for (const item of arr) {
    if (typeof item === 'string') {
      const trimmed = item.trim();
      if (trimmed.length > 0 && !out.includes(trimmed)) {
        out.push(trimmed);
      }
    }
  }
  return out;
}

function cloneDefaultBindings(): InputBindingMap {
  const out = {} as InputBindingMap;
  for (const action of ALL_ACTIONS) {
    out[action] = [...DEFAULT_INPUT_BINDINGS[action]];
  }
  return out;
}

/** Which keys and controller buttons do what. Saved in the browser. */
export class InputActionMap {
  private bindings: InputBindingMap;
  private readonly storageKey: string | null;

  constructor(options: InputActionMapOptions = {}) {
    this.storageKey = options.storageKey === undefined ? DEFAULT_STORAGE_KEY : options.storageKey;
    this.bindings = cloneDefaultBindings();

    if (this.storageKey) {
      this.loadFromStorage();
    }
    if (options.overrides) {
      for (const [action, code] of Object.entries(options.overrides)) {
        if (ACTION_SET.has(action) && code !== undefined) {
          const normalized = normalizeCodes(code);
          if (normalized.length > 0) {
            this.bindings[action as InputAction] = normalized;
          }
        }
      }
    }
  }

  /**
   * Rebinds an action to a single key code (or list of key codes). Key codes leave the action's pad
   * codes in place and the other way round, so rebinding on one device never unbinds the other.
   */
  public rebind(action: InputAction, code: string | string[]): void {
    const normalized = normalizeCodes(code);
    if (normalized.length === 0) return;
    const pad = normalized.some(isPadCode);
    const keys = normalized.some((c) => !isPadCode(c));
    const kept = this.bindings[action].filter((c) => (isPadCode(c) ? !pad : !keys));
    this.bindings[action] = [...normalized, ...kept];
    this.saveToStorage();
  }

  /** Adds a secondary key code binding to an action without removing existing ones. */
  public addBinding(action: InputAction, code: string): void {
    const trimmed = code.trim();
    if (!trimmed) return;
    const current = this.bindings[action];
    if (!current.includes(trimmed)) {
      current.push(trimmed);
      this.saveToStorage();
    }
  }

  /** Returns all key codes currently bound to `action`. */
  public getBindings(action: InputAction): readonly string[] {
    return this.bindings[action];
  }

  /** Returns the primary key code bound to `action`. */
  public getPrimaryBinding(action: InputAction): string {
    return this.bindings[action][0] ?? '';
  }

  /** Returns true if the given `KeyboardEvent` (or `{ code }`) triggers `action`. */
  public matches(action: InputAction, event: KeyboardEvent | { code: string }): boolean {
    return this.bindings[action].includes(event.code);
  }

  /** Returns true if any key code in `pressedCodes` is bound to `action`. */
  public matchesAny(action: InputAction, pressedCodes: ReadonlySet<string>): boolean {
    for (const code of this.bindings[action]) {
      if (pressedCodes.has(code)) return true;
    }
    return false;
  }

  /** Finds the first action matching a keyboard event, or `null` if unbound. */
  public findAction(event: KeyboardEvent | { code: string }): InputAction | null {
    for (const action of ALL_ACTIONS) {
      if (this.bindings[action].includes(event.code)) return action;
    }
    return null;
  }

  /** Restores all bindings to defaults and updates `localStorage` if enabled. */
  public resetDefaults(): void {
    this.bindings = cloneDefaultBindings();
    this.saveToStorage();
  }

  /** Serializes the current bindings as formatted JSON. */
  public exportJson(): string {
    return JSON.stringify(this.bindings, null, 2);
  }

  /**
   * Imports bindings from a JSON string (accepts either `string` or `string[]` values per action).
   * Returns `true` if parsed and applied cleanly, `false` if invalid JSON.
   */
  public importJson(str: string): boolean {
    try {
      const parsed = JSON.parse(str) as unknown;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return false;
      const obj = parsed as Record<string, unknown>;
      const next = cloneDefaultBindings();
      let appliedAny = false;
      for (const action of ALL_ACTIONS) {
        const raw = obj[action];
        if (typeof raw === 'string' || Array.isArray(raw)) {
          const normalized = normalizeCodes(raw as string | string[]);
          if (normalized.length > 0) {
            // A map from before controller support has no pad codes, and gets the default ones.
            if (!normalized.some(isPadCode)) normalized.push(...next[action].filter(isPadCode));
            next[action] = normalized;
            appliedAny = true;
          }
        }
      }
      if (!appliedAny) return false;
      this.bindings = next;
      this.saveToStorage();
      return true;
    } catch {
      return false;
    }
  }

  private loadFromStorage(): void {
    if (!this.storageKey || typeof window === 'undefined') return;
    try {
      const saved = window.localStorage.getItem(this.storageKey);
      if (saved) {
        this.importJson(saved);
      }
    } catch {
      // ignore storage errors (private browsing / quota / SSR)
    }
  }

  private saveToStorage(): void {
    if (!this.storageKey || typeof window === 'undefined') return;
    try {
      window.localStorage.setItem(this.storageKey, JSON.stringify(this.bindings));
    } catch {
      // ignore storage errors
    }
  }
}
