// Stand-ins for what the live editor talks to: a host that keeps the map it was told to show, a view
// looking straight down with one metre a pixel, and files in memory.

import { GroundPaint } from '../ground_paint';
import { type Draft, type DraftStorage } from './autosave';
import { same } from './edits';
import { type EditorFiles } from './files';
import { createLiveSession, type LiveSessionOptions } from './live_session';
import { type MapDocument } from './map_document';
import { type MapHost } from './map_host';
import { heightAt } from './picking';
import { testMap } from './test_map';
import { createViewportTools, type PointerInput } from './viewport_tools';

export function standInHost() {
  const calls: string[] = [];
  let shown: MapDocument | null = null;
  let held: (() => void)[] | null = null;
  const wait = (): Promise<void> => (held ? new Promise((resolve) => held!.push(resolve)) : Promise.resolve());
  const host = {
    calls,
    /** What the next calls do: wait until `release`, or fail with this message. */
    refuse: null as string | null,
    hold(): void {
      held = [];
    },
    async release(): Promise<void> {
      const waiting = held ?? [];
      held = null;
      for (const go of waiting) go();
      await new Promise((resolve) => setTimeout(resolve, 0));
    },
    get shown(): MapDocument {
      return shown!;
    },
    /** Updates whose `from` was not what the battle showed. */
    wrongFrom: 0,
    mapAssets: [{ key: 'tree', name: 'tree', kind: 'model' as const, url: '/tree.glb' }],
    async loadMap(map: MapDocument | string): Promise<MapDocument> {
      calls.push('load');
      await wait();
      if (host.refuse) throw new Error(host.refuse);
      shown = map as MapDocument;
      return shown;
    },
    async updateMap(from: MapDocument, to: MapDocument): Promise<void> {
      calls.push('update');
      await wait();
      if (host.refuse) throw new Error(host.refuse);
      if (!same(from.terrain.heights, shown!.terrain.heights) || !same(from.objects, shown!.objects)) host.wrongFrom++;
      shown = to;
    },
    async setMapHeights(rect: { x0: number; z0: number; x1: number; z1: number }, values: Float32Array): Promise<void> {
      calls.push('heights');
      await wait();
      const heights = shown!.terrain.heights.slice();
      const across = rect.x1 - rect.x0;
      for (let z = rect.z0; z < rect.z1; z++) {
        heights.set(values.subarray((z - rect.z0) * across, (z - rect.z0 + 1) * across), z * shown!.terrain.width + rect.x0);
      }
      shown = { ...shown!, terrain: { ...shown!.terrain, heights } };
    },
    async saveMap(name: string): Promise<MapDocument> {
      calls.push('save');
      shown = { ...testMap(), name };
      return shown;
    },
  } satisfies MapHost & Record<string, unknown>;
  return host;
}

export function memoryDrafts(): DraftStorage & { drafts: Map<string, Draft> } {
  const drafts = new Map<string, Draft>();
  return {
    drafts,
    put: async (draft) => void drafts.set(draft.key, draft),
    delete: async (key) => void drafts.delete(key),
    all: async () => [...drafts.values()],
  };
}

export function memoryFiles() {
  const files = {
    written: new Map<string, string>(),
    /** What the next `open` gives; `null` backs out, as does an empty `saveAs`. */
    opening: null as string | null,
    saveAs: 'map.json',
    async open(): Promise<{ text: string; ref: { name: string } } | null> {
      return files.opening === null ? null : { text: files.written.get(files.opening)!, ref: { name: files.opening } };
    },
    async save(text: string, ref: { name: string } | null): Promise<{ name: string } | null> {
      const name = ref?.name ?? files.saveAs;
      if (!name) return null;
      files.written.set(name, text);
      return { name };
    },
  } satisfies EditorFiles & Record<string, unknown>;
  return files;
}

/** An editor on `testMap`, with tools, and a clock that only the test moves. */
export async function standInEditor(options: Partial<LiveSessionOptions> & { map?: MapDocument } = {}) {
  const host = standInHost();
  const files = memoryFiles();
  const clock = { ms: 1000 };
  const seen = { marquee: 0, focused: null as number[] | null };
  let session: ReturnType<typeof createLiveSession> | null = null;
  const view = {
    rayAt: (x: number, y: number) => ({ origin: [x, 500, y] as const, dir: [0, -1, 0] as const }),
    groundAt: (x: number, y: number) => [x, heightAt(session!.document.terrain, x, y), y] as const,
    toPage: (x: number, _y: number, z: number) => [x, z] as const,
    marquee: (box: unknown) => {
      if (box) seen.marquee++;
    },
    focus: (x: number, y: number, z: number) => {
      seen.focused = [x, y, z];
    },
    reset: () => {},
  };
  const controls = {
    tick: 0,
    paused: true,
    speed: 1,
    setPaused(paused: boolean) {
      controls.paused = paused;
    },
    setSpeed(speed: number) {
      controls.speed = speed;
    },
    step() {
      controls.tick++;
    },
  };
  const ground = new GroundPaint();
  const map = options.map ?? testMap();
  const { terrain } = map;
  ground.setMap({
    originX: terrain.originX, originZ: terrain.originZ,
    width: (terrain.width - 1) * terrain.cellSize, depth: (terrain.depth - 1) * terrain.cellSize,
  });
  session = createLiveSession(host, view, files, { controls, ground, ...options });
  await session.openMap(map);
  const tools = createViewportTools(session, { now: () => clock.ms });

  const input = (x: number, z: number, more: Partial<PointerInput> = {}): PointerInput =>
    ({ clientX: x, clientY: z, button: 0, shiftKey: false, ...more });
  /** Press at `from`, move through the rest, release at the last. */
  const drag = (from: [number, number], ...to: [number, number][]): void => {
    tools.pointerDown(input(...from));
    for (const at of to) tools.pointerMove(input(...at));
    tools.pointerUp(input(...(to.at(-1) ?? from)));
  };
  return { session, tools, host, files, view, controls, ground, clock, seen, input, drag };
}
