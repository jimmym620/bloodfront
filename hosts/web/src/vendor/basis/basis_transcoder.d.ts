/** What `ktx2_transcode.ts` uses of the Basis Universal transcoder's embind API. */
export interface Ktx2File {
  isValid(): boolean;
  isETC1S(): boolean;
  isUASTC(): boolean;
  getWidth(): number;
  getHeight(): number;
  getLevels(): number;
  getDFDChannelID0(): number;
  getDFDChannelID1(): number;
  startTranscoding(): boolean;
  getImageTranscodedSizeInBytes(level: number, layer: number, face: number, format: number): number;
  transcodeImage(dst: Uint8Array, level: number, layer: number, face: number, format: number, alphaForOpaque: number, channel0: number, channel1: number): number;
  close(): void;
  delete(): void;
}

export interface BasisModule {
  initializeBasis(): void;
  KTX2File: new (data: Uint8Array) => Ktx2File;
  transcoder_texture_format: Record<
    'cTFBC5_RG' | 'cTFBC7_RGBA' | 'cTFASTC_4x4_RGBA' | 'cTFETC2_RGBA' | 'cTFETC2_EAC_RG11' | 'cTFRGBA32',
    { value: number }
  >;
}

declare const BASIS: (options: { wasmBinary: ArrayBuffer }) => Promise<BasisModule>;
export default BASIS;
