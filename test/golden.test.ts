import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import { encode91, decode91 } from '../src/base91.ts';
import { encodeBytes, decodeBytes } from '../src/engine.ts';
import { frame, unframe } from '../src/frame.ts';
import { dense } from '../src/profiles.ts';

interface GoldenCase {
  hex: string;
  text: string;
}

interface Golden {
  base91: GoldenCase[];
  dense: GoldenCase[];
}

function loadGolden(): Golden {
  const raw = readFileSync(new URL('./golden.json', import.meta.url), 'utf8');
  return JSON.parse(raw) as Golden;
}

function fromHex(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

describe('golden vectors', () => {
  const golden = loadGolden();

  test('base91: encode and decode', () => {
    expect(golden.base91).toHaveLength(7);
    for (const item of golden.base91) {
      const data = fromHex(item.hex);
      expect(encode91(data)).toBe(item.text);
      expect(decode91(item.text)).toEqual(data);
    }
  });

  test('dense: enumerative format and frame', () => {
    expect(golden.dense).toHaveLength(7);
    for (const item of golden.dense) {
      const data = fromHex(item.hex);
      expect(encodeBytes(dense, frame(dense, data, false))).toBe(item.text);
      expect(unframe(decodeBytes(dense, item.text)).body).toEqual(data);
    }
  });
});
