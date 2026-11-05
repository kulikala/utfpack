import { describe, expect, test } from 'vitest';
import {
  UNICODE_VERSION,
  CHARS_RANGES,
  CHARS_COUNT,
  CHARS_RANGE_COUNT,
  CHARS_FORBIDDEN_SECONDS,
  CHARS_MAX_CCC,
} from '../src/tables/chars.ts';
import {
  BYTES_RANGES_1,
  BYTES_RANGES_2,
  BYTES_RANGES_3,
  BYTES_RANGES_4,
  BYTES_COUNT_1,
  BYTES_COUNT_2,
  BYTES_COUNT_3,
  BYTES_COUNT_4,
} from '../src/tables/bytes.ts';

function countOfRanges(ranges: readonly number[]): number {
  let total = 0;
  for (let i = 0; i + 1 < ranges.length; i += 2) total += ranges[i + 1];
  return total;
}

function inRanges(ranges: readonly number[], cp: number): boolean {
  let lo = 0;
  let hi = ranges.length / 2 - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const start = ranges[mid * 2];
    const len = ranges[mid * 2 + 1];
    if (cp < start) hi = mid - 1;
    else if (cp >= start + len) lo = mid + 1;
    else return true;
  }
  return false;
}

function expectWellFormedRanges(ranges: readonly number[]): void {
  expect(ranges.length % 2).toBe(0);
  for (let i = 0; i < ranges.length; i += 2) {
    expect(ranges[i + 1]).toBeGreaterThan(0);
    if (i > 0) {
      expect(ranges[i]).toBeGreaterThanOrEqual(ranges[i - 2] + ranges[i - 1]);
    }
  }
}

function* codePoints(ranges: readonly number[]): Generator<number> {
  for (let i = 0; i + 1 < ranges.length; i += 2) {
    const start = ranges[i];
    const end = start + ranges[i + 1];
    for (let cp = start; cp < end; cp++) yield cp;
  }
}

const FORBIDDEN_IN_CHARS = [
  0x00, 0x07, 0x09, 0x0a, 0x0d, 0x1f,
  0x7f, 0x85, 0x9f,
  0x20, 0xa0, 0x1680, 0x2000, 0x200b, 0x2028, 0x2029, 0x202f, 0x205f, 0x3000,
  0xd800, 0xdbff, 0xdc00, 0xdfff,
  0x22, 0x27, 0x5c, 0x3c, 0x3e, 0x26, 0x24, 0x60,
];

describe('tables (I-11)', () => {
  test('unicode version', () => {
    expect(UNICODE_VERSION).toBe('17.0.0');
  });

  test('chars: counts match the flat ranges', () => {
    expectWellFormedRanges(CHARS_RANGES);
    expect(CHARS_COUNT).toBe(countOfRanges(CHARS_RANGES));
    expect(CHARS_RANGE_COUNT).toBe(CHARS_RANGES.length / 2);
  });

  test('bytes: counts match the flat ranges', () => {
    const ranges = [BYTES_RANGES_1, BYTES_RANGES_2, BYTES_RANGES_3, BYTES_RANGES_4];
    const counts = [BYTES_COUNT_1, BYTES_COUNT_2, BYTES_COUNT_3, BYTES_COUNT_4];
    for (let i = 0; i < ranges.length; i++) {
      expectWellFormedRanges(ranges[i]);
      expect(counts[i]).toBe(countOfRanges(ranges[i]));
      expect(counts[i]).toBeGreaterThan(0);
    }
  });

  test('bytes width-1 class excludes NUL, LF, CR, quote, backslash, ampersand', () => {
    for (const cp of [0x00, 0x0a, 0x0d, 0x22, 0x5c, 0x26]) {
      expect(inRanges(BYTES_RANGES_1, cp)).toBe(false);
    }
  });

  test('chars: control, whitespace, surrogates, separators, syntax chars are absent', () => {
    for (const cp of FORBIDDEN_IN_CHARS) {
      expect(inRanges(CHARS_RANGES, cp)).toBe(false);
    }
  });

  test('chars: canonical decomposition seconds and Hangul V/T are absent', () => {
    for (const cp of CHARS_FORBIDDEN_SECONDS) {
      expect(inRanges(CHARS_RANGES, cp)).toBe(false);
    }
  });

  test('chars: maximum combining class is 0', () => {
    expect(CHARS_MAX_CCC).toBe(0);
  });

  test('chars: every character is stable under all four normalizations', () => {
    for (const cp of codePoints(CHARS_RANGES)) {
      const s = String.fromCodePoint(cp);
      expect(s.normalize('NFC')).toBe(s);
      expect(s.normalize('NFD')).toBe(s);
      expect(s.normalize('NFKC')).toBe(s);
      expect(s.normalize('NFKD')).toBe(s);
    }
  });
});
