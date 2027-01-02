// Which vertices of a glTF model turn with the aim and recoil: the part id in slot 8 of every vertex, which
// `aim_part_local` and `unit_fs` in `tactical.wgsl` read. Rigid models name objects, skeletons name bones.

import type { PbrMeshAsset } from './gltf_pbr';

export const PART_TURRET = 2;
export const PART_BARREL = 3;

const PART_IDS: Readonly<Record<string, number>> = { hull: 0, dark: 1, emissive: 1.25, turret: PART_TURRET, weapon: PART_BARREL };
const BARREL_BONES: ReadonlySet<string> = new Set(['barrel', 'weapon', 'gun', 'cannon']);
const VERTEX_FLOATS = 9;
/** How far a barrel recoils, as a share of its length, unless the model says so itself. */
const RECOIL_SHARE = 0.2;

/** Splits `Armature|SwordAttack_01` into `armature`, `sword`, `attack`, so `soldier` never matches `die`. */
export function nameWords(name: string): string[] {
  return name.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z]+/).filter(Boolean);
}

/**
 * Part id for a glTF object called `..part_<kind>..` (`tank_lod0_part_emissive`, `part_turret.001`), taken
 * from its node name or else its mesh name. Any other name is part 0. On a skinned object `part_turret` and
 * `part_weapon` are labels only, because its bones say what aims.
 */
export function partIdForName(nodeName: string | undefined, meshName: string | undefined, skinned = false): number {
  for (const name of [nodeName, meshName]) {
    const kind = /(?:^|[^a-z0-9])part_(hull|dark|emissive|turret|weapon)(?![a-z0-9])/i.exec(name ?? '')?.[1];
    if (kind === undefined) continue;
    const id = PART_IDS[kind.toLowerCase()]!;
    return skinned && id >= PART_TURRET ? 0 : id;
  }
  return 0;
}

/** The name `partIdForName` reads as part id `id`. */
export function partName(id: number): string {
  const kind = id >= PART_BARREL ? 'weapon' : Object.keys(PART_IDS).find((k) => PART_IDS[k] === id) ?? 'hull';
  return `part_${kind}`;
}

/** One vertex of a mesh the GPU skins: the 9 of `PbrMeshAsset.vertices`, 4 joints, 4 weights and how much it follows the ground under it. */
export const SKINNED_UNIT_VERTEX_FLOATS = 18;

export function isGpuSkinnable(asset: PbrMeshAsset): boolean {
  return Boolean(asset.skins[0]?.joints.length && asset.skinning?.joints.length && asset.skinning.weights.length);
}

/** Part id of a barrel that recoils by `travel` in the space it is drawn in. 3 itself means the default 0.45. */
export function barrelPartId(travel: number): number {
  return PART_BARREL + Math.min(Math.max(travel, 1e-4), 0.9);
}

/**
 * Sets how far the barrels of a parsed model recoil: `authored` in the model's own units, or a fifth of the
 * length of its barrels, all of them together.
 */
export function setRecoilTravel(asset: PbrMeshAsset, authored: number | undefined): void {
  const { vertices, normScale } = asset;
  if (!normScale) return;
  let [back, front] = [Infinity, -Infinity];
  for (let o = 0; o < vertices.length; o += VERTEX_FLOATS) {
    if (vertices[o + 8]! < PART_BARREL) continue;
    back = Math.min(back, vertices[o + 2]!);
    front = Math.max(front, vertices[o + 2]!);
  }
  if (front < back) return;
  asset.recoilTravel = authored ?? (front - back) * normScale[2] * RECOIL_SHARE;
  const id = barrelPartId(asset.recoilTravel / (isGpuSkinnable(asset) ? Math.max(...normScale) : normScale[2]));
  for (let o = 8; o < vertices.length; o += VERTEX_FLOATS) if (vertices[o]! >= PART_BARREL) vertices[o] = id;
}

/**
 * Finds the bone called `turret`, and marks the vertices that follow it or a bone below it as turret, or as
 * barrel below a bone called `barrel`, `weapon`, `gun` or `cannon`. A vertex follows the bone it weighs most on.
 */
export function markAimedBones(asset: PbrMeshAsset, nodeNames: readonly (string | undefined)[]): void {
  const joints = asset.skins[0]?.joints;
  const { skinning, hierarchy } = asset;
  if (!joints || !skinning || !hierarchy) return;
  const named = (node: number, wanted: (word: string) => boolean): boolean => nameWords(nodeNames[node] ?? '').some(wanted);
  const turretNode = Array.from(hierarchy.topoOrder).find((node) => joints.includes(node) && named(node, (w) => w === 'turret'));
  if (turretNode === undefined) return;
  asset.turretNode = turretNode;

  const partOfNode = new Map([[turretNode, PART_TURRET]]);
  for (const node of hierarchy.topoOrder) {
    const parentPart = partOfNode.get(hierarchy.parents[node]!);
    if (parentPart !== undefined) partOfNode.set(node, named(node, (w) => BARREL_BONES.has(w)) ? PART_BARREL : parentPart);
  }
  for (let v = 0; v * VERTEX_FLOATS < asset.vertices.length; v++) {
    let heaviest = v * 4;
    for (let k = v * 4 + 1; k < v * 4 + 4; k++) if (skinning.weights[k]! > skinning.weights[heaviest]!) heaviest = k;
    const part = partOfNode.get(joints[skinning.joints[heaviest]!]!);
    if (part !== undefined) asset.vertices[v * VERTEX_FLOATS + 8] = part;
  }
}
