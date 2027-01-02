// What a map must satisfy to be played: the rules of `engine/sim/loader.blood` and of
// `Registry.problems` in `engine/sim/registry.blood`, and those of the map itself. The fields of the data
// sections are described once, here, and the Data form is drawn from the same table.

import { checkCellGrid, isRecord, MapError, OBJECT_KEYS } from './map_file';
import { CELL_GRID_KEYS, DATA_SECTIONS, type DataEntry, type DataSection, type MapDocument } from './map_document';
import { type Problem } from './session';

export type FieldType =
  | 'text' | 'number' | 'count' | 'choice'
  /** True or false. */
  | 'flag'
  /** `[width, height, length]`. */
  | 'size'
  /** The name of an entry of `section`. */
  | 'reference'
  /** An object of names in `section` to amounts. */
  | 'costs'
  /** A list of objects with the fields of `fields`. */
  | 'list';

export interface FieldSpec {
  name: string;
  type: FieldType;
  label: string;
  group: string;
  unit?: string;
  required: boolean;
  /** What the engine takes when the field is left out. */
  default?: number;
  /** The same for a flag. */
  on?: boolean;
  choices?: readonly string[];
  section?: DataSection;
  fields?: readonly FieldSpec[];
  /** For numbers and counts; amounts of `costs` are never negative. */
  rule?: 'positive' | 'not_negative';
}

type Extra = Partial<FieldSpec>;
const field = (group: string) => (name: string, type: FieldType, label: string, extra: Extra = {}): FieldSpec =>
  ({ name, type, label, group, required: false, ...extra });

const general = field('General');
const armor = field('Armour');
const range = field('Range');
const firing = field('Firing');
const damage = field('Damage');
const crater = field('Crater');
const movement = field('Movement');
const shape = field('Shape');
const combat = field('Combat');
const economy = field('Economy');
const effect = field('Effects');

const NAME = general('name', 'text', 'Name', { required: true });
const needed: Extra = { required: true, rule: 'positive' };
const amount = (fallback: number): Extra => ({ default: fallback, rule: 'not_negative' });
const needs: Extra = { required: true, rule: 'not_negative' };
const COSTS = economy('costs', 'costs', 'Costs', { section: 'resources' });

const RECIPE_FIELDS: readonly FieldSpec[] = [
  general('archetype', 'reference', 'Unit', { required: true, section: 'archetypes' }),
  general('train_ticks', 'count', 'Training time', { required: true, unit: 'ticks' }),
  COSTS,
  economy('supply_cost', 'count', 'Supply cost', { default: 0 }),
  general('prereq_tech', 'reference', 'Needs research', { section: 'techs' }),
];

