#!/usr/bin/env bun
/**
 * `bun scripts/gen-reference.ts [--check]` writes docs/reference from the source: the public items of
 * the Blood packages (listed by `blood map` and `blood show`) and everything `hosts/web/src/sdk.ts`
 * exports (read with the TypeScript compiler). `--check` writes nothing and fails if the files are out
 * of date. Needs `blood` and `bun install` in hosts/web.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';

const root = resolve(import.meta.dir, '..');
const OUT = 'docs/reference';
const WEB = join(root, 'hosts/web');
const ts: typeof import('../hosts/web/node_modules/typescript') = (
  await import(join(WEB, 'node_modules/typescript/lib/typescript.js'))
).default;

const GENERATED = '<!-- Written by scripts/gen-reference.ts from the source. Do not edit. -->';

/** Prose from a source comment, safe to put in Markdown: `<name>` must not be read as HTML. */
function prose(text: string): string {
  return text
    .split(/(`[^`]*`)/)
    .map((part) => (part.startsWith('`') ? part : part.replaceAll('<', '&lt;')))
    .join('')
    .trim();
}

const code = (lang: string, text: string): string => `\`\`\`${lang}\n${text.trimEnd()}\n\`\`\``;

// ---------------------------------------------------------------------------
// Blood
// ---------------------------------------------------------------------------

const PACKAGES: ReadonlyArray<[file: string, dir: string, name: string, about: string]> = [
  ['core', 'engine/core', 'bfcore', 'Vectors, matrices, boxes, seeded random numbers, hashing, entity ids, state machines, behaviour trees, events and triggers.'],
  ['sim', 'engine/sim', 'bfsim', 'The registry of units, weapons, armor and factions, the unit world, commands, and the RTS economy.'],
  ['ground', 'engine/ground', 'bfground', 'The battle: terrain, water and bridges, sight, movement, ballistics, Fog of War, rules of your own, saves.'],
  ['orbital', 'engine/orbital', 'bforbital', 'Off-map support: strikes and drop pods.'],
  ['render', 'engine/render', 'bfrender', 'How things look: meshes and colours, and the frames a host draws.'],
  ['ui', 'engine/ui', 'bfui', 'Picking, selection, control groups and the HUD snapshot.'],
  ['audio', 'engine/audio', 'bfaudio', 'Built-in sound effects and the spatial mixer.'],
  ['qa', 'engine/qa', 'bfqa', 'Invariants, metrics, replay checks, `--set` overrides and capture checks.'],
  ['web', 'hosts/web/abi', 'bfweb', 'The session a browser build keeps, for `bf_create` and exports of your own.'],
  ['cli', 'tools/cli', 'bfcli', 'The `bloodfront` command line, which a game links into its own program.'],
  ['space', 'engine/space', 'bfspace', 'Fleet combat in space. Newer and less used than the ground battle.'],
  ['galaxy', 'engine/galaxy', 'bfgalaxy', 'A strategic map with fleets, diplomacy and research. Newer and less used than the ground battle.'],
];

type Sig = { name: string; kind: string; file: string; sig: string };
type Shown = { name: string; doc?: string; sig?: string; text: string };

function blood(args: string[]): any {
  const done = spawnSync('blood', [...args, '--json'], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 1 << 28,
    env: { ...process.env, PATH: `${join(homedir(), '.blood/bin')}:${process.env.PATH}` },
  });
  if (done.status !== 0) throw new Error(`blood ${args.slice(0, 3).join(' ')} failed:\n${done.stdout}\n${done.stderr}`);
  return JSON.parse(done.stdout);
}

function show(flags: string[], names: string[]): Map<string, Shown> {
  const out = new Map<string, Shown>();
  for (let i = 0; i < names.length; i += 100) {
    const batch = names.slice(i, i + 100);
    const reply = blood(['show', ...flags, ...batch]);
    // One name gives the item itself, several a list.
    for (const item of (reply.items ?? [reply]) as Shown[]) out.set(item.name, item);
  }
  return out;
}

