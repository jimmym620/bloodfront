// Shows a map document in a running game: the `MapHost` of `createGame`. The simulation is given the
// battle as a map file's text; paint, ground layers, sky, weather and props are only drawn, here.

import type { AssetManager } from './assets';
import { GroundPaint, type GroundLayer } from './ground_paint';
import { type HeightRect, same, setHeights } from './map_editor/edits';
import { changedParts } from './map_editor/history';
import { type MapDocument, type MapObject, type MapTerrain } from './map_editor/map_document';
import { decodeMap, encodeMap, MapError } from './map_editor/map_file';
import type { MapAsset, MapHost } from './map_editor/map_host';
import type { StaticPropInstance, WebGpuRenderer } from './renderer';
import type { SimClient } from './sim_client';
import type { Weather } from './weather';

/** Static prop mesh ids of the models that maps name, above those of the engine's deck meshes. */
export const MAP_MESH_BASE = 0x5000_0000;

export interface MapHostParts {
  sim: Pick<SimClient, 'loadMap' | 'setHeights' | 'writeMap' | 'tick'>;
  renderer: Pick<
    WebGpuRenderer,
    | 'groundPaint' | 'registerStaticPropPbrAsset' | 'setMapProps'
    | 'setTimeOfDay' | 'getTimeOfDay' | 'setWeather' | 'getWeather' | 'setWind'
  >;
  assets: Pick<AssetManager, 'acquireMesh' | 'release'>;
  mapAssets: readonly MapAsset[];
  /** Whether the battle may be replaced now; tells the player when not. */
  allow: () => boolean;
  /** Heights changed in the standing battle, which the next frame is to show. */
  onBrushed: () => void;
}

export interface GameMapHost extends MapHost {
  /** Someone else replaced the battle: the next `updateMap` loads all of it. */
  forget(): void;
  /** Puts the picture back as it was before the first map, as when the game's own scenario starts again. */
  clear(): void;
}

interface Model {
  id: number;
  source: string | Uint8Array;
  /** Its colour, where it has one material and no picture: such a mesh is drawn in the instance's colours. */
  color?: [number, number, number];
}

const solid = (doc: MapDocument): readonly MapObject[] => doc.objects.filter((o) => o.kind !== 'prop');

/** Whether an end of a bridge or tunnel lies in or beside `rect`: ends sit on the ground as it was loaded. */
function touchesDeck(doc: MapDocument, { x0, z0, x1, z1 }: HeightRect): boolean {
  const { cellSize, originX, originZ } = doc.terrain;
  const inside = ([x, , z]: readonly [number, number, number]): boolean => {
    const [gx, gz] = [(x - originX) / cellSize, (z - originZ) / cellSize];
    return gx > x0 - 2 && gx < x1 + 1 && gz > z0 - 2 && gz < z1 + 1;
  };
  return doc.objects.some((o) => 'from' in o && (inside(o.from) || inside(o.to)));
}

function heightAt({ width, depth, cellSize, originX, originZ, heights }: MapTerrain, x: number, z: number): number {
  const gx = Math.min(width - 1, Math.max(0, (x - originX) / cellSize));
  const gz = Math.min(depth - 1, Math.max(0, (z - originZ) / cellSize));
  const [ix, iz] = [Math.min(width - 2, Math.floor(gx)), Math.min(depth - 2, Math.floor(gz))];
  const [fx, fz, at] = [gx - ix, gz - iz, iz * width + ix];
  const near = heights[at]! + (heights[at + 1]! - heights[at]!) * fx;
  const far = heights[at + width]! + (heights[at + width + 1]! - heights[at + width]!) * fx;
  return near + (far - near) * fz;
}

function cut({ width, heights }: MapTerrain, { x0, z0, x1, z1 }: HeightRect): Float32Array {
  const out = new Float32Array((x1 - x0) * (z1 - z0));
  for (let z = z0; z < z1; z++) out.set(heights.subarray(z * width + x0, z * width + x1), (z - z0) * (x1 - x0));
  return out;
}

