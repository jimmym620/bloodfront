import { type InputActionMap, isPadCode } from './input';

export interface CameraPose {
  targetX: number;
  targetY: number;
  targetZ: number;
  yaw: number;
  pitch: number;
  distance: number;
}

export interface CameraWaypoint {
  targetX: number;
  targetY: number;
  targetZ: number;
  yaw: number;
  pitch: number;
  distance: number;
  /** Travel duration in seconds from the previous pose to this waypoint. */
  duration: number;
  /** Optional dwell duration in seconds at this waypoint before advancing. */
  hold?: number;
}

/** How far the camera may go and how it draws. A larger map needs longer reach than these defaults. */
export interface CameraLimits {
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

export const DEFAULT_CAMERA_LIMITS: Readonly<CameraLimits> = {
  minPitch: 0.24,
  maxPitch: 1.44,
  minDistance: 18,
  maxDistance: 310,
  fovDegrees: 42,
  near: 0.5,
  far: 950,
  pickDistance: 600,
  traumaDecayPerSec: 1.65,
  shakeScale: 1,
  start: {},
};

const DAMPING = 14;
const EDGE_SCROLL_THRESHOLD = 0.92;
/** Times what `blastShake` returns: the most trauma a blast gives, 0.44 for a heavy explosion. */
const BLAST_TRAUMA_SEC = 0.021;
/** How fast the camera forgets a blast it has shaken for: 5 s after a heavy one it kicks in full again. */
const BLAST_RECOVERY_PER_SEC = 0.09;

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function smoothstep(t: number): number {
  const c = clamp(t, 0, 1);
  return c * c * (3 - 2 * c);
}

function lerpAngle(a: number, b: number, t: number): number {
  let diff = ((b - a + Math.PI) % (Math.PI * 2)) - Math.PI;
  if (diff < -Math.PI) diff += Math.PI * 2;
  return a + diff * t;
}

function perspectiveZO(fovY: number, aspect: number, near: number, far: number, out: Float32Array): void {
  const f = 1.0 / Math.tan(fovY * 0.5);
  const nf = 1.0 / (near - far);
  out.fill(0);
  out[0] = f / Math.max(aspect, 0.01);
  out[5] = f;
  out[10] = far * nf;
  out[11] = -1;
  out[14] = near * far * nf;
}

function lookAt(
  eyeX: number,
  eyeY: number,
  eyeZ: number,
  targetX: number,
  targetY: number,
  targetZ: number,
  out: Float32Array,
): void {
  let zx = eyeX - targetX;
  let zy = eyeY - targetY;
  let zz = eyeZ - targetZ;
  let zLen = Math.hypot(zx, zy, zz);
  if (zLen < 1e-6) {
    zz = 1;
    zLen = 1;
  }
  zx /= zLen;
  zy /= zLen;
  zz /= zLen;

  let xx = zz;
  let xy = 0;
  let xz = -zx;
  let xLen = Math.hypot(xx, xy, xz);
  if (xLen < 1e-6) {
    xx = 1;
    xLen = 1;
  }
  xx /= xLen;
  xz /= xLen;

  const yx = zy * xz - zz * xy;
  const yy = zz * xx - zx * xz;
  const yz = zx * xy - zy * xx;

  out[0] = xx;
  out[1] = yx;
  out[2] = zx;
  out[3] = 0;
  out[4] = xy;
  out[5] = yy;
  out[6] = zy;
  out[7] = 0;
  out[8] = xz;
  out[9] = yz;
  out[10] = zz;
  out[11] = 0;
  out[12] = -(xx * eyeX + xy * eyeY + xz * eyeZ);
  out[13] = -(yx * eyeX + yy * eyeY + yz * eyeZ);
  out[14] = -(zx * eyeX + zy * eyeY + zz * eyeZ);
  out[15] = 1;
}

function multiplyMat4(a: Float32Array, b: Float32Array, out: Float32Array): void {
  for (let col = 0; col < 4; col++) {
    const b0 = b[col * 4]!;
    const b1 = b[col * 4 + 1]!;
    const b2 = b[col * 4 + 2]!;
    const b3 = b[col * 4 + 3]!;
    out[col * 4] = a[0]! * b0 + a[4]! * b1 + a[8]! * b2 + a[12]! * b3;
    out[col * 4 + 1] = a[1]! * b0 + a[5]! * b1 + a[9]! * b2 + a[13]! * b3;
    out[col * 4 + 2] = a[2]! * b0 + a[6]! * b1 + a[10]! * b2 + a[14]! * b3;
    out[col * 4 + 3] = a[3]! * b0 + a[7]! * b1 + a[11]! * b2 + a[15]! * b3;
  }
}

function invertMat4(m: Float32Array, out: Float32Array): boolean {
  const m00 = m[0]!, m01 = m[1]!, m02 = m[2]!, m03 = m[3]!;
  const m10 = m[4]!, m11 = m[5]!, m12 = m[6]!, m13 = m[7]!;
  const m20 = m[8]!, m21 = m[9]!, m22 = m[10]!, m23 = m[11]!;
  const m30 = m[12]!, m31 = m[13]!, m32 = m[14]!, m33 = m[15]!;

  const b00 = m00 * m11 - m01 * m10;
  const b01 = m00 * m12 - m02 * m10;
  const b02 = m00 * m13 - m03 * m10;
  const b03 = m01 * m12 - m02 * m11;
  const b04 = m01 * m13 - m03 * m11;
  const b05 = m02 * m13 - m03 * m12;
  const b06 = m20 * m31 - m21 * m30;
  const b07 = m20 * m32 - m22 * m30;
  const b08 = m20 * m33 - m23 * m30;
  const b09 = m21 * m32 - m22 * m31;
  const b10 = m21 * m33 - m23 * m31;
  const b11 = m22 * m33 - m23 * m32;

  let det = b00 * b11 - b01 * b10 + b02 * b09 + b03 * b08 - b04 * b07 + b05 * b06;
  if (Math.abs(det) < 1e-8) return false;
  det = 1.0 / det;

  out[0] = (m11 * b11 - m12 * b10 + m13 * b09) * det;
  out[1] = (m02 * b10 - m01 * b11 - m03 * b09) * det;
  out[2] = (m31 * b05 - m32 * b04 + m33 * b03) * det;
  out[3] = (m22 * b04 - m21 * b05 - m23 * b03) * det;
  out[4] = (m12 * b08 - m10 * b11 - m13 * b07) * det;
  out[5] = (m00 * b11 - m02 * b08 + m03 * b07) * det;
  out[6] = (m32 * b02 - m30 * b05 - m33 * b01) * det;
  out[7] = (m20 * b05 - m22 * b02 + m23 * b01) * det;
  out[8] = (m10 * b10 - m11 * b08 + m13 * b06) * det;
  out[9] = (m01 * b08 - m00 * b10 - m03 * b06) * det;
  out[10] = (m30 * b04 - m31 * b02 + m33 * b00) * det;
  out[11] = (m21 * b02 - m20 * b04 - m23 * b00) * det;
  out[12] = (m11 * b07 - m10 * b09 - m12 * b06) * det;
  out[13] = (m00 * b09 - m01 * b07 + m02 * b06) * det;
  out[14] = (m31 * b01 - m30 * b03 - m32 * b00) * det;
  out[15] = (m20 * b03 - m21 * b01 + m22 * b00) * det;
  return true;
}

function transformPoint(m: Float32Array, x: number, y: number, z: number): [number, number, number] {
  const rx = m[0]! * x + m[4]! * y + m[8]! * z + m[12]!;
  const ry = m[1]! * x + m[5]! * y + m[9]! * z + m[13]!;
  const rz = m[2]! * x + m[6]! * y + m[10]! * z + m[14]!;
  const rw = m[3]! * x + m[7]! * y + m[11]! * z + m[15]!;
  if (Math.abs(rw) > 1e-6) {
    return [rx / rw, ry / rw, rz / rw];
  }
  return [rx, ry, rz];
}

/** The orbiting camera over the battlefield. */
export class TacticalCamera {
  private readonly limits: CameraLimits;

