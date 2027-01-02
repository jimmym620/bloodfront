// How the light of the scene becomes colours of the screen: the curve that fits bright light into what a screen
// can show, and a game's own grading on top. Both are worked out once into a table with three axes, so that
// no choice costs a frame more than another. No DOM or GPU access.

import type { Rgb3 } from './theme';

/**
 * `aces` is contrasty, and turns bright colours toward pure ones: fire goes yellow. `agx` keeps hues and lets
 * bright light fade to white as film does, which suits explosions and a low sun.
 */
export type ToneCurve = 'aces' | 'agx';

export interface ColorGrade {
  /** `aces` if left out. */
  readonly curve?: ToneCurve;
  /** Multiplies the light before the curve. 1 if left out. */
  readonly exposure?: number;
  /** Above 1 sets dark and bright further apart. 1 if left out. */
  readonly contrast?: number;
  /** 0 is grey, 1 as it is. 1 if left out. */
  readonly saturation?: number;
  /** Multiplies the finished colour's channels, as a filter in front of the lens does. White if left out. */
  readonly tint?: Rgb3;
}

/** Entries along each axis of the table. */
export const TONE_TABLE_SIZE = 32;

/** The light that entry `i` of an axis stands for. `tone` in `postfx.wgsl` has the inverse. */
export function toneTableLight(i: number): number {
  return (2 ** ((i / (TONE_TABLE_SIZE - 1)) * 16) - 1) / 1024;
}

const mixRows = (rows: readonly Rgb3[], [r, g, b]: Rgb3): [number, number, number] =>
  rows.map((m) => m[0] * r + m[1] * g + m[2] * b) as [number, number, number];
const each = (c: Rgb3, change: (v: number, i: number) => number): [number, number, number] => [change(c[0], 0), change(c[1], 1), change(c[2], 2)];
const clamp01 = (v: number): number => Math.min(1, Math.max(0, v));
const luma = ([r, g, b]: Rgb3): number => r * 0.2126 + g * 0.7152 + b * 0.0722;

// AgX after Troy Sobotka, in the short form by Benjamin Wrensch (MIT)
const AGX_IN: readonly Rgb3[] = [
  [0.842479062253094, 0.0784335999999992, 0.0792237451477643],
  [0.0423282422610123, 0.878468636469772, 0.0791661274605434],
  [0.0423756549057051, 0.0784336, 0.879142973793104],
];
const AGX_OUT: readonly Rgb3[] = [
  [1.19687900512017, -0.0980208811401368, -0.0990297440797205],
  [-0.0528968517574562, 1.15190312990417, -0.0989611768448433],
  [-0.0529716355144438, -0.0980434501171241, 1.15107367264116],
];
const AGX_LEAST_EV = -12.47393;
const AGX_MOST_EV = 4.026069;

function agxCurve(v: number): number {
  const x = clamp01((Math.min(Math.max(Math.log2(Math.max(v, 1e-10)), AGX_LEAST_EV), AGX_MOST_EV) - AGX_LEAST_EV) / (AGX_MOST_EV - AGX_LEAST_EV));
  const x2 = x * x;
  const x4 = x2 * x2;
  return 15.5 * x4 * x2 - 40.14 * x4 * x + 31.96 * x4 - 6.868 * x2 * x + 0.4298 * x2 + 0.1191 * x - 0.00232;
}

const acesCurve = (x: number): number => clamp01((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14));

/** What `grade` makes of `light` (linear), as the screen's own values, 0 to 1. */
export function gradeColor(grade: ColorGrade, light: Rgb3): [number, number, number] {
  const { curve = 'aces', exposure = 1, contrast = 1, saturation = 1, tint = [1, 1, 1] } = grade;
  const lit = each(light, (v) => Math.max(v, 0) * exposure);
  // Both as the screen has them, where a step looks as large in the dark as in the light
  let shown = curve === 'agx' ? each(mixRows(AGX_IN, lit), agxCurve) : each(lit, (v) => acesCurve(v) ** (1 / 2.2));
  shown = each(shown, (v) => Math.max(v, 0) ** contrast);
  const grey = luma(shown);
  shown = each(shown, (v) => grey + (v - grey) * saturation);
  if (curve === 'agx') shown = mixRows(AGX_OUT, shown);
  return each(shown, (v, i) => clamp01(v * tint[i]!));
}

/** The table for `grade`: RGBA bytes, red running fastest. Null for the plain `aces` curve, which needs none. */
export function toneTable(grade: ColorGrade | undefined): Uint8Array<ArrayBuffer> | null {
  if (!grade) return null;
  const { curve = 'aces', exposure = 1, contrast = 1, saturation = 1, tint = [1, 1, 1] } = grade;
  if (curve === 'aces' && exposure === 1 && contrast === 1 && saturation === 1 && tint.every((v) => v === 1)) return null;
  const n = TONE_TABLE_SIZE;
  const light = Array.from({ length: n }, (_, i) => toneTableLight(i));
  const out = new Uint8Array(n * n * n * 4);
  let at = 0;
  for (let b = 0; b < n; b++) {
    for (let g = 0; g < n; g++) {
      for (let r = 0; r < n; r++) {
        for (const v of gradeColor(grade, [light[r]!, light[g]!, light[b]!])) out[at++] = Math.round(v * 255);
        out[at++] = 255;
      }
    }
  }
  return out;
}
