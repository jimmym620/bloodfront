// KTX2 textures on the main thread: tells them apart and has a worker transcode them. The worker, and with it
// the transcoder, is only loaded when the first one is seen.

import type { TextureSupport, TranscodedTexture } from './ktx2_transcode';
import type { Ktx2Reply, Ktx2Request } from './ktx2_worker';

export const KTX2_MIME = 'image/ktx2';

const IDENTIFIER = [0xab, 0x4b, 0x54, 0x58, 0x20, 0x32, 0x30, 0xbb, 0x0d, 0x0a, 0x1a, 0x0a];

export function isKtx2(bytes: Uint8Array): boolean {
  return bytes.length >= 48 && IDENTIFIER.every((b, i) => bytes[i] === b);
}

export function ktx2Size(bytes: Uint8Array): { width: number; height: number } {
  const view = new DataView(bytes.buffer, bytes.byteOffset);
  return { width: view.getUint32(20, true), height: view.getUint32(24, true) };
}

/** Device features a texture can be transcoded to; ask for those the adapter has. */
export const TEXTURE_COMPRESSION_FEATURES = ['texture-compression-bc', 'texture-compression-astc', 'texture-compression-etc2'] as const;

let worker: (Worker & { ref?: () => void; unref?: () => void }) | null = null;
const pending = new Map<number, { resolve: (t: TranscodedTexture) => void; reject: (e: Error) => void }>();
let nextId = 0;

function settle(id: number): void {
  pending.delete(id);
  // Only Bun has these: an idle worker must not keep a script running
  if (pending.size === 0) worker?.unref?.();
}

function startWorker(): NonNullable<typeof worker> {
  const started = new Worker(new URL('./ktx2_worker.ts', import.meta.url), { type: 'module' });
  started.onmessage = ({ data }: MessageEvent<Ktx2Reply>) => {
    const waiting = pending.get(data.id);
    settle(data.id);
    if ('texture' in data) waiting?.resolve(data.texture);
    else waiting?.reject(new Error(data.error));
  };
  started.onerror = (event) => {
    for (const { reject } of pending.values()) reject(new Error(`KTX2 worker failed: ${event.message}`));
    pending.clear();
    started.terminate();
    worker = null;
  };
  return started;
}

export function transcodeInWorker(bytes: Uint8Array, features: { has(name: string): boolean }): Promise<TranscodedTexture> {
  const support: TextureSupport = {
    bc: features.has('texture-compression-bc'),
    astc: features.has('texture-compression-astc'),
    etc2: features.has('texture-compression-etc2'),
  };
  worker ??= startWorker();
  worker.ref?.();
  const id = nextId++;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    worker!.postMessage({ id, bytes, support } satisfies Ktx2Request);
  });
}