/** A long signature with one parameter a line. */
export function wrapped(sig: string): string {
  const open = sig.indexOf('(');
  if (sig.length <= 100 || open < 0) return sig;
  const parts: string[] = [];
  let depth = 0;
  let from = open + 1;
  for (let i = open + 1; i < sig.length; i++) {
    const c = sig[i]!;
    if ('([{<'.includes(c)) depth++;
    else if (')]}'.includes(c) || (c === '>' && sig[i - 1] !== '-')) {
      if (c === ')' && depth === 0) {
        parts.push(sig.slice(from, i));
        const lines = parts.map((p) => p.trim()).filter(Boolean).map((p) => `    ${p},`);
        return [sig.slice(0, open + 1), ...lines, sig.slice(i)].join('\n');
      }
      depth--;
    } else if (c === ',' && depth === 0) {
      parts.push(sig.slice(from, i));
      from = i + 1;
    }
  }
  return sig;
}

/** A declaration as a game sees it: no namespace or derive lines, and only a struct's public fields. */
export function publicSource(text: string): string {
  const lines = text.split('\n').filter((line) => !/^(namespace |@)/.test(line));
  const start = lines.findIndex((line) => !line.startsWith('///'));
  const decl = lines.slice(Math.max(0, start));
  if (!/^pub struct .*\{$/.test(decl[0] ?? '')) return decl.join('\n');
  const kept: string[] = [decl[0]!];
  let comment: string[] = [];
  let keeping = false;
  let hidden = 0;
  for (const line of decl.slice(1, -1)) {
    if (line.startsWith('    ///')) comment.push(line);
    else if (/^ {4}\S/.test(line) && !/^ {4}[)}\]]/.test(line)) {
      keeping = line.startsWith('    pub ');
      if (keeping) kept.push(...comment, line);
      else hidden++;
      comment = [];
    } else if (keeping) kept.push(line);
  }
  if (hidden > 0) kept.push('    // and fields of its own');
  return [...kept, decl.at(-1)!].join('\n');
}

function bloodPage(dir: string, name: string, about: string): string {
  const listed = (blood(['map', '--sig', '--limit', '100000', dir]).sigs as Sig[]).filter(
    (s) => s.kind !== 'impl' && !s.file.endsWith('_tests.blood') && s.name.startsWith(`${name}.`),
  );
  const names = listed.map((s) => s.name);
  const docs = show(['--sig', '--docs'], names);
  const sources = show([], listed.filter((s) => s.kind !== 'fn').map((s) => s.name));
  const short = (s: Sig): string => s.name.slice(name.length + 1);

  const entry = (s: Sig, level: string): string => {
    const doc = prose(docs.get(s.name)?.doc ?? '');
    const decl = s.kind === 'fn' ? wrapped(docs.get(s.name)?.sig ?? s.sig) : publicSource(sources.get(s.name)!.text);
    return [`${level} ${short(s)}`, code('blood', decl), doc].filter(Boolean).join('\n\n');
  };

  const by = (a: Sig, b: Sig): number => (short(a) < short(b) ? -1 : 1);
  const types = listed.filter((s) => s.kind !== 'fn' && s.kind !== 'const').sort(by);
  const typeNames = new Set(types.map(short));
  const owner = (s: Sig): string => short(s).split('.').slice(0, -1).join('.');
  const methods = listed.filter((s) => s.kind === 'fn' && typeNames.has(owner(s))).sort(by);
  const free = listed.filter((s) => s.kind === 'fn' && !typeNames.has(owner(s))).sort(by);
  const consts = listed.filter((s) => s.kind === 'const').sort(by);

  const out = [GENERATED, `# \`${name}\``, `${about} Source: [\`${dir}\`](../../../${dir}). [All packages](../README.md).`];
  if (types.length) {
    out.push('## Types');
    for (const type of types) {
      out.push(entry(type, '###'));
      for (const m of methods.filter((m) => owner(m) === short(type))) out.push(entry(m, '####'));
    }
  }
  if (free.length) out.push('## Functions', ...free.map((s) => entry(s, '###')));
  if (consts.length) out.push('## Constants', ...consts.map((s) => entry(s, '###')));
  return `${out.join('\n\n')}\n`;
}