  private defaultPose: CameraPose = {
    targetX: 0,
    targetY: 4,
    targetZ: 0,
    yaw: -0.62,
    pitch: 0.64,
    distance: 145,
  };

  private current: CameraPose = { ...this.defaultPose };
  private desired: CameraPose = { ...this.defaultPose };

  private minBoundX = -90;
  private maxBoundX = 90;
  private minBoundZ = -80;
  private maxBoundZ = 80;
  private heightSampler: ((x: number, z: number) => number) | null = null;
  private overhead: ((origin: [number, number, number], dir: [number, number, number]) => [number, number, number] | null) | null = null;
  private inputMap: InputActionMap | null = null;
  /** Keys that do something else for now, such as a tool's shortcuts. */
  public ignoreKey: ((e: KeyboardEvent) => boolean) | null = null;

  private readonly keys = new Set<string>();
  // Analog input set by a controller with `steer`, each in `-1..1`.
  private steerRight = 0;
  private steerForward = 0;
  private steerOrbit = 0;
  private steerTilt = 0;
  private steerZoom = 0;
  private aspect = 1;
  private dragMode: 'none' | 'pan' | 'orbit' = 'none';
  private lastPointerX = 0;
  private lastPointerY = 0;

  // Screen shake (trauma-based quadratic decay)
  private trauma = 0;
  /** How much of the shaking a blast may cause is used up, see `addBlast`. */
  private blastSpent = 0;
  private shakeClock = 0;

  // Toggleable mouse edge-scroll
  private edgeScrollEnabled = false;
  private pointerNdcX = 0;
  private pointerNdcY = 0;
  private pointerInBounds = false;

