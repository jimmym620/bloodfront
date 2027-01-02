<!-- Written by scripts/gen-reference.ts from the source. Do not edit. -->

# Camera and input

From `import ... from 'bloodfront'`. [All subjects](../README.md).

[`CameraLimits`](#cameralimits) · [`ControlsHost`](#controlshost) · [`DEFAULT_CAMERA_LIMITS`](#default_camera_limits) · [`GamepadControls`](#gamepadcontrols) · [`InputAction`](#inputaction) · [`InputActionMap`](#inputactionmap) · [`InputDevice`](#inputdevice) · [`TacticalCamera`](#tacticalcamera) · [`TouchControls`](#touchcontrols) · [`VirtualPointer`](#virtualpointer) · [`attachControls`](#attachcontrols) · [`lastInputDevice`](#lastinputdevice) · [`onInputDeviceChange`](#oninputdevicechange) · [`padLabel`](#padlabel)

## CameraLimits

```ts
interface CameraLimits {
  minPitch: number;
  maxPitch: number;
  minDistance: number;
  maxDistance: number;
  fovDegrees: number;
  near: number;
  far: number;
  /** How far along a ray the ground is searched for, in metres. */
  pickDistance: number;
  traumaDecayPerSec: number;
  /** Multiplies how far camera shake moves the view. */
  shakeScale: number;
  /** Parts of the pose a new map starts in and `reset` returns to, in place of the fitted one. */
  start: Partial<Pick<CameraPose, 'yaw' | 'pitch' | 'distance'>>;
}
```

How far the camera may go and how it draws. A larger map needs longer reach than these defaults.

## ControlsHost

```ts
interface ControlsHost {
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
```

What the host tells the controls about itself.

## DEFAULT_CAMERA_LIMITS

```ts
const DEFAULT_CAMERA_LIMITS: Readonly<CameraLimits>
```

## GamepadControls

```ts
class GamepadControls {
  /** Share of a stick's or trigger's travel that is ignored, `0..1`. */
  deadZone: number;
  /** Response curve: 1 is linear, higher gives finer control near the middle. */
  curve: number;
  constructor(
    canvas: HTMLCanvasElement,
    camera: TacticalCamera,
    map: InputActionMap,
    pointer: VirtualPointer,
    host: ControlsHost,
    root: EventTarget = window,
    signal?: AbortSignal,
  );
  /** Reads the pad and acts on it. `nowMs` is the frame's time. */
  poll(nowMs: number): void;
  /** Shakes the pad, if it can. `strength` is `0..1`. */
  rumble(strength = 1, ms = 120): void;
}
```

## InputAction

```ts
type InputAction =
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
```

## InputActionMap

```ts
class InputActionMap {
  constructor(options: InputActionMapOptions = {});
  /**
   * Rebinds an action to a single key code (or list of key codes). Key codes leave the action's pad
   * codes in place and the other way round, so rebinding on one device never unbinds the other.
   */
  rebind(action: InputAction, code: string | string[]): void;
  /** Adds a secondary key code binding to an action without removing existing ones. */
  addBinding(action: InputAction, code: string): void;
  /** Returns all key codes currently bound to `action`. */
  getBindings(action: InputAction): readonly string[];
  /** Returns the primary key code bound to `action`. */
  getPrimaryBinding(action: InputAction): string;
  /** Returns true if the given `KeyboardEvent` (or `{ code }`) triggers `action`. */
  matches(action: InputAction, event: KeyboardEvent | { code: string }): boolean;
  /** Returns true if any key code in `pressedCodes` is bound to `action`. */
  matchesAny(action: InputAction, pressedCodes: ReadonlySet<string>): boolean;
  /** Finds the first action matching a keyboard event, or `null` if unbound. */
  findAction(event: KeyboardEvent | { code: string }): InputAction | null;
  /** Restores all bindings to defaults and updates `localStorage` if enabled. */
  resetDefaults(): void;
  /** Serializes the current bindings as formatted JSON. */
  exportJson(): string;
  /**
   * Imports bindings from a JSON string (accepts either `string` or `string[]` values per action).
   * Returns `true` if parsed and applied cleanly, `false` if invalid JSON.
   */
  importJson(str: string): boolean;
}
```

Which keys and controller buttons do what. Saved in the browser.

## InputDevice

```ts
type InputDevice = 'mouse' | 'gamepad' | 'touch';
```

## TacticalCamera

```ts
class TacticalCamera {
  /** Keys that do something else for now, such as a tool's shortcuts. */
  ignoreKey: ((e: KeyboardEvent) => boolean) | null;
  readonly viewProj: Float32Array<ArrayBuffer>;
  readonly invViewProj: Float32Array<ArrayBuffer>;
  readonly eye: Float32Array<ArrayBuffer>;
  constructor(canvas: HTMLCanvasElement, inputMap?: InputActionMap, limits: Partial<CameraLimits> = {});
  setInputMap(map: InputActionMap | null): void;
  getPose(): CameraPose;
  /** Cuts to a pose at once, without the glide of `focusWorld`. Call it every frame to fly a path of your own. */
  setPose(pose: Partial<CameraPose>): void;
  onKeyDown(e: KeyboardEvent): void;
  onKeyUp(e: KeyboardEvent): void;
  /** Pans or orbits with the pointer of `e` until it is released. */
  startDrag(mode: 'pan' | 'orbit', e: PointerEvent): void;
  /**
   * Analog camera input that holds until the next call, each value in `-1..1`: pan right and
   * forward, orbit, tilt (positive looks down more steeply) and zoom (positive moves closer).
   */
  steer(right: number, forward: number, orbit: number, tilt: number, zoom: number): void;
  /** Tilts by `delta` radians. */
  tiltBy(delta: number): void;
  /**
   * A direct touch gesture, without damping: the ground under screen point `from` comes to lie
   * under `to`, with the camera turned by `yaw` radians and its distance multiplied by `zoom`.
   */
  gesture(fromX: number, fromY: number, toX: number, toY: number, zoom = 1, yaw = 0): void;
  /**
   * Shakes the camera for the blasts of this frame: `perSec` is what `blastShake` returns, `dt` the length
   * of the frame. A blast after a quiet spell gives a short kick. The camera gets used to a barrage, so a
   * battle where something always explodes does not shake it all the time. Call it every frame, also
   * without a blast: that is when it recovers.
   */
  addBlast(perSec: number, dt: number): void;
  /** Adds explosion/impact camera trauma (`0..1`), decaying quadratically over time. */
  addTrauma(amount: number): void;
  getTrauma(): number;
  /** Toggles mouse edge-scroll panning when the pointer approaches the viewport edges. */
  setEdgeScroll(enabled: boolean): void;
  isEdgeScrollEnabled(): boolean;
  /** Updates pointer NDC coordinates (`[-1, 1]`) used for edge-scroll panning. */
  updatePointerNdc(nx: number, ny: number): void;
  /** Starts a smooth cinematic camera fly-through across a sequence of waypoints. */
  startCinematic(waypoints: CameraWaypoint[], loop = false): void;
  stopCinematic(): void;
  isCinematicActive(): boolean;
  isDragging(): boolean;
  /** What else `raycastGround` may land on above the ground, such as bridges: returns where the ray meets it. */
  setOverhead(fn: NonNullable<typeof this.overhead>): void;
  setHeightSampler(fn: (x: number, z: number) => number): void;
  configureBounds(
    centerX: number,
    centerY: number,
    centerZ: number,
    spanX: number,
    spanZ: number,
  ): void;
  reset(): void;
  /** Changes some limits and returns what they were. */
  setLimits(patch: Partial<CameraLimits>): Partial<CameraLimits>;
  /** Looks at the whole of an area, from the south and high above. */
  showArea(centerX: number, centerY: number, centerZ: number, spanX: number, spanZ: number): void;
  focusWorld(x: number, y: number, z: number, zoomDistance?: number): void;
  get right(): [number, number, number];
  getRightAxis(): [number, number, number];
  clientToNdc(clientX: number, clientY: number): [number, number];
  /** Unprojects screen coordinates to a world ray `(origin, unitDir)`. */
  screenToRay(clientX: number, clientY: number): { origin: [number, number, number]; dir: [number, number, number] };
  /** Alias for `screenToRay(clientX, clientY)`. */
  screenToWorldRay(clientX: number, clientY: number): { origin: [number, number, number]; dir: [number, number, number] };
  ndcToRay(ndcX: number, ndcY: number): { origin: [number, number, number]; dir: [number, number, number] };
  /** Intersects a world ray against the 3D terrain heightfield (with y = 0 fallback). */
  raycastGround(
    origin: [number, number, number],
    dir: [number, number, number],
  ): [number, number, number] | null;
  /** Returns the 4 viewport corners projected onto the ground for minimap frustum rendering. */
  getGroundFrustumCorners(): Array<[number, number]>;
  update(dt: number, aspect: number): void;
  destroy(): void;
}
```

The orbiting camera over the battlefield.

## TouchControls

```ts
class TouchControls {
  constructor(
    canvas: HTMLCanvasElement,
    camera: TacticalCamera,
    pointer: VirtualPointer,
    host: ControlsHost,
    root: EventTarget = window,
    signal?: AbortSignal,
  );
  /** Forgets every finger, without selecting or ordering anything. */
  reset(): void;
}
```

## VirtualPointer

```ts
class VirtualPointer {
  constructor(canvas: HTMLCanvasElement);
  down(button: PointerButton, x: number, y: number, additive = false): void;
  move(x: number, y: number): void;
  up(button: PointerButton, x: number, y: number, additive = false): void;
  /** A left click selects or applies what is armed, a right click orders. */
  click(button: PointerButton, x: number, y: number, additive = false): void;
  /** Lets go of whatever is held without selecting or ordering anything. */
  cancel(): void;
}
```

A mouse worked by code. It sends the canvas the events a mouse would, so selecting, box
selection, orders, armed abilities, building and the editor behave as they do for a mouse, in
any host that listens for pointer events.

## attachControls

```ts
function attachControls(
  canvas: HTMLCanvasElement,
  camera: TacticalCamera,
  inputMap: InputActionMap,
  host: ControlsHost,
  signal?: AbortSignal,
): { gamepad: GamepadControls; touch: TouchControls }
```

Adds controller and touch support to a battlefield canvas. Call `gamepad.poll()` every frame.
Aborting `signal` takes the listeners and the controller's cursor away again.

## lastInputDevice

```ts
const lastInputDevice: InputDevice
```

The device the player used last; the keyboard counts as `'mouse'`. For matching prompts.

## onInputDeviceChange

```ts
function onInputDeviceChange(listener: (device: InputDevice) => void): () => void
```

Calls `listener` whenever `lastInputDevice` changes. Returns a function that unsubscribes.

## padLabel

```ts
function padLabel(code: string): string
```

What to call a binding on screen, such as `RT` for `Pad7`. Other codes come back as they are.
