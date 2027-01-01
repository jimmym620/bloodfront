#!/usr/bin/env bun
/**
 * Bloodfront Rigging & Auto-Skinning CLI.
 *
 * Usage:
 *   bloodfront rig <input.glb> --preset humanoid|mech|tank|turret|ship --out <output.glb> [--json]
 *   bloodfront rig --generate <preset> --out <output.glb> [--json]
 *   bloodfront rig <input.glb> --inspect [--json]
 */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { parseGlbPbrAsset } from '../hosts/web/src/gltf_pbr';
import {
  RIG_PRESETS,
  type RigPreset,
  autoRigAsset,
  exportRiggedGlb,
  generateRiggedPresetGlb,
  inspectGlbRig,
} from '../hosts/web/src/rigging';

function isRigPreset(value: string): value is RigPreset {
  return (RIG_PRESETS as readonly string[]).includes(value);
}

function usage(): never {
  console.error(
    [
      'Usage:',
      '  bloodfront rig <input.glb> --preset humanoid|mech|tank|turret|ship --out <output.glb> [--json]',
      '  bloodfront rig --generate <preset> --out <output.glb> [--json]',
      '  bloodfront rig <input.glb> --inspect [--json]',
    ].join('\n'),
  );
  process.exit(2);
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

function printSummary(
  asJson: boolean,
  payload: Record<string, unknown>,
): void {
  if (asJson) {
    console.log(JSON.stringify(payload, null, 2));
    return;
  }
  const mode = String(payload.mode ?? 'rig');
  const clips = (payload.clips as Array<{ name: string; duration: number; tracks: number }>) ?? [];
  const boneNames = (payload.boneNames as string[]) ?? [];
  console.log(`bloodfront rig [${mode}] OK`);
  if (payload.input) console.log(`  input:     ${payload.input}`);
  if (payload.output) console.log(`  output:    ${payload.output} (${payload.bytes} bytes)`);
  if (payload.preset) console.log(`  preset:    ${payload.preset}`);
  console.log(`  geometry:  ${payload.vertices} vertices, ${payload.triangles} triangles`);
  console.log(`  skeleton:  ${payload.boneCount} bones (${boneNames.join(', ') || 'none'})`);
  console.log(`  skinning:  ${payload.hasSkinning ? `skinned (${payload.skinJoints} joints)` : 'unskinned'}`);
  console.log(
    `  clips:     ${clips.length > 0 ? clips.map((c) => `${c.name}(${c.duration.toFixed(2)}s/${c.tracks}t)`).join(', ') : 'none'}`,
  );
}

function main(): void {
  const args = process.argv.slice(2);
  if (args.length === 0 || args.includes('--help') || args.includes('-h')) {
    usage();
  }

  let inputPath: string | null = null;
  let outPath: string | null = null;
  let presetArg: string | null = null;
  let generateArg: string | null = null;
  let inspect = false;
  let asJson = false;

  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === '--json') {
      asJson = true;
    } else if (a === '--inspect') {
      inspect = true;
    } else if (a === '--preset') {
      presetArg = args[++i] ?? null;
    } else if (a === '--generate') {
      generateArg = args[++i] ?? null;
    } else if (a === '--out' || a === '-o') {
      outPath = args[++i] ?? null;
    } else if (!a.startsWith('-') && inputPath === null) {
      inputPath = a;
    } else {
      console.error(`Unknown argument: ${a}`);
      usage();
    }
  }

  // Mode 1: Inspect existing GLB
  if (inspect) {
    if (!inputPath) {
      console.error('Error: --inspect requires <input.glb>');
      usage();
    }
    const absIn = resolve(inputPath);
    const raw = readFileSync(absIn);
    const ab = toArrayBuffer(raw);
    const parsed = parseGlbPbrAsset(ab);
    const summary = inspectGlbRig(ab, parsed);
    printSummary(asJson, {
      ok: true,
      mode: 'inspect',
      input: absIn,
      bytes: raw.byteLength,
      ...summary,
    });
    return;
  }

  // Mode 2: Generate rigged preset GLB from scratch
  if (generateArg !== null) {
    if (!isRigPreset(generateArg)) {
      console.error(`Error: invalid preset "${generateArg}". Expected one of: ${RIG_PRESETS.join(', ')}`);
      process.exit(2);
    }
    if (!outPath) {
      console.error('Error: --generate requires --out <output.glb>');
      usage();
    }
    const glbBytes = generateRiggedPresetGlb(generateArg);
    const absOut = resolve(outPath);
    mkdirSync(dirname(absOut), { recursive: true });
    writeFileSync(absOut, glbBytes);

    const ab = toArrayBuffer(glbBytes);
    const parsed = parseGlbPbrAsset(ab);
    const summary = inspectGlbRig(ab, parsed);
    printSummary(asJson, {
      ok: true,
      mode: 'generate',
      preset: generateArg,
      output: absOut,
      bytes: glbBytes.byteLength,
      ...summary,
    });
    return;
  }

  // Mode 3: Auto-rig an existing static GLB
  if (!inputPath || !presetArg || !outPath) {
    console.error('Error: rigging requires <input.glb> --preset <preset> --out <output.glb>');
    usage();
  }
  if (!isRigPreset(presetArg)) {
    console.error(`Error: invalid preset "${presetArg}". Expected one of: ${RIG_PRESETS.join(', ')}`);
    process.exit(2);
  }

  const absIn = resolve(inputPath);
  const absOut = resolve(outPath);
  const raw = readFileSync(absIn);
  const inAb = toArrayBuffer(raw);
  const staticAsset = parseGlbPbrAsset(inAb);
  const riggedAsset = autoRigAsset(staticAsset, presetArg);
  const glbBytes = exportRiggedGlb(riggedAsset);

  mkdirSync(dirname(absOut), { recursive: true });
  writeFileSync(absOut, glbBytes);

  const outAb = toArrayBuffer(glbBytes);
  const roundTripped = parseGlbPbrAsset(outAb);
  const summary = inspectGlbRig(outAb, roundTripped);
  printSummary(asJson, {
    ok: true,
    mode: 'rig',
    preset: presetArg,
    input: absIn,
    output: absOut,
    bytes: glbBytes.byteLength,
    ...summary,
  });
}

if (import.meta.main) {
  main();
}
