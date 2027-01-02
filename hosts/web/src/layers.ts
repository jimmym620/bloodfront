/** What lies over and under the ground: the water the simulation knows of. */

export interface MapLayers {
  /** Height of the water's surface, or `null` when the simulation has none and the theme may draw its own. */
  water: number | null;
}

export const NO_LAYERS: MapLayers = { water: null };

/** Reads what `write_layers` of `engine/render/layers.blood` wrote. */
export function decodeLayers(floats: Float32Array): MapLayers {
  return { water: floats[0] === 1 ? floats[1]! : null };
}
