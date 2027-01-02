// The editor behind the panels. The document is the truth and the battle shows it: every edit goes
// into the history, and the host is told to go from what the battle shows to the newest document.
// While one call is under way later edits only wait, so a drag never builds up a queue.

import { type GroundLayer, type GroundPaint, MAX_GROUND_LAYERS } from '../ground_paint';
import { readAsset, freeName } from './asset_import';
import { Autosave, type Draft, type DraftStorage } from './autosave';
import { findProblems } from './checks';
import {
  addAssets, addData, addObjects, copyObjects, createMap, type HeightRect, newObjectId, removeData, removeObjects,
  renameMap, same, setEnvironment, setWater, updateData, updateObjects,
} from './edits';
import { type EditorFiles, type FileRef } from './files';
import { changedParts, History } from './history';
import { type DataEntry, type DataSection, type MapDocument, type MapFile, type ObjectId, type Vec3 } from './map_document';
import { decodeMap, encodeMap, MapError } from './map_file';
import { type MapHost } from './map_host';
import { centreOf } from './picking';
import {
  type AssetCard, type EditorSession, type ObjectPatch, type PlayState, type Problem, type SaveState,
  type SessionChange, type ToolId, type ToolSettings, type Workspace,
} from './session';

/** The 3D view, as the editor needs it. */
export interface EditorView {
  /** The point of the ground under a point of the page. */
  groundAt(clientX: number, clientY: number): Vec3 | null;
  rayAt(clientX: number, clientY: number): { origin: Vec3; dir: Vec3 };
  /** Where a world point is on the page, or `null` behind the camera. */
  toPage(x: number, y: number, z: number): readonly [number, number] | null;
  /** Shows or hides the box of a box selection, in page coordinates. */
  marquee(box: { x0: number; y0: number; x1: number; y1: number } | null): void;
  focus(x: number, y: number, z: number): void;
  reset(): void;
}

/** Running the battle, which a `MapHost` does not do. */
export interface BattleControls {
  readonly tick: number;
  setPaused(paused: boolean): void;
  setSpeed(speed: number): void;
  step(): void;
}

/** A drag under way in the 3D view. */
export interface Gesture {
  /** Keeps what it did, as one step. */
  end(): void;
  /** Takes it back. */
  cancel(): void;
}

export interface LiveSessionOptions {
  controls: BattleControls;
  /** The game's ground, which painting changes at once. */
  ground?: GroundPaint;
  /** Where drafts are kept; without it nothing is autosaved. */
  drafts?: DraftStorage;
  autosaveDelayMs?: number;
  document?: MapDocument;
}

const DEFAULT_SETTINGS: ToolSettings = {
  radius: 10,
  strength: 0.5,
  falloff: 'soft',
  flattenTo: null,
  paintLayer: null,
  place: null,
  deck: { width: 8, thickness: 1, headroom: 5, maxHealth: 900 },
  snap: 1,
};

export const union = (a: HeightRect | null, b: HeightRect): HeightRect => (a
  ? { x0: Math.min(a.x0, b.x0), z0: Math.min(a.z0, b.z0), x1: Math.max(a.x1, b.x1), z1: Math.max(a.z1, b.z1) }
  : b);

/** The values of `rect`, row by row. */
export function cutHeights(heights: Float32Array, width: number, { x0, z0, x1, z1 }: HeightRect): Float32Array {
  const out = new Float32Array((x1 - x0) * (z1 - z0));
  for (let z = z0; z < z1; z++) out.set(heights.subarray(z * width + x0, z * width + x1), (z - z0) * (x1 - x0));
  return out;
}

const sameShape = (a: MapDocument['terrain'], b: MapDocument['terrain']): boolean =>
  a.width === b.width && a.depth === b.depth && a.cellSize === b.cellSize && a.originX === b.originX && a.originZ === b.originZ;

const asProblem = (error: unknown): Problem => (error instanceof MapError
  ? { path: error.path, message: error.message }
  : { path: '', message: error instanceof Error ? error.message : String(error) });

const fileName = (name: string): string => `${name.replace(/[^\p{L}\p{N}._ -]+/gu, '_').trim() || 'map'}.json`;

export type LiveSession = ReturnType<typeof createLiveSession>;

const pictureUrls = new WeakMap<Uint8Array, string | null>();

/** A URL to show a picture file by; `null` for KTX2, which a page cannot show. */
function pictureUrl(bytes: Uint8Array): string | null {
  let url = pictureUrls.get(bytes);
  if (url === undefined) {
    url = bytes[0] === 0xab ? null : URL.createObjectURL(new Blob([bytes as Uint8Array<ArrayBuffer>]));
    pictureUrls.set(bytes, url);
  }
  return url;
}

