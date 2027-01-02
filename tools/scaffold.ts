#!/usr/bin/env bun
/**
 * `bloodfront new <target-dir> [--name <pkg-name>] [--engine <spec>]`
 * Writes a complete, playable game that depends on the engine as an installed package: starter
 * scenario, CLI and test files in Blood, and a small web page that runs it with `createGame`.
 */

import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { ENGINE_ROOT, syncGame } from './sync';

const engine = JSON.parse(readFileSync(resolve(ENGINE_ROOT, 'package.json'), 'utf8'));

const args = process.argv.slice(2);
let destArg = '';
let explicitName = '';
// By default the tag of the engine that is scaffolding, so the game matches what wrote it.
let engineSpec = `${engine.repository}#v${engine.version}`;
for (let i = 0; i < args.length; i++) {
  const a = args[i]!;
  if (a === '--name' && i + 1 < args.length) {
    explicitName = args[++i]!;
  } else if (a === '--engine' && i + 1 < args.length) {
    engineSpec = args[++i]!;
  } else if (!destArg) {
    destArg = a;
  }
}

if (!destArg) {
  console.error('usage: bloodfront new <directory> [--name <package_name>] [--engine <dependency spec>]');
  process.exit(2);
}

const destDir = resolve(process.cwd(), destArg);
const rawName = explicitName || basename(destDir);
const pkgName = rawName.toLowerCase().replace(/[^a-z0-9_]/g, '_').replace(/^[^a-z]/, 'g_');

if (existsSync(resolve(destDir, 'package.blood'))) {
  console.error(`bloodfront new: ${destDir} already contains a package.blood`);
  process.exit(1);
}

mkdirSync(resolve(destDir, 'src'), { recursive: true });
mkdirSync(resolve(destDir, 'public/assets'), { recursive: true });
copyFileSync(resolve(ENGINE_ROOT, 'package.lock'), resolve(destDir, 'package.lock'));

writeFileSync(
  resolve(destDir, 'package.blood'),
  `Package {
    name: "${pkgName}"
    entry: "${pkgName}.main"
    caps: [.Stdio, .Env, .Fs, .Scheduler]
    test_caps: []
    deps: [
        Dep { name: "bfcore", caps: [] }
        Dep { name: "bfsim", caps: [] }
        Dep { name: "bforbital", caps: [] }
        Dep { name: "bfground", caps: [] }
        Dep { name: "bfrender", caps: [] }
        Dep { name: "bfui", caps: [] }
        Dep { name: "bfqa", caps: [] }
        Dep { name: "bfcli", caps: [.Stdio, .Fs] }
        Dep { name: "bfweb", caps: [] }
    ]
    ffi: Ffi { symbols: ["bf_*"] }
}
`,
);

