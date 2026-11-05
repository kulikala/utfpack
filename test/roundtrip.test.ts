import { describe, expect, test } from 'vitest';
import * as fc from 'fast-check';
import { decode, decodeText, decodeJSON } from '../src/index.ts';
import { decode as decodeBase64 } from '../src/base64.ts';
import { decode as decodeDense } from '../src/dense.ts';
import { decodeSync } from '../src/sync.ts';
import { encode, encodeText, encodeJSON } from '../src/encode.ts';
import type { Format } from '../src/encode.ts';

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randomBytes(n: number, seed: number): Uint8Array {
  const rnd = mulberry32(seed);
  const out = new Uint8Array(n);
  for (let i = 0; i < n; i++) out[i] = Math.floor(rnd() * 256);
  return out;
}

const formats: Format[] = ['base91', 'base64', 'dense'];

const decoders = {
  base91: decode,
  base64: decodeBase64,
  dense: decodeDense,
};

describe('roundtrip (I-9)', () => {
  for (const format of formats) {
    test(`${format}: 0..4096 bytes`, async () => {
      await fc.assert(
        fc.asyncProperty(fc.uint8Array({ maxLength: 4096 }), async (data) => {
          const text = encode(data, { format });
          expect(await decoders[format](text)).toEqual(data);
        }),
        { numRuns: 40 },
      );
    });
  }

  test('sync: base91 0..4096 bytes', async () => {
    await fc.assert(
      fc.asyncProperty(fc.uint8Array({ maxLength: 4096 }), async (data) => {
        expect(decodeSync(encode(data))).toEqual(data);
      }),
      { numRuns: 40 },
    );
  });

  test('encodeText and decodeText', async () => {
    const text = 'こんにちは, utfpack! 123';
    expect(await decodeText(encodeText(text))).toBe(text);
  });

  test('encodeJSON and decodeJSON', async () => {
    const values: unknown[] = [
      { id: 7, name: '日本語', tags: ['a', true, null] },
      '日本語の文字列',
      [],
    ];
    for (const value of values) {
      expect(await decodeJSON(encodeJSON(value))).toEqual(value);
    }
  });

  for (const format of formats) {
    test(
      `${format}: 1 MiB random`,
      async () => {
        const data = randomBytes(1 << 20, 0x12345678);
        const text = encode(data, { format });
        expect(await decoders[format](text)).toEqual(data);
      },
      120_000,
    );
  }

  for (const format of formats) {
    test(`${format}: empty input`, async () => {
      const data = new Uint8Array(0);
      const text = encode(data, { format });
      expect(await decoders[format](text)).toEqual(data);
    });
  }
});
