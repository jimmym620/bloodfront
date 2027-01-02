/**
 * Check every relative link in the repository's Markdown: the file exists, and an `#anchor` names
 * a heading of it. Web addresses are not fetched.
 *
 *   bun scripts/check-links.ts
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

const root = resolve(import.meta.dir, '..');

/** A file's text with code blocks and code spans removed, so what they hold is not read as links. */
const prose = (file: string): string =>
  readFileSync(file, 'utf8').replace(/^ *(```|~~~)[^]*?^ *\1/gm, '').replace(/`[^`\n]*`/g, (span) => span.replace(/[[\]()]/g, ''));

/** The anchors GitHub makes for a file's headings. */
function anchors(file: string): Set<string> {
  const text = readFileSync(file, 'utf8').replace(/^ *(```|~~~)[^]*?^ *\1/gm, '');
  const seen = new Map<string, number>();
  const found = new Set<string>();
  for (const [, heading] of text.matchAll(/^#{1,6} +(.+?) *$/gm)) {
    const slug = heading!
      .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
      .toLowerCase()
      .replace(/[^\p{L}\p{N}_ -]/gu, '')
      .replace(/ /g, '-');
    const repeat = seen.get(slug) ?? 0;
    seen.set(slug, repeat + 1);
    found.add(repeat ? `${slug}-${repeat}` : slug);
  }
  return found;
}

const listed = Bun.spawnSync(['git', 'ls-files', '-co', '--exclude-standard', '--', '*.md'], { cwd: root });
if (!listed.success) throw new Error(listed.stderr.toString());
const files = listed.stdout.toString().split('\n').filter(Boolean);

const broken: string[] = [];
let links = 0;
for (const name of files) {
  const file = join(root, name);
  if (!existsSync(file)) continue;
  for (const [, link] of prose(file).matchAll(/\]\(<?([^)\s>]+)>?(?: +"[^"]*")?\)/g)) {
    if (/^[a-z][a-z0-9+.-]*:/i.test(link!)) continue;
    links++;
    const [path, anchor] = link!.split('#') as [string, string?];
    const target = path ? resolve(dirname(file), decodeURIComponent(path)) : file;
    const ok =
      !relative(root, target).startsWith('..') &&
      existsSync(target) &&
      (!anchor || !target.endsWith('.md') || anchors(target).has(anchor));
    if (!ok) broken.push(`${name}: ${link}`);
  }
}

if (broken.length) {
  console.error(`broken links:\n${broken.map((b) => `  ${b}`).join('\n')}`);
  process.exit(1);
}
console.log(`links ok: ${links} in ${files.length} files`);