export const DATA_FIELDS: Record<DataSection, readonly FieldSpec[]> = {
  armors: [
    NAME,
    armor('front', 'number', 'Front', needed),
    armor('side', 'number', 'Side', needed),
    armor('rear', 'number', 'Rear', needed),
    armor('top', 'number', 'Top', needed),
  ],
  weapons: [
    NAME,
    firing('trajectory', 'choice', 'Trajectory', { required: true, choices: ['direct', 'arcing'] }),
    range('range', 'number', 'Range', { ...needed, unit: 'm' }),
    range('min_range', 'number', 'Shortest range', { ...amount(0), unit: 'm' }),
    firing('muzzle_speed', 'number', 'Muzzle speed', { ...needed, unit: 'm/s' }),
    firing('cooldown_ticks', 'count', 'Reload time', { ...needed, unit: 'ticks' }),
    damage('damage', 'number', 'Damage', needs),
    damage('penetration', 'number', 'Penetration', needs),
    damage('blast_radius', 'number', 'Blast radius', { ...amount(0), unit: 'm' }),
    crater('crater_radius', 'number', 'Crater radius', { ...amount(0), unit: 'm' }),
    crater('crater_depth', 'number', 'Crater depth', { ...amount(0), unit: 'm' }),
    firing('dispersion', 'number', 'Aim error', { ...amount(0), unit: 'rad' }),
    damage('orbit_damage', 'number', 'Damage to orbit', amount(0)),
    damage('knockback', 'number', 'Knockback', { ...amount(0), unit: 'm/s' }),
    firing('targets_ground', 'flag', 'Fires at ground targets', { on: true }),
    firing('targets_air', 'flag', 'Fires at aircraft', { on: true }),
    firing('lead', 'flag', 'Leads moving targets', { on: false }),
    firing('fuse_radius', 'number', 'Proximity fuse', { ...amount(0), unit: 'm' }),
  ],
  archetypes: [
    NAME,
    movement('locomotion', 'choice', 'Movement', { required: true, choices: ['foot', 'vehicle', 'air', 'ship', 'amphibious'] }),
    combat('max_health', 'number', 'Health', needed),
    movement('speed', 'number', 'Speed', { ...needs, unit: 'm/s' }),
    movement('reverse_speed', 'number', 'Reverse speed', { ...amount(0), unit: 'm/s' }),
    movement('turn_rate', 'number', 'Turn speed', { ...needs, unit: 'rad/s' }),
    shape('radius', 'number', 'Radius', { ...needed, unit: 'm' }),
    shape('hull_height', 'number', 'Hull height', { ...needed, unit: 'm' }),
    shape('eye_height', 'number', 'Eye height', { required: true, unit: 'm' }),
    shape('size', 'size', 'Size', { required: true, unit: 'm' }),
    combat('sight_range', 'number', 'Sight range', { ...needs, unit: 'm' }),
    combat('armor', 'reference', 'Armour', { required: true, section: 'armors' }),
    combat('weapon', 'reference', 'Weapon', { section: 'weapons' }),
    movement('cruise_altitude', 'number', 'Flying height', { ...amount(0), unit: 'm' }),
    movement('acceleration', 'number', 'Acceleration', { ...amount(0), unit: 'm/s²' }),
    movement('mass', 'number', 'Mass', { default: 1, rule: 'positive' }),
    movement('slope_slowdown', 'number', 'Slowdown uphill', amount(0)),
    movement('wade_depth', 'number', 'Wading depth', { ...amount(0.5), unit: 'm' }),
    movement('draught', 'number', 'Draught', { default: 1, unit: 'm' }),
    combat('death_weapon', 'reference', 'Goes off when destroyed', { section: 'weapons' }),
    combat('crash_damage', 'number', 'Damage of its wreck', amount(0)),
    movement('min_speed', 'number', 'Slowest flying speed', { ...amount(0), unit: 'm/s' }),
  ],
  factions: [NAME, general('alliance', 'count', 'Alliance', { required: true })],
  resources: [
    NAME,
    economy('starting', 'number', 'Starting amount', amount(0)),
    economy('max_storage', 'number', 'Storage limit', { default: 0 }),
  ],
  techs: [
    NAME,
    COSTS,
    general('research_ticks', 'count', 'Research time', { required: true, unit: 'ticks' }),
    general('prereq', 'reference', 'Needs research', { section: 'techs' }),
    effect('damage_mult', 'number', 'Damage multiplier', amount(1)),
    effect('armor_mult', 'number', 'Armour multiplier', amount(1)),
    effect('speed_mult', 'number', 'Speed multiplier', amount(1)),
    effect('income_mult', 'number', 'Income multiplier', amount(1)),
  ],
  structures: [
    NAME,
    combat('max_health', 'number', 'Health', needed),
    general('build_ticks', 'count', 'Build time', { required: true, unit: 'ticks' }),
    shape('radius', 'number', 'Radius', { ...needs, unit: 'm' }),
    economy('supply_grant', 'count', 'Supply provided', { default: 0 }),
    COSTS,
    economy('recipes', 'list', 'Trains', { fields: RECIPE_FIELDS }),
    general('prereq_tech', 'reference', 'Needs research', { section: 'techs' }),
  ],
};

const MAX_COUNT = 0xffff_ffff;

type Report = (path: string, message: string, field: string) => void;
type Names = Record<DataSection, ReadonlySet<string>>;

/** The engine holds numbers as f32, so they are judged as it will see them. */
const asF32 = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(Math.fround(v)) ? Math.fround(v) : null);

function checkNumber(value: unknown, path: string, key: string, rule: FieldSpec['rule'], report: Report): void {
  const n = asF32(value);
  if (n === null) report(path, 'expected a finite number', key);
  else if (rule === 'positive' && !(n > 0)) report(path, 'must be positive', key);
  else if (rule === 'not_negative' && n < 0) report(path, 'must not be negative', key);
}

