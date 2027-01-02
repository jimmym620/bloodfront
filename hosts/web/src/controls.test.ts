// Controller and touch support, with made-up pads and pointer events.

// @ts-ignore -- bun:test is provided by the Bun test runner at runtime
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { TacticalCamera } from './camera';
import {
  type ControlsHost,
  lastInputDevice,
  onInputDeviceChange,
  setLastInputDevice,
  VirtualPointer,
  watchInputDevices,
} from './controls';
import { GamepadControls, padLabel } from './gamepad';
import { formatKeyCode } from './hud';
import { DEFAULT_INPUT_BINDINGS, InputActionMap } from './input';
import { TouchControls } from './touch';

// Bun has no DOM events for input.
class FakeInputEvent extends Event {
  constructor(type: string, init: Record<string, unknown> = {}) {
    super(type, { cancelable: init.cancelable === true });
    for (const [key, value] of Object.entries(init)) {
      if (key !== 'cancelable') Object.defineProperty(this, key, { value, configurable: true });
    }
  }
}

const globals = globalThis as unknown as Record<string, unknown>;
const saved: Record<string, unknown> = {};
let pads: (Gamepad | null)[] = [];
let padReads = 0;

beforeAll(() => {
  for (const key of ['PointerEvent', 'KeyboardEvent', 'navigator']) saved[key] = globals[key];
  globals.PointerEvent = FakeInputEvent;
  globals.KeyboardEvent = FakeInputEvent;
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      getGamepads: () => {
        padReads++;
        return pads;
      },
    },
  });
});
afterAll(() => {
  globals.PointerEvent = saved.PointerEvent;
  globals.KeyboardEvent = saved.KeyboardEvent;
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: saved.navigator });
});

function makePad(index = 0) {
  const buttons = Array.from({ length: 17 }, () => ({ pressed: false, touched: false, value: 0 }));
  const axes = [0, 0, 0, 0];
  const pad = { index, connected: true, mapping: 'standard', buttons, axes };
  return {
    pad: pad as unknown as Gamepad,
    axes,
    button(i: number, value: number) {
      buttons[i] = { pressed: value > 0.5, touched: value > 0, value };
    },
    unplug() {
      pad.connected = false;
    },
  };
}

interface Sent {
  type: string;
  x: number;
  y: number;
  button: number;
}

/** A canvas and window that deliver events as a browser does: window capture first. */
function makePage() {
  const captured: ((e: Event) => void)[] = [];
  const types = new Map<(e: Event) => void, string>();
  const canvas = new EventTarget() as unknown as HTMLCanvasElement;
  canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width: 800, height: 600 }) as DOMRect;
  (canvas as unknown as { style: object }).style = {};
  canvas.setPointerCapture = () => {};
  canvas.hasPointerCapture = () => false;
  const root = new EventTarget();
  const add = root.addEventListener.bind(root);
  root.addEventListener = (type: string, listener: EventListenerOrEventListenerObject, options?: unknown) => {
    if (options === true || (options as { capture?: boolean } | undefined)?.capture) {
      captured.push(listener as (e: Event) => void);
      types.set(listener as (e: Event) => void, type);
    } else add(type, listener as EventListener);
  };
  /** What reaches the canvas, where the host listens for its mouse. */
  const sent: Sent[] = [];
  for (const type of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel']) {
    canvas.addEventListener(type, (e) => {
      const p = e as PointerEvent;
      sent.push({ type, x: p.clientX, y: p.clientY, button: p.button });
    });
  }
  const keys: string[] = [];
  for (const type of ['keydown', 'keyup']) root.addEventListener(type, (e) => keys.push(`${type} ${(e as KeyboardEvent).code}`));

  let clock = 0;
  const touch = (type: string, id: number, x: number, y: number, at = clock) => {
    clock = at;
    const event = new FakeInputEvent(type, { pointerType: 'touch', pointerId: id, clientX: x, clientY: y, button: 0 });
    Object.defineProperty(event, 'timeStamp', { value: at });
    Object.defineProperty(event, 'target', { value: canvas, configurable: true });
    let stopped = false;
    event.stopPropagation = () => {
      stopped = true;
    };
    for (const listener of captured) if (types.get(listener) === type) listener(event);
    if (!stopped) canvas.dispatchEvent(new FakeInputEvent(type, { pointerType: 'touch', clientX: x, clientY: y, button: 0 }));
  };
  return { canvas, root, sent, keys, touch };
}

