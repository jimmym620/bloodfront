// In-memory EditorSession with a believable map, for editor-preview.html and unit tests.
// Not exported from the package.

import { factionHex } from '../../hud';
import { CLEAR_WEATHER } from '../../weather';
import {
  type DataEntry,
  type DataSection,
  type MapData,
  type MapDocument,
  type MapObject,
  type ObjectId,
} from '../map_document';
import {
  type AssetCard,
  type EditorSession,
  type ObjectPatch,
  type PlayState,
  type Problem,
  type SaveState,
  type SessionChange,
  type ToolId,
  type ToolSettings,
  type Workspace,
} from '../session';

interface HistorySnapshot {
  label: string;
  doc: MapDocument;
}

function createInitialData(): MapData {
  return {
    armors: [
      { name: 'composite_heavy', front: 180, side: 95, rear: 45, top: 30 },
      { name: 'light_alloy', front: 60, side: 35, rear: 20, top: 15 },
      { name: 'infantry_vest', front: 12, side: 10, rear: 10, top: 10 },
    ],
    weapons: [
      { name: 'rail_cannon_120', damage: 85, range: 110, reload_ticks: 90, armor_pierce: 150, splash_radius: 2.5 },
      { name: 'autocannon_30', damage: 22, range: 75, reload_ticks: 18, armor_pierce: 55, splash_radius: 0 },
      { name: 'howitzer_155', damage: 140, range: 220, reload_ticks: 180, armor_pierce: 90, splash_radius: 14 },
      { name: 'rifle_burst', damage: 9, range: 55, reload_ticks: 15, armor_pierce: 12, splash_radius: 0 },
    ],
    archetypes: [
      {
        name: 'mbt_vanguard',
        move_type: 'vehicle',
        max_health: 220,
        armor: 'composite_heavy',
        weapon: 'rail_cannon_120',
        speed: 8.5,
        reverse_speed: 4.2,
        turn_rate: 92,
        radius: 2.6,
        hull_height: 2.1,
        sight_range: 80,
        cost_credits: 450,
        pop_cost: 3,
      },
      {
        name: 'ifv_recon',
        move_type: 'vehicle',
        max_health: 130,
        armor: 'light_alloy',
        weapon: 'autocannon_30',
        speed: 13.5,
        reverse_speed: 6.5,
        turn_rate: 135,
        radius: 2.1,
        hull_height: 1.8,
        sight_range: 105,
        cost_credits: 260,
        pop_cost: 2,
      },
      {
        name: 'artillery_spg',
        move_type: 'vehicle',
        max_health: 110,
        armor: 'light_alloy',
        weapon: 'howitzer_155',
        speed: 6.0,
        reverse_speed: 3.0,
        turn_rate: 70,
        radius: 2.5,
        hull_height: 2.2,
        sight_range: 65,
        cost_credits: 520,
        pop_cost: 4,
      },
      {
        name: 'rifle_squad',
        move_type: 'infantry',
        max_health: 75,
        armor: 'infantry_vest',
        weapon: 'rifle_burst',
        speed: 5.2,
        reverse_speed: 3.5,
        turn_rate: 240,
        radius: 1.1,
        hull_height: 1.6,
        sight_range: 70,
        cost_credits: 120,
        pop_cost: 1,
      },
    ],
    factions: [
      { name: 'Vanguard', starting_credits: 1200 },
      { name: 'Dominion', starting_credits: 1200 },
    ],
    resources: [{ name: 'credits', start: 1200 }],
    techs: [{ name: 'reactive_armor', cost_credits: 400, research_ticks: 600 }],
    structures: [
      { name: 'war_factory', max_health: 850, armor: 'composite_heavy', footprint_x: 10, footprint_z: 10, sight_range: 60 },
      { name: 'forward_depot', max_health: 600, armor: 'light_alloy', footprint_x: 8, footprint_z: 8, sight_range: 55 },
    ],
  };
}

