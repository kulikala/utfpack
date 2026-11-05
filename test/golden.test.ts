import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import { encode, decode } from '../src/index.ts';
import { chars, bytes } from '../src/profiles.ts';
import type { Profile } from '../src/profiles.ts';

interface GoldenCase {
  hex: string;
  text: string;
  compress: boolean;
}

interface Golden {
  chars: GoldenCase[];
  bytes: GoldenCase[];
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
  const profiles: [keyof Golden, Profile][] = [
    ['chars', chars],
    ['bytes', bytes],
  ];

  for (const [key, profile] of profiles) {
    test(`${key}: encode with compress false and decode`, () => {
      const golden = loadGolden();
      expect(golden[key]).toHaveLength(3);
      for (const item of golden[key]) {
        expect(item.compress).toBe(false);
        const data = fromHex(item.hex);
        expect(encode(data, { profile, compress: false })).toBe(item.text);
        expect(decode(item.text, { profile })).toEqual(data);
      }
    });
  }
});