  // Smooth cinematic waypoint fly-through
  private cinematicWaypoints: CameraWaypoint[] = [];
  private cinematicLoop = false;
  private cinematicIndex = 0;
  private cinematicElapsed = 0;
  private cinematicStartPose: CameraPose | null = null;

  private readonly projMat = new Float32Array(16);
  private readonly viewMat = new Float32Array(16);
  public readonly viewProj = new Float32Array(16);
  public readonly invViewProj = new Float32Array(16);
  public readonly eye = new Float32Array(3);

  private readonly canvas: HTMLCanvasElement;
  private readonly onKeyDownBound: (e: KeyboardEvent) => void;
  private readonly onKeyUpBound: (e: KeyboardEvent) => void;
  private readonly onBlurBound: () => void;
  private readonly onPointerDownBound: (e: PointerEvent) => void;
  private readonly onPointerMoveBound: (e: PointerEvent) => void;
  private readonly onPointerUpBound: (e: PointerEvent) => void;
  private readonly onPointerLeaveBound: () => void;
  private readonly onWheelBound: (e: WheelEvent) => void;

  constructor(canvas: HTMLCanvasElement, inputMap?: InputActionMap, limits: Partial<CameraLimits> = {}) {
    this.limits = { ...DEFAULT_CAMERA_LIMITS, ...limits };
    this.defaultPose = { ...this.defaultPose, ...this.limits.start };
    this.current = { ...this.defaultPose };
    this.desired = { ...this.defaultPose };
    this.canvas = canvas;
    this.inputMap = inputMap ?? null;

    this.onKeyDownBound = (e) => {
      this.onKeyDown(e);
    };
    this.onKeyUpBound = (e) => {
      this.onKeyUp(e);
    };
    this.onBlurBound = () => {
      this.keys.clear();
      this.dragMode = 'none';
      this.pointerInBounds = false;
    };
    this.onPointerDownBound = (e) => {
      // Middle-mouse drag: pan (or Shift+MMB = orbit). Alt+LMB drag = orbit.
      // LMB and RMB stay free for RTS selection & tactical commands!
      if (e.button === 1) this.startDrag(e.shiftKey ? 'orbit' : 'pan', e);
      else if (e.button === 0 && e.altKey) this.startDrag('orbit', e);
    };
    this.onPointerMoveBound = (e) => {
      const [nx, ny] = this.clientToNdc(e.clientX, e.clientY);
      this.updatePointerNdc(nx, ny);

      if (this.dragMode === 'none') return;
      const dx = e.clientX - this.lastPointerX;
      const dy = e.clientY - this.lastPointerY;
      this.lastPointerX = e.clientX;
      this.lastPointerY = e.clientY;

      if (this.dragMode === 'orbit') {
        this.desired.yaw -= dx * 0.006;
        this.desired.pitch = clamp(this.desired.pitch + dy * 0.0055, this.limits.minPitch, this.limits.maxPitch);
      } else if (this.dragMode === 'pan') {
        const panScale = this.desired.distance * 0.0018;
        this.panLocal(-dx * panScale, -dy * panScale);
      }
    };
    this.onPointerUpBound = (e) => {
      if (this.dragMode !== 'none') {
        this.dragMode = 'none';
        if (this.canvas.hasPointerCapture(e.pointerId)) {
          this.canvas.releasePointerCapture(e.pointerId);
        }
      }
    };
    this.onPointerLeaveBound = () => {
      this.pointerInBounds = false;
    };
    this.onWheelBound = (e) => {
      e.preventDefault();
      this.stopCinematic();
      const factor = Math.exp(e.deltaY * 0.0011);
      this.desired.distance = clamp(this.desired.distance * factor, this.limits.minDistance, this.limits.maxDistance);
    };

    if (typeof window !== 'undefined') {
      window.addEventListener('keydown', this.onKeyDownBound);
      window.addEventListener('keyup', this.onKeyUpBound);
      window.addEventListener('blur', this.onBlurBound);
    }
    canvas.addEventListener('pointerdown', this.onPointerDownBound);
    canvas.addEventListener('pointermove', this.onPointerMoveBound);
    canvas.addEventListener('pointerup', this.onPointerUpBound);
    canvas.addEventListener('pointercancel', this.onPointerUpBound);
    canvas.addEventListener('pointerleave', this.onPointerLeaveBound);
    canvas.addEventListener('wheel', this.onWheelBound, { passive: false });
  }

  public setInputMap(map: InputActionMap | null): void {
    this.inputMap = map;
  }

  public getPose(): CameraPose {
    return { ...this.current };
  }

  /** Cuts to a pose at once, without the glide of `focusWorld`. Call it every frame to fly a path of your own. */
  public setPose(pose: Partial<CameraPose>): void {
    this.stopCinematic();
    const next = { ...this.desired, ...pose };
    next.pitch = clamp(next.pitch, this.limits.minPitch, this.limits.maxPitch);
    next.distance = clamp(next.distance, this.limits.minDistance, this.limits.maxDistance);
    this.desired = next;
    this.current = { ...next };
  }