function createInitialTerrain(width = 129, depth = 129, cellSize = 2) {
  const heights = new Float32Array(width * depth);
  for (let z = 0; z < depth; z++) {
    for (let x = 0; x < width; x++) {
      const wx = x * cellSize;
      const wz = z * cellSize;
      const riverDist = Math.abs(wx - (132 + (wz - 128) * 0.35));
      const riverCarve = riverDist < 18 ? -9 * Math.cos((riverDist / 18) * (Math.PI / 2)) : 0;
      const hillA = 6 * Math.exp(-(((wx - 82) ** 2 + (wz - 52) ** 2) / 1400));
      const hillB = 5.5 * Math.exp(-(((wx - 170) ** 2 + (wz - 138) ** 2) / 1600));
      heights[z * width + x] = 13 + hillA + hillB + riverCarve;
    }
  }
  return { width, depth, cellSize, originX: 0, originZ: 0, heights };
}

function createInitialDocument(): MapDocument {
  const objects: MapObject[] = [
    { kind: 'unit', id: 'u1', archetype: 'mbt_vanguard', faction: 'Vanguard', x: 108, z: 96, yaw: 0.61 },
    { kind: 'unit', id: 'u2', archetype: 'mbt_vanguard', faction: 'Vanguard', x: 96, z: 112, yaw: 0.56 },
    { kind: 'unit', id: 'u3', archetype: 'ifv_recon', faction: 'Vanguard', x: 118, z: 122, yaw: 0.31 },
    { kind: 'unit', id: 'u4', archetype: 'rifle_squad', faction: 'Vanguard', x: 116, z: 78, yaw: 0.78 },
    { kind: 'unit', id: 'u5', archetype: 'artillery_spg', faction: 'Dominion', x: 192, z: 72, yaw: 3.75 },
    { kind: 'unit', id: 'u6', archetype: 'mbt_vanguard', faction: 'Dominion', x: 180, z: 94, yaw: 3.66 },
    { kind: 'structure', id: 'b1', structure: 'war_factory', faction: 'Vanguard', x: 64, z: 144 },
    { kind: 'structure', id: 'b2', structure: 'forward_depot', faction: 'Dominion', x: 204, z: 54 },
    { kind: 'obstacle', id: 'o1', x: 146, z: 96, size: [6, 2.5, 2] },
    { kind: 'obstacle', id: 'o2', x: 150, z: 108, size: [6, 2.5, 2] },
    { kind: 'prop', id: 'p1', model: 'pine_cluster.glb', x: 82, lift: 0, z: 52, yaw: 0.24, scale: 1.2 },
    { kind: 'prop', id: 'p2', model: 'granite_outcrop.glb', x: 170, lift: 0, z: 138, yaw: 1.25, scale: 1.4 },
    {
      kind: 'bridge',
      id: 'br1',
      from: [120, 12.6, 124],
      to: [158, 12.4, 106],
      width: 9,
      thickness: 1.2,
      headroom: 0,
      maxHealth: 900,
      model: null,
    },
    {
      kind: 'tunnel',
      id: 'tn1',
      from: [84, 15.2, 68],
      to: [124, 14.8, 52],
      width: 8.5,
      thickness: 0,
      headroom: 6,
      maxHealth: 0,
      model: null,
    },
  ];

  return {
    name: 'Ridge Crossing',
    terrain: createInitialTerrain(),
    water: 6.5,
    objects,
    paint: null,
    groundLayers: null,
    environment: {
      hours: 15.5,
      weather: { ...CLEAR_WEATHER, wind: [-3.2, -5.6] },
    },
    data: createInitialData(),
  };
}

