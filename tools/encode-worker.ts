/** Runs one `encodeKtx2` on a thread of its own: the encoder's WebAssembly has none. */

import { type TextureKind, encodeKtx2 } from './compress-glb';

export interface EncodeRequest {
  rgba: Uint8Array;
  width: number;
  height: number;
  kind: TextureKind;
}

export type EncodeReply = { bytes: Uint8Array } | { error: string };

declare const self: Worker;

self.onmessage = async ({ data }: MessageEvent<EncodeRequest>) => {
  try {
    self.postMessage({ bytes: await encodeKtx2(data.rgba, data.width, data.height, data.kind) } satisfies EncodeReply);
  } catch (err) {
    self.postMessage({ error: err instanceof Error ? err.message : String(err) } satisfies EncodeReply);
  }
};