  public onKeyDown(e: KeyboardEvent): void {
    if (this.ignoreKey?.(e)) return;
    if (
      (typeof HTMLInputElement !== 'undefined' && e.target instanceof HTMLInputElement) ||
      (typeof HTMLTextAreaElement !== 'undefined' && e.target instanceof HTMLTextAreaElement)
    ) {
      return;
    }
    // A controller's key events are for the page's shortcuts; its camera input comes by `steer`.
    if (isPadCode(e.code)) return;
    this.keys.add(e.code);
  }

  public onKeyUp(e: KeyboardEvent): void {
    this.keys.delete(e.code);
  }

  /** Pans or orbits with the pointer of `e` until it is released. */
  public startDrag(mode: 'pan' | 'orbit', e: PointerEvent): void {
    e.preventDefault();
    this.stopCinematic();
    this.dragMode = mode;
    this.lastPointerX = e.clientX;
    this.lastPointerY = e.clientY;
    this.canvas.setPointerCapture(e.pointerId);
  }

  /**
   * Analog camera input that holds until the next call, each value in `-1..1`: pan right and
   * forward, orbit, tilt (positive looks down more steeply) and zoom (positive moves closer).
   */
  public steer(right: number, forward: number, orbit: number, tilt: number, zoom: number): void {
    this.steerRight = right;
    this.steerForward = forward;
    this.steerOrbit = orbit;
    this.steerTilt = tilt;
    this.steerZoom = zoom;
  }

  /** Tilts by `delta` radians. */
  public tiltBy(delta: number): void {
    this.stopCinematic();
    this.desired.pitch = clamp(this.desired.pitch + delta, this.limits.minPitch, this.limits.maxPitch);
  }

  /**
   * A direct touch gesture, without damping: the ground under screen point `from` comes to lie
   * under `to`, with the camera turned by `yaw` radians and its distance multiplied by `zoom`.
   */
  public gesture(fromX: number, fromY: number, toX: number, toY: number, zoom = 1, yaw = 0): void {
    this.stopCinematic();
    const from = this.screenToRay(fromX, fromY);
    const anchor = this.raycastGround(from.origin, from.dir);
    Object.assign(this.desired, this.current);
    this.desired.yaw += yaw;
    this.desired.distance = clamp(this.desired.distance * zoom, this.limits.minDistance, this.limits.maxDistance);
    Object.assign(this.current, this.desired);
    this.compose(0, 0, 0);
    if (!anchor) return;
    // The anchor's own height, not the terrain's, so that a hill between does not move it.
    const { origin, dir } = this.screenToRay(toX, toY);
    const t = (anchor[1] - origin[1]) / dir[1];
    if (!(t > 0)) return;
    this.panWorld(anchor[0] - origin[0] - dir[0] * t, anchor[2] - origin[2] - dir[2] * t);
    this.current.targetX = this.desired.targetX;
    this.current.targetZ = this.desired.targetZ;
    this.compose(0, 0, 0);
  }

  /**
   * Shakes the camera for the blasts of this frame: `perSec` is what `blastShake` returns, `dt` the length
   * of the frame. A blast after a quiet spell gives a short kick. The camera gets used to a barrage, so a
   * battle where something always explodes does not shake it all the time. Call it every frame, also
   * without a blast: that is when it recovers.
   */
  public addBlast(perSec: number, dt: number): void {
    const amount = clamp(perSec * BLAST_TRAUMA_SEC - this.blastSpent, 0, perSec * dt);
    this.addTrauma(amount);
    this.blastSpent = Math.max(0, this.blastSpent + amount - BLAST_RECOVERY_PER_SEC * dt);
  }

  /** Adds explosion/impact camera trauma (`0..1`), decaying quadratically over time. */
  public addTrauma(amount: number): void {
    if (!Number.isFinite(amount) || amount <= 0) return;
    this.trauma = clamp(this.trauma + amount, 0, 1);
  }

  public getTrauma(): number {
    return this.trauma;
  }

  /** Toggles mouse edge-scroll panning when the pointer approaches the viewport edges. */
  public setEdgeScroll(enabled: boolean): void {
    this.edgeScrollEnabled = enabled;
  }

  public isEdgeScrollEnabled(): boolean {
    return this.edgeScrollEnabled;
  }

  /** Updates pointer NDC coordinates (`[-1, 1]`) used for edge-scroll panning. */
  public updatePointerNdc(nx: number, ny: number): void {
    this.pointerNdcX = clamp(nx, -1, 1);
    this.pointerNdcY = clamp(ny, -1, 1);
    this.pointerInBounds = Math.abs(nx) <= 1 && Math.abs(ny) <= 1;
  }

