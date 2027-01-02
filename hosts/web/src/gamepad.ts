// Controller support: standard-mapping pads, polled once per frame.
//
// Every button and stick half has a code (`Pad0`, `PadAxis2+`) that is bound to an `InputAction` in
// the same `InputActionMap` as the keys. A press also goes out as a `keydown` with that code, so the
// page's shortcuts and the keybinding editor work with a controller as they do with a keyboard.
// Sticks and triggers steer the camera, and a cursor in the middle of the screen selects and orders.

import { type TacticalCamera } from './camera';
import {
  type ControlsHost,
  lastInputDevice,
  onInputDeviceChange,
  setLastInputDevice,
  type VirtualPointer,
} from './controls';
import { type InputAction, type InputActionMap, isPadCode } from './input';

const BUTTONS = 17;
const AXES = 4;

/** Every code of a standard pad: buttons first, then the two halves of each axis. */
export const PAD_CODES: readonly string[] = [
  ...Array.from({ length: BUTTONS }, (_, i) => `Pad${i}`),
  ...Array.from({ length: AXES * 2 }, (_, i) => `PadAxis${i >> 1}${i & 1 ? '+' : '-'}`),
];
const CODE_INDEX = new Map(PAD_CODES.map((code, i) => [code, i]));

const LABELS = [
  'A', 'B', 'X', 'Y', 'LB', 'RB', 'LT', 'RT', 'View', 'Menu', 'LS', 'RS', 'D-pad ↑', 'D-pad ↓', 'D-pad ←', 'D-pad →', 'Home',
  'Left stick ←', 'Left stick →', 'Left stick ↑', 'Left stick ↓',
  'Right stick ←', 'Right stick →', 'Right stick ↑', 'Right stick ↓',
];

/** What to call a binding on screen, such as `RT` for `Pad7`. Other codes come back as they are. */
export function padLabel(code: string): string {
  const i = CODE_INDEX.get(code);
  return i === undefined ? code : LABELS[i]!;
}

/** A button press counts from this value, for triggers and sticks bound to a shortcut. */
const PRESS_AT = 0.5;
/** A press of the select button shorter than this is a click, however far the map moved. */
const CLICK_MS = 250;

/**
 * The cursor's look, added by code so that a page without `style.css` has it too. `:where` gives
 * the rules no weight, so any rule of the page's own wins.
 */
const CURSOR_CSS = `
:where(.pad-cursor) {
  position: fixed;
  left: 50%;
  top: 50%;
  width: 22px;
  height: 22px;
  margin: -11px 0 0 -11px;
  border: 2px solid var(--text-primary);
  border-radius: 50%;
  outline: 1px solid var(--bg-void);
  pointer-events: none;
  z-index: 9;
}
:where(.pad-cursor)::after {
  content: '';
  position: absolute;
  inset: 7px;
  border-radius: 50%;
  background: var(--text-primary);
  outline: 1px solid var(--bg-void);
}
:where(.pad-cursor.hidden) {
  display: none;
}
`;

let cursorStyleAdded = false;

function addCursorStyle(): void {
  if (cursorStyleAdded || !document.head) return;
  cursorStyleAdded = true;
  const style = document.createElement('style');
  style.textContent = CURSOR_CSS;
  document.head.prepend(style);
}

export class GamepadControls {
  /** Share of a stick's or trigger's travel that is ignored, `0..1`. */
  public deadZone = 0.15;
  /** Response curve: 1 is linear, higher gives finer control near the middle. */
  public curve = 1.8;

  private readonly canvas: HTMLCanvasElement;
  private readonly camera: TacticalCamera;
  private readonly map: InputActionMap;
  private readonly pointer: VirtualPointer;
  private readonly host: ControlsHost;
  private readonly root: EventTarget;

  /** Whether there may be a pad; without one a poll does nothing at all. */
  private present = true;
  private index = -1;
  private readonly values = new Float32Array(PAD_CODES.length);
  private readonly held = new Uint8Array(PAD_CODES.length);
  private steering = false;
  private hoverUntil = 0;

  /** The button the cursor holds down, or -1. */
  private cursorButton: -1 | 0 | 2 = -1;
  private cursorCode = '';
  private pressedAt = 0;
  /** Where on the ground a box selection began, so that it stays there while the map moves. */
  private anchor: [number, number, number] | null = null;
  private anchorX = 0;
  private anchorY = 0;

  constructor(
    canvas: HTMLCanvasElement,
    camera: TacticalCamera,
    map: InputActionMap,
    pointer: VirtualPointer,
    host: ControlsHost,
    root: EventTarget = window,
    signal?: AbortSignal,
  ) {
    this.canvas = canvas;
    this.camera = camera;
    this.map = map;
    this.pointer = pointer;
    this.host = host;
    this.root = root;
    const wake = (): void => {
      this.present = true;
    };
    root.addEventListener('gamepadconnected', wake, { signal });
    root.addEventListener('gamepaddisconnected', wake, { signal });
    this.showCursor();
    const stopFollowing = onInputDeviceChange(() => this.showCursor());
    signal?.addEventListener('abort', () => {
      stopFollowing();
      this.cursorElement?.remove();
    });
  }