function validateDocument(doc: MapDocument): Problem[] {
  const problems: Problem[] = [];
  const armorNames = new Set(doc.data.armors.map((a) => a.name));
  const weaponNames = new Set(doc.data.weapons.map((w) => w.name));
  const archNames = new Set(doc.data.archetypes.map((a) => a.name));
  const structNames = new Set(doc.data.structures.map((s) => s.name));

  doc.data.archetypes.forEach((u, i) => {
    if (!u.name.trim()) {
      problems.push({ path: `archetypes[${i}].name`, message: 'Name is required.', section: 'archetypes', entry: u.name, field: 'name' });
    }
    if (!(Number(u.max_health) > 0)) {
      problems.push({ path: `archetypes[${i}].max_health`, message: 'Max health must be greater than 0 hp.', section: 'archetypes', entry: u.name, field: 'max_health' });
    }
    if (Number(u.speed) < 0) {
      problems.push({ path: `archetypes[${i}].speed`, message: 'Speed cannot be negative.', section: 'archetypes', entry: u.name, field: 'speed' });
    }
    if (Number(u.sight_range) < 5) {
      problems.push({ path: `archetypes[${i}].sight_range`, message: 'Sight range must be at least 5 m.', section: 'archetypes', entry: u.name, field: 'sight_range' });
    }
    if (typeof u.armor === 'string' && u.armor && !armorNames.has(u.armor)) {
      problems.push({ path: `archetypes[${i}].armor`, message: `Unknown armour "${u.armor}".`, section: 'archetypes', entry: u.name, field: 'armor' });
    }
    if (typeof u.weapon === 'string' && u.weapon && !weaponNames.has(u.weapon)) {
      problems.push({ path: `archetypes[${i}].weapon`, message: `Unknown weapon "${u.weapon}".`, section: 'archetypes', entry: u.name, field: 'weapon' });
    }
  });

  doc.data.weapons.forEach((w, i) => {
    if (!(Number(w.damage) > 0)) {
      problems.push({ path: `weapons[${i}].damage`, message: 'Damage must be greater than 0.', section: 'weapons', entry: w.name, field: 'damage' });
    }
    if (!(Number(w.range) > 0)) {
      problems.push({ path: `weapons[${i}].range`, message: 'Range must be greater than 0 m.', section: 'weapons', entry: w.name, field: 'range' });
    }
    if (!(Number(w.reload_ticks) >= 1)) {
      problems.push({ path: `weapons[${i}].reload_ticks`, message: 'Reload must be at least 1 tick.', section: 'weapons', entry: w.name, field: 'reload_ticks' });
    }
  });

  for (const obj of doc.objects) {
    if (obj.kind === 'unit' && !archNames.has(obj.archetype)) {
      problems.push({ path: `objects.${obj.id}.archetype`, message: `Unknown archetype "${obj.archetype}".`, object: obj.id });
    }
    if (obj.kind === 'structure' && !structNames.has(obj.structure)) {
      problems.push({ path: `objects.${obj.id}.structure`, message: `Unknown building "${obj.structure}".`, object: obj.id });
    }
  }
  return problems;
}

export interface FakeSessionExtras {
  setCursor(pt: { x: number; y: number; z: number } | null): void;
  addBulkObjects(count: number): void;
}

