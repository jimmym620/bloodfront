// @ts-ignore -- bun:test is provided by the Bun test runner at runtime
import { describe, expect, test } from 'bun:test';
// @ts-ignore -- node:fs is provided by Bun
import { readFileSync } from 'node:fs';
import { DATA_FIELDS, findProblems } from './checks';
import { DATA_SECTIONS, type DataSection, type MapDocument, type MapObject } from './map_document';
import { type MapCapturePoint } from './map_document';
import { testMap } from './test_map';

const withEntry = (section: DataSection, at: number, patch: Record<string, unknown>): MapDocument => {
  const doc = testMap();
  const entries = doc.data[section].map((e, i) => (i === at ? JSON.parse(JSON.stringify({ ...e, ...patch })) : e));
  return { ...doc, data: { ...doc.data, [section]: entries } };
};
const found = (doc: MapDocument): string[] => findProblems(doc).map((p) => `${p.path}: ${p.message}`);

describe('the data is checked as the loader checks it', () => {
  test('a good map has no problems', () => {
    expect(found(testMap())).toEqual([]);
  });

  const cases: [DataSection, number, Record<string, unknown>, string][] = [
    ['armors', 0, { rear: 0 }, 'armors[0].rear: must be positive'],
    ['armors', 0, { front: undefined }, 'armors[0].front: missing'],
    ['armors', 0, { colour: 'red' }, 'armors[0].colour: unknown field'],
    ['weapons', 0, { trajectory: 'flat' }, 'weapons[0].trajectory: expected "direct" or "arcing"'],
    ['weapons', 0, { range: 'far' }, 'weapons[0].range: expected a finite number'],
    ['weapons', 0, { range: 1e39 }, 'weapons[0].range: expected a finite number'],
    ['weapons', 0, { min_range: 40 }, 'weapons[0].min_range: must be less than range'],
    ['weapons', 0, { min_range: -1 }, 'weapons[0].min_range: must not be negative'],
    ['weapons', 0, { muzzle_speed: 0 }, 'weapons[0].muzzle_speed: must be positive'],
    ['weapons', 0, { cooldown_ticks: 0 }, 'weapons[0].cooldown_ticks: must be at least 1'],
    ['weapons', 0, { cooldown_ticks: 1.5 }, 'weapons[0].cooldown_ticks: expected a whole number from 0 to 4294967295'],
    ['weapons', 0, { knockback: -1 }, 'weapons[0].knockback: must not be negative'],
    ['weapons', 0, { blast_radius: null }, 'weapons[0].blast_radius: expected a finite number'],
    ['archetypes', 0, { max_health: 0 }, 'archetypes[0].max_health: must be positive'],
    ['archetypes', 0, { speed: -1 }, 'archetypes[0].speed: must not be negative'],
    ['archetypes', 0, { eye_height: 0.5 }, 'archetypes[0].eye_height: must be at least hull_height'],
    ['archetypes', 0, { mass: 0 }, 'archetypes[0].mass: must be positive'],
    ['archetypes', 0, { wade_depth: -1 }, 'archetypes[0].wade_depth: must not be negative'],
    ['archetypes', 0, { size: [1, 2] }, 'archetypes[0].size: expected [width, height, length]'],
    ['archetypes', 0, { armor: null }, 'archetypes[0].armor: missing'],
    ['archetypes', 0, { armor: 'paper' }, 'archetypes[0].armor: `paper` is not defined'],
    ['archetypes', 0, { weapon: 'bow' }, 'archetypes[0].weapon: `bow` is not defined'],
    ['archetypes', 1, { draught: 0 }, 'archetypes[1].draught: a ship needs a positive draught'],
    ['archetypes', 1, { locomotion: 'amphibious', draught: 3 }, 'archetypes[1].draught: needs 0 < draught < eye_height to swim'],
    ['factions', 0, { alliance: -1 }, 'factions[0].alliance: expected a whole number from 0 to 4294967295'],
    ['factions', 1, { name: 'red' }, 'factions[1].name: `red` is already defined'],
    ['resources', 0, { starting: -5 }, 'resources[0].starting: must not be negative'],
    ['techs', 0, { prereq: 'second' }, 'techs[0].prereq: `second` is not defined'],
    ['techs', 0, { costs: { gold: 1 } }, 'techs[0].costs.gold: `gold` is not defined'],
    ['techs', 0, { costs: { ore: -1 } }, 'techs[0].costs.ore: must not be negative'],
    ['techs', 0, { costs: 4 }, 'techs[0].costs: expected an object'],
    ['techs', 1, { speed_mult: -1 }, 'techs[1].speed_mult: must not be negative'],
    ['structures', 0, { max_health: 0 }, 'structures[0].max_health: must be positive'],
    ['structures', 0, { recipes: {} }, 'structures[0].recipes: expected an array'],
    ['structures', 0, { recipes: [{ archetype: 'walker' }] }, 'structures[0].recipes[0].train_ticks: missing'],
    ['structures', 0, { recipes: [{ archetype: 7, train_ticks: 1 }] }, 'structures[0].recipes[0].archetype: `7` is not defined'],
    ['structures', 0, { recipes: [{ archetype: 'walker', train_ticks: 1, speed: 1 }] }, 'structures[0].recipes[0].speed: unknown field'],
  ];
  test.each(cases)('%s %i %o', (section: DataSection, at: number, patch: Record<string, unknown>, problem: string) => {
    // A changed name or alliance also breaks what referred to it
    expect(found(withEntry(section, at, patch))).toContain(problem);
  });

  test('a problem says which entry and field it is about', () => {
    const [problem] = findProblems(withEntry('structures', 0, { recipes: [{ archetype: 'walker' }] }));
    expect(problem).toMatchObject({ section: 'structures', entry: 'yard', field: 'recipes' });
  });

  test('every field the loader knows is described', () => {
    const loader = readFileSync(new URL('../../../../engine/sim/loader.blood', import.meta.url), 'utf8') as string;
    const described = new Set(DATA_SECTIONS.flatMap((s) =>
      DATA_FIELDS[s].flatMap((f) => [f.name, ...(f.fields?.map((g) => g.name) ?? [])])));
    const lists = [...loader.matchAll(/check_entry\([^,]+, [^,]+, \[([^\]]*)\]/g)];
    expect(lists.length).toBeGreaterThanOrEqual(8);
    for (const list of lists) for (const [, name] of list[1]!.matchAll(/"(\w+)"/g)) expect(described).toContain(name);
    // The form shows these
    for (const section of DATA_SECTIONS) for (const f of DATA_FIELDS[section]) expect(f.label[0]).toBe(f.label[0]!.toUpperCase());
  });
});

