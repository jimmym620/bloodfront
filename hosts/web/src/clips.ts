// Which animation clip a unit plays: canonical clip matching by name, and the per-unit choice of
// pose bank that `anim_bank` in `tactical.wgsl` makes on the GPU.

import type { GltfAnimationClip } from './gltf_pbr';
import { nameWords } from './parts';

/** In pose bank order. */
export const CANONICAL_CLIPS = ['idle', 'walk', 'fire', 'die'] as const;
export type CanonicalClip = (typeof CANONICAL_CLIPS)[number];

/** Units are spread over this many evenly spaced starting points in each clip. */
export const ANIM_PHASES = 4;
export const POSE_BANKS = CANONICAL_CLIPS.length * ANIM_PHASES;

/** Render unit flag bits (`engine/render/frame.blood`). */
const FLAG_FIRING = 16;
export const FLAG_MOVING = 32;
const ANIM_PHASE_SHIFT = 6;

/** Keywords per canonical clip, best match first. */
const CLIP_KEYWORDS: Record<CanonicalClip, string[]> = {
  idle: ['idle', 'stand', 'breathe', 'breath', 'rest'],
  walk: ['walk', 'jog', 'run', 'stride', 'march', 'crawl', 'swim', 'fly', 'move'],
  fire: ['fire', 'attack', 'shoot', 'strike', 'slash', 'bite', 'cast', 'ability'],
  die: ['die', 'death', 'dying', 'dead', 'fall', 'collapse', 'defeat', 'ragdoll'],
};

function keywordPattern(keyword: string): RegExp {
  const stem = keyword.replace(/e$/, '');
  return new RegExp(`^(${keyword}(s|d|ed|cycle|loop|anim)?|${stem}${stem.at(-1)}?ing)$`);
}

const CLIP_PATTERNS = CANONICAL_CLIPS.map((canonical) => ({
  canonical,
  patterns: CLIP_KEYWORDS[canonical].map(keywordPattern),
}));

/** Finds the clip that best fits each canonical name. No clip is used twice. */
export function matchCanonicalClips(clips: readonly Pick<GltfAnimationClip, 'name'>[]): Map<CanonicalClip, number> {
  const candidates = clips.flatMap((clip, index) => {
    const words = nameWords(clip.name);
    const hits = CLIP_PATTERNS.flatMap(({ canonical, patterns }) => {
      const rank = patterns.findIndex((p) => words.some((w) => p.test(w)));
      return rank >= 0 ? [{ canonical, rank }] : [];
    });
    return hits.map((hit) => ({
      ...hit,
      index,
      // Prefer mocap `_Loop` / `_Cycle` walk/idle clips (e.g. `Walk_Loop`, `Jog_Fwd_Loop`)
      // over bare physics `Walk` clips when both exist, while keeping exact canonical names first otherwise.
      loopedWalk: hit.canonical === 'walk' && words.some((w) => w === 'loop' || w === 'cycle'),
      exact: clip.name.toLowerCase() === hit.canonical,
      kinds: hits.length,
      words: words.length,
    }));
  });
  candidates.sort((a, b) =>
    Number(b.loopedWalk) - Number(a.loopedWalk)
      || Number(b.exact) - Number(a.exact)
      || a.kinds - b.kinds
      || a.rank - b.rank
      || a.words - b.words
      || a.index - b.index);

  const chosen = new Map<CanonicalClip, number>();
  const used = new Set<number>();
  for (const c of candidates) {
    if (chosen.has(c.canonical) || used.has(c.index)) continue;
    chosen.set(c.canonical, c.index);
    used.add(c.index);
  }
  return chosen;
}

/** Clip index for each of `[idle, walk, fire, die]`; clip 0 stands in for any that is missing. */
export function resolveCanonicalClipIndices(
  clips: readonly Pick<GltfAnimationClip, 'name'>[],
): [number, number, number, number] {
  const chosen = matchCanonicalClips(clips);
  return CANONICAL_CLIPS.map((c) => chosen.get(c) ?? 0) as [number, number, number, number];
}

/**
 * How a skeleton aims: 0 has no turret bone, 1 has one, 2 has one and no fire clip. With a turret bone a unit
 * keeps walking while it fires, as its turret and barrels then move by themselves.
 */
export type TurretMode = 0 | 1 | 2;

export function resolveTurretMode(asset: { turretNode?: number; animations: readonly Pick<GltfAnimationClip, 'name'>[] }): TurretMode {
  if (asset.turretNode === undefined) return 0;
  return matchCanonicalClips(asset.animations).has('fire') ? 1 : 2;
}

/** The clip slot (an index into `CANONICAL_CLIPS`) and phase bucket a unit is drawn with. */
export function selectUnitAnimation(
  flags: number,
  hpFrac: number,
  recoil: number,
  turretMode: TurretMode = 0,
): { clipSlot: number; phase: number } {
  const moving = (flags & FLAG_MOVING) !== 0;
  const firing = ((flags & FLAG_FIRING) !== 0 || recoil > 0.15) && turretMode < 2 && (turretMode === 0 || !moving);
  const clipSlot = hpFrac <= 0.01 ? 3 : firing ? 2 : moving ? 1 : 0;
  return { clipSlot, phase: (flags >> ANIM_PHASE_SHIFT) & (ANIM_PHASES - 1) };
}

/** The clip a unit is drawn with when none is pinned, and how far into it its phase bucket starts. */
export function resolveUnitClip(
  clips: readonly GltfAnimationClip[],
  flags: number,
  hpFrac: number,
  recoil: number,
  turretMode: TurretMode = 0,
): { clip: GltfAnimationClip; timeOffset: number } | null {
  const { clipSlot, phase } = selectUnitAnimation(flags, hpFrac, recoil, turretMode);
  const clip = clips[resolveCanonicalClipIndices(clips)[clipSlot]!];
  return clip ? { clip, timeOffset: (phase / ANIM_PHASES) * clip.duration } : null;
}
