import { afterEach, describe, expect, test, vi } from 'vitest';
import { encode, decodeAsync as indexDecodeAsync } from '../src/index.ts';
import { decodeAsync as nativeDecodeAsync } from '../src/native.ts';
import { decodeBytes, encodeBytes, padFor, prepare } from '../src/engine.ts';
import { frame, unframe } from '../src/frame.ts';
import { UtfpackError } from '../src/errors.ts';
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

async function expectAsyncCode(promise: Promise<unknown>, code: string): Promise<void> {
  let caught: unknown;
  try {
    await promise;
  } catch (err) {
    caught = err;
  }
  expect(caught).toBeInstanceOf(UtfpackError);
  expect((caught as { code?: string }).code).toBe(code);
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('native decodeAsync (I-9, I-16)', () => {
  test('roundtrips random 10 KB for both profiles', async () => {
    const data = randomBytes(10 * 1024, 0x0badf00d);
    for (const profile of [chars, bytes]) {
      const text = encode(data, { profile, compress: 'auto' });
      expect(await nativeDecodeAsync(text, { profile })).toEqual(data);
    }
  });

  test('roundtrips a pad=1 length and compressible inputs', async () => {
    const K = prepare(chars).K;
    let padOne = -1;
    for (let n = 1; n <= K; n++) {
      if (padFor(chars, n) === 1) {
        padOne = n;
        break;
      }
    }
    expect(padOne).toBeGreaterThanOrEqual(1);

    const data = padOne === 1 ? new Uint8Array(0) : randomBytes(padOne - 1, 0x5151);
    const text = encode(data, { profile: chars, compress: false });
    expect(await nativeDecodeAsync(text, { profile: chars })).toEqual(data);

    const zeros = new Uint8Array(10 * 1024);
    expect(
      await nativeDecodeAsync(encode(zeros, { profile: chars, compress: true }), { profile: chars }),
    ).toEqual(zeros);
    expect(
      await nativeDecodeAsync(encode(zeros, { profile: bytes, compress: true }), { profile: bytes }),
    ).toEqual(zeros);
  });

  test('an extra byte after the deflate stream rejects with inflate', async () => {
    const data = new Uint8Array(10 * 1024);
    const text = encode(data, { profile: chars, compress: true });
    const { deflated, body } = unframe(decodeBytes(chars, text));
    expect(deflated).toBe(true);

    const body2 = new Uint8Array(body.length + 1);
    body2.set(body, 0);
    body2[body.length] = 0;
    const text2 = encodeBytes(chars, frame(chars, body2, true));

    await expectAsyncCode(nativeDecodeAsync(text2, { profile: chars }), 'inflate');
  });

  test('maxOutput exceeded rejects with too-large', async () => {
    const data = new Uint8Array(10 * 1024);
    const text = encode(data, { profile: chars, compress: true });
    await expectAsyncCode(nativeDecodeAsync(text, { profile: chars, maxOutput: 100 }), 'too-large');
  });

  test('without DecompressionStream native rejects unsupported; index falls back', async () => {
    const zeros = new Uint8Array(10 * 1024);
    const text = encode(zeros, { profile: chars, compress: true });

    vi.stubGlobal('DecompressionStream', undefined);

    await expectAsyncCode(nativeDecodeAsync(text, { profile: chars }), 'unsupported');
    expect(await indexDecodeAsync(text, { profile: chars })).toEqual(zeros);
  });
});
