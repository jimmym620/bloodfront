// Models and textures a user brings into a map. The map must stay one file, so a glTF has to have
// its buffers and pictures inside it.

import { type MapFile } from './map_document';

const KINDS: Readonly<Record<string, MapFile['kind']>> = {
  glb: 'model', gltf: 'model', png: 'texture', jpg: 'texture', jpeg: 'texture', webp: 'texture', ktx2: 'texture',
};

export const ASSET_EXTENSIONS = Object.keys(KINDS).map((e) => `.${e}`);

function checkGltf(name: string, bytes: Uint8Array): void {
  let gltf: { buffers?: { uri?: string }[]; images?: { uri?: string }[] };
  try {
    gltf = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    throw new Error(`${name} is not a glTF file.`);
  }
  for (const { uri } of [...(gltf.buffers ?? []), ...(gltf.images ?? [])]) {
    if (uri !== undefined && !uri.startsWith('data:')) {
      throw new Error(`${name} needs the file "${uri}". Export it as .glb, which holds everything.`);
    }
  }
}

/** `stem`, or `stem-2`, `stem-3`, ... until none of `taken` has it. */
export function freeName(stem: string, taken: ReadonlySet<string>): string {
  let name = stem;
  for (let n = 2; taken.has(name); n++) name = `${stem}-${n}`;
  return name;
}

/** The file as an asset whose key is none of `taken`, or an error fit to show. */
export function readAsset(fileName: string, bytes: Uint8Array, taken: ReadonlySet<string>): MapFile {
  const dot = fileName.lastIndexOf('.');
  const extension = fileName.slice(dot + 1).toLowerCase();
  const kind = dot > 0 && Object.hasOwn(KINDS, extension) ? KINDS[extension]! : null;
  if (!kind) throw new Error(`${fileName} is not a model or a texture (${ASSET_EXTENSIONS.join(', ')}).`);
  if (extension === 'gltf') checkGltf(fileName, bytes);
  const name = fileName.slice(0, dot);
  return { key: freeName(name, taken), name, kind, bytes };
}
