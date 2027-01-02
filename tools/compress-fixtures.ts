/** Textured models made on the spot, for the compression tests and the GPU smoke test. */

import sharp from 'sharp';
import { type PbrMaterialData, parseGlbPbrAsset } from '../hosts/web/src/gltf_pbr';
import { exportRiggedGlb, generateRiggedPresetGlb } from '../hosts/web/src/rigging';

export const SIDE = 128;
export type Texel = (x: number, y: number) => [number, number, number, number];

export function pixels(texel: Texel, side = SIDE): Uint8Array {
  const out = new Uint8Array(side * side * 4);
  for (let y = 0; y < side; y++) for (let x = 0; x < side; x++) out.set(texel(x, y), (y * side + x) * 4);
  return out;
}

/** Soft colour bands, with the left half marked as team colour in alpha. */
export const albedo: Texel = (x, y) => [60 + x, 90 + (y >> 1), 160, x < SIDE / 2 ? 255 : 0];
/** Rounded bumps as unit-length tangent-space normals. */
export const bumps: Texel = (x, y) => {
  const nx = 0.5 * Math.sin((x / SIDE) * Math.PI * 4);
  const ny = 0.5 * Math.sin((y / SIDE) * Math.PI * 4);
  const nz = Math.sqrt(1 - nx * nx - ny * ny);
  const byte = (v: number): number => Math.round((v * 0.5 + 0.5) * 255);
  return [byte(nx), byte(ny), byte(nz), 255];
};
export const roughness: Texel = (x) => [255, 40 + x, 220, 255];

export async function png(texel: Texel, side = SIDE): Promise<Uint8Array> {
  return new Uint8Array(await sharp(pixels(texel, side), { raw: { width: side, height: side, channels: 4 } }).png().toBuffer());
}

async function textured(material: PbrMaterialData): Promise<PbrMaterialData> {
  return {
    ...material,
    metallicFactor: 1,
    roughnessFactor: 1,
    albedoImageBytes: await png(albedo),
    albedoMimeType: 'image/png',
    normalImageBytes: await png(bumps),
    normalMimeType: 'image/png',
    metallicRoughnessImageBytes: await png(roughness),
    metallicRoughnessMimeType: 'image/png',
    teamColor: 'alpha',
  };
}

/** A preset unit whose box faces each show all of its albedo, normal and roughness maps. */
export async function fixture(preset: 'humanoid' | 'tank', animated: boolean): Promise<Uint8Array> {
  const asset = parseGlbPbrAsset(Uint8Array.from(generateRiggedPresetGlb(preset)).buffer);
  const material = await textured(asset.material);
  const rigid = animated ? {} : { skins: [], skinning: undefined, animations: [] };
  return exportRiggedGlb({ ...asset, ...rigid, material, submeshes: asset.submeshes?.map((s) => ({ ...s, material })) });
}

/** A two-channel normal map as UASTC holds it: X in red, green and blue, Y in alpha. */
export const bumpsTwoChannel: Texel = (x, y) => {
  const [nx, ny] = bumps(x, y);
  return [nx, nx, nx, ny];
};

/** Says about a UASTC file of `bumpsTwoChannel` what other encoders say: RRRG, in the data format descriptor. */
export function markTwoChannel(ktx2: Uint8Array): Uint8Array {
  ktx2[new DataView(ktx2.buffer, ktx2.byteOffset).getUint32(48, true) + 31] = 5;
  return ktx2;
}
