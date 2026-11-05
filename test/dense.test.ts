import { describe, expect, test } from 'vitest';
import { dense } from '../src/profiles.ts';
import type { ProfileClass } from '../src/profiles.ts';
import { decodeBytes } from '../src/engine.ts';
import { unframe } from '../src/frame.ts';
import { UtfpackError } from '../src/errors.ts';
import { decode, decodeJSON, decodeText } from '../src/dense.ts';
import { decodeSync } from '../src/sync.ts';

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
      [1888, 2],
      [61403, 3],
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

  test('invalid character throws UtfpackError invalid-char', () => {
    expectCode(() => decodeBytes(dense, '\u2028'), 'invalid-char');
  });
});

describe('dense framing', () => {
  test('unframe rejects invalid headers', () => {
    expectCode(() => unframe(new Uint8Array(0)), 'bad-length');
    expectCode(() => unframe(new Uint8Array([0x10])), 'bad-version');
    expectCode(() => unframe(new Uint8Array([0x08])), 'bad-value');
    expectCode(() => unframe(new Uint8Array([0x02])), 'bad-value');
  });
});

describe('dense entry validation', () => {
  test('async entries reject on empty input', async () => {
    await expect(decode('')).rejects.toBeInstanceOf(Error);
    await expect(decodeText('')).rejects.toBeInstanceOf(Error);
    await expect(decodeJSON('')).rejects.toBeInstanceOf(Error);
  });

  test('decodeSync throws TypeError on empty input', () => {
    expect(() => decodeSync('')).toThrow(TypeError);
    expect(() => decodeSync('')).toThrow('utfpack: invalid character');
  });
});