writeFileSync(
  resolve(destDir, 'scenario.blood'),
  `namespace ${pkgName}

// Starter RTS scenario scaffolded by \`bloodfront new\`.
// Customize factions, armor plates, weapons, unit archetypes, terrain, visuals, and orbital support here.

pub const NAME: str = "${pkgName}"
pub const DT: f32 = 1.0 / 30.0

pub const WIDTH: u64 = 64
pub const DEPTH: u64 = 64
pub const CELL: f32 = 2.0
pub const HALF: f32 = 63.0

pub const ALPHA: bfsim.FactionId = bfsim.FactionId { index: 0 }
pub const BETA: bfsim.FactionId = bfsim.FactionId { index: 1 }

pub const STRIKER: bfsim.ArchetypeId = bfsim.ArchetypeId { index: 0 }
pub const INFANTRY: bfsim.ArchetypeId = bfsim.ArchetypeId { index: 1 }

priv fn v2(x: f32, y: f32) -> bfcore.Vec2 { bfcore.Vec2 { x, y } }
priv fn v3(x: f32, y: f32, z: f32) -> bfcore.Vec3 { bfcore.Vec3 { x, y, z } }

pub fn registry() -> bfsim.Registry {
    let r = bfsim.Registry.new()
    let plate = r.add_armor("composite", bfsim.ArmorDef { front: 90.0, side: 45.0, rear: 20.0, top: 15.0 })
    let rig = r.add_armor("rig", bfsim.ArmorDef { front: 4.0, side: 3.0, rear: 3.0, top: 3.0 })
    let cannon = r.add_weapon("railgun", bfsim.WeaponDef {
        trajectory: .Direct, range: 70.0, min_range: 0.0, muzzle_speed: 220.0, cooldown_ticks: 60
        damage: 75.0, penetration: 95.0, blast_radius: 0.0, crater_radius: 0.0, crater_depth: 0.0
        dispersion: 0.012, orbit_damage: 0.0
    })
    let carbine = r.add_weapon("carbine", bfsim.WeaponDef {
        trajectory: .Direct, range: 42.0, min_range: 0.0, muzzle_speed: 280.0, cooldown_ticks: 20
        damage: 7.0, penetration: 5.0, blast_radius: 0.0, crater_radius: 0.0, crater_depth: 0.0
        dispersion: 0.02, orbit_damage: 0.0
    })
    let _ = r.add_archetype("Striker Tank", bfsim.ArchetypeDef {
        locomotion: .Vehicle, max_health: 220.0, speed: 5.5, reverse_speed: 2.5, turn_rate: 1.4, radius: 1.8
        hull_height: 1.0, eye_height: 2.3, size: v3(3.2, 2.3, 5.4), sight_range: 85.0
        armor: plate, weapon: .Some(cannon)
    })
    let _ = r.add_archetype("Trooper", bfsim.ArchetypeDef {
        locomotion: .Foot, max_health: 32.0, speed: 3.2, reverse_speed: 0.0, turn_rate: 6.0, radius: 0.5
        hull_height: 0.9, eye_height: 1.7, size: v3(0.8, 1.7, 0.8), sight_range: 60.0
        armor: rig, weapon: .Some(carbine)
    })
    let _ = r.add_faction("alpha", bfsim.FactionDef { alliance: 0 })
    let _ = r.add_faction("beta", bfsim.FactionDef { alliance: 1 })
    r
}

pub fn visuals() -> bfrender.VisualRegistry {
    let vr = bfrender.VisualRegistry.new()
    vr.set_archetype(STRIKER, bfrender.ArchetypeStyle { mesh: .TrackedArmor, scale_bias: v3(1.0, 1.0, 1.0) })
    vr.set_archetype(INFANTRY, bfrender.ArchetypeStyle { mesh: .SquadTrooper, scale_bias: v3(1.0, 1.0, 1.0) })
    vr.set_faction(ALPHA, bfrender.FactionStyle {
        primary: bfrender.Rgb.new(0.18, 0.56, 0.78)
        secondary: bfrender.Rgb.new(0.32, 0.74, 0.92)
        accent: bfrender.Rgb.new(0.58, 0.96, 1.0)
    })
    vr.set_faction(BETA, bfrender.FactionStyle {
        primary: bfrender.Rgb.new(0.76, 0.24, 0.18)
        secondary: bfrender.Rgb.new(0.90, 0.40, 0.26)
        accent: bfrender.Rgb.new(1.0, 0.74, 0.38)
    })
    vr
}

pub fn ability_metas() -> Vec<bfui.AbilityMeta> {
    [
        bfui.AbilityMeta { asset: 0, slot: 0, label: "ORBITAL STRIKE", hotkey: "1" }
        bfui.AbilityMeta { asset: 0, slot: 1, label: "DROP POD", hotkey: "2" }
    ]
}

priv fn bump(d: f32, half_width: f32) -> f32 {
    let q = d / half_width
    let t = std.f32.max(0.0, 1.0 - q * q)
    t * t
}

pub fn terrain() -> bfground.Terrain {
    let t = bfground.Terrain.flat(WIDTH, DEPTH, CELL, v2(0.0 - HALF, 0.0 - HALF), 0.0)
    for iz in 0..DEPTH {
        for ix in 0..WIDTH {
            let x = t.world_x(ix)
            t.set_height(ix, iz, 9.0 * bump(x.abs() - 28.0, 18.0))
        }
    }
    t.max_climb = 2.6
    t.add_obstacle(bfcore.Aabb { min: v3(-4.0, 0.0, -4.0), max: v3(4.0, 3.6, 4.0) })
    let _ = t.take_dirty()
    t
}

pub fn theater() -> bforbital.OrbitalTheater {
    let t = bforbital.OrbitalTheater.new()
    let strike = t.add_support(bforbital.SupportDef {
        payload: .Strike { damage: 350.0, penetration: 280.0, blast_radius: 8.5, crater_radius: 6.0, crater_depth: 3.5, altitude: 360.0, fall_speed: 220.0 }
        delay_ticks: 45, cooldown_ticks: 360, min_dominance: 0.5
    })
    let pod = t.add_support(bforbital.SupportDef {
        payload: .DropPod { archetype: INFANTRY.index, count: 4, altitude: 300.0, fall_speed: 90.0 }
        delay_ticks: 25, cooldown_ticks: 260, min_dominance: 0.0
    })
    let _ = t.add_asset(ALPHA.index, 500.0, 2.0, [strike, pod])
    let _ = t.add_asset(BETA.index, 400.0, 1.0, [strike, pod])
    t
}

pub fn build(seed: u64) -> bfground.Battle {
    let b = bfground.Battle.new(registry(), terrain(), theater(), seed, DT, bfground.Config.default())
    let east = std.f32.PI * 0.5
    let west = 0.0 - std.f32.PI * 0.5
    let a0 = b.spawn(STRIKER, ALPHA, v2(-30.0, -14.0), east, bfsim.NO_SQUAD)
    let a1 = b.spawn(STRIKER, ALPHA, v2(-30.0, 14.0), east, bfsim.NO_SQUAD)
    let b0 = b.spawn(STRIKER, BETA, v2(34.0, -12.0), west, bfsim.NO_SQUAD)
    let b1 = b.spawn(STRIKER, BETA, v2(34.0, 12.0), west, bfsim.NO_SQUAD)
    b.command(15, .AttackMove { unit: a0, to: v2(-8.0, -10.0) })
    b.command(15, .AttackMove { unit: a1, to: v2(-8.0, 10.0) })
    b.command(20, .AttackMove { unit: b0, to: v2(8.0, -10.0) })
    b.command(20, .AttackMove { unit: b1, to: v2(8.0, 10.0) })
    b.command(60, .CallSupport { faction: ALPHA.index, asset: 0, slot: 1, at: v2(-10.0, 0.0) })
    b
}

/// This game's own commands and per-tick rules (see \`bfground.GameRules\`). None yet.
pub fn rules() -> bfground.GameRules { bfground.GameRules.none() }
`,
);