export function createLiveSession(host: MapHost, view: EditorView, files: EditorFiles, options: LiveSessionOptions) {
  const { controls, ground } = options;
  const first = options.document ?? createMap({ name: 'Untitled', width: 129, depth: 129, cellSize: 2 });
  const history = new History(first);
  const listeners = new Set<(changes: ReadonlySet<SessionChange>) => void>();
  const emit = (...changes: SessionChange[]): void => {
    const set = new Set(changes);
    for (const listener of listeners) listener(set);
  };

  let workspace: Workspace = 'map';
  let tool: ToolId = 'select';
  let settings: ToolSettings = { ...DEFAULT_SETTINGS };
  let selection: ReadonlySet<ObjectId> = new Set();
  let cursor: { x: number; y: number; z: number } | null = null;
  let groups = 0;
  let gesture: Gesture | null = null;

  let found: Problem[] = findProblems(first);
  /** Why the last edit could not be made; gone with the next one that can. */
  let rejected: Problem | null = null;

  // Files
  let ref: FileRef | null = null;
  let savedDocument: MapDocument | null = first;
  let save: SaveState = { dirty: false, savedAt: null, autosavedAt: null };
  let draftKey = newObjectId();
  const autosave = options.drafts
    ? new Autosave(options.drafts, {
      delayMs: options.autosaveDelayMs,
      onSaved: (at) => {
        save = { ...save, autosavedAt: at };
        emit('save');
      },
      onError: (error) => console.warn('[editor] autosave failed', error),
    })
    : null;

  // What the battle shows
  let shown = first;
  /** The heights the battle has, where strokes took them ahead of `shown`. */
  let battleHeights: Float32Array | null = null;
  /** A rectangle of heights still to be sent, and where to read it from. */
  let pending: { rect: HeightRect; heights: Float32Array } | null = null;
  let stroke: { rect: HeightRect | null; heights: Float32Array } | null = null;
  /** Whether the battle stands at tick 0 as `loadMap` left it. */
  let fresh = false;
  let refused: { document: MapDocument; problem: Problem } | null = null;

  let play: PlayState = 'editing';
  let startTick = 0;
  let speed: 0.5 | 1 | 2 = 1;
  /** The tick the panels were last told of. */
  let toldTick = 0;
  let stopping = false;

  // Host calls, one after another

  let tail: Promise<unknown> = Promise.resolve();
  const exclusive = <T>(task: () => Promise<T>): Promise<T> => {
    const run = tail.then(task);
    tail = run.catch(() => {});
    return run;
  };

  const updateStep = async (): Promise<void> => {
    const next = history.document;
    const from = battleHeights ? { ...shown, terrain: { ...shown.terrain, heights: battleHeights } } : shown;
    try {
      await host.updateMap(from, next);
    } catch (error) {
      refused = { document: next, problem: asProblem(error) };
      emit('problems');
      return;
    }
    shown = next;
    battleHeights = null;
    // The update was made from the document, which does not have the stroke under way yet
    if (stroke?.rect) pending = { rect: union(pending?.rect ?? null, stroke.rect), heights: stroke.heights };
    if (refused) {
      refused = null;
      emit('problems');
    }
  };

  const heightsStep = async (): Promise<void> => {
    const { rect, heights } = pending!;
    pending = null;
    const { width } = shown.terrain;
    // A map of another shape that was never sent has no place for these
    if (!sameShape(shown.terrain, history.document.terrain)) return;
    const values = cutHeights(heights, width, rect);
    try {
      await host.setMapHeights(rect, values);
    } catch (error) {
      rejected = asProblem(error);
      emit('problems');
      return;
    }
    battleHeights ??= shown.terrain.heights.slice();
    const across = rect.x1 - rect.x0;
    for (let z = rect.z0; z < rect.z1; z++) {
      battleHeights.set(values.subarray((z - rect.z0) * across, (z - rect.z0 + 1) * across), z * width + rect.x0);
    }
  };

  const nextStep = (): (() => Promise<void>) | null => {
    const document = history.document;
    const sendable = play === 'editing' && !found.length && refused?.document !== document;
    const behind = sendable && document !== shown;
    // During a stroke an unsent edit goes first, as it would take the stroke's heights back
    if (pending && !(stroke && behind)) return heightsStep;
    if (behind || (sendable && !stroke && battleHeights)) return updateStep;
    return null;
  };

  let draining = false;
  const sync = (): void => {
    if (draining || !nextStep()) return;
    draining = true;
    void exclusive(async () => {
      for (let step = nextStep(); step; step = nextStep()) await step();
      draining = false;
    });
  };

  const load = (document: MapDocument): Promise<void> => exclusive(async () => {
    await host.loadMap(document);
    shown = document;
    battleHeights = null;
    pending = null;
    refused = null;
    fresh = true;
  });

  /** Resolves when the host has nothing left to do. */
  const settled = async (): Promise<void> => {
    let last: Promise<unknown>;
    do {
      last = tail;
      await last;
    } while (last !== tail);
  };

  // Changes

  const keepDraft = (): void => {
    if (save.dirty) autosave?.changed(draftKey, history.document);
    else void autosave?.discard(draftKey);
  };

  /** Painted ground and heights follow the history at once, also while the map cannot be sent. */
  const showLooks = (before: MapDocument): void => {
    const now = history.document;
    if (ground?.map && before.paint !== now.paint) {
      try {
        if (now.paint) ground.load(now.paint);
        else ground.fill(null);
      } catch {
        // Paint of other layers or another map: the update that follows sets both
      }
    }
    if (found.length && before.terrain.heights !== now.terrain.heights && sameShape(shown.terrain, now.terrain)) {
      const from = { ...shown, terrain: { ...shown.terrain, heights: battleHeights ?? shown.terrain.heights } };
      const rect = changedParts(from, now).heights;
      if (rect) pending = { rect: union(pending?.rect ?? null, rect), heights: now.terrain.heights };
    }
  };

  /** After the document changed in any way. `moved` means it went back or forth rather than on. */
  const documentChanged = (before: MapDocument, moved: boolean, ...also: SessionChange[]): void => {
    const now = history.document;
    found = findProblems(now);
    rejected = null;
    save = { ...save, dirty: moved ? !savedDocument || !same(savedDocument, now) : true };
    if (moved) showLooks(before);
    if (selection.size) {
      const ids = new Set(now.objects.map((o) => o.id));
      const kept = [...selection].filter((id) => ids.has(id));
      if (kept.length !== selection.size) {
        selection = new Set(kept);
        also.push('selection');
      }
    }
    keepDraft();
    emit('document', 'history', 'save', 'problems', ...(now.assets !== before.assets ? ['assets' as const] : []), ...also);
    sync();
  };

  const commit = (label: string, next: MapDocument, ...also: SessionChange[]): boolean => {
    const before = history.document;
    if (play !== 'editing' || !history.commit(label, next)) return false;
    documentChanged(before, false, ...also);
    return true;
  };

  /** An edit that refuses leaves the document alone and says why. */
  const edit = (label: string, make: (doc: MapDocument) => MapDocument): void => {
    if (play !== 'editing') return;
    let next: MapDocument;
    try {
      next = make(history.document);
    } catch (error) {
      rejected = asProblem(error);
      emit('problems', 'document');
      return;
    }
    commit(label, next);
  };

  const setSelection = (ids: Iterable<ObjectId>): void => {
    selection = new Set(ids);
    emit('selection');
  };

  const beginGroup = (label: string): void => {
    if (play !== 'editing') return;
    groups++;
    history.beginGroup(label);
  };
  const endGroup = (): void => {
    if (!groups) return;
    groups--;
    history.endGroup();
    if (!groups) emit('history');
  };
  const cancelGroup = (): void => {
    if (!groups) return;
    groups = 0;
    const before = history.document;
    history.cancelGroup();
    if (history.document !== before) documentChanged(before, true);
  };

  const endGesture = (): void => gesture?.end();
  const closeGroups = (): void => {
    endGesture();
    while (groups) endGroup();
  };

  /**
   * Starts over on another document, without an edit in the history. Its drafts get a key of their
   * own, so that they never overwrite one that was not yet recovered.
   */
  const adopt = (document: MapDocument, options: { key?: string; file?: FileRef | null; saved?: boolean } = {}): void => {
    gesture?.cancel();
    history.reset(document);
    groups = 0;
    found = findProblems(document);
    rejected = null;
    ref = options.file ?? null;
    draftKey = options.key ?? newObjectId();
    const saved = options.saved ?? true;
    savedDocument = saved ? document : null;
    save = { dirty: !saved, savedAt: null, autosavedAt: null };
    selection = new Set();
    emit('document', 'selection', 'history', 'save', 'problems', 'assets');
    sync();
  };

  /** Loads first where the map can be played, so that a map the host refuses changes nothing. */
  const switchTo = async (document: MapDocument, file: FileRef | null = null): Promise<void> => {
    gesture?.cancel();
    if (!findProblems(document).length) await load(document);
    adopt(document, { file });
  };
  /** For the panels, which asked the user first: what was not saved of the last map is not wanted. */
  const replaceWith = async (document: MapDocument, file?: FileRef): Promise<void> => {
    const old = draftKey;
    await switchTo(document, file);
    view.reset();
    void autosave?.discard(old);
  };

  const groundLayers = (): readonly GroundLayer[] => history.document.groundLayers ?? ground?.layers ?? [];

  const assetKeys = (): Set<string> => new Set([...host.mapAssets, ...(history.document.assets ?? [])].map((a) => a.key));

  /** Paints with the texture, on a layer of its own. In a full list that is the last layer nothing is painted with. */
  const paintWith = (name: string, albedo: string | Uint8Array): void => {
    const layers = groundLayers();
    if (!layers.some((l) => l.name === name)) {
      const spare = layers.length < MAX_GROUND_LAYERS ? layers.length : layers.map((l) => ground?.isUsed(l.name) ?? false).lastIndexOf(false);
      if (spare < 0) {
        rejected = { path: 'map.ground_layers', message: `All ${MAX_GROUND_LAYERS} ground layers are painted on this map. Paint over one of them first.` };
        emit('problems');
        return;
      }
      const next = [...layers];
      next[spare] = { name, albedo };
      commit(`Add layer ${name}`, { ...history.document, groundLayers: next });
    }
    closeGroups();
    tool = 'paint';
    settings = { ...settings, paintLayer: name };
    emit('tool');
  };

  const session = {
    get document(): MapDocument {
      return history.document;
    },
    subscribe(listener: (changes: ReadonlySet<SessionChange>) => void): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    // Files

    get save(): SaveState {
      return save;
    },
    async newMap(size: { name: string; width: number; depth: number; cellSize: number }): Promise<boolean> {
      if (play !== 'editing') return false;
      const { data, groundLayers } = history.document;
      // The game's rules stay: a new map without them could not hold a single unit
      await replaceWith({ ...createMap(size), data, groundLayers });
      return true;
    },
    async open(): Promise<boolean> {
      if (play !== 'editing') return false;
      const file = await files.open();
      if (!file) return false;
      await replaceWith(decodeMap(file.text), file.ref);
      return true;
    },
    async saveFile(as = false): Promise<boolean> {
      closeGroups();
      const document = history.document;
      const written = await files.save(encodeMap(document), as ? null : ref, ref?.name ?? fileName(document.name));
      if (!written) return false;
      ref = written;
      savedDocument = document;
      save = { ...save, dirty: history.document !== document, savedAt: Date.now() };
      keepDraft();
      emit('save');
      return true;
    },
    rename(name: string): void {
      edit('Rename map', (doc) => renameMap(doc, name));
    },

    // History

    get undoLabel(): string | null {
      return history.undoLabel;
    },
    get redoLabel(): string | null {
      return history.redoLabel;
    },
    undo(): void {
      if (play !== 'editing') return;
      // Undo in the middle of a drag takes back the drag, and no more
      if (gesture) return gesture.cancel();
      const before = history.document;
      groups = 0;
      if (history.undo()) documentChanged(before, true);
    },
    redo(): void {
      if (play !== 'editing' || gesture) return;
      const before = history.document;
      groups = 0;
      if (history.redo()) documentChanged(before, true);
    },
    beginGroup,
    endGroup,
    cancelGroup,

    // Tools and selection

    get workspace(): Workspace {
      return workspace;
    },
    setWorkspace(next: Workspace): void {
      if (next === workspace) return;
      closeGroups();
      workspace = next;
      emit('workspace');
    },
    get tool(): ToolId {
      return tool;
    },
    setTool(next: ToolId): void {
      if (next === tool) return;
      endGesture();
      tool = next;
      emit('tool');
    },
    get settings(): Readonly<ToolSettings> {
      return settings;
    },
    setSettings(patch: Partial<ToolSettings>): void {
      settings = { ...settings, ...patch };
      emit('tool');
    },
    get selection(): ReadonlySet<ObjectId> {
      return selection;
    },
    select(ids: Iterable<ObjectId>, mode: 'replace' | 'add' | 'toggle' = 'replace'): void {
      const next = new Set(mode === 'replace' ? [] : selection);
      for (const id of ids) {
        if (mode === 'toggle' && next.has(id)) next.delete(id);
        else next.add(id);
      }
      setSelection(next);
    },
    updateSelected(patch: ObjectPatch): void {
      edit('Edit selection', (doc) => updateObjects(doc, selection, patch));
    },
    updateObject(id: ObjectId, patch: ObjectPatch): void {
      edit('Edit object', (doc) => updateObjects(doc, [id], patch));
    },
    copySelected(): void {
      if (play !== 'editing' || !selection.size) return;
      closeGroups();
      const { doc, ids } = copyObjects(history.document, selection);
      if (commit('Copy', doc)) setSelection(ids);
    },
    deleteSelected(): void {
      if (play !== 'editing' || !selection.size) return;
      closeGroups();
      commit('Delete', removeObjects(history.document, selection));
    },
    focus(id: ObjectId): void {
      const o = history.document.objects.find((o) => o.id === id);
      if (o) view.focus(...centreOf(history.document, o));
    },
    resetCamera(): void {
      view.reset();
    },

    setWater(level: number | null): void {
      edit('Water level', (doc) => setWater(doc, level));
    },
    setEnvironment(patch: Parameters<EditorSession['setEnvironment']>[0]): void {
      edit('Sky and weather', (doc) => setEnvironment(doc, patch));
    },
    get groundLayers(): EditorSession['groundLayers'] {
      return groundLayers().map(({ name, color, albedo }) =>
        ({ name, color: color ?? null, picture: typeof albedo === 'string' ? albedo : null }));
    },

    addData(section: DataSection, entry: DataEntry): void {
      edit(`Add ${entry.name}`, (doc) => addData(doc, section, entry));
    },
    updateData(section: DataSection, name: string, patch: Record<string, unknown>): void {
      edit(`Edit ${name}`, (doc) => updateData(doc, section, name, patch));
    },
    removeData(section: DataSection, name: string): { removed: true } | { removed: false; usedBy: string[] } {
      const result = removeData(history.document, section, name);
      if (!result.removed) return result;
      commit(`Delete ${name}`, result.doc);
      return { removed: true };
    },
    get problems(): readonly Problem[] {
      const more = [refused?.document === history.document ? refused.problem : null, rejected];
      return [...found, ...more.filter((p): p is Problem => p !== null)];
    },

    // Assets

    get assets(): readonly AssetCard[] {
      return [
        ...host.mapAssets.map(({ key, name, kind, url }) => ({ key, name, kind, detail: 'Game', preview: kind === 'texture' ? url : null })),
        ...(history.document.assets ?? []).map(({ key, name, kind, bytes }) =>
          ({ key, name, kind, detail: `${Math.max(1, Math.round(bytes.length / 1024)).toLocaleString('en')} KB`, preview: kind === 'texture' ? pictureUrl(bytes) : null })),
      ];
    },
    /** Takes what it can, and then rejects with what it could not. */
    async importAssets(chosen: readonly File[]): Promise<void> {
      const taken = assetKeys();
      const added: MapFile[] = [];
      const failed: string[] = [];
      for (const file of chosen) {
        try {
          const asset = readAsset(file.name, new Uint8Array(await file.arrayBuffer()), taken);
          taken.add(asset.key);
          added.push(asset);
        } catch (error) {
          failed.push((error as Error).message);
        }
      }
      edit('Import', (doc) => addAssets(doc, added));
      if (failed.length) {
        rejected = { path: 'map.assets', message: failed.join(' ') };
        emit('problems');
        throw new Error(failed.join(' '));
      }
    },
    dropAsset(key: string, clientX: number, clientY: number): void {
      if (play !== 'editing') return;
      const own = history.document.assets?.find((a) => a.key === key);
      const offered = host.mapAssets.find((a) => a.key === key);
      const asset = own ?? offered;
      if (!asset) return;
      if (asset.kind === 'texture') {
        const layer = groundLayers().find((l) => l.name === asset.name)?.name ?? freeName(asset.name, new Set(groundLayers().map((l) => l.name)));
        paintWith(layer, own ? own.bytes : offered!.url);
        return;
      }
      const at = view.groundAt(clientX, clientY);
      if (!at) return;
      closeGroups();
      const snap = (v: number): number => (settings.snap > 0 ? Math.round(v / settings.snap) * settings.snap : v);
      const { doc, ids } = addObjects(history.document, [{ kind: 'prop', model: key, x: snap(at[0]), lift: 0, z: snap(at[2]), yaw: 0, scale: 1 }]);
      if (commit(`Place ${asset.name}`, doc)) setSelection(ids);
    },

    // Play

    get play(): PlayState {
      return play;
    },
    get tick(): number {
      return play === 'editing' ? 0 : Math.max(0, controls.tick - startTick);
    },
    async start(): Promise<void> {
      if (play !== 'editing') return;
      closeGroups();
      if (found.length) {
        const [first] = found;
        throw new Error(`${first!.path}: ${first!.message}${found.length > 1 ? ` (and ${found.length - 1} more)` : ''}`);
      }
      // Locked before the first wait, so that nothing is edited while the map is on its way
      play = 'playing';
      emit('play');
      try {
        await settled();
        if (shown !== history.document || battleHeights || !fresh) await load(history.document);
      } catch (error) {
        play = 'editing';
        emit('play');
        throw error;
      }
      fresh = false;
      startTick = controls.tick;
      controls.setSpeed(speed);
      controls.setPaused(play !== 'playing');
      emit('play');
    },
    async stop(): Promise<void> {
      if (play === 'editing' || stopping) return;
      stopping = true;
      controls.setPaused(true);
      try {
        await load(history.document);
      } catch (error) {
        refused = { document: history.document, problem: asProblem(error) };
        throw error;
      } finally {
        stopping = false;
        play = 'editing';
        emit('play', 'document', 'problems');
      }
    },
    setPaused(paused: boolean): void {
      if (play === 'editing') return;
      play = paused ? 'paused' : 'playing';
      controls.setPaused(paused);
      emit('play');
    },
    step(): void {
      if (play === 'paused') controls.step();
    },
    get speed(): 0.5 | 1 | 2 {
      return speed;
    },
    setSpeed(next: 0.5 | 1 | 2): void {
      speed = next;
      if (play !== 'editing') controls.setSpeed(next);
      emit('play');
    },

    get cursor() {
      return cursor;
    },

    // For the 3D view and the page that holds the editor

    ground,
    view,
    commit,
    settled,
    setCursor(at: Vec3 | null): void {
      cursor = at && { x: at[0], y: at[1], z: at[2] };
      emit('cursor');
    },
    /** Call when the battle has advanced. */
    notifyTick(): void {
      // Ten times a second is enough to read, and panels draw on each
      if (play === 'editing' || Math.abs(controls.tick - toldTick) < (play === 'paused' ? 1 : 3)) return;
      toldTick = controls.tick;
      emit('play');
    },
    setGesture(next: Gesture | null): void {
      gesture = next;
    },
    /** Sends `rect` of the heights of a stroke under way. `heights` is the whole grid. */
    strokeHeights(rect: HeightRect, heights: Float32Array): void {
      stroke = { rect: union(stroke?.rect ?? null, rect), heights };
      pending = { rect: union(pending?.rect ?? null, rect), heights };
      sync();
    },
    /** The stroke is over; without `keep` the battle gets the document's heights back. */
    endStroke(keep: boolean): void {
      if (!stroke) return;
      if (!keep && stroke.rect) pending = { rect: union(pending?.rect ?? null, stroke.rect), heights: history.document.terrain.heights };
      stroke = null;
      sync();
    },

    /** Takes a map the caller gives; rejects and changes nothing if it is refused. */
    async openMap(map: MapDocument | string): Promise<void> {
      await switchTo(typeof map === 'string' ? decodeMap(map) : map);
      view.reset();
    },
    /** Edits the battle as it stands now, without its orders, shells and damage. */
    async openBattle(name = 'Untitled'): Promise<void> {
      await switchTo(await exclusive(() => host.saveMap(name)));
    },
    /** Shows the document in the battle again, after something else ran there. */
    async reload(): Promise<void> {
      if (!found.length) await load(history.document);
    },

    async drafts(): Promise<Draft[]> {
      return autosave?.drafts() ?? [];
    },
    async recoverDraft(draft: Draft): Promise<void> {
      const document = autosave!.recover(draft);
      if (!findProblems(document).length) await load(document);
      adopt(document, { key: draft.key, saved: false });
      view.reset();
    },
    discardDraft(draft: Draft): Promise<void> {
      return autosave?.discard(draft.key) ?? Promise.resolve();
    },
    /** Writes the draft that is waiting, e.g. when the page is hidden. */
    flushDraft(): Promise<void> {
      return autosave?.flush() ?? Promise.resolve();
    },
  } satisfies EditorSession & Record<string, unknown>;

  return session;
}