// ---------------------------------------------------------------------------
// TypeScript
// ---------------------------------------------------------------------------

const SUBJECTS: ReadonlyArray<[file: string, title: string, modules: string[]]> = [
  ['game', 'The game and its HUD', ['game', 'game_hud', 'hud']],
  ['maps', 'Maps and the map editor', ['attach_editor', ...['map_document', 'map_file', 'map_host', 'files', 'autosave'].map((m) => `map_editor/${m}`)]],
  ['simulation', 'The simulation', ['sim_client', 'sim_worker', 'wasm', 'unit_interp']],
  ['input', 'Camera and input', ['camera', 'input', 'controls', 'gamepad', 'touch']],
  ['rendering', 'Rendering and quality', ['renderer', 'quality', 'meshes', 'shapes', 'props', 'clips', 'parts']],
  ['sky', 'Themes, sky, weather and lights', ['theme', 'sky', 'weather', 'lights', 'tone', 'environment']],
  ['ground', 'Painted ground, water and bridges', ['ground_paint', 'ground_scars', 'decks', 'layers']],
  ['models', 'Models and assets', ['assets', 'gltf_pbr']],
  ['particles', 'Particles', ['particles', 'particle_effects', 'particle_editor', 'particle_gpu']],
  ['destruction', 'Wrecks, rubble and thrown bodies', ['wrecks', 'ragdoll', 'bodies', 'collapse', 'fracture', 'solids', 'felling']],
  ['text', 'Text in the world', ['world_text']],
  ['audio', 'Sound', ['audio']],
  ['multiplayer', 'Multiplayer', ['net', 'net_commands']],
  ['profiling', 'Profiling and benchmarks', ['profiler', 'benchmark']],
];

type Node = import('../hosts/web/node_modules/typescript').Node;

/** The comments right above a node, as written. */
function commentsOf(node: Node): string[] {
  const source = node.getSourceFile().text;
  const ranges = ts.getLeadingCommentRanges(source, node.getFullStart()) ?? [];
  // A blank line after a comment means it is about something else, such as the whole file.
  const own: string[] = [];
  let end = node.getStart();
  for (const range of [...ranges].reverse()) {
    if (/\n[ \t]*\n/.test(source.slice(range.end, end))) break;
    own.unshift(source.slice(range.pos, range.end));
    end = range.pos;
  }
  return own;
}

const plainComment = (comments: string[]): string =>
  prose(
    comments
      .map((c) => c.replace(/^\/\*\*?|\*\/$/g, '').replace(/^[ \t]*(\*(?!\*)|\/\/) ?/gm, ''))
      .join('\n'),
  );

/** `text`, whose lines after the first are indented as in the source, moved to `pad`. */
function reindent(text: string, pad: string): string {
  const lines = text.split('\n');
  const rest = lines.slice(1).filter((l) => l.trim() !== '');
  const cut = Math.min(...rest.map((l) => /^ */.exec(l)![0].length), 99);
  const moved = lines.slice(1).map((l) => {
    if (l.trim() === '') return '';
    const kept = l.slice(cut);
    // The stars of a block comment stay lined up under the first.
    return pad + (kept.startsWith('*') ? ` ${kept}` : kept);
  });
  return [pad + lines[0], ...moved].join('\n');
}

const commented = (comments: string[], declaration: string): string =>
  [...comments.map((c) => reindent(c, '  ')), reindent(declaration, '  ')].join('\n');