writeFileSync(
  resolve(destDir, 'main.blood'),
  `namespace ${pkgName}

pub fn main() -> u8 needs { std.sys.Env, std.sys.Stdio, std.sys.Fs } {
    provide { std.tasks.PoolTasks } {
        bfcli.run(std.os.args(), NAME, { seed => build(seed) }, rules())
    }
}
`,
);

writeFileSync(
  resolve(destDir, 'web.blood'),
  `namespace ${pkgName}

// The WASM build. \`abi_exports.blood\`, written by \`bloodfront exports\`, forwards everything else
// to the engine; export a name here to do it your own way.

@export("bf_create")
pub fn bf_create(seed: u64) -> u64 { bfweb.adopt_styled(build(seed), visuals(), ability_metas(), ALPHA.index) }
`,
);

writeFileSync(
  resolve(destDir, 'game_tests.blood'),
  `namespace ${pkgName}

test "starter scenario is deterministic with zero invariant problems" {
    let v = bfqa.verify(NAME, 1, 400, 50, build, rules())
    assert v.ok && v.failures.len() == 0
    let b = build(1)
    b.run(400, rules())
    let m = bfqa.metrics(NAME, 1, b)
    assert m.problems.len() == 0 && m.shots > 0 && m.drop_pods >= 1
}
`,
);

