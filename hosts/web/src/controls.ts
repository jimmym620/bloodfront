// What controller (`gamepad.ts`) and touch (`touch.ts`) support share: which device the player
// used last, and a pointer that selects and orders by the very handlers the mouse uses.

import { type TacticalCamera } from './camera';
import { GamepadControls } from './gamepad';
import { type InputActionMap } from './input';
import { TouchControls } from './touch';

export type InputDevice = 'mouse' | 'gamepad' | 'touch';

/** The device the player used last; the keyboard counts as `'mouse'`. For matching prompts. */
export let lastInputDevice: InputDevice = 'mouse';
const deviceListeners = new Set<(device: InputDevice) => void>();

/** Calls `listener` whenever `lastInputDevice` changes. Returns a function that unsubscribes. */
export function onInputDeviceChange(listener: (device: InputDevice) => void): () => void {
  deviceListeners.add(listener);
  return () => deviceListeners.delete(listener);
}

export function setLastInputDevice(device: InputDevice): void {
  if (device === lastInputDevice) return;
  lastInputDevice = device;
  for (const listener of deviceListeners) listener(device);
}

/** Follows the player's real mouse, keyboard and touches. */
export function watchInputDevices(root: EventTarget, signal?: AbortSignal): void {
  const note = (e: Event): void => {
    // Events made up for a controller or a touch are not the player's mouse.
    if (e.isTrusted === false) return;
    setLastInputDevice((e as PointerEvent).pointerType === 'touch' ? 'touch' : 'mouse');
  };
  for (const type of ['pointerdown', 'pointermove', 'keydown', 'wheel']) {
    root.addEventListener(type, note, { capture: true, passive: true, signal });
  }
}

/** The pointer id of made-up events; no browser gives a real pointer this one. */
export const VIRTUAL_POINTER_ID = 0x7ad0;

export type PointerButton = 0 | 2;

/**
 * A mouse worked by code. It sends the canvas the events a mouse would, so selecting, box
 * selection, orders, armed abilities, building and the editor behave as they do for a mouse, in
 * any host that listens for pointer events.
 */
export class VirtualPointer {
  private readonly canvas: HTMLCanvasElement;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    // The browser throws when asked to capture a pointer it does not know.
    const capture = canvas.setPointerCapture?.bind(canvas);
    canvas.setPointerCapture = (id: number) => {
      if (id !== VIRTUAL_POINTER_ID) capture?.(id);
    };
  }

  private send(type: string, x: number, y: number, button: number, shiftKey: boolean): void {
    this.canvas.dispatchEvent(
      new PointerEvent(type, {
        clientX: x,
        clientY: y,
        button,
        shiftKey,
        pointerId: VIRTUAL_POINTER_ID,
        pointerType: 'mouse',
      }),
    );
  }

  public down(button: PointerButton, x: number, y: number, additive = false): void {
    this.send('pointerdown', x, y, button, additive);
  }

  public move(x: number, y: number): void {
    this.send('pointermove', x, y, -1, false);
  }

  public up(button: PointerButton, x: number, y: number, additive = false): void {
    this.send('pointerup', x, y, button, additive);
    // So that the camera does not take the place for a mouse resting there and edge-scroll.
    this.send('pointerleave', x, y, -1, false);
  }

  /** A left click selects or applies what is armed, a right click orders. */
  public click(button: PointerButton, x: number, y: number, additive = false): void {
    this.down(button, x, y, additive);
    this.up(button, x, y, additive);
  }

  /** Lets go of whatever is held without selecting or ordering anything. */
  public cancel(): void {
    this.send('pointercancel', 0, 0, -1, false);
    this.send('pointerleave', 0, 0, -1, false);
  }
}

/** What the host tells the controls about itself. */
export interface ControlsHost {
  /** Whether a left click now does more than select: building, an ability, attack-move or editing. */
  armed(): boolean;
  /** Whether a dialog or another view covers the battlefield, so that the cursor must not act. */
  blocked(): boolean;
  /** Whether orders go through a lockstep match, where the local sim must not be ordered. */
  lockstep(): boolean;
  /** The sim in use. */
  sim: {
    hoverUnit(origin: [number, number, number], dir: [number, number, number]): Promise<bigint>;
    orderFocus(target: bigint): Promise<number>;
  };
}

/**
 * Adds controller and touch support to a battlefield canvas. Call `gamepad.poll()` every frame.
 * Aborting `signal` takes the listeners and the controller's cursor away again.
 */
export function attachControls(
  canvas: HTMLCanvasElement,
  camera: TacticalCamera,
  inputMap: InputActionMap,
  host: ControlsHost,
  signal?: AbortSignal,
): { gamepad: GamepadControls; touch: TouchControls } {
  watchInputDevices(window, signal);
  const pointer = new VirtualPointer(canvas);
  return {
    gamepad: new GamepadControls(canvas, camera, inputMap, pointer, host, window, signal),
    touch: new TouchControls(canvas, camera, pointer, host, window, signal),
  };
}