  /** Starts a smooth cinematic camera fly-through across a sequence of waypoints. */
  public startCinematic(waypoints: CameraWaypoint[], loop = false): void {
    if (!waypoints.length) {
      this.stopCinematic();
      return;
    }
    this.cinematicWaypoints = waypoints.map((wp) => ({ ...wp }));
    this.cinematicLoop = loop;
    this.cinematicIndex = 0;
    this.cinematicElapsed = 0;
    this.cinematicStartPose = { ...this.current };
  }

  public stopCinematic(): void {
    this.cinematicWaypoints = [];
    this.cinematicLoop = false;
    this.cinematicIndex = 0;
    this.cinematicElapsed = 0;
    this.cinematicStartPose = null;
  }

  public isCinematicActive(): boolean {
    return this.cinematicWaypoints.length > 0;
  }

  public isDragging(): boolean {
    return this.dragMode !== 'none';
  }

  /** What else `raycastGround` may land on above the ground, such as bridges: returns where the ray meets it. */
  public setOverhead(fn: NonNullable<typeof this.overhead>): void {
    this.overhead = fn;
  }

  public setHeightSampler(fn: (x: number, z: number) => number): void {
    this.heightSampler = fn;
  }

  public configureBounds(
    centerX: number,
    centerY: number,
    centerZ: number,
    spanX: number,
    spanZ: number,
  ): void {
    const padX = spanX * 0.3;
    const padZ = spanZ * 0.3;
    this.minBoundX = centerX - spanX * 0.5 - padX;
    this.maxBoundX = centerX + spanX * 0.5 + padX;
    this.minBoundZ = centerZ - spanZ * 0.5 - padZ;
    this.maxBoundZ = centerZ + spanZ * 0.5 + padZ;

    const maxSpan = Math.max(spanX, spanZ);
    this.defaultPose = {
      targetX: centerX,
      targetY: centerY,
      targetZ: centerZ,
      yaw: -0.62,
      pitch: 0.64,
      distance: clamp(maxSpan * 0.96, 52, 230),
      ...this.limits.start,
    };
    const { minPitch, maxPitch, minDistance, maxDistance } = this.limits;
    this.defaultPose.pitch = clamp(this.defaultPose.pitch, minPitch, maxPitch);
    this.defaultPose.distance = clamp(this.defaultPose.distance, minDistance, maxDistance);

    this.current = { ...this.defaultPose };
    this.desired = { ...this.defaultPose };
  }

  public reset(): void {
    this.stopCinematic();
    this.desired = { ...this.defaultPose };
  }

  /** Changes some limits and returns what they were. */
  public setLimits(patch: Partial<CameraLimits>): Partial<CameraLimits> {
    const before = Object.fromEntries(Object.keys(patch).map((key) => [key, this.limits[key as keyof CameraLimits]]));
    Object.assign(this.limits, patch);
    return before;
  }

  /** Looks at the whole of an area, from the south and high above. */
  public showArea(centerX: number, centerY: number, centerZ: number, spanX: number, spanZ: number): void {
    this.stopCinematic();
    const pitch = clamp(1.05, this.limits.minPitch, this.limits.maxPitch);
    const tall = Math.tan((this.limits.fovDegrees * Math.PI) / 360);
    // The near corners are the last to come into view
    const near = (spanZ / 2) * Math.cos(pitch);
    const distance = 1.06 * (near + Math.max(spanX / 2 / (tall * this.aspect), ((spanZ / 2) * Math.sin(pitch)) / tall));
    this.desired = {
      targetX: centerX, targetY: centerY, targetZ: centerZ, yaw: 0, pitch,
      distance: clamp(distance, this.limits.minDistance, this.limits.maxDistance),
    };
  }

  public focusWorld(x: number, y: number, z: number, zoomDistance?: number): void {
    this.stopCinematic();
    this.desired.targetX = clamp(x, this.minBoundX, this.maxBoundX);
    this.desired.targetY = y;
    this.desired.targetZ = clamp(z, this.minBoundZ, this.maxBoundZ);
    if (zoomDistance !== undefined) {
      this.desired.distance = clamp(zoomDistance, this.limits.minDistance, this.limits.maxDistance);
    }
  }

  public get right(): [number, number, number] {
    return this.getRightAxis();
  }

  public getRightAxis(): [number, number, number] {
    return [Math.cos(this.current.yaw), 0, -Math.sin(this.current.yaw)];
  }

  private panLocal(rightDelta: number, forwardDelta: number): void {
    const cosY = Math.cos(this.desired.yaw);
    const sinY = Math.sin(this.desired.yaw);
    const dx = cosY * rightDelta - sinY * forwardDelta;
    const dz = -sinY * rightDelta - cosY * forwardDelta;
    this.panWorld(dx, dz);
  }

  private panWorld(dx: number, dz: number): void {
    this.desired.targetX = clamp(this.desired.targetX + dx, this.minBoundX, this.maxBoundX);
    this.desired.targetZ = clamp(this.desired.targetZ + dz, this.minBoundZ, this.maxBoundZ);
  }

