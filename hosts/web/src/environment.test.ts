// @ts-ignore -- bun:test is provided by the Bun test runner at runtime
import { describe, expect, test } from 'bun:test';
import { parseRadianceHdr, resizeHdr, skyChanged, toHalf } from './environment';

const header = (width: number, height: number, extra = ''): number[] =>
  [...`#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n${extra}\n-Y ${height} +X ${width}\n`].map((c) => c.charCodeAt(0));
const picture = (width: number, height: number, pixels: number[], extra = ''): Uint8Array =>
  Uint8Array.from([...header(width, height, extra), ...pixels]);

describe('Radiance HDR pictures', () => {
  test('reads plain pixels: exponent 128 scales by 1/256, and 0 is black', () => {
    const hdr = parseRadianceHdr(picture(2, 1, [128, 64, 32, 129, 9, 9, 9, 0]));
    expect([hdr.width, hdr.height]).toEqual([2, 1]);
    expect(Array.from(hdr.data)).toEqual([1, 0.5, 0.25, 0, 0, 0]);
  });

  test('reads rows packed channel by channel, in runs and stretches', () => {
    const row = [2, 2, 0, 8, 128 + 8, 128, 8, 0, 16, 32, 48, 64, 80, 96, 112, 128 + 8, 0, 128 + 8, 136];
    const hdr = parseRadianceHdr(picture(8, 2, [...row, ...row]));
    expect(Array.from(hdr.data.slice(0, 6))).toEqual([128, 0, 0, 128, 16, 0]);
    expect(Array.from(hdr.data.slice(8 * 3 + 3, 8 * 3 + 6))).toEqual([128, 16, 0]);
  });

  test('reads the old repeat marker, and divides by the exposure', () => {
    const hdr = parseRadianceHdr(picture(3, 1, [128, 128, 128, 129, 1, 1, 1, 2], 'EXPOSURE=2\n'));
    expect(Array.from(hdr.data)).toEqual(Array(9).fill(0.5));
  });

  test('says what is wrong with a file it cannot read', () => {
    expect(() => parseRadianceHdr(Uint8Array.of(1, 2, 3))).toThrow('Not a Radiance');
    expect(() => parseRadianceHdr(picture(8, 1, [2, 2, 0, 8, 255, 0]))).toThrow('leaves its row');
    expect(() => parseRadianceHdr(picture(2, 2, [1, 2, 3, 4]))).toThrow('ends in its pixels');
    expect(() => parseRadianceHdr(Uint8Array.from([...'#?RADIANCE\n\n+Y 1 +X 1\n'].map((c) => c.charCodeAt(0))))).toThrow('size line');
  });

  test('shrinks by averaging', () => {
    const data = Float32Array.from([1, 1, 1, 3, 3, 3, 5, 5, 5, 7, 7, 7]);
    expect(Array.from(resizeHdr({ width: 4, height: 1, data }, 2, 1).data)).toEqual([2, 2, 2, 6, 6, 6]);
  });

  test('turns light into half floats', () => {
    expect([0, 1, 0.5, 2, 65504, 1e9, -1, 1e-9].map(toHalf)).toEqual([0, 0x3c00, 0x3800, 0x4000, 0x7bff, 0x7bff, 0, 0]);
  });
});

describe('when the sky is drawn again', () => {
  const sky = (set: Record<number, number> = {}): Float32Array => {
    const out = new Float32Array(176).fill(0.2);
    out[119] = 0;
    for (const [at, value] of Object.entries(set)) out[Number(at)] = value;
    return out;
  };

  test('not for a change too small to see, but for the sun or a sky colour moving', () => {
    expect(skyChanged(sky(), sky())).toBe(false);
    expect(skyChanged(sky({ 124: 0.205 }), sky())).toBe(false);
    expect(skyChanged(sky({ 124: 0.23 }), sky())).toBe(true);
    expect(skyChanged(sky({ 68: 0.3 }), sky())).toBe(true);
  });

  test('for clouds that have moved on, where there are clouds', () => {
    expect(skyChanged(sky({ 167: 500 }), sky())).toBe(false);
    expect(skyChanged(sky({ 119: 0.4, 167: 500 }), sky({ 119: 0.4 }))).toBe(true);
    expect(skyChanged(sky({ 119: 0.4, 167: 50 }), sky({ 119: 0.4 }))).toBe(false);
  });
});