function setup(options: { armed?: boolean; lockstep?: boolean; hover?: bigint; focused?: number } = {}) {
  const page = makePage();
  const map = new InputActionMap({ storageKey: null });
  const camera = new TacticalCamera(page.canvas, map);
  camera.update(0.016, 800 / 600);
  const state = { armed: false, blocked: false, lockstep: false, hover: 0n, focused: 0, ...options };
  const focusOrders: bigint[] = [];
  const host: ControlsHost = {
    armed: () => state.armed,
    blocked: () => state.blocked,
    lockstep: () => state.lockstep,
    sim: {
      hoverUnit: async () => state.hover,
      orderFocus: async (target) => {
        focusOrders.push(target);
        return state.focused;
      },
    },
  };
  const pointer = new VirtualPointer(page.canvas);
  return { ...page, map, camera, state, host, pointer, focusOrders };
}

function gamepadSetup(options?: Parameters<typeof setup>[0]) {
  const s = setup(options);
  const pad = makePad();
  pads = [pad.pad];
  const gamepad = new GamepadControls(s.canvas, s.camera, s.map, s.pointer, s.host, s.root);
  let now = 1000;
  /** Polls and draws frames for `ms`. */
  const run = (ms: number) => {
    for (let t = 0; t < ms; t += 16) {
      now += 16;
      gamepad.poll(now);
      s.camera.update(0.016, 800 / 600);
    }
  };
  return { ...s, pad, gamepad, run };
}

const clicks = (sent: Sent[]) => sent.filter((e) => e.type === 'pointerup').map((e) => e.button);
/** Where the ground point under screen `(x, y)` is. */
function ground(camera: TacticalCamera, x: number, y: number): [number, number, number] {
  const ray = camera.screenToRay(x, y);
  return camera.raycastGround(ray.origin, ray.dir)!;
}
const apart = (a: number[], b: number[]) => Math.hypot(a[0]! - b[0]!, a[2]! - b[2]!);

