export interface CameraPose {
  targetX: number;
  targetY: number;
  targetZ: number;
  yaw: number;
  pitch: number;
  distance: number;
}

const MIN_PITCH = 0.22; // ~12.6 deg above horizon
const MAX_PITCH = 1.42; // ~81.3 deg (nearly top-down)
const MIN_DISTANCE = 16;
const MAX_DISTANCE = 280;
const DAMPING = 14;

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/**
 * Right-handed perspective projection mapped to WebGPU NDC Z in [0, 1].
 */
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

  // up = (0, 1, 0), x = normalize(cross(up, z))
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

  // y = cross(z, x)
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
    const b0 = b[col * 4];
    const b1 = b[col * 4 + 1];
    const b2 = b[col * 4 + 2];
    const b3 = b[col * 4 + 3];
    out[col * 4] = a[0] * b0 + a[4] * b1 + a[8] * b2 + a[12] * b3;
    out[col * 4 + 1] = a[1] * b0 + a[5] * b1 + a[9] * b2 + a[13] * b3;
    out[col * 4 + 2] = a[2] * b0 + a[6] * b1 + a[10] * b2 + a[14] * b3;
    out[col * 4 + 3] = a[3] * b0 + a[7] * b1 + a[11] * b2 + a[15] * b3;
  }
}

export class TacticalCamera {
  private defaultPose: CameraPose = {
    targetX: 63,
    targetY: 4,
    targetZ: 63,
    yaw: -0.66, // dramatic 3/4 diagonal framing
    pitch: 0.62, // ~35.5 deg elevated tactical angle
    distance: 132,
  };

  private current: CameraPose = { ...this.defaultPose };
  private desired: CameraPose = { ...this.defaultPose };

  private minBoundX = -40;
  private maxBoundX = 166;
  private minBoundZ = -40;
  private maxBoundZ = 166;

  private readonly keys = new Set<string>();
  private dragMode: 'none' | 'pan' | 'orbit' = 'none';
  private lastPointerX = 0;
  private lastPointerY = 0;

  private readonly projMat = new Float32Array(16);
  private readonly viewMat = new Float32Array(16);
  public readonly viewProj = new Float32Array(16);
  public readonly eye = new Float32Array(3);

  private readonly canvas: HTMLCanvasElement;
  private readonly onKeyDownBound: (e: KeyboardEvent) => void;
  private readonly onKeyUpBound: (e: KeyboardEvent) => void;
  private readonly onBlurBound: () => void;
  private readonly onPointerDownBound: (e: PointerEvent) => void;
  private readonly onPointerMoveBound: (e: PointerEvent) => void;
  private readonly onPointerUpBound: (e: PointerEvent) => void;
  private readonly onWheelBound: (e: WheelEvent) => void;
  private readonly onContextMenuBound: (e: MouseEvent) => void;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;

