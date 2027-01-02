/** What lies over and under the ground: the water the simulation knows of, and its bridges and tunnels. */

type Vec3 = readonly [number, number, number];

/** Where the columns under a bridge stand, as `Piers` of `engine/ground/deck.blood` lays them out. */
export interface MapPiers {
  /** Rows along the bridge: the first `first` metres from `from`, each next one `spacing` further. */
  rows: number;
  first: number;
  spacing: number;
  /** Columns in a row, the outer two `reach` metres to either side of the middle. */
  columns: number;
  reach: number;
  /** A column's size across the bridge, and along it. */
  width: number;
  depth: number;
}

/** A bridge or tunnel, as `Deck` of `engine/ground/deck.blood`. */
export interface MapDeck {
  from: Vec3;
  to: Vec3;
  width: number;
  thickness: number;
  /** Clear height inside a tunnel; 0 for a bridge. */
  headroom: number;
  /** The game's own mesh (see `decks.ts`), or 0 for the built-in one. */
  mesh: number;
  /** False once it has been destroyed. */
  standing: boolean;
  /** Whether `from` and `to` meet the ground, rather than another deck. */
  open: readonly [boolean, boolean];
  /** No rows for a tunnel. */
  piers: MapPiers;
}

export interface MapLayers {
  /** Height of the water's surface, or `null` when the simulation has none and the theme may draw its own. */
  water: number | null;
  /** The deck of level `n` is `decks[n - 1]`; level 0 is the ground. */
  decks: readonly MapDeck[];
}

export const NO_LAYERS: MapLayers = { water: null, decks: [] };

const HEAD_FLOATS = 3;
const DECK_FLOATS = 19;

/** Reads what `write_layers` of `engine/render/layers.blood` wrote. */
export function decodeLayers(floats: Float32Array): MapLayers {
  const decks: MapDeck[] = [];
  for (let k = 0; k < (floats[2] ?? 0); k++) {
    const f = Array.from(floats.subarray(HEAD_FLOATS + k * DECK_FLOATS, HEAD_FLOATS + (k + 1) * DECK_FLOATS));
    if (f.length < DECK_FLOATS) break;
    decks.push({
      from: [f[0]!, f[1]!, f[2]!],
      to: [f[3]!, f[4]!, f[5]!],
      width: f[6]!,
      thickness: f[7]!,
      headroom: f[8]!,
      mesh: f[9]!,
      standing: f[10] === 1,
      open: [(f[11]! & 1) !== 0, (f[11]! & 2) !== 0],
      piers: { rows: f[12]!, first: f[13]!, spacing: f[14]!, columns: f[15]!, reach: f[16]!, width: f[17]!, depth: f[18]! },
    });
  }
  return { water: floats[0] === 1 ? floats[1]! : null, decks };
}