describe('controller', () => {
  test('a stick inside the dead zone does nothing; past it the curve gives a finer pan', () => {
    const s = gamepadSetup();
    const start = s.camera.getPose();
    s.pad.axes[0] = 0.1;
    s.run(500);
    expect(s.camera.getPose().targetX).toBeCloseTo(start.targetX, 5);

    const moved = (push: number) => {
      s.camera.reset();
      s.pad.axes[0] = 0;
      s.run(1500);
      const from = s.camera.getPose();
      s.pad.axes[0] = push;
      s.run(500);
      s.pad.axes[0] = 0;
      s.run(1500);
      const to = s.camera.getPose();
      return Math.hypot(to.targetX - from.targetX, to.targetZ - from.targetZ);
    };
    const half = moved(0.5);
    const full = moved(1);
    expect(half).toBeGreaterThan(0);
    expect(half).toBeLessThan(full * 0.35);
    s.gamepad.deadZone = 0.6;
    expect(moved(0.5)).toBeCloseTo(0, 5);
  });

  test('right stick orbits and tilts, triggers zoom', () => {
    const s = gamepadSetup();
    const a = s.camera.getPose();
    s.pad.axes[2] = 1;
    s.pad.axes[3] = 0;
    s.run(300);
    expect(s.camera.getPose().yaw).toBeGreaterThan(a.yaw);
    s.pad.axes[2] = 0;
    s.pad.axes[3] = 1;
    s.run(300);
    expect(s.camera.getPose().pitch).toBeGreaterThan(a.pitch);
    s.pad.axes[3] = 0;
    s.pad.button(7, 1);
    s.run(300);
    expect(s.camera.getPose().distance).toBeLessThan(a.distance);
  });

  test('a press goes out as a key with the pad code, and a rebound button drives its action', () => {
    const s = gamepadSetup();
    s.pad.button(9, 1);
    s.run(16);
    s.pad.button(9, 0);
    s.run(16);
    expect(s.keys).toEqual(['keydown Pad9', 'keyup Pad9']);

    s.map.rebind('cursorSelect', 'Pad5');
    s.pad.button(0, 1);
    s.run(16);
    expect(s.sent.filter((e) => e.type === 'pointerdown')).toHaveLength(0);
    s.pad.button(0, 0);
    s.pad.button(5, 1);
    s.run(16);
    expect(s.sent.filter((e) => e.type === 'pointerdown')).toHaveLength(1);
  });

  test('a short press selects and orders at the middle of the screen', () => {
    const s = gamepadSetup();
    for (const button of [0, 2]) {
      s.pad.button(button, 1);
      s.run(48);
      s.pad.button(button, 0);
      s.run(48);
    }
    const ups = s.sent.filter((e) => e.type === 'pointerup');
    expect(ups.map((e) => [e.button, e.x, e.y])).toEqual([[0, 400, 300], [2, 400, 300]]);
    expect(lastInputDevice).toBe('gamepad');
  });

  test('holding select keeps the start of the box on the ground while the map moves', () => {
    const s = gamepadSetup();
    const start = ground(s.camera, 400, 300);
    s.pad.button(0, 1);
    s.run(300);
    s.pad.axes[0] = 1;
    s.run(600);
    s.pad.axes[0] = 0;
    s.run(1500);
    // The map moved right, so the start is now left of the middle, over the same ground.
    const down = s.sent.filter((e) => e.type === 'pointerdown').at(-1)!;
    expect(down.x).toBeLessThan(300);
    expect(apart(ground(s.camera, down.x, down.y), start)).toBeLessThan(1);
    s.sent.length = 0;
    s.pad.button(0, 0);
    s.run(16);
    expect(s.sent.find((e) => e.type === 'pointerup')).toMatchObject({ button: 0, x: 400, y: 300 });
  });

  test('unplugging a pad with buttons held lets go without selecting or ordering', () => {
    const s = gamepadSetup();
    s.pad.button(0, 1);
    s.pad.axes[0] = 1;
    s.run(100);
    s.pad.unplug();
    s.root.dispatchEvent(new Event('gamepaddisconnected'));
    s.run(100);
    expect(s.sent.at(-1)!.type).toBe('pointercancel');
    expect(clicks(s.sent)).toEqual([]);
    expect(s.keys).toContain('keyup Pad0');
    s.run(1500);
    const settled = s.camera.getPose();
    s.run(500);
    expect(s.camera.getPose().targetX).toBeCloseTo(settled.targetX, 5);
  });

  test('without a pad nothing is read, and a newly connected one takes over', () => {
    const s = gamepadSetup();
    pads = [null];
    s.run(16);
    padReads = 0;
    s.run(1000);
    expect(padReads).toBe(0);

    const other = makePad(1);
    pads = [null, other.pad];
    s.root.dispatchEvent(new Event('gamepadconnected'));
    other.button(9, 1);
    s.run(16);
    expect(s.keys).toContain('keydown Pad9');
  });

  test('the pad being used takes over from an idle one', () => {
    const s = gamepadSetup();
    const other = makePad(1);
    pads = [s.pad.pad, other.pad];
    s.run(16);
    other.button(9, 1);
    s.run(16);
    expect(s.keys).toContain('keydown Pad9');
  });

  test('a dialog over the map stops the cursor, and cancel sends Escape', () => {
    const s = gamepadSetup();
    s.state.blocked = true;
    s.pad.button(0, 1);
    s.pad.axes[0] = 1;
    s.run(300);
    expect(s.sent).toEqual([]);
    s.pad.button(1, 1);
    s.run(16);
    expect(s.keys).toContain('keydown Escape');
  });

  test('a press that a keybinding editor takes does nothing else', () => {
    const s = gamepadSetup();
    s.root.addEventListener('keydown', (e) => e.preventDefault());
    s.pad.button(0, 1);
    s.run(16);
    expect(s.sent.filter((e) => e.type === 'pointerdown')).toHaveLength(0);
  });
});

