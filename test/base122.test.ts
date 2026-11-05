import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import { encode, decode } from '../src/base122.ts';

interface Vector {
  hex: string;
  encodedHex: string;
}

interface Vectors {
  vectors: Vector[];
}

function loadVectors(): Vectors {
  const raw = readFileSync(new URL('./base122-vectors.json', import.meta.url), 'utf8');
  return JSON.parse(raw) as Vectors;
}

function fromHex(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function toHex(data: Uint8Array): string {
  let hex = '';
  for (let i = 0; i < data.length; i++) {
    hex += data[i].toString(16).padStart(2, '0');
  }
  return hex;
}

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

describe('base122 reference implementation', () => {
  test('fixed vectors match the original implementation', () => {
    const vectors = loadVectors().vectors;
    expect(vectors).toHaveLength(5);
    for (const vector of vectors) {
      const data = fromHex(vector.hex);
      expect(toHex(encode(data))).toBe(vector.encodedHex);
      expect(toHex(decode(fromHex(vector.encodedHex)))).toBe(vector.hex);
    }
  });

  test('shortened marker vector', () => {
    const input = fromHex('ffffffffffff00');
    expect(toHex(encode(input))).toBe('7f7f7f7f7f7f7ede80');
    expect(toHex(decode(fromHex('7f7f7f7f7f7f7ede80')))).toBe('ffffffffffff00');
  });

  test('1 MiB random UTF-8 overhead is +14.3% +/- 0.5 points', () => {
    const rnd = mulberry32(0x12345678);
    const data = new Uint8Array(1 << 20);
    for (let i = 0; i < data.length; i++) data[i] = Math.floor(rnd() * 256);

    const encoded = encode(data);
    const overhead = (encoded.length / data.length - 1) * 100;
    expect(overhead).toBeGreaterThanOrEqual(13.8);
    expect(overhead).toBeLessThanOrEqual(14.8);
    expect(toHex(decode(encoded))).toBe(toHex(data));
  });
});
