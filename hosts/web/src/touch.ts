// Touch support. One finger drags the map, two pinch, twist and drag it, and side by side up or down
// tilt. A tap selects or gives the context order, a long press then drag draws a selection box.
//
// Touches are taken before the canvas's own listeners see them, as those read every pointer as a
// mouse. Selecting and ordering then go through a `VirtualPointer`, which is read as one.

import { type TacticalCamera } from './camera';
import { type ControlsHost, type VirtualPointer } from './controls';

/** A finger that moves less than this, in CSS pixels, has not moved. */
const SLOP = 10;
/** A finger held still this long starts a box selection when it then moves. */
const LONG_PRESS_MS = 450;
const DOUBLE_TAP_MS = 320;
const DOUBLE_TAP_DISTANCE = 32;
/** Radians of tilt per CSS pixel of two-finger drag. */
const TILT_PER_PIXEL = 0.006;

interface Finger {
  id: number;
  x: number;
  y: number;
  startX: number;
  startY: number;
  /** Where it was when the two-finger gesture last moved the camera. */
  lastX: number;
  lastY: number;
}

/** `press`: one finger, not yet told apart. `two`: two fingers, not yet told apart. */
type Phase = 'none' | 'press' | 'pan' | 'box' | 'two' | 'transform' | 'tilt';

export class TouchControls {
  private readonly canvas: HTMLCanvasElement;
  private readonly camera: TacticalCamera;
  private readonly pointer: VirtualPointer;
  private readonly host: ControlsHost;

  private readonly fingers: Finger[] = [];
  private phase: Phase = 'none';
  private pressedAt = 0;
  private tappedAt = -Infinity;
  private tapX = 0;
  private tapY = 0;

  constructor(
    canvas: HTMLCanvasElement,
    camera: TacticalCamera,
    pointer: VirtualPointer,
    host: ControlsHost,
    root: EventTarget = window,
    signal?: AbortSignal,
  ) {
    this.canvas = canvas;
    this.camera = camera;
    this.pointer = pointer;
    this.host = host;

    // Stops the page scrolling and zooming under the map.
    canvas.style.touchAction = 'none';
    // And stops the browser following a tap with made-up mouse events and a click.
    canvas.addEventListener('touchend', (e) => { if (e.cancelable) e.preventDefault(); }, { passive: false, signal });

    const take = (handle: (e: PointerEvent) => void) => (e: Event): void => {
      const event = e as PointerEvent;
      if (event.pointerType !== 'touch' || event.target !== canvas) return;
      // On the way down to the canvas, so that the mouse's listeners there never run.
      event.stopPropagation();
      handle(event);
    };
    root.addEventListener('pointerdown', take((e) => this.down(e)), { capture: true, signal });
    root.addEventListener('pointermove', take((e) => this.move(e)), { capture: true, signal });
    root.addEventListener('pointerup', take((e) => this.up(e)), { capture: true, signal });
    root.addEventListener('pointercancel', take((e) => this.cancel(e)), { capture: true, signal });
    root.addEventListener('blur', () => this.reset(), { signal });
  }

  /** Forgets every finger, without selecting or ordering anything. */
  public reset(): void {
    if (this.phase === 'box') this.pointer.cancel();
    this.fingers.length = 0;
    this.phase = 'none';
  }

  private down(e: PointerEvent): void {
    if (this.fingers.length >= 2) return;
    const { clientX: x, clientY: y, pointerId: id } = e;
    this.fingers.push({ id, x, y, startX: x, startY: y, lastX: x, lastY: y });
    this.canvas.setPointerCapture(id);
    if (this.fingers.length === 1) {
      this.phase = 'press';
      this.pressedAt = e.timeStamp;
    } else {
      if (this.phase === 'box') this.pointer.cancel();
      this.phase = 'two';
      for (const f of this.fingers) {
        f.startX = f.lastX = f.x;
        f.startY = f.lastY = f.y;
      }
    }
  }

  private move(e: PointerEvent): void {
    const finger = this.fingers.find((f) => f.id === e.pointerId);
    if (!finger) return;
    const fromX = finger.x;
    const fromY = finger.y;
    finger.x = e.clientX;
    finger.y = e.clientY;

    if (this.phase === 'press') {
      if (Math.hypot(finger.x - finger.startX, finger.y - finger.startY) <= SLOP) return;
      if (e.timeStamp - this.pressedAt >= LONG_PRESS_MS) {
        this.phase = 'box';
        this.pointer.down(0, finger.startX, finger.startY);
        this.pointer.move(finger.x, finger.y);
      } else {
        this.phase = 'pan';
        this.camera.gesture(finger.startX, finger.startY, finger.x, finger.y);
      }
    } else if (this.phase === 'pan') {
      this.camera.gesture(fromX, fromY, finger.x, finger.y);
    } else if (this.phase === 'box') {
      this.pointer.move(finger.x, finger.y);
    } else {
      this.twoFingers();
    }
  }