  public clientToNdc(clientX: number, clientY: number): [number, number] {
    const rect = this.canvas.getBoundingClientRect();
    const nx = ((clientX - rect.left) / Math.max(1, rect.width)) * 2 - 1;
    const ny = 1 - ((clientY - rect.top) / Math.max(1, rect.height)) * 2;
    return [nx, ny];
  }

  /** Unprojects screen coordinates to a world ray `(origin, unitDir)`. */
  public screenToRay(clientX: number, clientY: number): { origin: [number, number, number]; dir: [number, number, number] } {
    const [nx, ny] = this.clientToNdc(clientX, clientY);
    return this.ndcToRay(nx, ny);
  }

  /** Alias for `screenToRay(clientX, clientY)`. */
  public screenToWorldRay(clientX: number, clientY: number): { origin: [number, number, number]; dir: [number, number, number] } {
    return this.screenToRay(clientX, clientY);
  }

  public ndcToRay(ndcX: number, ndcY: number): { origin: [number, number, number]; dir: [number, number, number] } {
    const near = transformPoint(this.invViewProj, ndcX, ndcY, 0.0);
    const far = transformPoint(this.invViewProj, ndcX, ndcY, 1.0);
    const dx = far[0] - near[0];
    const dy = far[1] - near[1];
    const dz = far[2] - near[2];
    const len = Math.hypot(dx, dy, dz) || 1;
    return { origin: near, dir: [dx / len, dy / len, dz / len] };
  }

  /** Intersects a world ray against the 3D terrain heightfield (with y = 0 fallback). */
  public raycastGround(
    origin: [number, number, number],
    dir: [number, number, number],
  ): [number, number, number] | null {
    const ground = this.raycastHeights(origin, dir);
    const over = this.overhead?.(origin, dir) ?? null;
    if (!ground || !over) return over ?? ground;
    const far = (p: [number, number, number]): number => Math.hypot(p[0] - origin[0], p[1] - origin[1], p[2] - origin[2]);
    return far(over) <= far(ground) + 0.05 ? over : ground;
  }

  private raycastHeights(
    origin: [number, number, number],
    dir: [number, number, number],
  ): [number, number, number] | null {
    if (!this.heightSampler) {
      if (Math.abs(dir[1]) < 1e-4) return null;
      const t = -origin[1] / dir[1];
      if (t <= 0) return null;
      return [origin[0] + dir[0] * t, 0, origin[2] + dir[2] * t];
    }

    const maxDist = this.limits.pickDistance;
    const step = 2.0;
    let prevT = 0;
    for (let t = step; t <= maxDist; t += step) {
      const px = origin[0] + dir[0] * t;
      const py = origin[1] + dir[1] * t;
      const pz = origin[2] + dir[2] * t;
      const h = this.heightSampler(px, pz);
      if (py <= h) {
        let lo = prevT;
        let hi = t;
        for (let k = 0; k < 8; k++) {
          const mid = (lo + hi) * 0.5;
          const mx = origin[0] + dir[0] * mid;
          const my = origin[1] + dir[1] * mid;
          const mz = origin[2] + dir[2] * mid;
          if (my <= this.heightSampler(mx, mz)) hi = mid;
          else lo = mid;
        }
        const hitX = origin[0] + dir[0] * hi;
        const hitZ = origin[2] + dir[2] * hi;
        return [hitX, this.heightSampler(hitX, hitZ), hitZ];
      }
      prevT = t;
    }
    return null;
  }

  /** Returns the 4 viewport corners projected onto the ground for minimap frustum rendering. */
  public getGroundFrustumCorners(): Array<[number, number]> {
    const corners: Array<[number, number]> = [
      [-1, 1],
      [1, 1],
      [1, -1],
      [-1, -1],
    ];
    const out: Array<[number, number]> = [];
    for (const [nx, ny] of corners) {
      const ray = this.ndcToRay(nx, ny);
      const hit = this.raycastGround(ray.origin, ray.dir);
      if (hit) {
        out.push([hit[0], hit[2]]);
      } else {
        const t = Math.abs(ray.dir[1]) > 1e-3 ? -ray.origin[1] / ray.dir[1] : 220;
        const clampedT = clamp(t > 0 ? t : 220, 10, 320);
        out.push([ray.origin[0] + ray.dir[0] * clampedT, ray.origin[2] + ray.dir[2] * clampedT]);
      }
    }
    return out;
  }

