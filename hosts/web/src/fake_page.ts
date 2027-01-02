// Test support: a page with nothing on it but a canvas, over `FakeGpu`, so `createGame` can run
// headless. Frames advance only when `frames` is called.

import { FakeGpu } from './fake_gpu';

export function installFakePage() {
  const gpu = new FakeGpu();
  const installed = gpu.install();
  const page = Object.assign(new EventTarget(), { devicePixelRatio: 1 });
  const canvas = Object.assign(new EventTarget(), installed.canvas, {
    style: {},
    clientWidth: 320,
    clientHeight: 200,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 320, height: 200 }),
    setPointerCapture: () => {},
    hasPointerCapture: () => false,
    releasePointerCapture: () => {},
  }) as unknown as HTMLCanvasElement;
  const marquee = { classList: { toggle: () => false }, style: {} } as unknown as HTMLElement;

  let callbacks: ((nowMs: number) => void)[] = [];
  const globals: Record<string, unknown> = {
    window: page,
    requestAnimationFrame: (callback: (nowMs: number) => void) => callbacks.push(callback),
    cancelAnimationFrame: () => {
      callbacks = [];
    },
    HTMLInputElement: class {},
    HTMLTextAreaElement: class {},
  };
  const saved = Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  for (const [key, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  }

  let nowMs = performance.now();
  return {
    gpu,
    canvas,
    marquee,
    window: page,
    /** Draws `count` frames, 40 ms apart, and lets what they started finish. */
    async frames(count: number): Promise<void> {
      for (let i = 0; i < count; i++) {
        nowMs += 40;
        const due = callbacks;
        callbacks = [];
        for (const callback of due) callback(nowMs);
        await Promise.resolve();
      }
    },
    /** Whether the frame loop is still waiting for its next frame. */
    get running(): boolean {
      return callbacks.length > 0;
    },
    restore(): void {
      for (const [key, descriptor] of saved) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor);
        else delete (globalThis as Record<string, unknown>)[key];
      }
      installed.restore();
    },
  };
}
