// A release tags a version that `package.json` already names, and games install by that tag.

// @ts-ignore -- bun:test is provided by the Bun test runner at runtime
import { expect, test } from 'bun:test';
import pkg from '../package.json';

const listed = (globalThis as any).Bun.spawnSync(['git', 'tag', '--merged', 'HEAD', '--list', 'v*.*.*'], {
  cwd: new URL('..', import.meta.url).pathname,
});
// No tags to compare with in a shallow clone or an installed copy.
const tags: string[] = listed.success ? listed.stdout.toString().split('\n').filter(Boolean) : [];

test.skipIf(tags.length === 0)('package.json is not older than the newest release tag', () => {
  const { order } = (globalThis as any).Bun.semver;
  const newest = tags.map((tag) => tag.slice(1)).sort(order).at(-1)!;
  expect(order(pkg.version, newest), `package.json says ${pkg.version}, but v${newest} is tagged`).toBeGreaterThanOrEqual(0);
});