export function createFakeSession(): EditorSession & FakeSessionExtras {
  let doc: MapDocument = createInitialDocument();
  let problems: Problem[] = validateDocument(doc);
  let workspace: Workspace = 'map';
  let tool: ToolId = 'select';
  let settings: ToolSettings = {
    radius: 12,
    strength: 0.6,
    falloff: 'soft',
    flattenTo: null,
    passage: 'blocked',
    slowCost: 3,
    paintLayer: 'Gravel road',
    place: { kind: 'unit', archetype: 'mbt_vanguard', faction: 'Vanguard' },
    deck: { width: 9, thickness: 1.2, headroom: 6, maxHealth: 900 },
    snap: 1,
  };
  let selection = new Set<ObjectId>(['u1']);
  let save: SaveState = { dirty: true, savedAt: null, autosavedAt: Date.now() - 14_000 };
  let play: PlayState = 'editing';
  let tick = 0;
  let speed: 0.5 | 1 | 2 = 1;
  let playSnapshot: MapDocument | null = null;
  let playTimer: ReturnType<typeof setInterval> | null = null;
  let cursor: { x: number; y: number; z: number } | null = { x: 124.0, y: 14.2, z: 88.5 };
  let nextId = 100;

  let undoStack: HistorySnapshot[] = [{ label: 'Move mbt_vanguard', doc }];
  let redoStack: HistorySnapshot[] = [];
  let activeGroup: { label: string; before: MapDocument } | null = null;

  const groundLayers = [
    { name: 'Meadow grass', color: [0.27, 0.35, 0.24] as const, picture: null },
    { name: 'Granite cliff', color: [0.36, 0.38, 0.41] as const, picture: null },
    { name: 'River sand', color: [0.56, 0.51, 0.4] as const, picture: null },
    { name: 'Gravel road', color: [0.42, 0.4, 0.36] as const, picture: null },
  ];

  let assets: AssetCard[] = [
    { key: 'mbt_vanguard.glb', name: 'mbt_vanguard.glb', kind: 'model', detail: '2,400 tris', preview: null },
    { key: 'ifv_recon.glb', name: 'ifv_recon.glb', kind: 'model', detail: '1,800 tris', preview: null },
    { key: 'artillery_spg.glb', name: 'artillery_spg.glb', kind: 'model', detail: '2,140 tris', preview: null },
    { key: 'war_factory.glb', name: 'war_factory.glb', kind: 'model', detail: '3,620 tris', preview: null },
    { key: 'concrete_barrier.glb', name: 'concrete_barrier.glb', kind: 'model', detail: '320 tris', preview: null },
    { key: 'pine_cluster.glb', name: 'pine_cluster.glb', kind: 'model', detail: '940 tris', preview: null },
    { key: 'grass_meadow.png', name: 'grass_meadow.png', kind: 'texture', detail: '1024 × 1024', preview: null },
    { key: 'granite_cliff.png', name: 'granite_cliff.png', kind: 'texture', detail: '1024 × 1024', preview: null },
    { key: 'river_sand.png', name: 'river_sand.png', kind: 'texture', detail: '1024 × 1024', preview: null },
    { key: 'gravel_road.png', name: 'gravel_road.png', kind: 'texture', detail: '1024 × 1024', preview: null },
  ];

  const listeners = new Set<(changes: ReadonlySet<SessionChange>) => void>();
  const emit = (...list: SessionChange[]) => {
    const set = new Set<SessionChange>(list);
    for (const fn of listeners) fn(set);
  };

  const commitDoc = (label: string, next: MapDocument, extra: SessionChange[] = []) => {
    if (!activeGroup) {
      undoStack = [...undoStack, { label, doc }];
      redoStack = [];
    }
    doc = next;
    problems = validateDocument(doc);
    save = { ...save, dirty: true, autosavedAt: Date.now() };
    emit('document', 'history', 'save', 'problems', ...extra);
  };

  const stopPlayTimer = () => {
    if (playTimer !== null) {
      clearInterval(playTimer);
      playTimer = null;
    }
  };

  const session: EditorSession & FakeSessionExtras = {
    get document() { return doc; },
    factionColor: (index) => factionHex(undefined, index),
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    get save() { return save; },
    async newMap({ name, width, depth, cellSize }) {
      doc = {
        ...createInitialDocument(),
        name,
        terrain: createInitialTerrain(width, depth, cellSize),
        objects: [],
      };
      selection = new Set();
      undoStack = [];
      redoStack = [];
      problems = validateDocument(doc);
      save = { dirty: false, savedAt: Date.now(), autosavedAt: Date.now() };
      emit('document', 'selection', 'history', 'save', 'problems');
      return true;
    },
    async open() {
      doc = createInitialDocument();
      selection = new Set(['u1']);
      undoStack = [];
      redoStack = [];
      problems = validateDocument(doc);
      save = { dirty: false, savedAt: Date.now(), autosavedAt: Date.now() };
      emit('document', 'selection', 'history', 'save', 'problems');
      return true;
    },
    async saveFile() {
      const now = Date.now();
      save = { dirty: false, savedAt: now, autosavedAt: now };
      emit('save');
      return true;
    },
    rename(name) {
      commitDoc('Rename map', { ...doc, name });
    },

    get undoLabel() { return undoStack.length > 0 ? undoStack[undoStack.length - 1].label : null; },
    get redoLabel() { return redoStack.length > 0 ? redoStack[redoStack.length - 1].label : null; },
    undo() {
      const prev = undoStack.pop();
      if (!prev) return;
      redoStack.push({ label: prev.label, doc });
      doc = prev.doc;
      problems = validateDocument(doc);
      save = { ...save, dirty: true };
      emit('document', 'history', 'save', 'problems');
    },
    redo() {
      const next = redoStack.pop();
      if (!next) return;
      undoStack.push({ label: next.label, doc });
      doc = next.doc;
      problems = validateDocument(doc);
      save = { ...save, dirty: true };
      emit('document', 'history', 'save', 'problems');
    },
    beginGroup(label) {
      if (!activeGroup) activeGroup = { label, before: doc };
    },
    endGroup() {
      if (!activeGroup) return;
      const g = activeGroup;
      activeGroup = null;
      if (g.before !== doc) {
        undoStack = [...undoStack, { label: g.label, doc: g.before }];
        redoStack = [];
        emit('history');
      }
    },
    cancelGroup() {
      if (!activeGroup) return;
      const g = activeGroup;
      activeGroup = null;
      if (g.before !== doc) {
        doc = g.before;
        problems = validateDocument(doc);
        emit('document', 'problems');
      }
    },

    get workspace() { return workspace; },
    setWorkspace(next) {
      if (workspace === next) return;
      workspace = next;
      emit('workspace');
    },
    get tool() { return tool; },
    setTool(next) {
      if (tool === next) return;
      tool = next;
      emit('tool');
    },
    get settings() { return settings; },
    setSettings(patch) {
      settings = { ...settings, ...patch };
      emit('tool');
    },

    get selection() { return selection; },
    select(ids, mode = 'replace') {
      const next = mode === 'replace' ? new Set<ObjectId>() : new Set(selection);
      for (const id of ids) {
        if (mode === 'toggle' && next.has(id)) next.delete(id);
        else next.add(id);
      }
      selection = next;
      emit('selection');
    },
    updateSelected(patch: ObjectPatch) {
      if (selection.size === 0) return;
      const nextObjects = doc.objects.map((o) =>
        selection.has(o.id) ? ({ ...o, ...patch } as MapObject) : o,
      );
      commitDoc('Edit selected', { ...doc, objects: nextObjects });
    },
    updateObject(id: ObjectId, patch: ObjectPatch) {
      const nextObjects = doc.objects.map((o) =>
        o.id === id ? ({ ...o, ...patch } as MapObject) : o,
      );
      commitDoc('Edit object', { ...doc, objects: nextObjects });
    },
    copySelected() {
      if (selection.size === 0) return;
      const copies: MapObject[] = [];
      const nextSel = new Set<ObjectId>();
      for (const o of doc.objects) {
        if (!selection.has(o.id)) continue;
        const id = `obj_${nextId++}`;
        nextSel.add(id);
        if ('from' in o) {
          copies.push({
            ...o,
            id,
            from: [o.from[0] + 4, o.from[1], o.from[2] + 4],
            to: [o.to[0] + 4, o.to[1], o.to[2] + 4],
          });
        } else {
          copies.push({ ...o, id, x: o.x + 4, z: o.z + 4 });
        }
      }
      selection = nextSel;
      commitDoc('Copy objects', { ...doc, objects: [...doc.objects, ...copies] }, ['selection']);
    },
    deleteSelected() {
      if (selection.size === 0) return;
      const remaining = doc.objects.filter((o) => !selection.has(o.id));
      selection = new Set();
      commitDoc('Delete objects', { ...doc, objects: remaining }, ['selection']);
    },
    resetCamera() {},
    focus(id) {
      const obj = doc.objects.find((o) => o.id === id);
      if (!obj) return;
      if ('from' in obj) {
        cursor = {
          x: (obj.from[0] + obj.to[0]) / 2,
          y: (obj.from[1] + obj.to[1]) / 2,
          z: (obj.from[2] + obj.to[2]) / 2,
        };
      } else {
        cursor = { x: obj.x, y: 14, z: obj.z };
      }
      emit('cursor');
    },

    setWater(level) {
      commitDoc('Set water level', { ...doc, water: level });
    },
    setEnvironment(patch) {
      const nextEnv = {
        hours: patch.hours !== undefined ? patch.hours : doc.environment.hours,
        weather: patch.weather ? { ...doc.environment.weather, ...patch.weather } : doc.environment.weather,
      };
      commitDoc('Edit environment', { ...doc, environment: nextEnv });
    },
    get groundLayers() { return groundLayers; },

    addData(section: DataSection, entry: DataEntry) {
      const list = [...doc.data[section], entry];
      commitDoc(`Add ${entry.name}`, { ...doc, data: { ...doc.data, [section]: list } });
    },
    updateData(section: DataSection, name: string, patch: Record<string, unknown>) {
      const list = doc.data[section].map((item) => {
        if (item.name !== name) return item;
        const updated: DataEntry = { ...item };
        for (const [k, v] of Object.entries(patch)) {
          if (v === undefined) delete updated[k];
          else updated[k] = v;
        }
        return updated;
      });
      commitDoc(`Edit ${name}`, { ...doc, data: { ...doc.data, [section]: list } });
    },
    removeData(section: DataSection, name: string) {
      const usedBy: string[] = [];
      if (section === 'archetypes') {
        for (const o of doc.objects) {
          if (o.kind === 'unit' && o.archetype === name) usedBy.push(o.id);
        }
      } else if (section === 'armors') {
        for (const u of doc.data.archetypes) {
          if (u.armor === name) usedBy.push(u.name);
        }
      } else if (section === 'weapons') {
        for (const u of doc.data.archetypes) {
          if (u.weapon === name) usedBy.push(u.name);
        }
      }
      if (usedBy.length > 0) return { removed: false, usedBy };
      const list = doc.data[section].filter((item) => item.name !== name);
      commitDoc(`Delete ${name}`, { ...doc, data: { ...doc.data, [section]: list } });
      return { removed: true };
    },
    get problems() { return problems; },

    get assets() { return assets; },
    async importAssets(files) {
      const added: AssetCard[] = files.map((f) => ({
        key: f.name,
        name: f.name,
        kind: /\.(png|jpg|jpeg|webp|ktx2)$/i.test(f.name) ? 'texture' : 'model',
        detail: `${Math.max(1, Math.round(f.size / 1024))} KB`,
        preview: null,
      }));
      assets = [...assets, ...added];
      emit('assets');
    },
    dropAsset(key, _clientX, _clientY) {
      const card = assets.find((a) => a.key === key);
      if (!card) return;
      if (card.kind === 'texture') {
        const layer = groundLayers.find((l) => key.toLowerCase().includes(l.name.split(' ')[1]?.toLowerCase() ?? ''));
        settings = { ...settings, paintLayer: layer?.name ?? groundLayers[0].name };
        tool = 'paint';
        emit('tool');
        return;
      }
      const id = `obj_${nextId++}`;
      const prop: MapObject = {
        kind: 'prop',
        id,
        model: card.key,
        x: cursor ? Math.round(cursor.x) : 128,
        lift: 0,
        z: cursor ? Math.round(cursor.z) : 128,
        yaw: 0,
        scale: 1,
      };
      selection = new Set([id]);
      commitDoc(`Place ${card.name}`, { ...doc, objects: [...doc.objects, prop] }, ['selection']);
    },

    get play() { return play; },
    get tick() { return tick; },
    async start() {
      if (problems.length > 0) {
        throw new Error(`Fix ${problems.length} validation problem(s) before playing.`);
      }
      playSnapshot = doc;
      play = 'playing';
      tick = 0;
      stopPlayTimer();
      playTimer = setInterval(() => {
        if (play === 'playing') {
          tick += 1;
          emit('play');
        }
      }, 100);
      emit('play');
    },
    async stop() {
      stopPlayTimer();
      if (playSnapshot) {
        doc = playSnapshot;
        playSnapshot = null;
      }
      play = 'editing';
      tick = 0;
      emit('play', 'document');
    },
    setPaused(paused) {
      if (play === 'editing') return;
      play = paused ? 'paused' : 'playing';
      emit('play');
    },
    step() {
      if (play !== 'paused') return;
      tick += 1;
      emit('play');
    },
    get speed() { return speed; },
    setSpeed(next) {
      speed = next;
      emit('play');
    },

    get cursor() { return cursor; },
    setCursor(pt) {
      cursor = pt;
      emit('cursor');
    },
    addBulkObjects(count: number) {
      const extra: MapObject[] = [];
      for (let i = 0; i < count; i++) {
        extra.push({
          kind: 'prop',
          id: `bulk_${nextId++}`,
          model: i % 2 === 0 ? 'pine_cluster.glb' : 'concrete_barrier.glb',
          x: (i * 17) % 256,
          lift: 0,
          z: (i * 29) % 256,
          yaw: 0,
          scale: 1,
        });
      }
      doc = { ...doc, objects: [...doc.objects, ...extra] };
      emit('document');
    },
  };

  return session;
}