  private advanceCinematic(safeDt: number): void {
    const wp = this.cinematicWaypoints[this.cinematicIndex];
    if (!wp || !this.cinematicStartPose) {
      this.stopCinematic();
      return;
    }

    const duration = Math.max(0.001, wp.duration);
    const hold = Math.max(0, wp.hold ?? 0);
    this.cinematicElapsed += safeDt;

    const travelT = smoothstep(this.cinematicElapsed / duration);
    const from = this.cinematicStartPose;

    this.desired.targetX = lerp(from.targetX, wp.targetX, travelT);
    this.desired.targetY = lerp(from.targetY, wp.targetY, travelT);
    this.desired.targetZ = lerp(from.targetZ, wp.targetZ, travelT);
    this.desired.yaw = lerpAngle(from.yaw, wp.yaw, travelT);
    this.desired.pitch = clamp(lerp(from.pitch, wp.pitch, travelT), this.limits.minPitch, this.limits.maxPitch);
    this.desired.distance = clamp(lerp(from.distance, wp.distance, travelT), this.limits.minDistance, this.limits.maxDistance);

    if (this.cinematicElapsed >= duration + hold) {
      this.cinematicElapsed = 0;
      this.cinematicStartPose = {
        targetX: wp.targetX,
        targetY: wp.targetY,
        targetZ: wp.targetZ,
        yaw: wp.yaw,
        pitch: clamp(wp.pitch, this.limits.minPitch, this.limits.maxPitch),
        distance: clamp(wp.distance, this.limits.minDistance, this.limits.maxDistance),
      };
      this.cinematicIndex++;
      if (this.cinematicIndex >= this.cinematicWaypoints.length) {
        if (this.cinematicLoop) {
          this.cinematicIndex = 0;
        } else {
          this.stopCinematic();
        }
      }
    }
  }

  public update(dt: number, aspect: number): void {
    const safeDt = Math.min(dt, 0.1);

    let forwardInput = 0;
    let rightInput = 0;
    let orbitInput = 0;
    let tiltInput = this.steerTilt;
    let zoomInput = this.steerZoom;

    if (this.inputMap) {
      if (this.inputMap.matchesAny('panUp', this.keys)) forwardInput += 1;
      if (this.inputMap.matchesAny('panDown', this.keys)) forwardInput -= 1;
      if (this.inputMap.matchesAny('panRight', this.keys)) rightInput += 1;
      if (this.inputMap.matchesAny('panLeft', this.keys)) rightInput -= 1;
      if (this.inputMap.matchesAny('orbitLeft', this.keys)) orbitInput -= 1;
      if (this.inputMap.matchesAny('orbitRight', this.keys)) orbitInput += 1;
      if (this.inputMap.matchesAny('tiltDown', this.keys)) tiltInput += 1;
      if (this.inputMap.matchesAny('tiltUp', this.keys)) tiltInput -= 1;
      if (this.inputMap.matchesAny('zoomIn', this.keys)) zoomInput += 1;
      if (this.inputMap.matchesAny('zoomOut', this.keys)) zoomInput -= 1;
    } else {
      if (this.keys.has('KeyW') || this.keys.has('ArrowUp')) forwardInput += 1;
      if (this.keys.has('KeyS') || this.keys.has('ArrowDown')) forwardInput -= 1;
      if (this.keys.has('KeyD') || this.keys.has('ArrowRight')) rightInput += 1;
      if (this.keys.has('KeyA') || this.keys.has('ArrowLeft')) rightInput -= 1;
      if (this.keys.has('KeyQ')) orbitInput -= 1;
      if (this.keys.has('KeyE')) orbitInput += 1;
    }

    const steering = this.steerRight !== 0 || this.steerForward !== 0 || this.steerOrbit !== 0;
    if (forwardInput !== 0 || rightInput !== 0 || orbitInput !== 0 || tiltInput !== 0 || zoomInput !== 0 || steering) {
      this.stopCinematic();
    }

    if (this.edgeScrollEnabled && this.dragMode === 'none' && this.pointerInBounds && !this.isCinematicActive()) {
      const margin = 1 - EDGE_SCROLL_THRESHOLD;
      if (this.pointerNdcX > EDGE_SCROLL_THRESHOLD) {
        rightInput += clamp((this.pointerNdcX - EDGE_SCROLL_THRESHOLD) / margin, 0, 1);
      } else if (this.pointerNdcX < -EDGE_SCROLL_THRESHOLD) {
        rightInput -= clamp((-EDGE_SCROLL_THRESHOLD - this.pointerNdcX) / margin, 0, 1);
      }
      if (this.pointerNdcY > EDGE_SCROLL_THRESHOLD) {
        forwardInput += clamp((this.pointerNdcY - EDGE_SCROLL_THRESHOLD) / margin, 0, 1);
      } else if (this.pointerNdcY < -EDGE_SCROLL_THRESHOLD) {
        forwardInput -= clamp((-EDGE_SCROLL_THRESHOLD - this.pointerNdcY) / margin, 0, 1);
      }
    }

    if (this.isCinematicActive()) {
      this.advanceCinematic(safeDt);
    } else {
      if (forwardInput !== 0 || rightInput !== 0) {
        const len = Math.hypot(forwardInput, rightInput);
        const speed = this.desired.distance * 0.72 * safeDt;
        this.panLocal((rightInput / len) * speed, (forwardInput / len) * speed);
      }

      // A stick pushed part of the way pans part of the speed, so this is not normalised.
      if (this.steerRight !== 0 || this.steerForward !== 0) {
        const speed = this.desired.distance * 0.72 * safeDt;
        this.panLocal(this.steerRight * speed, this.steerForward * speed);
      }

      orbitInput += this.steerOrbit;
      if (orbitInput !== 0) {
        this.desired.yaw += orbitInput * 1.45 * safeDt;
      }
      if (tiltInput !== 0) {
        this.desired.pitch = clamp(this.desired.pitch + tiltInput * 1.0 * safeDt, this.limits.minPitch, this.limits.maxPitch);
      }
      if (zoomInput !== 0) {
        const factor = Math.exp(-zoomInput * 1.5 * safeDt);
        this.desired.distance = clamp(this.desired.distance * factor, this.limits.minDistance, this.limits.maxDistance);
      }

      // Terrain-aware target elevation tracking
      if (this.heightSampler) {
        const groundY = this.heightSampler(this.desired.targetX, this.desired.targetZ);
        this.desired.targetY = lerp(this.desired.targetY, groundY + 1.5, 1 - Math.exp(-8 * safeDt));
      }
    }

    const alpha = 1 - Math.exp(-DAMPING * safeDt);
    this.current.targetX = lerp(this.current.targetX, this.desired.targetX, alpha);
    this.current.targetY = lerp(this.current.targetY, this.desired.targetY, alpha);
    this.current.targetZ = lerp(this.current.targetZ, this.desired.targetZ, alpha);
    this.current.yaw = lerp(this.current.yaw, this.desired.yaw, alpha);
    this.current.pitch = lerp(this.current.pitch, this.desired.pitch, alpha);
    this.current.distance = lerp(this.current.distance, this.desired.distance, alpha);

    // Quadratic trauma decay screen shake offset (applied non-destructively to render eye/target)
    let shakeRight = 0;
    let shakeUp = 0;
    let shakeForward = 0;
    if (this.trauma > 0.0001) {
      this.shakeClock += safeDt;
      const shake = this.trauma * this.trauma;
      const amp = shake * clamp(this.current.distance * 0.022, 0.45, 3.2) * this.limits.shakeScale;
      const t = this.shakeClock;
      shakeRight = (Math.sin(t * 47.3) * 0.65 + Math.cos(t * 83.1) * 0.35) * amp;
      shakeUp = (Math.cos(t * 53.7) * 0.65 + Math.sin(t * 97.4) * 0.35) * amp * 0.85;
      shakeForward = Math.sin(t * 39.1) * amp * 0.35;
      this.trauma = Math.max(0, this.trauma - this.limits.traumaDecayPerSec * safeDt);
    }

    this.aspect = aspect;
    this.compose(shakeRight, shakeUp, shakeForward);
  }

