import { describe, expect, test } from 'vitest';
import * as fc from 'fast-check';
import { encode, decode } from '../src/index.ts';
import { decodeBytes } from '../src/engine.ts';
import { chars, bytes } from '../src/profiles.ts';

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

const profiles = [
  ['chars', chars],
  ['bytes', bytes],
] as const;

describe('roundtrip (I-3)', () => {
  for (const [name, profile] of profiles) {
    for (const compress of ['auto', false] as const) {
      test(`${name}: 0..4096 bytes with compress ${String(compress)}`, () => {
        fc.assert(
          fc.property(fc.uint8Array({ maxLength: 4096 }), (data) => {
            const text = encode(data, { profile, compress });
            expect(decode(text, { profile })).toEqual(data);
          }),
          { numRuns: 40 },
        );
      });
    }
  }

  for (const [name, profile] of profiles) {
    test(
      `${name}: fixed 1 MB random (mulberry32 seed 0x12345678)`,
      () => {
        const data = randomBytes(1 << 20, 0x12345678);
        const text = encode(data, { profile, compress: 'auto' });
        expect(decode(text, { profile })).toEqual(data);
      },
      120_000,
    );
  }
});

describe('deflate flag (I-6)', () => {
  const zeros = new Uint8Array(10 * 1024);
  const noise = randomBytes(10 * 1024, 0x9e3779b9);

  for (const [name, profile] of profiles) {
    test(`${name}: auto sets bit2 for compressible data only`, () => {
      const z = decodeBytes(profile, encode(zeros, { profile, compress: 'auto' }))[0] & 4;
      const r = decodeBytes(profile, encode(noise, { profile, compress: 'auto' }))[0] & 4;
      expect(z).toBe(4);
      expect(r).toBe(0);
      expect(decode(encode(zeros, { profile, compress: 'auto' }), { profile })).toEqual(zeros);
      expect(decode(encode(noise, { profile, compress: 'auto' }), { profile })).toEqual(noise);
    });

    test(`${name}: compress false never sets bit2`, () => {
      const flag = decodeBytes(profile, encode(zeros, { profile, compress: false }))[0] & 4;
      expect(flag).toBe(0);
      expect(decode(encode(zeros, { profile, compress: false }), { profile })).toEqual(zeros);
    });

    test(`${name}: compress true always sets bit2`, () => {
      for (const data of [zeros, noise]) {
        const flag = decodeBytes(profile, encode(data, { profile, compress: true }))[0] & 4;
        expect(flag).toBe(4);
        expect(decode(encode(data, { profile, compress: true }), { profile })).toEqual(data);
      }
    });
  }
});
