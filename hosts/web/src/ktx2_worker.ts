// Runs `transcodeKtx2` off the main thread.

import { type TextureSupport, type TranscodedTexture, transcodeKtx2 } from './ktx2_transcode';

export interface Ktx2Request {
  id: number;
  bytes: Uint8Array;
  support: TextureSupport;
}

export type Ktx2Reply = { id: number; texture: TranscodedTexture } | { id: number; error: string };

const scope = globalThis as unknown as {
  onmessage: (event: MessageEvent<Ktx2Request>) => void;
  postMessage: (reply: Ktx2Reply, transfer: ArrayBuffer[]) => void;
};

scope.onmessage = async ({ data: { id, bytes, support } }) => {
  try {
    const texture = await transcodeKtx2(bytes, support);
    scope.postMessage({ id, texture }, texture.levels.map((level) => level.buffer));
  } catch (err) {
    scope.postMessage({ id, error: err instanceof Error ? err.message : String(err) }, []);
  }
};
