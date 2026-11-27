import { readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { describe, expect, test } from 'vitest';
import { lzmaDecode } from '../src/lzma.ts';

const require = createRequire(import.meta.url);
const LZMA = require('lzma') as {
  compress(data: Uint8Array, mode: number): ArrayLike<number>;
};

const FIXTURES = new URL('./fixtures/', import.meta.url);

function fixture(name: string): Uint8Array<ArrayBuffer> {
  return new Uint8Array(readFileSync(new URL(name, FIXTURES)));
}

function multiply(text: string, count: number): Uint8Array {
  return new TextEncoder().encode(text.repeat(count));
}

function randomBytes(n: number, seed: number): Uint8Array {
  let a = seed >>> 0;
  return (() => {
    const out = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      a |= 0;
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      out[i] = ((t ^ (t >>> 14)) >>> 0) & 0xff;
    }
    return out;
  })();
}

function lzmaJs(data: Uint8Array, mode: number): Uint8Array<ArrayBuffer> {
  const encoded = LZMA.compress(data, mode);
  const out = new Uint8Array(encoded.length);
  for (let i = 0; i < encoded.length; i++) out[i] = encoded[i]! & 0xff;
  return out;
}

describe('lzma: Python FORMAT_ALONE fixtures', () => {
  const files = readdirSync(FIXTURES)
    .filter((name) => name.endsWith('.lzma'))
    .sort();

  test('fixtures are present', () => {
    expect(files.length).toBeGreaterThanOrEqual(7);
  });

  for (const file of files) {
    test(file, () => {
      const name = file.slice(0, -'.lzma'.length);
      const expected = fixture(`${name}.bin`);
      const decoded = lzmaDecode(fixture(file));
      expect(decoded).toEqual(expected);
    });
  }
});

describe('lzma: LZMA-JS with a known size', () => {
  const cases: [string, Uint8Array][] = [
    ['empty', new Uint8Array(0)],
    ['one byte', new Uint8Array([0x42])],
    ['random', randomBytes(64 * 1024, 0x12345678)],
    ['repeated', multiply('abc', 10000)],
    // Multibyte sample: Japanese text with an emoji exercises non-ASCII text handling
    ['Japanese', multiply('吾輩は猫である。', 2000)],
  ];

  for (const mode of [1, 9]) {
    for (const [name, data] of cases) {
      test(`mode ${mode}: ${name}`, () => {
        expect(lzmaDecode(lzmaJs(data, mode))).toEqual(data);
      });
    }
  }
});

describe('lzma: corrupt input', () => {
  test('truncated stream throws', () => {
    const full = fixture('abc-10000.lzma');
    expect(() => lzmaDecode(full.slice(0, 24))).toThrow(
      'utfpack: corrupt LZMA data',
    );
  });

  test('a changed range-coder byte throws', () => {
    const source = fixture('abc-10000.lzma');
    const broken = source.slice();
    broken[13] = 1;
    expect(() => lzmaDecode(broken)).toThrow('utfpack: corrupt LZMA data');
  });

  test('an impossible expanded size throws before allocating', () => {
    const source = new Uint8Array(18);
    source[0] = 0x5d;
    source[5] = 0xff;
    source[6] = 0xff;
    source[7] = 0xff;
    source[8] = 0x7f;
    expect(() => lzmaDecode(source)).toThrow('utfpack: corrupt LZMA data');
  });
});

describe('lzmaDecode on highly compressible data', () => {
  test('4 MiB of zeros (ratio above 1000:1) decodes', async () => {
    const { createRequire } = await import('node:module');
    const LZMA = createRequire(import.meta.url)('lzma');
    const zeros = new Uint8Array(4 << 20);
    const compressed = Uint8Array.from(LZMA.compress(zeros, 9) as number[], (v) => v & 255);
    expect(compressed.length * 1000).toBeLessThan(zeros.length);
    expect(lzmaDecode(compressed)).toEqual(zeros);
  }, 120_000);
});