describe('the map is checked', () => {
  const withObject = (id: string, patch: Record<string, unknown>): string[] => {
    const doc = testMap();
    return found({ ...doc, objects: doc.objects.map((o) => (o.id === id ? ({ ...o, ...patch } as MapObject) : o)) });
  };

  test('objects name what exists, stand on the terrain and have a size', () => {
    expect(withObject('u1', { archetype: 'gone', faction: 'none' })).toEqual([
      'map.objects[0].archetype: `gone` is not defined', 'map.objects[0].faction: `none` is not defined',
    ]);
    expect(withObject('s1', { structure: 'gone' })).toEqual(['map.objects[1].structure: `gone` is not defined']);
    expect(withObject('o1', { x: 17 })).toEqual(['map.objects[2].x: is outside the terrain']);
    expect(withObject('b1', { to: [99, 2, 0] })).toEqual(['map.objects[4].to: is outside the terrain']);
    expect(withObject('b1', { to: [-6, 5, 0] })).toEqual(['map.objects[4].to: needs a length: both ends are at the same place']);
    expect(withObject('t1', { headroom: 0, width: 0 })).toHaveLength(2);
    expect(findProblems({ ...testMap(), objects: [{ kind: 'obstacle', id: 'far', x: 0, z: -99, size: [1, 1, 1] }] })[0]!.object).toBe('far');
  });
});

test('capture points and resource nodes', () => {
  const doc = testMap();
  const bad: MapDocument = {
    ...doc,
    objects: [
      { kind: 'capture_point', id: 'c', x: 0, z: 0, radius: 0, owner: 'green', captureRate: -1, resource: 'gold', income: -1, victoryPoints: -1 },
      { kind: 'resource_node', id: 'n', x: 99, z: 0, radius: 2, resource: 'gold', amount: -1, harvest: -1 },
    ],
  };
  expect(findProblems(bad).map((p) => `${p.path}: ${p.message}`).sort()).toEqual([
    'map.objects[0].capture_rate: must not be negative',
    'map.objects[0].income: must not be negative',
    'map.objects[0].owner: `green` is not defined',
    'map.objects[0].radius: must be positive',
    'map.objects[0].resource: `gold` is not defined',
    'map.objects[0].victory_points: must not be negative',
    'map.objects[1].amount: must not be negative',
    'map.objects[1].harvest: must not be negative',
    'map.objects[1].resource: `gold` is not defined',
    'map.objects[1].x: is outside the terrain',
  ]);
  const fine = { ...doc, objects: [{ ...(bad.objects[0] as MapCapturePoint), radius: 3, owner: null, captureRate: 0, resource: null, income: 0, victoryPoints: 0 }] };
  expect(findProblems(fine)).toEqual([]);
});