  /** Reads the pad and acts on it. `nowMs` is the frame's time. */
  public poll(nowMs: number): void {
    if (!this.present) return;
    const pad = this.choosePad();
    if (!pad) {
      this.present = false;
      return;
    }

    const values = this.values;
    this.read(pad, values);
    let active = false;
    for (let i = 0; i < values.length; i++) {
      if (values[i]! > 0) active = true;
    }
    if (active) setLastInputDevice('gamepad');
    for (let i = 0; i < values.length; i++) {
      const down = values[i]! >= PRESS_AT ? 1 : 0;
      if (down === this.held[i]) continue;
      this.held[i] = down;
      this.press(PAD_CODES[i]!, down === 1, nowMs);
    }

    const blocked = this.host.blocked();
    if (blocked) this.dropCursor();
    const right = blocked ? 0 : this.value('panRight') - this.value('panLeft');
    const forward = blocked ? 0 : this.value('panUp') - this.value('panDown');
    const orbit = blocked ? 0 : this.value('orbitRight') - this.value('orbitLeft');
    const tilt = blocked ? 0 : this.value('tiltDown') - this.value('tiltUp');
    const zoom = blocked ? 0 : this.value('zoomIn') - this.value('zoomOut');
    const steering = right !== 0 || forward !== 0 || orbit !== 0 || tilt !== 0 || zoom !== 0;
    if (steering || this.steering) {
      this.camera.steer(right, forward, orbit, tilt, zoom);
      this.steering = steering;
      // The camera glides on for a moment, and the ground under the cursor changes with it.
      this.hoverUntil = nowMs + 500;
    }
    this.moveCursor(nowMs, blocked);
  }

  /** Shakes the pad, if it can. `strength` is `0..1`. */
  public rumble(strength = 1, ms = 120): void {
    if (this.index < 0) return;
    const magnitude = Math.min(1, Math.max(0, strength));
    void navigator
      .getGamepads()
      [this.index]?.vibrationActuator?.playEffect('dual-rumble', {
        duration: ms,
        strongMagnitude: magnitude,
        weakMagnitude: magnitude,
      })
      // Rumble is a garnish; a pad that refuses is not a fault.
      .catch(() => {});
  }

  /** The pad in use, moving to another when it is gone or idle while the other is used. */
  private choosePad(): Gamepad | null {
    const pads = navigator.getGamepads?.() ?? [];
    let current: Gamepad | null = null;
    let first: Gamepad | null = null;
    let busy: Gamepad | null = null;
    for (let i = 0; i < pads.length; i++) {
      const pad = pads[i];
      if (!pad || !pad.connected || pad.mapping !== 'standard') continue;
      first ??= pad;
      if (pad.index === this.index) current = pad;
      else if (!busy && this.isBusy(pad)) busy = pad;
    }
    if (current && (!busy || this.isBusy(current))) return current;
    const next = busy ?? first;
    this.release();
    this.index = next?.index ?? -1;
    this.showCursor();
    return next;
  }

  private isBusy(pad: Gamepad): boolean {
    for (let i = 0; i < pad.buttons.length; i++) {
      if (pad.buttons[i]!.pressed) return true;
    }
    for (let i = 0; i < pad.axes.length; i++) {
      if (Math.abs(pad.axes[i]!) > Math.max(this.deadZone, 0.25)) return true;
    }
    return false;
  }

  /** `0..1` for a travel of `amount`, past the dead zone and along the curve. */
  private shape(amount: number): number {
    if (amount <= this.deadZone) return 0;
    return Math.pow((Math.min(1, amount) - this.deadZone) / (1 - this.deadZone), this.curve);
  }

  private read(pad: Gamepad, out: Float32Array): void {
    for (let i = 0; i < BUTTONS; i++) {
      const button = pad.buttons[i];
      // Triggers are analog; some pads report a plain button only as `pressed`.
      out[i] = button ? this.shape(button.value || (button.pressed ? 1 : 0)) : 0;
    }
    // Dead zone and curve apply to a stick as a whole, so that diagonals keep their direction.
    for (let axis = 0; axis < AXES; axis += 2) {
      const x = pad.axes[axis] ?? 0;
      const y = pad.axes[axis + 1] ?? 0;
      const length = Math.hypot(x, y);
      const scale = length > 0 ? this.shape(length) / length : 0;
      const at = BUTTONS + axis * 2;
      out[at] = Math.max(0, -x * scale);
      out[at + 1] = Math.max(0, x * scale);
      out[at + 2] = Math.max(0, -y * scale);
      out[at + 3] = Math.max(0, y * scale);
    }
  }

