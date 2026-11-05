import { describe, expect, test } from 'vitest';
import { encode, decode } from '../src/index.ts';
import { prepare, padFor } from '../src/engine.ts';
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

describe('boundary sizes (I-3)', () => {
  for (const [name, profile] of profiles) {
    test(
      `${name}: n in {1, 2, K-1, K, K+1, 2K, 2K+1}`,
      () => {
        const K = prepare(profile).K;
        for (const n of [1, 2, K - 1, K, K + 1, 2 * K, 2 * K + 1]) {
          expect(n).toBeGreaterThanOrEqual(1);
          const data = n === 1 ? new Uint8Array(0) : randomBytes(n - 1, n);
          const text = encode(data, { profile, compress: false });
          expect(decode(text, { profile })).toEqual(data);
        }
      },
      120_000,
    );
  }

  test('chars: three pad=1 lengths roundtrip', () => {
    const K = prepare(chars).K;
    const found: number[] = [];
    for (let n = 1; n <= K && found.length < 3; n++) {
      if (padFor(chars, n) === 1) found.push(n);
    }
    expect(found).toHaveLength(3);
    for (const n of found) {
      const data = n === 1 ? new Uint8Array(0) : randomBytes(n - 1, 0x1000 + n);
      const text = encode(data, { profile: chars, compress: false });
      expect(decode(text, { profile: chars })).toEqual(data);
    }
  });

  test('bytes: padFor is 0 for every n in 1..K', () => {
    const K = prepare(bytes).K;
    for (let n = 1; n <= K; n++) {
      expect(padFor(bytes, n)).toBe(0);
    }
  });
});