export function createMapHost({ sim, renderer, assets, mapAssets, allow, onBrushed }: MapHostParts): GameMapHost {
  const ground = renderer.groundPaint;
  /** What the battle shows, or `null` when it is not a map this loaded. */
  let shown: MapDocument | null = null;
  /** Set when heights were brushed by a bridge or tunnel, which only a load puts back on the ground. */
  let unsettled = false;
  /** The game's own paint and sky, while a map's are shown instead. */
  let own: { paint: Uint8Array | null; hours: number | null; weather: Weather } | null = null;
  /** The game's ground layers while a map's own stand in for them. */
  let gameLayers: readonly GroundLayer[] | null = null;
  const models = new Map<string, Model>();

  // Calls run one after another. An update not yet started takes on the changes that follow it.
  let queue: Promise<unknown> = Promise.resolve();
  let waiting: { to: MapDocument; done: Promise<void> } | null = null;
  const enqueue = <T>(run: () => Promise<T>): Promise<T> => {
    waiting = null;
    const done = queue.then(run);
    queue = done.catch(() => {});
    return done;
  };
  const mayReplace = (): void => {
    if (!allow()) throw new Error('The battle may not change during a lockstep match.');
  };

  const loadModel = async (doc: MapDocument, key: string): Promise<void> => {
    const source = doc.assets?.find((a) => a.kind === 'model' && a.key === key)?.bytes
      ?? mapAssets.find((a) => a.kind === 'model' && a.key === key)?.url;
    if (source === undefined) {
      console.warn(`[Bloodfront] The map names a model \`${key}\` that neither it nor the game has.`);
      return;
    }
    const had = models.get(key);
    if (had && same(had.source, source)) return;
    const id = had?.id ?? MAP_MESH_BASE + models.size;
    const model: Model = { id, source };
    models.set(key, model);
    const url = typeof source === 'string' ? source : URL.createObjectURL(new Blob([source.slice()]));
    try {
      const mesh = await assets.acquireMesh(url, 0);
      if (!mesh.material.albedoImageBytes && (mesh.submeshes?.length ?? 0) <= 1) {
        const [r, g, b] = mesh.material.baseColorFactor;
        model.color = [r, g, b];
      }
      await renderer.registerStaticPropPbrAsset(id, mesh);
    } catch (err) {
      console.warn(`[Bloodfront] Model \`${key}\` of the map could not be loaded.`, err);
    } finally {
      assets.release(url, 'mesh');
      if (typeof source !== 'string') URL.revokeObjectURL(url);
    }
  };

  const loadModels = async (doc: MapDocument): Promise<void> => {
    const keys = new Set<string>();
    for (const o of doc.objects) if ((o.kind === 'prop' || 'from' in o) && o.model !== null) keys.add(o.model);
    await Promise.all(Array.from(keys, (key) => loadModel(doc, key)));
  };

  /** What the simulation reads: no looks, and each deck's model as the mesh that draws it. */
  const simText = (doc: MapDocument, withHeights: boolean): string => {
    const { assets: _assets, mapExtra: _mapExtra, fileExtra: _fileExtra, ...plain } = doc;
    const objects = doc.objects.map((o) => {
      const mesh = 'from' in o && o.model !== null ? models.get(o.model)?.id : undefined;
      return mesh === undefined ? o : { ...o, mesh };
    });
    return encodeMap({ ...plain, objects, paint: null, groundLayers: null }, withHeights);
  };

  /** Refuses paint and layers that do not fit before anything changes. */
  const checkLook = async (doc: MapDocument): Promise<void> => {
    if (!doc.paint && !doc.groundLayers) return;
    const { width, depth, cellSize, originX, originZ } = doc.terrain;
    const trial = new GroundPaint();
    trial.setMap({ originX, originZ, width: (width - 1) * cellSize, depth: (depth - 1) * cellSize });
    let path = 'map.ground_layers';
    try {
      await trial.setLayers(doc.groundLayers ?? gameLayers ?? ground.layers);
      path = 'map.paint';
      if (doc.paint) trial.load(doc.paint);
    } catch (err) {
      throw new MapError(path, err instanceof Error ? err.message : String(err));
    }
  };

  const placeProps = (doc: MapDocument): void => {
    const props: StaticPropInstance[] = [];
    for (const o of doc.objects) {
      const model = o.kind === 'prop' ? models.get(o.model) : undefined;
      if (o.kind !== 'prop' || !model) continue;
      props.push({
        meshId: model.id,
        x: o.x, y: heightAt(doc.terrain, o.x, o.z) + o.lift, z: o.z,
        yaw: o.yaw,
        sx: o.scale, sy: o.scale, sz: o.scale,
        ...(model.color && { primary: model.color, accent: model.color }),
      });
    }
    renderer.setMapProps(props);
  };

  const showLayers = async (layers: readonly GroundLayer[] | null): Promise<void> => {
    if (layers) gameLayers ??= ground.layers;
    const want = layers ?? gameLayers;
    if (!want) return;
    if (!layers) gameLayers = null;
    try {
      await ground.setLayers(want);
    } catch (err) {
      console.warn('[Bloodfront] The ground layers of the map could not be shown.', err);
    }
  };

  /** Draws what of `doc` the simulation does not know, where it differs from `before`. */
  const showLook = async (before: MapDocument | null, doc: MapDocument): Promise<void> => {
    own ??= {
      paint: ground.active ? ground.save() : null,
      hours: renderer.getTimeOfDay(),
      weather: { ...renderer.getWeather() },
    };
    const parts = before && changedParts(before, doc);
    if (!parts || parts.groundLayers) await showLayers(doc.groundLayers);
    if (!parts || parts.paint || parts.groundLayers) {
      if (doc.paint) ground.load(doc.paint);
      else if (ground.map) ground.fill(null);
    }
    if (!parts || parts.environment) {
      const { hours, weather } = doc.environment;
      renderer.setTimeOfDay(hours);
      renderer.setWeather(weather);
      renderer.setWind(...weather.wind);
    }
    if (!parts || parts.terrain || parts.heights || parts.assets || !same(before.objects, doc.objects)) placeProps(doc);
  };

  /** Loads all of `doc` into the simulation, then draws the rest. */
  const load = async (doc: MapDocument, before: MapDocument | null, keepGround: boolean): Promise<void> => {
    await checkLook(doc);
    await loadModels(doc);
    await sim.loadMap(simText(doc, !keepGround));
    unsettled = false;
    await showLook(before, doc);
    shown = doc;
  };

  // What the battle shows is known here, so the caller's `from` is not needed
  const update = async (to: MapDocument): Promise<void> => {
    mayReplace();
    if (!shown) return load(to, null, false);
    const before: MapDocument = shown;
    const parts = changedParts(before, to);
    const brushed = parts.heights;
    const reload = unsettled || parts.terrain || parts.water || parts.data.length > 0 || !same(solid(before), solid(to))
      // Brushing the ground is only as good as a load while the battle stands and no deck is near
      || (brushed !== null && (sim.tick > 0 || touchesDeck(to, brushed)));
    if (reload) return load(to, before, !parts.terrain && !brushed && sim.tick === 0);
    await checkLook(to);
    await loadModels(to);
    if (brushed) {
      await sim.setHeights(brushed.x0, brushed.z0, brushed.x1, brushed.z1, cut(to.terrain, brushed));
      onBrushed();
    }
    await showLook(before, to);
    shown = to;
  };

  return {
    mapAssets,

    forget() {
      shown = null;
    },

    clear() {
      shown = null;
      if (!own) return;
      const { paint, hours, weather } = own;
      own = null;
      renderer.setMapProps([]);
      renderer.setTimeOfDay(hours);
      renderer.setWeather(weather);
      renderer.setWind(...weather.wind);
      void showLayers(null).then(() => {
        if (!ground.map) return;
        try {
          if (paint) ground.load(paint);
          else ground.fill(null);
        } catch {
          // The game's paint was for ground of another size
          ground.fill(null);
        }
      });
    },

    loadMap: (map) => enqueue(async () => {
      mayReplace();
      const doc = typeof map === 'string' ? decodeMap(map) : map;
      await load(doc, null, false);
      return doc;
    }),

    updateMap(_from, to) {
      if (waiting) {
        waiting.to = to;
        return waiting.done;
      }
      const next = { to, done: Promise.resolve() };
      next.done = enqueue(() => {
        if (waiting === next) waiting = null;
        return update(next.to);
      });
      waiting = next;
      return next.done;
    },

    setMapHeights: (rect, values) => enqueue(async () => {
      mayReplace();
      const next = shown && setHeights(shown, rect, values);
      await sim.setHeights(rect.x0, rect.z0, rect.x1, rect.z1, values);
      onBrushed();
      if (!next) return;
      unsettled ||= touchesDeck(next, rect);
      shown = next;
      placeProps(next);
    }),

    saveMap: (name) => enqueue(async () => {
      const doc = decodeMap(await sim.writeMap(name));
      const keys = new Map(Array.from(models, ([key, model]) => [model.id, key]));
      const ids = new Set(doc.objects.map((o) => o.id));
      const objects: MapObject[] = doc.objects.map((o) => {
        if (!('from' in o)) return o;
        const { mesh, ...deck } = o as typeof o & { mesh?: number };
        return { ...deck, model: keys.get(mesh ?? -1) ?? null };
      });
      for (const prop of shown?.objects ?? []) {
        if (prop.kind !== 'prop') continue;
        let id = prop.id;
        while (ids.has(id)) id += '_';
        ids.add(id);
        objects.push({ ...prop, id });
      }
      const weather = renderer.getWeather();
      return {
        ...doc,
        objects,
        paint: ground.active ? ground.save() : null,
        groundLayers: shown?.groundLayers ?? null,
        environment: { hours: renderer.getTimeOfDay(), weather: { ...weather, wind: [weather.wind[0], weather.wind[1]] } },
        ...(shown?.assets && { assets: shown.assets }),
        ...(shown?.mapExtra && { mapExtra: shown.mapExtra }),
        ...(shown?.fileExtra && { fileExtra: shown.fileExtra }),
      };
    }),
  };
}
