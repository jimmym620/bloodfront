// What the editor needs of the game it edits. `createGame` returns something that has all of it; tests
// supply a stand-in. The document is the truth and the battle shows it: an edit makes a new document,
// and the host is told to go from the old one to the new.

import { type HeightRect } from './edits';
import { type MapDocument } from './map_document';

/** A model or a texture a map can name by its key. */
export interface MapAsset {
  key: string;
  name: string;
  kind: 'model' | 'texture';
  url: string;
}

export interface MapHost {
  /** What the game offers to every map; a map can bring more of its own in `MapDocument.assets`. */
  readonly mapAssets: readonly MapAsset[];
  /**
   * Replaces the battle with a map, standing at tick 0 and paused or running as it was. A file's text
   * is read first. Rejects with a `MapError` and leaves the battle alone if the map is refused.
   */
  loadMap(map: MapDocument | string): Promise<MapDocument>;
  /**
   * Brings a battle that shows `from` to show `to`, doing no more than what differs needs. The units
   * stand as the map says and the battle is at tick 0. Calls are carried out in order.
   */
  updateMap(from: MapDocument, to: MapDocument): Promise<void>;
  /** Heights alone, `values` row by row, for a stroke under way. `updateMap` afterwards finds nothing left to do for them. */
  setMapHeights(rect: HeightRect, values: Float32Array): Promise<void>;
  /** The running battle as a map: its rules, ground, water, decks, obstacles, units and structures. */
  saveMap(name: string): Promise<MapDocument>;
}