/** `names` is what references may name; for a tech's `prereq`, only the techs before it. */
function checkFields(entry: Record<string, unknown>, path: string, fields: readonly FieldSpec[], names: Names, report: Report, top?: string): void {
  for (const key of Object.keys(entry)) {
    if (entry[key] !== undefined && !fields.some((f) => f.name === key)) report(`${path}.${key}`, 'unknown field', top ?? key);
  }
  for (const spec of fields) {
    const at = `${path}.${spec.name}`;
    const key = top ?? spec.name;
    const value = entry[spec.name];
    if (value === undefined || (spec.type === 'reference' && value === null)) {
      if (spec.required) report(at, 'missing', key);
      continue;
    }
    switch (spec.type) {
      case 'text':
        if (typeof value !== 'string') report(at, 'expected a string', key);
        break;
      case 'number':
        checkNumber(value, at, key, spec.rule, report);
        break;
      case 'count':
        if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > MAX_COUNT) {
          report(at, `expected a whole number from 0 to ${MAX_COUNT}`, key);
        } else if (spec.rule === 'positive' && value === 0) report(at, 'must be at least 1', key);
        break;
      case 'flag':
        if (typeof value !== 'boolean') report(at, 'expected true or false', key);
        break;
      case 'choice':
        if (!spec.choices!.includes(value as string)) {
          const quoted = spec.choices!.map((c) => `"${c}"`);
          report(at, `expected ${quoted.slice(0, -1).join(', ')} or ${quoted.at(-1)}`, key);
        }
        break;
      case 'size':
        if (!Array.isArray(value) || value.length !== 3) report(at, 'expected [width, height, length]', key);
        else value.forEach((v) => checkNumber(v, at, key, undefined, report));
        break;
      case 'reference':
        // A recipe may still give an index that names no archetype of this map
        if (typeof value === 'number') report(at, `\`${value}\` is not defined`, key);
        else if (typeof value !== 'string') report(at, 'expected a string', key);
        else if (!names[spec.section!].has(value)) report(at, `\`${value}\` is not defined`, key);
        break;
      case 'costs':
        if (!isRecord(value)) {
          report(at, 'expected an object', key);
          break;
        }
        for (const [name, cost] of Object.entries(value)) {
          if (!names[spec.section!].has(name)) report(`${at}.${name}`, `\`${name}\` is not defined`, key);
          else checkNumber(cost, `${at}.${name}`, key, 'not_negative', report);
        }
        break;
      case 'list':
        if (!Array.isArray(value)) report(at, 'expected an array', key);
        else value.forEach((item, i) => {
          if (!isRecord(item)) report(`${at}[${i}]`, 'expected an object', key);
          else checkFields(item, `${at}[${i}]`, spec.fields!, names, report, key);
        });
        break;
    }
  }
}

/** The rules that weigh one field against another. */
function checkTogether(section: DataSection, entry: DataEntry, path: string, report: Report): void {
  const get = (key: string, fallback?: number): number | null => asF32(entry[key] ?? fallback);
  if (section === 'weapons') {
    const [near, far] = [get('min_range', 0), get('range')];
    if (near !== null && far !== null && far > 0 && near >= far) report(`${path}.min_range`, 'must be less than range', 'min_range');
    const [ground, air, orbit] = [entry.targets_ground ?? true, entry.targets_air ?? true, get('orbit_damage', 0)];
    if (ground === false && air === false && !(orbit !== null && orbit > 0)) report(`${path}.targets_air`, 'needs targets_ground or targets_air', 'targets_air');
    if (entry.lead === true && entry.trajectory === 'arcing') report(`${path}.lead`, 'lead is only for direct fire', 'lead');
    const [fuse, blast] = [get('fuse_radius', 0), get('blast_radius', 0)];
    if (fuse !== null && blast !== null && fuse > Math.max(blast, 0)) report(`${path}.fuse_radius`, 'must be at most blast_radius', 'fuse_radius');
  } else if (section === 'archetypes') {
    const [hull, eye, draught] = [get('hull_height'), get('eye_height'), get('draught', 1)];
    if (hull !== null && eye !== null && eye < hull) report(`${path}.eye_height`, 'must be at least hull_height', 'eye_height');
    if (entry.locomotion === 'ship' && draught !== null && !(draught > 0)) report(`${path}.draught`, 'a ship needs a positive draught', 'draught');
    if (entry.locomotion === 'amphibious' && draught !== null && !(draught > 0 && draught < (eye ?? Infinity))) {
      report(`${path}.draught`, 'needs 0 < draught < eye_height to swim', 'draught');
    }
    const [slowest, speed, turn] = [get('min_speed', 0), get('speed'), get('turn_rate')];
    if (slowest !== null && slowest > 0) {
      const wrong = (message: string): void => report(`${path}.min_speed`, message, 'min_speed');
      if (entry.locomotion !== 'air') wrong('only air units have a min_speed');
      if (speed !== null && slowest > speed) wrong('must not be above speed');
      if (turn !== null && !(turn > 0)) wrong('needs a turn_rate');
    }
  }
}

