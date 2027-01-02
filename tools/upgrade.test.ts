import { expect, test } from 'bun:test';
import { engineMembers, renderWorkspace } from './sync';
import { latestTag, nextSpec, repositoryOf } from './upgrade';

const refs = ['v0.9.0', 'v0.10.0', 'v0.2.1', 'nightly'].map((t) => `abc\trefs/tags/${t}`).join('\n');
const noTags = () => null;

test('upgrade changes only the version in a git dependency', () => {
  expect(latestTag(refs)).toBe('v0.10.0');
  expect(repositoryOf('github:owner/repo#v0.9.0')).toBe('https://github.com/owner/repo.git');
  expect(repositoryOf('git+https://host/repo.git#v1.0.0')).toBe('https://host/repo.git');
  expect(nextSpec('github:owner/repo#v0.9.0', '1.2.3', noTags)).toBe('github:owner/repo#v1.2.3');
  expect(nextSpec('github:owner/repo#v0.9.0', undefined, () => 'v0.10.0')).toBe('github:owner/repo#v0.10.0');
  expect(nextSpec('github:owner/repo#v0.9.0', 'file:../engine', noTags)).toBe('file:../engine');
  expect(nextSpec('file:../engine', undefined, noTags)).toBe('file:../engine');
  expect(() => nextSpec('file:../engine', 'v1.0.0', noTags)).toThrow('whole dependency spec');
});

test('the workspace takes the installed engine\'s packages and keeps the game\'s own', () => {
  const members = engineMembers();
  expect(members).toContain('engine/core');
  expect(members).toContain('hosts/web/abi');
  const vendored = 'Workspace {\n    members: [\n        "."\n        "my_rules"\n        "vendor/bloodfront/engine/core"\n        "node_modules/bloodfront/engine/gone"\n    ]\n    toolchain: "0.0.1"\n}\n';
  const out = renderWorkspace(vendored, ['engine/core'], '0.0.30');
  expect(out).toContain('"."\n        "my_rules"\n        "node_modules/bloodfront/engine/core"\n    ]');
  expect(out).not.toContain('vendor/');
  expect(out).toContain('toolchain: "0.0.30"');
});
