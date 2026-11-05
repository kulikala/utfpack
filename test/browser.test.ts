import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';
import type { Browser, Page } from 'playwright-core';
import { fileURLToPath } from 'node:url';
import { encode } from '../src/index.ts';
import { decodeBytes, encodeBytes } from '../src/engine.ts';
import { frame, unframe } from '../src/frame.ts';
import { chars, bytes } from '../src/profiles.ts';

const repoRoot = fileURLToPath(new URL('..', import.meta.url));

const bundleSource = [
  "import { decode, bytes, UtfpackError } from 'utfpack'",
  "import { decodeAsync } from 'utfpack/native'",
  'globalThis.__utf = { decode, decodeAsync, bytes, UtfpackError }',
].join('; ');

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

let browser: Browser | undefined;
let page: Page;
let randomData: Uint8Array;
let zeroData: Uint8Array;
let charsRandom: string;
let charsZero: string;
let bytesRandom: string;
let bytesZero: string;
let padOneData: Uint8Array;
let padOneText: string;

beforeAll(async () => {
  const result = await build({
    stdin: {
      contents: bundleSource,
      resolveDir: repoRoot,
      loader: 'js',
    },
    bundle: true,
    format: 'esm',
    write: false,
  });
  const bundle = result.outputFiles![0].text;

  browser = await chromium.launch({ channel: 'chrome', headless: true });
  page = await browser.newPage();
  await page.addScriptTag({ content: bundle, type: 'module' });
  await page.waitForFunction(() => Boolean((globalThis as any).__utf));

  randomData = randomBytes(64 * 1024, 0x12345678);
  zeroData = new Uint8Array(64 * 1024);
  charsRandom = encode(randomData, { profile: chars });
  charsZero = encode(zeroData, { profile: chars });
  bytesRandom = encode(randomData, { profile: bytes });
  bytesZero = encode(zeroData, { profile: bytes });

  for (let len = 1; len <= 4096; len++) {
    const data = new Uint8Array(len);
    const text = encode(data, { profile: chars, compress: true });
    if ((decodeBytes(chars, text)[0] & 7) === 5) {
      padOneData = data;
      padOneText = text;
      break;
    }
  }
  expect(padOneText!).toBeTypeOf('string');
}, 120_000);

afterAll(async () => {
  if (browser) await browser.close();
}, 120_000);

describe('browser (I-5, I-7, I-9, I-16)', () => {
  test('chars: sync decode', async () => {
    for (const [data, text] of [
      [randomData, charsRandom],
      [zeroData, charsZero],
    ] as const) {
      const arr = await page.evaluate(
        (s) => Array.from((globalThis as any).__utf.decode(s) as Uint8Array),
        text,
      );
      expect(new Uint8Array(arr)).toEqual(data);
    }
  }, 120_000);

  test('chars: native decodeAsync including a pad=1 deflated input', async () => {
    for (const [data, text] of [
      [randomData, charsRandom],
      [zeroData, charsZero],
      [padOneData, padOneText],
    ] as const) {
      const arr = await page.evaluate(
        async (s) => Array.from(await (globalThis as any).__utf.decodeAsync(s)),
        text,
      );
      expect(new Uint8Array(arr)).toEqual(data);
    }
  }, 120_000);

  test('chars: innerHTML then textContent', async () => {
    for (const [data, text] of [
      [randomData, charsRandom],
      [zeroData, charsZero],
    ] as const) {
      const extracted = await page.evaluate((s) => {
        document.body.innerHTML = '<p>' + s + '</p>';
        return document.querySelector('p')!.textContent!;
      }, text);
      const arr = await page.evaluate(
        (s) => Array.from((globalThis as any).__utf.decode(s) as Uint8Array),
        extracted,
      );
      expect(new Uint8Array(arr)).toEqual(data);
    }
  }, 120_000);

  test('bytes: decode with the bytes profile passed via evaluate', async () => {
    for (const [data, text] of [
      [randomData, bytesRandom],
      [zeroData, bytesZero],
    ] as const) {
      const arr = await page.evaluate(
        (s) =>
          Array.from(
            (globalThis as any).__utf.decode(s, {
              profile: (globalThis as any).__utf.bytes,
            }) as Uint8Array,
          ),
        text,
      );
      expect(new Uint8Array(arr)).toEqual(data);
    }
  }, 120_000);

  test('native rejects one extra trailing byte with UtfpackError inflate', async () => {
    const { deflated, body } = unframe(decodeBytes(chars, padOneText));
    expect(deflated).toBe(true);

    const body2 = new Uint8Array(body.length + 1);
    body2.set(body, 0);
    body2[body.length] = 0;
    const text2 = encodeBytes(chars, frame(chars, body2, true));

    const result = await page.evaluate(async (s) => {
      try {
        await (globalThis as any).__utf.decodeAsync(s);
        return 'resolved';
      } catch (e: any) {
        return e instanceof (globalThis as any).__utf.UtfpackError && e.code;
      }
    }, text2);
    expect(result).toBe('inflate');
  }, 120_000);
});