  /** Writes the eye and matrices for the current pose. */
  private compose(shakeRight: number, shakeUp: number, shakeForward: number): void {
    const cosP = Math.cos(this.current.pitch);
    const sinP = Math.sin(this.current.pitch);
    const sinY = Math.sin(this.current.yaw);
    const cosY = Math.cos(this.current.yaw);

    const shakeX = cosY * shakeRight - sinY * shakeForward;
    const shakeY = shakeUp;
    const shakeZ = -sinY * shakeRight - cosY * shakeForward;

    const targetX = this.current.targetX + shakeX * 0.55;
    const targetY = this.current.targetY + shakeY * 0.55;
    const targetZ = this.current.targetZ + shakeZ * 0.55;

    const eyeX = this.current.targetX + this.current.distance * cosP * sinY + shakeX;
    const eyeY = this.current.targetY + this.current.distance * sinP + shakeY;
    const eyeZ = this.current.targetZ + this.current.distance * cosP * cosY + shakeZ;

    this.eye[0] = eyeX;
    this.eye[1] = eyeY;
    this.eye[2] = eyeZ;

    perspectiveZO((this.limits.fovDegrees * Math.PI) / 180, this.aspect, this.limits.near, this.limits.far, this.projMat);
    lookAt(eyeX, eyeY, eyeZ, targetX, targetY, targetZ, this.viewMat);
    multiplyMat4(this.projMat, this.viewMat, this.viewProj);
    invertMat4(this.viewProj, this.invViewProj);
  }

  public destroy(): void {
    if (typeof window !== 'undefined') {
      window.removeEventListener('keydown', this.onKeyDownBound);
      window.removeEventListener('keyup', this.onKeyUpBound);
      window.removeEventListener('blur', this.onBlurBound);
    }
    this.canvas.removeEventListener('pointerdown', this.onPointerDownBound);
    this.canvas.removeEventListener('pointermove', this.onPointerMoveBound);
    this.canvas.removeEventListener('pointerup', this.onPointerUpBound);
    this.canvas.removeEventListener('pointercancel', this.onPointerUpBound);
    this.canvas.removeEventListener('pointerleave', this.onPointerLeaveBound);
    this.canvas.removeEventListener('wheel', this.onWheelBound);
  }
}
