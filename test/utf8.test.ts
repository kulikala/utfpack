import { describe, expect, test } from 'vitest';
import { utf8 } from '../src/profiles.ts';
import type { ProfileClass } from '../src/profiles.ts';
import { decodeBytes } from '../src/engine.ts';
import { UtfpackError } from '../src/errors.ts';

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
  const list: number[] = [0x22, 0x3c, 0x5c, 0x60, 0x7f, 0x2028, 0x2029, 0xfeff];
  for (let cp = 0x00; cp <= 0x1f; cp++) list.push(cp);
  for (let cp = 0x80; cp <= 0x9f; cp++) list.push(cp);
  list.push(0xd800, 0xdfff, 0xfdd0, 0xfdef, 0xfffe, 0xffff);
  return list;
}

describe('utf8 profile (I-6)', () => {
  test('three classes with counts equal to range sums', () => {
    expect(utf8.classes).toHaveLength(3);
    expect(utf8.L).toBe(1024);
    for (const cls of utf8.classes) {
      expect(cls.count).toBe(rangeSum(cls));
    }
    expect(utf8.classes.map((c) => [c.count, c.width])).toEqual([
      [91, 1],
      [1888, 2],
      [61403, 3],
    ]);
  });

  test('ranges are ascending and non-overlapping', () => {
    for (const cls of utf8.classes) {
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
      for (const cls of utf8.classes) {
        expect(inClass(cls, cp)).toBe(false);
      }
    }
  });

  test('invalid character throws UtfpackError invalid-char', () => {
    let error: unknown;
    try {
      decodeBytes(utf8, '\u2028');
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(UtfpackError);
    expect((error as UtfpackError).code).toBe('invalid-char');
  });
});