  private twoFingers(): void {
    const [a, b] = this.fingers as [Finger, Finger];
    if (this.phase === 'two') {
      const movedA = Math.hypot(a.x - a.startX, a.y - a.startY);
      const movedB = Math.hypot(b.x - b.startX, b.y - b.startY);
      // Events come one finger at a time, so wait to see both, unless one clearly moves alone.
      if (Math.min(movedA, movedB) <= SLOP / 2 && Math.max(movedA, movedB) <= SLOP * 2.5) return;
      this.phase = isTilt(a, b) ? 'tilt' : 'transform';
    }
    const oldX = (a.lastX + b.lastX) / 2;
    const oldY = (a.lastY + b.lastY) / 2;
    const x = (a.x + b.x) / 2;
    const y = (a.y + b.y) / 2;
    if (this.phase === 'tilt') {
      this.camera.tiltBy((y - oldY) * TILT_PER_PIXEL);
    } else {
      const oldSpread = Math.hypot(b.lastX - a.lastX, b.lastY - a.lastY);
      const spread = Math.hypot(b.x - a.x, b.y - a.y);
      let turn = Math.atan2(b.y - a.y, b.x - a.x) - Math.atan2(b.lastY - a.lastY, b.lastX - a.lastX);
      if (turn > Math.PI) turn -= Math.PI * 2;
      else if (turn < -Math.PI) turn += Math.PI * 2;
      const zoom = oldSpread > 1 && spread > 1 ? oldSpread / spread : 1;
      this.camera.gesture(oldX, oldY, x, y, zoom, turn);
    }
    a.lastX = a.x;
    a.lastY = a.y;
    b.lastX = b.x;
    b.lastY = b.y;
  }

  private up(e: PointerEvent): void {
    const at = this.fingers.findIndex((f) => f.id === e.pointerId);
    if (at < 0) return;
    const [finger] = this.fingers.splice(at, 1) as [Finger];
    if (this.phase === 'box') {
      this.pointer.up(0, e.clientX, e.clientY);
    } else if (this.phase === 'press' && e.timeStamp - this.pressedAt < LONG_PRESS_MS) {
      void this.tap(finger.x, finger.y, e.timeStamp);
    }
    // A finger left over from two goes on dragging the map.
    this.phase = this.fingers.length ? 'pan' : 'none';
  }

  private cancel(e: PointerEvent): void {
    if (this.fingers.some((f) => f.id === e.pointerId)) this.reset();
  }

  /**
   * A tap stands for both mouse buttons. On the ground it is a right click, which orders the
   * selection there. On a unit it attacks it if the selection can, and otherwise selects it.
   */
  private async tap(x: number, y: number, now: number): Promise<void> {
    const double = now - this.tappedAt < DOUBLE_TAP_MS && Math.hypot(x - this.tapX, y - this.tapY) < DOUBLE_TAP_DISTANCE;
    this.tappedAt = now;
    this.tapX = x;
    this.tapY = y;

    if (this.host.armed()) {
      this.pointer.click(0, x, y);
      return;
    }
    const ray = this.camera.screenToRay(x, y);
    const target = await this.host.sim.hoverUnit(ray.origin, ray.dir);
    if (target === 0n) {
      this.pointer.click(2, x, y);
    } else if (!this.host.lockstep()) {
      // Only hostile targets take a focus order; the two left clicks of a double tap select a kind.
      if ((await this.host.sim.orderFocus(target)) === 0) this.pointer.click(0, x, y);
    } else if (double) {
      // The match decides who is hostile, so the first tap went as an order; select on the second.
      this.pointer.click(0, x, y);
      this.pointer.click(0, x, y);
    } else {
      this.pointer.click(2, x, y);
    }
  }
}

/** Two fingers side by side that move up or down together. */
function isTilt(a: Finger, b: Finger): boolean {
  const ax = a.x - a.startX;
  const ay = a.y - a.startY;
  const bx = b.x - b.startX;
  const by = b.y - b.startY;
  return (
    ay * by > 0 &&
    Math.abs(ay) > Math.abs(ax) * 1.5 &&
    Math.abs(by) > Math.abs(bx) * 1.5 &&
    Math.abs(b.startX - a.startX) > Math.abs(b.startY - a.startY)
  );
}