function checkMap(doc: MapDocument, names: Names, out: Problem[]): void {
  const { width, depth, cellSize, originX, originZ } = doc.terrain;
  const [farX, farZ] = [originX + (width - 1) * cellSize, originZ + (depth - 1) * cellSize];
  const outside = (x: number, z: number): boolean => x < originX || x > farX || z < originZ || z > farZ;
  for (const key of CELL_GRID_KEYS) {
    const grid = doc[key];
    if (!grid) continue;
    try {
      checkCellGrid(grid, key, width, depth);
    } catch (error) {
      if (!(error instanceof MapError)) throw error;
      // The error's own text begins with the path, which a problem gives apart
      out.push({ path: error.path, message: error.message.slice(error.path.length + 2) });
    }
  }
  doc.objects.forEach((o, i) => {
    const report = (key: string, message: string): void => {
      out.push({ path: `map.objects[${i}].${OBJECT_KEYS[key] ?? key}`, message, object: o.id, field: key });
    };
    const named = (key: 'archetype' | 'structure' | 'faction' | 'owner' | 'resource', section: DataSection, name: string): void => {
      if (!names[section].has(name)) report(key, `\`${name}\` is not defined`);
    };
    if (o.kind === 'unit') named('archetype', 'archetypes', o.archetype);
    if (o.kind === 'structure') named('structure', 'structures', o.structure);
    if (o.kind === 'unit' || o.kind === 'structure') named('faction', 'factions', o.faction);
    if ('from' in o) {
      for (const end of ['from', 'to'] as const) if (outside(o[end][0], o[end][2])) report(end, 'is outside the terrain');
      if (o.from[0] === o.to[0] && o.from[2] === o.to[2]) report('to', 'needs a length: both ends are at the same place');
      if (!(o.width > 0)) report('width', 'must be positive');
      if (o.kind === 'tunnel' && !(o.headroom > 0)) report('headroom', 'must be positive');
    } else if (outside(o.x, o.z)) {
      report('x', 'is outside the terrain');
    }
    if (o.kind === 'obstacle' && !o.size.every((side) => Math.fround(side) > 0)) report('size', 'must be positive');
    if (o.kind === 'capture_point' || o.kind === 'resource_node') {
      if (!(Math.fround(o.radius) > 0)) report('radius', 'must be positive');
      if (o.resource !== null) named('resource', 'resources', o.resource);
      if (o.kind === 'capture_point' && o.owner !== null) named('owner', 'factions', o.owner);
      const amounts = o.kind === 'capture_point'
        ? { captureRate: o.captureRate, income: o.income, victoryPoints: o.victoryPoints }
        : { amount: o.amount, harvest: o.harvest };
      for (const [key, value] of Object.entries(amounts)) if (Math.fround(value) < 0) report(key, 'must not be negative');
    }
  });
}

export function findProblems(doc: MapDocument): Problem[] {
  const out: Problem[] = [];
  const names = Object.fromEntries(DATA_SECTIONS.map((s) => [s, new Set(doc.data[s].map((e) => e.name))])) as unknown as Names;
  for (const section of DATA_SECTIONS) {
    const earlier = new Set<string>();
    doc.data[section].forEach((entry, i) => {
      const path = `${section}[${i}]`;
      const report: Report = (at, message, key) => {
        out.push({ path: at, message, section, entry: entry.name, field: key });
      };
      checkFields(entry, path, DATA_FIELDS[section], section === 'techs' ? { ...names, techs: earlier } : names, report);
      checkTogether(section, entry, path, report);
      if (earlier.has(entry.name)) report(`${path}.name`, `\`${entry.name}\` is already defined`, 'name');
      earlier.add(entry.name);
    });
  }
  checkMap(doc, names, out);
  return out;
}