describe('controller bindings', () => {
  test('a map stored before controller support keeps its keys and gets the pad defaults', () => {
    const old: Record<string, string[]> = {};
    for (const [action, codes] of Object.entries(DEFAULT_INPUT_BINDINGS)) {
      const keys = codes.filter((c) => !c.startsWith('Pad'));
      if (keys.length) old[action] = keys;
    }
    old.panUp = ['KeyI'];
    const map = new InputActionMap({ storageKey: null });
    expect(map.importJson(JSON.stringify(old))).toBe(true);
    expect(map.getBindings('panUp')).toEqual(['KeyI', 'PadAxis1-']);
    expect(map.getBindings('cursorSelect')).toEqual(['Pad0']);
  });

  test('rebinding one device keeps the other, and the pad binding survives a round trip', () => {
    const map = new InputActionMap({ storageKey: null });
    map.rebind('pause', 'Pad3');
    expect(map.getBindings('pause')).toEqual(['Pad3', 'Space']);
    map.rebind('pause', 'KeyP');
    expect(map.getBindings('pause')).toEqual(['KeyP', 'Pad3']);
    const restored = new InputActionMap({ storageKey: null });
    restored.importJson(map.exportJson());
    expect(restored.getBindings('pause')).toEqual(['KeyP', 'Pad3']);
  });

  test('bindings have controller labels', () => {
    expect([padLabel('Pad0'), padLabel('Pad7'), padLabel('Pad4'), formatKeyCode('PadAxis1-')]).toEqual(['A', 'RT', 'LB', 'Left stick ↑']);
  });
});