/** The text of a declaration up to its body or initializer. */
function head(node: any): string {
  const end = node.body?.getStart() ?? node.initializer?.getStart() ?? node.getEnd();
  return node
    .getSourceFile()
    .text.slice(node.getStart(), end)
    .replace(/[\s={]+$/, '')
    .replace(/^export\s+(default\s+)?/, '');
}

function typescriptPages(): Map<string, string> {
  const config = ts.getParsedCommandLineOfConfigFile(join(WEB, 'tsconfig.json'), {}, {
    ...ts.sys,
    onUnRecoverableConfigFileDiagnostic: (d) => {
      throw new Error(ts.flattenDiagnosticMessageText(d.messageText, '\n'));
    },
  })!;
  const program = ts.createProgram(config.fileNames, config.options);
  const checker = program.getTypeChecker();
  const sdk = program.getSourceFile(join(WEB, 'src/sdk.ts'))!;
  const flags = ts.TypeFormatFlags.NoTruncation;
  const typeText = (type: any, at: Node, format = flags): string =>
    checker.typeToString(type, at, format).replace(/import\("[^"]*"\)\./g, '');

  const classText = (node: any): string => {
    const members: string[] = [];
    for (const member of node.members) {
      const hidden = ts.getCombinedModifierFlags(member) & (ts.ModifierFlags.Private | ts.ModifierFlags.Protected);
      if (hidden || (member.name && ts.isPrivateIdentifier(member.name))) continue;
      let text = head(member).replace(/^public\s+/, '').replace(/;$/, '');
      // A field without a written type shows the type the compiler gives it.
      if (ts.isPropertyDeclaration(member) && !member.type) {
        text = `${text}: ${typeText(checker.getTypeAtLocation(member), member, ts.TypeFormatFlags.None)}`;
      }
      members.push(commented(commentsOf(member), `${text};`));
    }
    const heritage = node.heritageClauses?.map((h: Node) => ` ${h.getText()}`).join('') ?? '';
    return `class ${node.name.text}${heritage} {\n${members.join('\n')}\n}`;
  };

  /** A handle type made by a function, such as `Game`: its members, as the compiler sees them. */
  const handleText = (name: string, type: any, at: Node): string => {
    const members = checker.getPropertiesOfType(type).map((property) => {
      const declared = property.declarations![0]!;
      const propertyType = checker.getTypeOfSymbolAtLocation(property, at);
      const calls = propertyType.getCallSignatures();
      const text =
        calls.length === 1
          ? `${property.name}${checker.signatureToString(calls[0]!, at, flags).replace(/import\("[^"]*"\)\./g, '')};`
          : `${property.name}: ${typeText(propertyType, at, ts.TypeFormatFlags.None)};`;
      const readonly = property.flags & ts.SymbolFlags.GetAccessor && !(property.flags & ts.SymbolFlags.SetAccessor);
      return commented(commentsOf(declared), readonly ? `readonly ${text}` : text);
    });
    return `interface ${name} {\n${members.join('\n')}\n}`;
  };

  const entries = new Map<string, string[]>();
  for (const exported of checker.getExportsOfModule(checker.getSymbolAtLocation(sdk)!)) {
    const symbol = exported.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(exported) : exported;
    const node: any = symbol.declarations![0]!;
    const module = relative(join(WEB, 'src'), node.getSourceFile().fileName).replace(/\.ts$/, '');
    const subject = SUBJECTS.find(([, , modules]) => modules.includes(module))?.[0];
    if (!subject) throw new Error(`${exported.name}: add src/${module}.ts to a subject in scripts/gen-reference.ts`);

    const statement = ts.isVariableDeclaration(node) ? node.parent.parent : node;
    let text: string;
    if (ts.isClassDeclaration(node)) text = classText(node);
    else if (ts.isInterfaceDeclaration(node)) text = head({ getSourceFile: () => node.getSourceFile(), getStart: () => node.getStart(), getEnd: () => node.getEnd() });
    else if (ts.isTypeAliasDeclaration(node)) {
      text = node.type.getText().includes('ReturnType<')
        ? handleText(exported.name, checker.getTypeAtLocation(node), node)
        : head({ getSourceFile: () => node.getSourceFile(), getStart: () => node.getStart(), getEnd: () => node.getEnd() });
    } else if (ts.isFunctionDeclaration(node)) {
      const signatures = checker.getTypeOfSymbolAtLocation(symbol, node).getCallSignatures();
      // `createGame`'s result is the whole `Game` handle, which has its own entry.
      text = node.type || exported.name !== 'createGame'
        ? head(node)
        : `${head(node)}: Promise<Game>`;
      if (signatures.length > 1) text = signatures.map((s) => `function ${exported.name}${checker.signatureToString(s, node, flags)}`).join('\n');
    } else if (ts.isVariableDeclaration(node)) {
      const value = node.initializer?.getText() ?? '';
      text = !node.type && value.length < 100 && !value.includes('\n')
        ? `const ${exported.name} = ${value}`
        : `const ${exported.name}: ${node.type?.getText() ?? typeText(checker.getTypeAtLocation(node), node, ts.TypeFormatFlags.None)}`;
    } else {
      throw new Error(`${exported.name}: gen-reference.ts does not know this kind of export`);
    }

    const page = entries.get(subject) ?? [];
    page.push([`## ${exported.name}`, code('ts', text), plainComment(commentsOf(statement))].filter(Boolean).join('\n\n'));
    entries.set(subject, page);
  }

  const pages = new Map<string, string>();
  for (const [file, title] of SUBJECTS) {
    const page = entries.get(file);
    if (!page) continue;
    page.sort();
    const names = page.map((entry) => entry.slice(3, entry.indexOf('\n')));
    const index = names.map((n) => `[\`${n}\`](#${n.toLowerCase()})`).join(' · ');
    pages.set(file, `${[GENERATED, `# ${title}`, `From \`import ... from 'bloodfront'\`. [All subjects](../README.md).`, index, ...page].join('\n\n')}\n`);
  }
  return pages;
}

// ---------------------------------------------------------------------------

function render(): Map<string, string> {
  const files = new Map<string, string>();
  blood(['load', '.']);
  for (const [file, dir, name, about] of PACKAGES) files.set(`blood/${file}.md`, bloodPage(dir, name, about));
  const typescript = typescriptPages();
  for (const [file, text] of typescript) files.set(`typescript/${file}.md`, text);

  const index = [
    GENERATED,
    '# Reference',
    'Every public function and type, with the comments from the source. To learn the engine, start with the [guide](../guide/README.md).',
    '## Blood: the simulation',
    PACKAGES.map(([file, , name, about]) => `- [\`${name}\`](blood/${file}.md): ${about}`).join('\n'),
    '## TypeScript: the web page',
    SUBJECTS.filter(([file]) => typescript.has(file))
      .map(([file, title]) => `- [${title}](typescript/${file}.md)`)
      .join('\n'),
  ];
  files.set('README.md', `${index.join('\n\n')}\n`);
  for (const [file, text] of files) {
    if (text.includes(root) || text.includes(homedir())) throw new Error(`${file} names a path of this machine`);
  }
  return files;
}

if (import.meta.main) {
  const files = render();
  const dir = join(root, OUT);
  const present = existsSync(dir)
    ? (readdirSync(dir, { recursive: true }) as string[]).filter((f) => f.endsWith('.md'))
    : [];
  if (process.argv.includes('--check')) {
    const stale = [...files].filter(([file, text]) => !present.includes(file) || readFileSync(join(dir, file), 'utf8') !== text).map(([file]) => file);
    stale.push(...present.filter((file) => !files.has(file)));
    if (stale.length > 0) {
      console.error(`${OUT} is out of date (${stale.join(', ')}). Run \`bun scripts/gen-reference.ts\` and commit the result.`);
      process.exit(1);
    }
    console.log(`${OUT} is up to date`);
  } else {
    rmSync(dir, { recursive: true, force: true });
    for (const [file, text] of files) {
      mkdirSync(dirname(join(dir, file)), { recursive: true });
      writeFileSync(join(dir, file), text);
    }
    console.log(`wrote ${files.size} files to ${OUT}`);
  }
}
