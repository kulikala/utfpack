import { describe, expect, test } from 'vitest';
import { prepare, encodeBytes, decodeBytes } from '../src/engine.ts';
import type { Profile } from '../src/profiles.ts';

const classes = [
  { count: 2, width: 1, ranges: [0x61, 2] },
  { count: 1, width: 2, ranges: [0xe9, 1] },
] as const;

const tiny: Profile = { name: 'tiny', classes, L: 3 };
const tiny7: Profile = { name: 'tiny7', classes, L: 7 };

function widthOfChar(cp: number): number {
  if (cp === 0x61 || cp === 0x62) return 1;
  if (cp === 0xe9) return 2;
  throw new Error(`unexpected code point: ${cp}`);
}

describe('engine (I-3, I-16)', () => {
  test('tiny: a, off, and K', () => {
    const p = prepare(tiny);
    expect(p.L).toBe(3);
    expect(p.K).toBe(0);
    expect(p.a).toEqual([1n, 2n, 5n, 12n]);
    expect(p.off).toHaveLength(4);
    expect(p.off[3]).toEqual([0n, 10n, 12n]);
    for (let m = 0; m <= 3; m++) {
      expect(p.off[m]).toHaveLength(3);
    }
    for (let m = 1; m <= 3; m++) {
      expect(p.off[m][2]).toBe(p.a[m]);
    }
  });

  test('tiny7: every byte becomes a distinct length-7 string and back', () => {
    const p = prepare(tiny7);
    expect(p.K).toBe(1);
    expect(p.a[7]).toBe(408n);

    const seen = new Set<string>();
    for (let x = 0; x < 256; x++) {
      const s = encodeBytes(tiny7, new Uint8Array([x]));
      const cps = Array.from(s as string, (ch: string) => ch.codePointAt(0)!);
      let width = 0;
      for (const cp of cps) width += widthOfChar(cp);
      expect(width).toBe(7);
      expect(seen.has(s)).toBe(false);
      seen.add(s);
      expect(decodeBytes(tiny7, s)).toEqual(new Uint8Array([x]));
    }
    expect(seen.size).toBe(256);
  });
});