const json = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;

writeFileSync(
  resolve(destDir, 'package.json'),
  json({
    name: pkgName.replaceAll('_', '-'),
    private: true,
    type: 'module',
    scripts: {
      dev: 'bloodfront build-wasm && vite',
      build: 'bloodfront build-wasm && tsc --noEmit && vite build',
      test: 'blood test .',
      check: 'bloodfront exports && blood check && tsc --noEmit',
    },
    dependencies: { bloodfront: engineSpec },
    devDependencies: engine.devDependencies,
  }),
);

writeFileSync(
  resolve(destDir, 'tsconfig.json'),
  readFileSync(resolve(ENGINE_ROOT, 'hosts/web/tsconfig.json'), 'utf8'),
);

writeFileSync(
  resolve(destDir, 'vite.config.ts'),
  `import bloodfront from 'bloodfront/vite';
import { defineConfig } from 'vite';

export default defineConfig({ plugins: [bloodfront()] });
`,
);

writeFileSync(
  resolve(destDir, 'index.html'),
  `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>${pkgName}</title>
    <link rel="icon" href="data:," />
  </head>
  <body>
    <canvas id="viewport"></canvas>
    <script type="module" src="/src/main.ts"></script>
  </body>
</html>
`,
);

writeFileSync(
  resolve(destDir, 'src/main.ts'),
  `// The game's page. \`createGame\` runs the battle on the canvas; \`attachTacticalHud\` adds the
// engine's HUD, which you can keep, restyle or replace with your own in \`onHud\`.
import { GameStartError, attachTacticalHud, createGame } from 'bloodfront';
import 'bloodfront/style.css';

const canvas = document.querySelector<HTMLCanvasElement>('#viewport')!;

try {
  const game = await createGame({
    canvas,
    hooks: {
      onError: (title, message) => alert(\`\${title}: \${message}\`),
    },
  });
  attachTacticalHud(game);
} catch (err) {
  if (!(err instanceof GameStartError)) throw err;
  document.body.textContent =
    err.stage === 'gpu'
      ? \`This game needs WebGPU: \${err.message}\`
      : \`The simulation did not load (run \\\`bun run dev\\\`): \${err.message}\`;
}
`,
);

writeFileSync(
  resolve(destDir, 'AGENTS.md'),
  `# AGENTS.md — ${pkgName}

This game runs on the **Bloodfront** engine, installed unmodified in \`node_modules/bloodfront\`.
Do not edit it there: register units, factions, maps, visuals and abilities in \`scenario.blood\`,
the game's own commands and rules in its \`rules()\`, and the page in \`src/\`.

## Commands
- \`bun install\`, then \`bun run dev\` to play
- \`bun run check\` and \`bun run test\`
- \`blood run ${pkgName}.main -- sim --ticks 1200 --metrics json\`
- \`blood run ${pkgName}.main -- verify --ticks 1200 --json\`
- \`blood run ${pkgName}.main -- capture --tick 120 --cam overview --out /tmp/${pkgName}-aov --json\`
- \`bun run bloodfront upgrade [version]\` moves to another engine version
`,
);

copyFileSync(resolve(ENGINE_ROOT, 'skills/bloodfront/SKILL.md'), resolve(destDir, 'SKILL.md'));
writeFileSync(
  resolve(destDir, '.gitignore'),
  'node_modules/\ndist/\ntarget/\n.blood/\n*.wasm\nabi_exports.blood\n',
);

syncGame(destDir, ENGINE_ROOT);

console.log(`Scaffolded Bloodfront game '${pkgName}' at ${destDir}`);
console.log(`Next steps:`);
console.log(`  cd ${destDir}`);
console.log(`  bun install`);
console.log(`  bun run check && bun run test`);
console.log(`  bun run dev`);