    this.onKeyDownBound = (e) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      this.keys.add(e.code);
    };
    this.onKeyUpBound = (e) => {
      this.keys.delete(e.code);
    };
    this.onBlurBound = () => {
      this.keys.clear();
      this.dragMode = 'none';
    };
    this.onPointerDownBound = (e) => {
      if (e.button === 1) {
        e.preventDefault();
        this.dragMode = 'pan';
        this.lastPointerX = e.clientX;
        this.lastPointerY = e.clientY;
        this.canvas.setPointerCapture(e.pointerId);
      } else if (e.button === 2) {
        e.preventDefault();
        this.dragMode = 'orbit';
        this.lastPointerX = e.clientX;
        this.lastPointerY = e.clientY;
        this.canvas.setPointerCapture(e.pointerId);
      }
    };
    this.onPointerMoveBound = (e) => {
      if (this.dragMode === 'none') return;
      const dx = e.clientX - this.lastPointerX;
      const dy = e.clientY - this.lastPointerY;
      this.lastPointerX = e.clientX;
      this.lastPointerY = e.clientY;

      if (this.dragMode === 'orbit') {
        this.desired.yaw -= dx * 0.006;
        this.desired.pitch = clamp(this.desired.pitch + dy * 0.0055, MIN_PITCH, MAX_PITCH);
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
    this.onWheelBound = (e) => {
      e.preventDefault();
      const factor = Math.exp(e.deltaY * 0.0011);
      this.desired.distance = clamp(this.desired.distance * factor, MIN_DISTANCE, MAX_DISTANCE);
    };
    this.onContextMenuBound = (e) => {
      e.preventDefault();
    };

    window.addEventListener('keydown', this.onKeyDownBound);
    window.addEventListener('keyup', this.onKeyUpBound);
    window.addEventListener('blur', this.onBlurBound);
    canvas.addEventListener('pointerdown', this.onPointerDownBound);
    canvas.addEventListener('pointermove', this.onPointerMoveBound);
    canvas.addEventListener('pointerup', this.onPointerUpBound);
    canvas.addEventListener('pointercancel', this.onPointerUpBound);
    canvas.addEventListener('wheel', this.onWheelBound, { passive: false });
    canvas.addEventListener('contextmenu', this.onContextMenuBound);
  }

  public configureBounds(centerX: number, centerY: number, centerZ: number, span: number): void {
    const pad = span * 0.35;
    this.minBoundX = centerX - span * 0.5 - pad;
    this.maxBoundX = centerX + span * 0.5 + pad;
    this.minBoundZ = centerZ - span * 0.5 - pad;
    this.maxBoundZ = centerZ + span * 0.5 + pad;

    this.defaultPose = {
      targetX: centerX,
      targetY: centerY,
      targetZ: centerZ,
      yaw: -0.68,
      pitch: 0.62,
      distance: clamp(span * 1.04, 48, 220),
    };

    this.current = { ...this.defaultPose };
    this.desired = { ...this.defaultPose };
  }

  public reset(): void {
    this.desired = { ...this.defaultPose };
  }

  private panLocal(rightDelta: number, forwardDelta: number): void {
    // Camera eye sits at (+sin(yaw), +sin(pitch), +cos(yaw)) relative to target.
    // Screen-right in XZ plane is (+cos(yaw), -sin(yaw)).
    // Screen-forward (into screen) in XZ plane is (-sin(yaw), -cos(yaw)).
    const cosY = Math.cos(this.desired.yaw);
    const sinY = Math.sin(this.desired.yaw);

    const dx = cosY * rightDelta - sinY * forwardDelta;
    const dz = -sinY * rightDelta - cosY * forwardDelta;

    this.desired.targetX = clamp(this.desired.targetX + dx, this.minBoundX, this.maxBoundX);
    this.desired.targetZ = clamp(this.desired.targetZ + dz, this.minBoundZ, this.maxBoundZ);
  }

  public update(dt: number, aspect: number): void {
    const safeDt = Math.min(dt, 0.1);

    let forwardInput = 0;
    let rightInput = 0;
    let orbitInput = 0;

    if (this.keys.has('KeyW') || this.keys.has('ArrowUp')) forwardInput += 1;
    if (this.keys.has('KeyS') || this.keys.has('ArrowDown')) forwardInput -= 1;
    if (this.keys.has('KeyD') || this.keys.has('ArrowRight')) rightInput += 1;
    if (this.keys.has('KeyA') || this.keys.has('ArrowLeft')) rightInput -= 1;
    if (this.keys.has('KeyQ')) orbitInput -= 1;
    if (this.keys.has('KeyE')) orbitInput += 1;

    if (forwardInput !== 0 || rightInput !== 0) {
      const len = Math.hypot(forwardInput, rightInput);
      const speed = this.desired.distance * 0.72 * safeDt;
      this.panLocal((rightInput / len) * speed, (forwardInput / len) * speed);
    }

    if (orbitInput !== 0) {
      this.desired.yaw += orbitInput * 1.45 * safeDt;
    }

    const alpha = 1 - Math.exp(-DAMPING * safeDt);
    this.current.targetX = lerp(this.current.targetX, this.desired.targetX, alpha);
    this.current.targetY = lerp(this.current.targetY, this.desired.targetY, alpha);
    this.current.targetZ = lerp(this.current.targetZ, this.desired.targetZ, alpha);
    this.current.yaw = lerp(this.current.yaw, this.desired.yaw, alpha);
    this.current.pitch = lerp(this.current.pitch, this.desired.pitch, alpha);
    this.current.distance = lerp(this.current.distance, this.desired.distance, alpha);

    const cosP = Math.cos(this.current.pitch);
    const sinP = Math.sin(this.current.pitch);
    const sinY = Math.sin(this.current.yaw);
    const cosY = Math.cos(this.current.yaw);

    const eyeX = this.current.targetX + this.current.distance * cosP * sinY;
    const eyeY = this.current.targetY + this.current.distance * sinP;
    const eyeZ = this.current.targetZ + this.current.distance * cosP * cosY;

    this.eye[0] = eyeX;
    this.eye[1] = eyeY;
    this.eye[2] = eyeZ;

    perspectiveZO((42 * Math.PI) / 180, aspect, 0.5, 900, this.projMat);
    lookAt(
      eyeX,
      eyeY,
      eyeZ,
      this.current.targetX,
      this.current.targetY,
      this.current.targetZ,
      this.viewMat,
    );
    multiplyMat4(this.projMat, this.viewMat, this.viewProj);
  }

  public destroy(): void {
    window.removeEventListener('keydown', this.onKeyDownBound);
    window.removeEventListener('keyup', this.onKeyUpBound);
    window.removeEventListener('blur', this.onBlurBound);
    this.canvas.removeEventListener('pointerdown', this.onPointerDownBound);
    this.canvas.removeEventListener('pointermove', this.onPointerMoveBound);
    this.canvas.removeEventListener('pointerup', this.onPointerUpBound);
    this.canvas.removeEventListener('pointercancel', this.onPointerUpBound);
    this.canvas.removeEventListener('wheel', this.onWheelBound);
    this.canvas.removeEventListener('contextmenu', this.onContextMenuBound);
  }
}
