import { describe, expect, test } from 'vitest';
import { dense } from '../src/profiles.ts';
import type { ProfileClass } from '../src/profiles.ts';
import { decodeBytes, padFor, prepare } from '../src/engine.ts';
import { UtfpackError } from '../src/errors.ts';
import { unpack } from '../src/dense.ts';

function rangeSum(cls: ProfileClass): number {
  let total = 0;
  for (let i = 1; i < cls.ranges.length; i += 2) total += cls.ranges[i];
  return total;
}

function inClass(cls: ProfileClass, cp: number): boolean {
  for (let i = 0; i < cls.ranges.length; i += 2) {
    const start = cls.ranges[i];
    const length = cls.ranges[i + 1];
    if (cp >= start && cp < start + length) return true;
  }
  return false;
}

function forbiddenCodePoints(): number[] {
  const list: number[] = [0x22, 0x3c, 0x5c, 0x60, 0x2028, 0x2029, 0xfeff, 0xfffe, 0xffff];
  for (let cp = 0x00; cp <= 0x1f; cp++) list.push(cp);
  for (let cp = 0x7f; cp <= 0x9f; cp++) list.push(cp);
  for (let cp = 0xd800; cp <= 0xdfff; cp++) list.push(cp);
  for (let cp = 0xfdd0; cp <= 0xfdef; cp++) list.push(cp);
  return list;
}

function expectCode(fn: () => unknown, code: string): void {
  let error: unknown;
  try {
    fn();
  } catch (e) {
    error = e;
  }
  expect(error).toBeInstanceOf(UtfpackError);
  expect((error as UtfpackError).code).toBe(code);
}