describe('touch', () => {
  function touchSetup(options?: Parameters<typeof setup>[0]) {
    const s = setup(options);
    new TouchControls(s.canvas, s.camera, s.pointer, s.host, s.root);
    const tap = async (x: number, y: number, at: number) => {
      s.touch('pointerdown', 1, x, y, at);
      s.touch('pointerup', 1, x, y, at + 60);
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    };
    return { ...s, tap };
  }

  test('a drag moves the map with the finger and reaches no mouse handler', () => {
    const s = touchSetup();
    const under = ground(s.camera, 300, 300);
    s.touch('pointerdown', 1, 300, 300, 0);
    s.touch('pointermove', 1, 360, 340, 50);
    s.touch('pointermove', 1, 420, 380, 80);
    s.touch('pointerup', 1, 420, 380, 100);
    expect(apart(ground(s.camera, 420, 380), under)).toBeLessThan(0.5);
    expect(s.sent).toEqual([]);
  });

  test('a pinch zooms about the point between the fingers', () => {
    const s = touchSetup();
    const before = s.camera.getPose().distance;
    const under = ground(s.camera, 500, 250);
    s.touch('pointerdown', 1, 460, 250, 0);
    s.touch('pointerdown', 2, 540, 250, 0);
    for (let d = 20; d <= 80; d += 20) {
      s.touch('pointermove', 1, 460 - d, 250, d);
      s.touch('pointermove', 2, 540 + d, 250, d);
    }
    expect(s.camera.getPose().distance).toBeLessThan(before * 0.7);
    expect(apart(ground(s.camera, 500, 250), under)).toBeLessThan(0.5);
    expect(s.sent).toEqual([]);
  });

  test('a twist turns the map with the fingers', () => {
    const s = touchSetup();
    const yaw = s.camera.getPose().yaw;
    const at = (angle: number) => [400 + Math.cos(angle) * 120, 300 + Math.sin(angle) * 120] as const;
    const under = ground(s.camera, ...at(0));
    const centre = ground(s.camera, 400, 300);
    s.touch('pointerdown', 1, ...at(0), 0);
    s.touch('pointerdown', 2, ...at(Math.PI), 0);
    for (let step = 1; step <= 10; step++) {
      s.touch('pointermove', 1, ...at(step * 0.08), step);
      s.touch('pointermove', 2, ...at(Math.PI + step * 0.08), step);
    }
    expect(Math.abs(s.camera.getPose().yaw - yaw)).toBeGreaterThan(0.5);
    expect(apart(ground(s.camera, 400, 300), centre)).toBeLessThan(1);
    // The ground that was under a finger is nearer to where the finger went than where it left.
    const finger = ground(s.camera, ...at(0.8));
    expect(apart(finger, under)).toBeLessThan(apart(ground(s.camera, ...at(0)), under) * 0.5);
  });

  test('two fingers side by side moving down tilt the camera', () => {
    const s = touchSetup();
    const start = s.camera.getPose();
    s.touch('pointerdown', 1, 340, 200, 0);
    s.touch('pointerdown', 2, 460, 200, 0);
    for (let d = 10; d <= 60; d += 10) {
      s.touch('pointermove', 1, 340, 200 + d, d);
      s.touch('pointermove', 2, 460, 200 + d, d);
    }
    s.camera.update(0.5, 800 / 600);
    for (let i = 0; i < 60; i++) s.camera.update(0.05, 800 / 600);
    expect(s.camera.getPose().pitch).toBeGreaterThan(start.pitch + 0.1);
    expect(s.camera.getPose().distance).toBeCloseTo(start.distance, 3);
  });

  test('a tap orders on the ground once, and selects or attacks a unit', async () => {
    const s = touchSetup();
    await s.tap(100, 100, 0);
    expect(clicks(s.sent)).toEqual([2]);

    s.sent.length = 0;
    s.state.hover = 7n;
    await s.tap(200, 200, 1000);
    expect(s.focusOrders).toEqual([7n]);
    expect(clicks(s.sent)).toEqual([0]);

    s.sent.length = 0;
    s.state.focused = 3;
    await s.tap(300, 300, 2000);
    expect(clicks(s.sent)).toEqual([]);
  });

  test('a double tap on a unit gives the two left clicks a mouse double click does', async () => {
    const s = touchSetup({ hover: 7n });
    await s.tap(200, 200, 0);
    await s.tap(202, 201, 150);
    expect(clicks(s.sent)).toEqual([0, 0]);

    const match = touchSetup({ hover: 7n, lockstep: true });
    await match.tap(200, 200, 0);
    await match.tap(202, 201, 150);
    expect(clicks(match.sent)).toEqual([2, 0, 0]);
    expect(match.focusOrders).toEqual([]);
  });

  test('an armed action takes the tap as a left click', async () => {
    const s = touchSetup({ armed: true });
    await s.tap(100, 100, 0);
    expect(clicks(s.sent)).toEqual([0]);
  });

  test('a long press then drag draws a box; a long press alone does nothing', async () => {
    const s = touchSetup();
    await s.tap(100, 100, 0);
    s.sent.length = 0;
    s.touch('pointerdown', 1, 100, 100, 1000);
    s.touch('pointerup', 1, 101, 100, 1600);
    await Promise.resolve();
    expect(s.sent).toEqual([]);

    s.touch('pointerdown', 1, 100, 100, 2000);
    s.touch('pointermove', 1, 104, 103, 2500);
    s.touch('pointermove', 1, 250, 220, 2600);
    s.touch('pointerup', 1, 250, 220, 2700);
    expect(s.sent.map((e) => [e.type, e.x, e.y])).toEqual([
      ['pointerdown', 100, 100],
      ['pointermove', 250, 220],
      ['pointerup', 250, 220],
    ]);
  });

  test('a cancelled or second-finger box lets go without selecting', () => {
    const s = touchSetup();
    const box = (at: number) => {
      s.sent.length = 0;
      s.touch('pointerdown', 1, 100, 100, at);
      s.touch('pointermove', 1, 200, 200, at + 500);
    };
    box(0);
    s.touch('pointercancel', 1, 200, 200, 600);
    expect(s.sent.at(-1)!.type).toBe('pointercancel');
    box(1000);
    s.touch('pointerdown', 2, 300, 300, 1600);
    expect(s.sent.at(-1)!.type).toBe('pointercancel');
    s.touch('pointerup', 2, 300, 300, 1700);
    s.touch('pointerup', 1, 200, 200, 1700);
    expect(clicks(s.sent)).toEqual([]);
  });

  test('after a cancel the next finger starts afresh', async () => {
    const s = touchSetup();
    s.touch('pointerdown', 1, 100, 100, 0);
    s.touch('pointercancel', 1, 100, 100, 10);
    await s.tap(100, 100, 100);
    expect(clicks(s.sent)).toEqual([2]);
  });
});

describe('last input device', () => {
  test('tells listeners of a change, and ignores made-up events', () => {
    const listeners = new Map<string, (e: object) => void>();
    const root = { addEventListener: (type: string, listener: (e: object) => void) => listeners.set(type, listener) };
    const seen: string[] = [];
    setLastInputDevice('mouse');
    const off = onInputDeviceChange((d) => seen.push(d));
    watchInputDevices(root as unknown as EventTarget);
    listeners.get('pointerdown')!({ pointerType: 'touch', isTrusted: true });
    listeners.get('pointermove')!({ pointerType: 'mouse', isTrusted: false });
    expect(lastInputDevice).toBe('touch');
    listeners.get('keydown')!({ isTrusted: true });
    off();
    setLastInputDevice('gamepad');
    expect(seen).toEqual(['touch', 'mouse']);
  });
});
