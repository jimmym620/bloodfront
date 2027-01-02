// A map with something of everything, for the tests of the editor. Names here are made up for them.

import { GroundPaint } from '../ground_paint';
import { type MapDocument } from './map_document';
import { createMap, setHeights, setPaint } from './edits';

export function testPaint(width = 32, depth = 24, strokes: readonly [number, number, string][] = [[0, 0, 'road']]): Uint8Array {
  const ground = new GroundPaint();
  ground.setMap({ originX: -width / 2, originZ: -depth / 2, width, depth });
  for (const [x, z, layer] of strokes) ground.paint({ x, z, radius: 4, layer });
  return ground.save();
}

export function testMap(): MapDocument {
  const base = createMap({ name: 'Test "crossing" é', width: 17, depth: 13, cellSize: 2 });
  const heights = new Float32Array([0.1, -0, 1 / 3, 12345.678, -1e-40, 5]);
  const raised = setHeights(base, { x0: 2, z0: 3, x1: 5, z1: 5 }, heights);
  return {
    ...setPaint(raised, testPaint()),
    water: -1.5,
    data: {
      armors: [{ name: 'plate', front: 10, side: 8, rear: 6, top: 4 }],
      weapons: [
        { name: 'gun', trajectory: 'direct', range: 40, muzzle_speed: 90, cooldown_ticks: 20, damage: 5, penetration: 12 },
        { name: 'mortar', trajectory: 'arcing', range: 90, min_range: 10, muzzle_speed: 40, cooldown_ticks: 60, damage: 30, penetration: 4, blast_radius: 5, knockback: 2 },
      ],
      archetypes: [
        {
          name: 'walker', locomotion: 'foot', max_health: 50, speed: 4, turn_rate: 3, radius: 0.5, hull_height: 1, eye_height: 1.6,
          size: [1, 1.8, 1], sight_range: 40, armor: 'plate', weapon: 'gun',
        },
        {
          name: 'barge', locomotion: 'ship', max_health: 300, speed: 6, turn_rate: 1, radius: 3, hull_height: 2, eye_height: 3,
          size: [4, 3, 9], sight_range: 50, armor: 'plate', weapon: null, draught: 1.5,
        },
      ],
      factions: [{ name: 'red', alliance: 0 }, { name: 'blue', alliance: 1 }],
      resources: [{ name: 'ore', starting: 100, max_storage: 500 }],
      techs: [
        { name: 'first', research_ticks: 10, costs: { ore: 5 } },
        { name: 'second', research_ticks: 20, prereq: 'first', damage_mult: 1.2 },
      ],
      structures: [{
        name: 'yard', max_health: 500, build_ticks: 100, radius: 4, supply_grant: 5, costs: { ore: 50 }, prereq_tech: 'first',
        recipes: [{ archetype: 'walker', train_ticks: 40, costs: { ore: 10 }, supply_cost: 1, prereq_tech: 'second' }],
      }],
    },
    objects: [
      { kind: 'unit', id: 'u1', archetype: 'walker', faction: 'red', x: -4, z: 2.5, yaw: 1.5 },
      { kind: 'structure', id: 's1', structure: 'yard', faction: 'blue', x: 8, z: -6 },
      { kind: 'obstacle', id: 'o1', x: 0, z: 0, size: [4, 2, 4] },
      { kind: 'prop', id: 'p1', model: 'tree', x: 3, lift: 0.5, z: 3, yaw: -1, scale: 1.25 },
      { kind: 'bridge', id: 'b1', from: [-6, 2, 0], to: [6, 2, 0], width: 4, thickness: 0.6, headroom: 0, maxHealth: 900, model: null },
      { kind: 'tunnel', id: 't1', from: [-6, 0, 8], to: [6, 0, 8], width: 4, thickness: 0, headroom: 3, maxHealth: 0, model: 'portal' },
    ],
    groundLayers: [
      { name: 'road', color: [0.2, 0.2, 0.2], tileSize: 3, roughnessValue: 0.5 },
      { name: 'moss', albedo: new Uint8Array([1, 2, 3, 250]), normal: '/art/moss_n.png', tint: [1, 0.9, 0.8], detail: { grain: 1 } },
    ],
    environment: { hours: 17.5, weather: { rain: 0.4, snow: 0, fog: 0.1, wind: [2, -1], wetness: 0.4, snowCover: 0 } },
    mapExtra: { spawn_zones: [{ x: 1 }] },
    fileExtra: { game_rules: { victory: 'points' } },
  };
}
