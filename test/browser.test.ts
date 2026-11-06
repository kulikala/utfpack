import { build } from 'esbuild';
import { chromium } from 'playwright-core';
import type { Browser, Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { pack } from '../src/pack.ts';
import type { RealCodec, RealFormat } from '../src/pack.ts';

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

function randomBytes(length: number, seed: number): Uint8Array {
  const random = mulberry32(seed);
  const out = new Uint8Array(length);
  for (let i = 0; i < length; i++) out[i] = Math.floor(random() * 256);
  return out;
}

const source = {
  'hello.txt': 'こんにちは世界 🙂\n',
  'nested/notes.md': '# Notes\n\nHello, 世界.\n',
  'image.bin': randomBytes(4096, 0x12345678),
};

const expected: Record<string, string | number[]> = {
  'hello.txt': source['hello.txt'],
  'nested/notes.md': source['nested/notes.md'],
  'image.bin': Array.from(source['image.bin']),
};

const combos: { codec: RealCodec; format: RealFormat; entry: string }[] = [
  { codec: 'deflate', format: 'base91', entry: 'utfpack' },
  { codec: 'deflate', format: 'base64', entry: 'utfpack/base64' },
  { codec: 'deflate', format: 'dense', entry: 'utfpack/dense' },
  { codec: 'lzma', format: 'base91', entry: 'utfpack/lzma' },
  { codec: 'lzma', format: 'base64', entry: 'utfpack/lzma-base64' },
  { codec: 'lzma', format: 'dense', entry: 'utfpack/lzma-dense' },
];

let browser: Browser;
let page: Page;

beforeAll(async () => {
  browser = await chromium.launch({ channel: 'chrome', headless: true });
  page = await browser.newPage();
  await page.goto('data:text/html,<meta charset=utf-8>');
}, 60_000);

afterAll(async () => {
  await browser?.close();
});

function expectRecord(got: Record<string, string | number[]>, label: string): void {
  expect(Object.keys(got).sort(), label).toEqual(Object.keys(expected).sort());
  for (const [name, value] of Object.entries(expected)) {
    expect(got[name], `${label}: ${name}`).toEqual(value);
  }
}

describe('browser entries', () => {
  for (const combo of combos) {
    test(
      `${combo.codec}/${combo.format}`,
      { timeout: 120_000 },
      async () => {
        const result = await pack(source, {
          codec: combo.codec,
          format: combo.format,
          served: 'none',
        });
        const string = JSON.stringify(result.string);
        const contents =
          combo.codec === 'lzma'
            ? `import{unpack,unpackSync}from"${combo.entry}";export default unpack(${string});export const sync=()=>unpackSync(${string});`
            : result.module;

        const bundled = await build({
          stdin: {
            contents,
            resolveDir: process.cwd(),
            loader: 'js',
            sourcefile: 'entry.js',
          },
          bundle: true,
          format: 'esm',
          charset: 'utf8',
          write: false,
          logLevel: 'silent',
        });
        const code = bundled.outputFiles[0]!.text;

        const decoded = await page.evaluate(async (js) => {
          const url = URL.createObjectURL(
            new Blob([js], { type: 'text/javascript;charset=utf-8' }),
          );
          try {
            const dynamicImport = new Function(
              'url',
              'return import(url)',
            ) as (url: string) => Promise<any>;
            const module = await dynamicImport(url);
            const plain = (value: unknown): string | number[] =>
              typeof value === 'string' ? value : Array.from(value as Uint8Array);
            const convert = (record: Record<string, unknown>) =>
              Object.fromEntries(
                Object.entries(record).map(([name, value]) => [
                  name,
                  plain(value),
                ]),
              );
            const result: {
              main: Record<string, string | number[]>;
              sync?: Record<string, string | number[]>;
            } = { main: convert(await module.default) };
            if (typeof module.sync === 'function') {
              result.sync = convert(await module.sync());
            }
            return result;
          } finally {
            URL.revokeObjectURL(url);
          }
        }, code);

        expectRecord(decoded.main, `${combo.codec}/${combo.format}`);
        if (combo.codec === 'lzma') {
          expect(decoded.sync).toBeDefined();
          expectRecord(decoded.sync!, `${combo.codec}/${combo.format} sync`);
        } else {
          expect(decoded.sync).toBeUndefined();
        }
      },
    );
  }
});