  /** How far the pad pushes `action`, `0..1`. */
  private value(action: InputAction): number {
    const codes = this.map.getBindings(action);
    let most = 0;
    for (let i = 0; i < codes.length; i++) {
      if (!isPadCode(codes[i]!)) continue;
      const at = CODE_INDEX.get(codes[i]!);
      if (at !== undefined) most = Math.max(most, this.values[at]!);
    }
    return most;
  }

  private send(type: 'keydown' | 'keyup', code: string): boolean {
    return this.root.dispatchEvent(new KeyboardEvent(type, { code, cancelable: true }));
  }

  private press(code: string, down: boolean, nowMs: number): void {
    if (!down) {
      this.send('keyup', code);
      if (code === this.cursorCode) this.releaseCursor(nowMs);
      return;
    }
    // A keybinding editor waiting for a button takes it, and then it does nothing else.
    if (!this.send('keydown', code)) return;
    const key = { code };
    if (this.map.matches('cursorCancel', key)) {
      this.dropCursor();
      this.send('keydown', 'Escape');
      this.send('keyup', 'Escape');
    } else if (this.cursorButton === -1 && !this.host.blocked()) {
      const button = this.map.matches('cursorSelect', key) ? 0 : this.map.matches('cursorOrder', key) ? 2 : -1;
      if (button !== -1) this.holdCursor(button, code, nowMs);
    }
  }

  private centre(): [number, number] {
    const rect = this.canvas.getBoundingClientRect();
    return [rect.left + rect.width / 2, rect.top + rect.height / 2];
  }

  private holdCursor(button: 0 | 2, code: string, nowMs: number): void {
    const [x, y] = this.centre();
    this.cursorButton = button;
    this.cursorCode = code;
    this.pressedAt = nowMs;
    this.anchor = null;
    // Holding select draws a box, unless the click does something else, such as painting terrain.
    if (button === 0 && !this.host.armed()) {
      const ray = this.camera.screenToRay(x, y);
      this.anchor = this.camera.raycastGround(ray.origin, ray.dir);
      this.anchorX = x;
      this.anchorY = y;
    }
    this.pointer.down(button, x, y);
  }

  private releaseCursor(nowMs: number): void {
    if (this.cursorButton === -1) return;
    const [x, y] = this.centre();
    if (this.anchor && nowMs - this.pressedAt < CLICK_MS) this.restartPress(x, y);
    else this.pointer.move(x, y);
    this.pointer.up(this.cursorButton, x, y);
    this.cursorButton = -1;
    this.anchor = null;
  }

  /** Moves the start of a held left press, taking any box drawn from the old start off the screen. */
  private restartPress(x: number, y: number): void {
    this.pointer.cancel();
    this.pointer.down(0, x, y);
  }

  private dropCursor(): void {
    if (this.cursorButton === -1) return;
    this.cursorButton = -1;
    this.anchor = null;
    this.pointer.cancel();
  }

  private moveCursor(nowMs: number, blocked: boolean): void {
    if (blocked || lastInputDevice !== 'gamepad') return;
    if (this.cursorButton === -1 && nowMs > this.hoverUntil && !this.host.armed()) return;
    const [x, y] = this.centre();
    if (this.anchor && nowMs - this.pressedAt >= CLICK_MS) {
      // A box starts where it was pressed on the ground, wherever that is on screen now.
      const m = this.camera.viewProj;
      const [ax, ay, az] = this.anchor;
      const w = m[3]! * ax + m[7]! * ay + m[11]! * az + m[15]!;
      if (w > 0) {
        const rect = this.canvas.getBoundingClientRect();
        const sx = rect.left + (((m[0]! * ax + m[4]! * ay + m[8]! * az + m[12]!) / w + 1) / 2) * rect.width;
        const sy = rect.top + ((1 - (m[1]! * ax + m[5]! * ay + m[9]! * az + m[13]!) / w) / 2) * rect.height;
        if (Math.hypot(sx - this.anchorX, sy - this.anchorY) > 0.5) {
          this.anchorX = sx;
          this.anchorY = sy;
          this.restartPress(sx, sy);
        }
      }
    }
    this.pointer.move(x, y);
  }

  /** Lets go of everything, for a pad that is gone or no longer the one in use. */
  private release(): void {
    this.dropCursor();
    for (let i = 0; i < this.held.length; i++) {
      if (!this.held[i]) continue;
      this.held[i] = 0;
      this.send('keyup', PAD_CODES[i]!);
    }
    this.values.fill(0);
    if (this.steering) this.camera.steer(0, 0, 0, 0, 0);
    this.steering = false;
    this.index = -1;
    this.showCursor();
  }

  private cursorElement: HTMLElement | null = null;

  /** Marks the middle of the screen while a controller is what the player holds. */
  private showCursor(): void {
    if (typeof document === 'undefined') return;
    if (!this.cursorElement) {
      const element = document.createElement('div');
      element.className = 'pad-cursor hidden';
      document.body.append(element);
      this.cursorElement = element;
      addCursorStyle();
    }
    this.cursorElement.classList.toggle('hidden', lastInputDevice !== 'gamepad' || this.index < 0);
  }
}
