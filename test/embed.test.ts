import { describe, expect, test } from 'vitest';
import { encode } from '../src/index.ts';
import { chars } from '../src/profiles.ts';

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

const inputs: Uint8Array[] = [
  new Uint8Array(0),
  new Uint8Array([0]),
  new Uint8Array([0, 255, 128, 7]),
  randomBytes(17, 1),
  randomBytes(300, 2),
  new Uint8Array(1024),
];

describe('embedding (I-5)', () => {
  for (let i = 0; i < inputs.length; i++) {
    test(`sample ${i}: JSON, string literals, normalization`, () => {
      const s = encode(inputs[i], { profile: chars, compress: false });

      expect(JSON.parse(JSON.stringify(s))).toBe(s);
      expect(new Function('return "' + s + '"')()).toBe(s);
      expect(new Function("return '" + s + "'")()).toBe(s);
      expect(new Function('return `' + s + '`')()).toBe(s);

      for (const form of ['NFC', 'NFD', 'NFKC', 'NFKD'] as const) {
        expect(s.normalize(form)).toBe(s);
      }
    });
  }
});
