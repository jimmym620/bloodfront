// What the viewer's own pointer does: drag the view, call a strike, follow a unit. Also the switches for
// sound and for what the units see.

import { type Game, unitSlotTag } from '../../../../hosts/web/src/sdk';
import { need } from './dom';

/** Commands of `rules.blood`. */
export const BLOW_BRIDGE = 1;
const STRIKE = 2;

/** Floats of a unit in `latestFrame.units`, and the one that holds its flags. */
const UNIT_FLOATS = 22;
const FLAGS = 15;
/** A pointer that moved less than this many pixels clicked, and did not drag. */
const SLOP = 6;
const TAP_MS = 450;
const ORBIT_PER_PIXEL = 0.006;
const TILT_PER_PIXEL = 0.0055;
/** Following a unit brings the camera at least this close, in metres. */
const FOLLOW_DISTANCE = 42;
/** Further than this in one frame and the slot has a new owner. */
const JUMP = 18;

const SOUNDS = ['cannon', 'rifle', 'howitzer', 'blast', 'deflect', 'impact'] as const;

type ClickMode = 'strike' | 'follow';

interface Press {
  id: number;
  button: number;
  x: number;
  y: number;
  lastX: number;
  lastY: number;
  at: number;
  dragged: boolean;
}

/** Wires the pointer and the tools above the bar. `takeOver` ends the show's own camera. */
export function wireTools(game: Game, takeOver: () => void): { update: (dt: number) => void; stopFollowing: () => void } {
  const { canvas, camera, sim } = game;
  const modes = Array.from(need('click-mode').querySelectorAll<HTMLButtonElement>('[data-click]'));
  const xray = need<HTMLButtonElement>('xray');
  const sound = need<HTMLButtonElement>('sound');
  const fingerprint = need('fingerprint');
  const help = need('help-click');

  let mode: ClickMode = 'strike';
  let press: Press | null = null;
  const fingers = new Set<number>();
  /** Slot tag of the unit followed, 0 for none, and where it was. */
  let followed = 0;
  let lastX = 0;
  let lastZ = 0;
  /** The viewer chose how close to be. */
  let zoomed = false;

  const stopFollowing = (): void => {
    if (followed === 0) return;
    followed = 0;
    void game.select([]);
  };

  const setMode = (next: ClickMode): void => {
    mode = next;
    for (const button of modes) button.setAttribute('aria-pressed', String(button.dataset.click === next));
    canvas.style.cursor = next === 'strike' ? 'crosshair' : 'pointer';
    help.textContent = next === 'strike' ? 'Click the ground to shell it.' : 'Click a unit to follow it.';
    if (next === 'strike') stopFollowing();
  };

  const click = async (x: number, y: number): Promise<void> => {
    const ray = camera.screenToRay(x, y);
    if (mode === 'strike') {
      const ground = camera.raycastGround(ray.origin, ray.dir);
      if (ground) await sim.gameCommandFor(0, [], STRIKE, 0n, ground[0], ground[2]);
      return;
    }
    const id = await sim.hoverUnit(ray.origin, ray.dir);
    if (id === 0n) return stopFollowing();
    takeOver();
    followed = Number(id & 0xffffffffn) + 1;
    lastX = Number.NaN;
    zoomed = false;
    // What it sees is what the X-ray view shows; only Azure's units can be selected.
    void game.select([id]);
  };

  /** Where the unit followed is drawn this frame, or `null` once it is dead. */
  const locate = (): { x: number; y: number; z: number } | null => {
    const { units, unitCount } = sim.latestFrame;
    for (let i = 0; i < unitCount; i++) {
      const at = i * UNIT_FLOATS;
      if (unitSlotTag(units[at + FLAGS] ?? 0) !== followed) continue;
      const view = game.interpolator.packView(game.interpolator.alpha(performance.now(), game.paused));
      const [x = 0, y = 0, z = 0] = game.interpolator.sampleUnit(units, at, view);
      if (Math.hypot(x - lastX, z - lastZ) > JUMP) return null;
      lastX = x;
      lastZ = z;
      return { x, y, z };
    }
    return null;
  };

  const update = (dt: number): void => {
    if (xray.getAttribute('aria-pressed') === 'true') {
      fingerprint.textContent = `Tick ${sim.tick.toLocaleString('en')}, fingerprint ${sim.stateHash.toString(16).padStart(16, '0')}`;
    }
    if (followed === 0) return;
    const unit = locate();
    if (!unit) return stopFollowing();
    const pose = camera.getPose();
    const k = 1 - Math.exp(-5 * dt);
    camera.setPose({
      targetX: pose.targetX + (unit.x - pose.targetX) * k,
      targetY: pose.targetY + (unit.y + 1.5 - pose.targetY) * k,
      targetZ: pose.targetZ + (unit.z - pose.targetZ) * k,
      distance: pose.distance > FOLLOW_DISTANCE && !zoomed ? pose.distance + (FOLLOW_DISTANCE - pose.distance) * k : pose.distance,
    });
  };

  // The engine's own listeners select and give orders, which a show has no use for.
  game.on({ onPointerDown: () => true, onPointerUp: () => true });

  canvas.addEventListener('pointerdown', (e) => {
    // The engine turns taps into mouse clicks of its own, and taps are handled below.
    if (!e.isTrusted || e.pointerType === 'touch' || press || e.button === 1 || e.altKey) return;
    press = { id: e.pointerId, button: e.button, x: e.clientX, y: e.clientY, lastX: e.clientX, lastY: e.clientY, at: e.timeStamp, dragged: false };
    canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!press || e.pointerId !== press.id) return;
    if (!press.dragged) {
      if (Math.hypot(e.clientX - press.x, e.clientY - press.y) < SLOP) return;
      press.dragged = true;
      takeOver();
    }
    const turning = press.button === 2;
    if (turning) {
      const pose = camera.getPose();
      camera.setPose({ yaw: pose.yaw - (e.clientX - press.lastX) * ORBIT_PER_PIXEL, pitch: pose.pitch + (e.clientY - press.lastY) * TILT_PER_PIXEL });
    } else {
      stopFollowing();
      camera.gesture(press.lastX, press.lastY, e.clientX, e.clientY);
    }
    press.lastX = e.clientX;
    press.lastY = e.clientY;
  });
  const release = (e: PointerEvent): void => {
    if (!press || e.pointerId !== press.id) return;
    const { button, dragged } = press;
    press = null;
    if (canvas.hasPointerCapture(e.pointerId)) canvas.releasePointerCapture(e.pointerId);
    if (e.type === 'pointerup' && button === 0 && !dragged) void click(e.clientX, e.clientY);
  };
  canvas.addEventListener('pointerup', release);
  canvas.addEventListener('pointercancel', release);

  // Fingers drag, turn and zoom through the engine, which keeps their events from the canvas. Here
  // only a tap counts, and that anything else moves the view.
  let tap: Press | null = null;
  window.addEventListener('pointerdown', (e) => {
    if (e.pointerType !== 'touch' || e.target !== canvas) return;
    fingers.add(e.pointerId);
    tap = fingers.size > 1 ? null : { id: e.pointerId, button: 0, x: e.clientX, y: e.clientY, lastX: 0, lastY: 0, at: e.timeStamp, dragged: false };
    if (!tap) takeOver();
  }, { capture: true });
  window.addEventListener('pointermove', (e) => {
    if (!tap || e.pointerId !== tap.id || Math.hypot(e.clientX - tap.x, e.clientY - tap.y) < SLOP * 2) return;
    tap = null;
    takeOver();
    stopFollowing();
  }, { capture: true });
  const lift = (e: PointerEvent): void => {
    if (!fingers.delete(e.pointerId) || !tap || e.pointerId !== tap.id) return;
    const { x, y, at } = tap;
    tap = null;
    if (e.type === 'pointerup' && e.timeStamp - at < TAP_MS) void click(x, y);
  };
  window.addEventListener('pointerup', lift, { capture: true });
  window.addEventListener('pointercancel', lift, { capture: true });

  canvas.addEventListener('wheel', () => {
    zoomed = true;
    takeOver();
  }, { passive: true });

  for (const button of modes) button.addEventListener('click', () => setMode(button.dataset.click as ClickMode));
  xray.addEventListener('click', () => {
    const on = xray.getAttribute('aria-pressed') !== 'true';
    xray.setAttribute('aria-pressed', String(on));
    fingerprint.hidden = !on;
    game.setLos(on);
    game.setOrderLines(on);
  });

  game.audio.setMuted(true);
  SOUNDS.forEach((name, kind) => void game.audio.loadExternalClip(kind, `assets/sounds/${name}.mp3`));
  sound.addEventListener('click', () => {
    const on = game.audio.isMuted();
    game.audio.unlock(sim);
    game.audio.setMuted(!on);
    sound.setAttribute('aria-pressed', String(on));
  });

  setMode('strike');
  return { update, stopFollowing };
}