describe('dense profile (I-6)', () => {
  test('three classes with counts equal to range sums', () => {
    expect(dense.classes).toHaveLength(3);
    expect(dense.L).toBe(1024);
    for (const cls of dense.classes) {
      expect(cls.count).toBe(rangeSum(cls));
    }
    expect(dense.classes.map((c) => [c.count, c.width])).toEqual([
      [91, 1],
      [1142, 2],
      [44334, 3],
    ]);
  });

  test('ranges are ascending and non-overlapping', () => {
    for (const cls of dense.classes) {
      expect(cls.ranges.length % 2).toBe(0);
      for (let i = 0; i < cls.ranges.length; i += 2) {
        const start = cls.ranges[i];
        const length = cls.ranges[i + 1];
        expect(length).toBeGreaterThan(0);
        if (i > 0) {
          const prevStart = cls.ranges[i - 2];
          const prevLength = cls.ranges[i - 1];
          expect(start).toBeGreaterThan(prevStart);
          expect(start).toBeGreaterThanOrEqual(prevStart + prevLength);
        }
      }
    }
  });

  test('forbidden code points are in no class', () => {
    for (const cp of forbiddenCodePoints()) {
      for (const cls of dense.classes) {
        expect(inClass(cls, cp), `U+${cp.toString(16).padStart(4, '0')}`).toBe(false);
      }
    }
  });

  test('none of the 42 format characters (Cf) is in a class', () => {
    const removed = [
      0xad, 0x600, 0x601, 0x602, 0x603, 0x604, 0x605, 0x61c, 0x6dd, 0x70f,
      0x890, 0x891, 0x8e2, 0x180e,
      0x200b, 0x200c, 0x200d, 0x200e, 0x200f,
      0x202a, 0x202b, 0x202c, 0x202d, 0x202e,
      0x2060, 0x2061, 0x2062, 0x2063, 0x2064,
      0x2066, 0x2067, 0x2068, 0x2069, 0x206a, 0x206b, 0x206c, 0x206d, 0x206e, 0x206f,
      0xfff9, 0xfffa, 0xfffb,
    ];
    expect(removed).toHaveLength(42);
    for (const cp of removed) {
      for (const cls of dense.classes) {
        expect(inClass(cls, cp), `U+${cp.toString(16).padStart(4, '0')}`).toBe(false);
      }
      expectCode(() => decodeBytes(dense, String.fromCodePoint(cp)), 'invalid-char');
    }
  });

  test('no character of the alphabet is Cf, Cc, Cs, Zl or Zp', () => {
    // the JS engine's Unicode tables; the ranges in src/profiles.ts stay literal
    const bad = /[\p{Cf}\p{Cc}\p{Cs}\p{Zl}\p{Zp}]/u;
    const found: string[] = [];
    let total = 0;
    for (const cls of dense.classes) {
      for (let i = 0; i < cls.ranges.length; i += 2) {
        for (let k = 0; k < cls.ranges[i + 1]!; k++) {
          const cp = cls.ranges[i]! + k;
          total++;
          if (bad.test(String.fromCharCode(cp))) found.push(`U+${cp.toString(16)}`);
        }
      }
    }
    expect(total).toBe(91 + 1142 + 44334);
    expect(found).toEqual([]);
  });

  test('U+FFFC, U+FFFD, whitespace other than U+0020 and default ignorables are in no class', () => {
    const removed = [0xfffc, 0xfffd, 0xa0, 0x1680, 0x2000, 0x200a, 0x202f, 0x205f, 0x3000,
      0x34f, 0x115f, 0x1160, 0x17b4, 0x17b5, 0x180b, 0x180f, 0x2065, 0x3164, 0xfe00, 0xfe0f,
      0xffa0, 0xfff0, 0xfff8];
    for (const cp of removed) {
      for (const cls of dense.classes) {
        expect(inClass(cls, cp), `U+${cp.toString(16).padStart(4, '0')}`).toBe(false);
      }
      expectCode(() => decodeBytes(dense, String.fromCodePoint(cp)), 'invalid-char');
    }
  });

  test('no character is a mark, whitespace other than U+0020 or default ignorable', () => {
    const bad = /[\p{M}\p{White_Space}\p{Default_Ignorable_Code_Point}]/u;
    const found: string[] = [];
    for (const cls of dense.classes) {
      for (let i = 0; i < cls.ranges.length; i += 2) {
        for (let k = 0; k < cls.ranges[i + 1]!; k++) {
          const cp = cls.ranges[i]! + k;
          if (cp !== 0x20 && bad.test(String.fromCharCode(cp))) found.push(`U+${cp.toString(16)}`);
        }
      }
    }
    expect(found).toEqual([]);
  });

  test('NFC, NFD, NFKC and NFKD leave every character and a mixed sequence as they are', () => {
    const all: number[] = [];
    for (const cls of dense.classes) {
      for (let i = 0; i < cls.ranges.length; i += 2) {
        for (let k = 0; k < cls.ranges[i + 1]!; k++) all.push(cls.ranges[i]! + k);
      }
    }
    const forms = ['NFC', 'NFD', 'NFKC', 'NFKD'] as const;
    const changed: string[] = [];
    for (const cp of all) {
      const ch = String.fromCharCode(cp);
      for (const form of forms) if (ch.normalize(form) !== ch) changed.push(`U+${cp.toString(16)} ${form}`);
    }
    expect(changed).toEqual([]);
    // every pair of neighbours in a pseudo-random walk over the whole alphabet
    let seed = 1;
    let text = '';
    for (let n = 0; n < 200000; n++) {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      text += String.fromCharCode(all[seed % all.length]!);
    }
    for (const form of forms) expect(text.normalize(form) === text, form).toBe(true);
  });

  test('every character is as wide in UTF-8 as its class says', () => {
    const encoder = new TextEncoder();
    for (const cls of dense.classes) {
      for (let i = 0; i < cls.ranges.length; i += 2) {
        const first = cls.ranges[i]!;
        const last = first + cls.ranges[i + 1]! - 1;
        expect(encoder.encode(String.fromCharCode(first))).toHaveLength(cls.width);
        expect(encoder.encode(String.fromCharCode(last))).toHaveLength(cls.width);
      }
    }
  });

  test('pad is zero for every remainder', () => {
    const K = prepare(dense).K;
    for (let n = 1; n <= K; n++) expect(padFor(dense, n)).toBe(0);
  });

  test('invalid character throws UtfpackError invalid-char', () => {
    expectCode(() => decodeBytes(dense, '\u2028'), 'invalid-char');
  });
});

describe('dense entry validation', () => {
  test('unpack rejects empty input with bad-format', async () => {
    await expect(unpack('')).rejects.toMatchObject({ name: 'UtfpackError', code: 'bad-format' });
  });

  test('unpack rejects a marker without data', async () => {
    await expect(unpack('C')).rejects.toBeInstanceOf(UtfpackError);
  });
});
