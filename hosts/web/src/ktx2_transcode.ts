// KTX2 (`KHR_texture_basisu`) to what one GPU can sample, through the Basis Universal transcoder. Pure apart
// from loading it, and only `ktx2_worker.ts` runs it in the app, so that a large texture does not stall a frame.

// A static import: the worker is built as one file, and is itself only loaded when it is needed
import BASIS, { type BasisModule } from './vendor/basis/basis_transcoder.js';

/** Which block-compressed families the device was created with. */
export interface TextureSupport {
  bc: boolean;
  astc: boolean;
  etc2: boolean;
}

/** Without a colour space: the caller knows whether a slot holds colour. */
export type TranscodedFormat = 'bc5-rg-unorm' | 'bc7-rgba-unorm' | 'astc-4x4-unorm' | 'eac-rg11unorm' | 'etc2-rgba8unorm' | 'rgba8unorm';

export interface TranscodedTexture {
  format: TranscodedFormat;
  width: number;
  height: number;
  /** The file's mip levels, largest first. */
  levels: Uint8Array<ArrayBuffer>[];
}

// Channel ids of the KTX2 data format descriptor that mean "two channels": UASTC RRRG and RG, ETC1S RRR + GGG
const UASTC_RRRG = 5;
const UASTC_RG = 6;
const ETC1S_RRR = 3;
const ETC1S_GGG = 4;

let basis: Promise<BasisModule> | null = null;

function loadBasis(): Promise<BasisModule> {
  basis ??= (async () => {
    // Reached through the module graph, so bundlers ship it also when the engine is a dependency
    const response = await fetch(new URL('./vendor/basis/basis_transcoder.wasm', import.meta.url));
    if (!response.ok) throw new Error(`Basis transcoder: HTTP ${response.status}`);
    const module = await BASIS({ wasmBinary: await response.arrayBuffer() });
    module.initializeBasis();
    return module;
  })();
  // A failed fetch may work next time
  basis.catch(() => { basis = null; });
  return basis;
}

export async function transcodeKtx2(bytes: Uint8Array, support: TextureSupport): Promise<TranscodedTexture> {
  const module = await loadBasis();
  const file = new module.KTX2File(bytes);
  try {
    if (!file.isValid() || !(file.isETC1S() || file.isUASTC())) {
      throw new Error('Unsupported KTX2 texture: it has to hold Basis ETC1S or UASTC LDR data');
    }
    const width = file.getWidth();
    const height = file.getHeight();
    const channel0 = file.getDFDChannelID0();
    const twoChannel = file.isUASTC()
      ? channel0 === UASTC_RRRG || channel0 === UASTC_RG
      : channel0 === ETC1S_RRR && file.getDFDChannelID1() === ETC1S_GGG;
    // WebGPU only makes block-compressed textures whose sides are whole blocks
    const blocks = width % 4 === 0 && height % 4 === 0;
    const formats = module.transcoder_texture_format;
    const [format, target] = ((): [TranscodedFormat, { value: number }] => {
      if (blocks && twoChannel) {
        if (support.bc) return ['bc5-rg-unorm', formats.cTFBC5_RG];
        if (support.etc2) return ['eac-rg11unorm', formats.cTFETC2_EAC_RG11];
      } else if (blocks) {
        if (support.bc) return ['bc7-rgba-unorm', formats.cTFBC7_RGBA];
        if (support.astc) return ['astc-4x4-unorm', formats.cTFASTC_4x4_RGBA];
        if (support.etc2) return ['etc2-rgba8unorm', formats.cTFETC2_RGBA];
      }
      return ['rgba8unorm', formats.cTFRGBA32];
    })();

    // Where a two-channel file keeps Y; ETC1S always puts it in its alpha slice
    const second = file.isUASTC() && channel0 === UASTC_RG ? 1 : 3;
    const pickChannels = twoChannel && format !== 'rgba8unorm' && file.isUASTC();
    if (!file.startTranscoding()) throw new Error('KTX2 transcoding failed to start');
    const levels = Array.from({ length: file.getLevels() }, (_, level) => {
      const out = new Uint8Array(file.getImageTranscodedSizeInBytes(level, 0, 0, target.value));
      const ok = file.transcodeImage(out, level, 0, 0, target.value, 0, pickChannels ? 0 : -1, pickChannels ? second : -1);
      if (!ok) throw new Error(`KTX2 transcoding failed at mip level ${level}`);
      if (twoChannel && format === 'rgba8unorm') rebuildNormalZ(out, second);
      return out;
    });
    return { format, width, height, levels };
  } finally {
    file.close();
    file.delete();
  }
}

/** Turns decoded two-channel normals back into the XYZ a glTF normal map holds. */
function rebuildNormalZ(rgba: Uint8Array, second: number): void {
  for (let i = 0; i < rgba.length; i += 4) {
    const y = rgba[i + second]!;
    const nx = (rgba[i]! / 255) * 2 - 1;
    const ny = (y / 255) * 2 - 1;
    rgba[i + 1] = y;
    rgba[i + 2] = Math.round((Math.sqrt(Math.max(1 - nx * nx - ny * ny, 0)) * 0.5 + 0.5) * 255);
    rgba[i + 3] = 255;
  }
}
