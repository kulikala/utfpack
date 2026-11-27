import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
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
  // Multibyte sample: Japanese text with an emoji exercises non-ASCII text handling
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
  { codec: 'deflate', format: 'base91', entry: 'utfpack/base91' },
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
          embedDecoder: true,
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

describe('browser: the universal entry', () => {
  for (const combo of combos) {
    test(
      `utfpack decodes ${combo.codec}/${combo.format}; lzma also without DecompressionStream`,
      { timeout: 120_000 },
      async () => {
        const result = await pack(source, { codec: combo.codec, format: combo.format });
        const bundled = await build({
          stdin: {
            contents: `export{unpack,unpackSync}from"utfpack";`,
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
        const tab = await browser.newPage();
        try {
          await tab.goto('data:text/html,<meta charset=utf-8>');
          const decoded = await tab.evaluate(
            async ({ js, string, lzma }) => {
              const url = URL.createObjectURL(
                new Blob([js], { type: 'text/javascript;charset=utf-8' }),
              );
              const dynamicImport = new Function('url', 'return import(url)') as (
                url: string,
              ) => Promise<any>;
              const module = await dynamicImport(url);
              const convert = (record: Record<string, unknown>) =>
                Object.fromEntries(
                  Object.entries(record).map(([name, value]) => [
                    name,
                    typeof value === 'string' ? value : Array.from(value as Uint8Array),
                  ]),
                );
              const main = convert(await module.unpack(string));
              let sync: Record<string, string | number[]> | undefined;
              let syncError: { name: string; code: string; message: string } | undefined;
              try {
                sync = convert(module.unpackSync(string));
              } catch (error) {
                const e = error as { name: string; code: string; message: string };
                syncError = { name: e.name, code: e.code, message: e.message };
              }
              // a browser without DecompressionStream
              delete (globalThis as { DecompressionStream?: unknown }).DecompressionStream;
              let without: Record<string, string | number[]> | undefined;
              let withoutError: string | undefined;
              try {
                without = convert(await module.unpack(string));
              } catch (error) {
                withoutError = (error as Error).name;
              }
              return {
                main,
                sync,
                syncError,
                without,
                withoutError,
                gone: typeof DecompressionStream,
                lzma,
              };
            },
            { js: bundled.outputFiles[0]!.text, string: result.string, lzma: combo.codec === 'lzma' },
          );
          const label = `${combo.codec}/${combo.format}`;
          expectRecord(decoded.main, label);
          expect(decoded.gone).toBe('undefined');
          if (combo.codec === 'lzma') {
            expectRecord(decoded.sync!, `${label} sync`);
            expectRecord(decoded.without!, `${label} without DecompressionStream`);
          } else {
            expect(decoded.syncError).toMatchObject({ name: 'UtfpackError', code: 'bad-format' });
            expect(decoded.syncError!.message).toMatch(/unpackSync needs an lzma string/);
            expect(decoded.without).toBeUndefined();
            expect(decoded.withoutError).toBe('ReferenceError');
          }
        } finally {
          await tab.close();
        }
      },
    );
  }
});

const sceneRunners: { title: string; command: string; script: string }[] = [
  {
    title: 'browser: one HTML file made by CLI scene mode',
    command: process.execPath,
    script: join(process.cwd(), 'bin/utfpack.js'),
  },
  {
    title: 'browser: one HTML file made by Python scene mode',
    command: 'python3',
    script: join(process.cwd(), 'python/utfpack_pack.py'),
  },
];

for (const runner of sceneRunners) describe(runner.title, () => {
  const sceneFiles: Record<string, Record<string, string | Uint8Array>> = {
    alpha: {
      'hello.txt': 'こんにちは世界 🙂\n',
      'nested/notes.md': '# Notes\n\nHello, 世界.\n',
    },
    beta: {
      'image.bin': randomBytes(2048, 0x2468ace0),
      'readme.txt': 'plain ascii\n',
    },
  };

  const cases: {
    label: string;
    args: string[];
    sync: boolean;
    global?: string;
  }[] = [
    {
      label: 'deflate (dense, async)',
      args: ['--codec', 'deflate', '--format', 'dense'],
      sync: false,
    },
    { label: 'lzma with --sync', args: ['--codec', 'lzma', '--sync'], sync: true },
    { label: 'auto selection', args: [], sync: false },
    {
      label: '--global myDecoder with scene names',
      args: ['--codec', 'deflate', '--global', 'myDecoder'],
      sync: false,
      global: 'myDecoder',
    },
    {
      label: '--global myDecoder with --sync',
      args: ['--codec', 'lzma', '--sync', '--global', 'myDecoder'],
      sync: true,
      global: 'myDecoder',
    },
  ];

  for (const { label, args, sync, global: decoderName } of cases) {
    test(label, { timeout: 120_000 }, async () => {
      const dir = mkdtempSync(join(tmpdir(), 'utfpack-scene-'));
      try {
        const cliArgs: string[] = [];
        for (const [scene, files] of Object.entries(sceneFiles)) {
          const sceneDir = join(dir, scene);
          for (const [name, data] of Object.entries(files)) {
            const target = join(sceneDir, name);
            mkdirSync(join(target, '..'), { recursive: true });
            writeFileSync(target, data);
          }
          cliArgs.push('--scene', `${scene}=${sceneDir}`);
        }
        const out = join(dir, 'body.html');
        const result = spawnSync(
          runner.command,
          [runner.script, 'pack', ...cliArgs, '-o', out, '--embed-decoder', ...args],
          { encoding: 'utf8' },
        );
        expect(result.status, result.stderr).toBe(0);

        const body = readFileSync(out, 'utf8');
        const page2 = join(dir, 'page.html');
        writeFileSync(
          page2,
          `<!doctype html><meta charset="utf-8">${body}<body></body>\n`,
        );

        const tab = await browser.newPage();
        try {
          const errors: string[] = [];
          tab.on('pageerror', (error) => errors.push(error.message));
          await tab.goto(pathToFileURL(page2).href);
          const got = await tab.evaluate(async (decoderGlobal) => {
            const plain = (value: unknown): string | number[] =>
              typeof value === 'string' ? value : Array.from(value as Uint8Array);
            const g = globalThis as unknown as Record<string, unknown>;
            const out: Record<string, Record<string, string | number[]>> = {};
            const isPromise: Record<string, boolean> = {};
            for (const scene of ['alpha', 'beta']) {
              isPromise[scene] = g[scene] instanceof Promise;
              const record = (await g[scene]) as Record<string, unknown>;
              out[scene] = Object.fromEntries(
                Object.entries(record).map(([name, value]) => [name, plain(value)]),
              );
            }
            const decoders = {
              named: typeof g[decoderGlobal],
              default: typeof g.utfpack,
            };
            return { out, isPromise, decoders };
          }, decoderName ?? 'utfpack');
          expect(errors).toEqual([]);
          expect(got.decoders.named).toBe('object');
          if (decoderName !== undefined) {
            expect(got.decoders.default).toBe('undefined');
          }

          for (const [scene, files] of Object.entries(sceneFiles)) {
            const want: Record<string, string | number[]> = {};
            for (const [name, data] of Object.entries(files)) {
              want[name] = typeof data === 'string' ? data : Array.from(data);
            }
            expect(got.out[scene], scene).toEqual(want);
            expect(got.isPromise[scene], `${scene} is a promise`).toBe(!sync);
          }
        } finally {
          await tab.close();
        }
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  }
});

for (const runner of sceneRunners) describe(`browser: one data set made by ${runner.script.endsWith('.py') ? 'Python' : 'CLI'} --emit html`, () => {
  const files: Record<string, string | Uint8Array> = {
    'hello.txt': 'こんにちは世界 🙂\n',
    'image.bin': randomBytes(1024, 0x13572468),
  };

  for (const { label, args } of [
    { label: 'default names', args: [] as string[] },
    {
      label: '--name myData --global myDecoder',
      args: ['--name', 'myData', '--global', 'myDecoder'],
    },
  ]) {
    test(label, { timeout: 120_000 }, async () => {
      const dir = mkdtempSync(join(tmpdir(), 'utfpack-single-'));
      try {
        const input = join(dir, 'in');
        mkdirSync(input, { recursive: true });
        for (const [name, data] of Object.entries(files)) {
          writeFileSync(join(input, name), data);
        }
        const out = join(dir, 'body.html');
        const result = spawnSync(
          runner.command,
          [runner.script, 'pack', input, '--base', input, '-o', out, '--emit', 'html', '--codec', 'deflate', '--embed-decoder', ...args],
          { encoding: 'utf8' },
        );
        expect(result.status, result.stderr).toBe(0);
        const body = readFileSync(out, 'utf8');
        expect(body.startsWith('<script>var ')).toBe(true);

        const pagePath = join(dir, 'page.html');
        writeFileSync(
          pagePath,
          `<!doctype html><meta charset="utf-8">${body}<body></body>\n`,
        );
        const dataName = args.includes('--name') ? 'myData' : 'utfpackData';
        const tab = await browser.newPage();
        try {
          const errors: string[] = [];
          tab.on('pageerror', (error) => errors.push(error.message));
          await tab.goto(pathToFileURL(pagePath).href);
          const got = await tab.evaluate(async (name) => {
            const g = globalThis as unknown as Record<string, unknown>;
            const record = (await g[name]) as Record<string, unknown>;
            return Object.fromEntries(
              Object.entries(record).map(([key, value]) => [
                key,
                typeof value === 'string' ? value : Array.from(value as Uint8Array),
              ]),
            );
          }, dataName);
          expect(errors).toEqual([]);
          expect(got).toEqual({
            'hello.txt': files['hello.txt'],
            'image.bin': Array.from(files['image.bin'] as Uint8Array),
          });
        } finally {
          await tab.close();
        }
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  }
});
