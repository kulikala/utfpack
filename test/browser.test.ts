import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';
import type { Browser, Page } from 'playwright-core';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { encode, encodeJSON } from '../dist/encode.js';

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const TIMEOUT = 120_000;

const BUNDLE_SOURCE = [
  "import { decode, decodeText, decodeJSON } from 'utfpack';",
  "import * as b64 from 'utfpack/base64';",
  "import * as dn from 'utfpack/dense';",
  "import * as sy from 'utfpack/sync';",
  'globalThis.__u = { decode, decodeText, decodeJSON, b64, dn, sy };',
].join('\n');

type EntryName = 'base91' | 'base64' | 'dense';
const ENTRIES: EntryName[] = ['base91', 'base64', 'dense'];

let browser: Browser | undefined;
let page: Page;
let bundle = '';

async function decodeOnPage(target: Page, format: EntryName, text: string): Promise<number[]> {
  if (format === 'base91') {
    return target.evaluate(
      async (s) =>
        Array.from((await (globalThis as any).__u.decode(s)) as Uint8Array),
      text,
    );
  }
  if (format === 'base64') {
    return target.evaluate(
      async (s) =>
        Array.from((await (globalThis as any).__u.b64.decode(s)) as Uint8Array),
      text,
    );
  }
  return target.evaluate(
    async (s) =>
      Array.from((await (globalThis as any).__u.dn.decode(s)) as Uint8Array),
    text,
  );
}

async function decodeTextOnPage(
  target: Page,
  format: EntryName,
  text: string,
): Promise<string> {
  if (format === 'base91') {
    return target.evaluate((s) => (globalThis as any).__u.decodeText(s), text);
  }
  if (format === 'base64') {
    return target.evaluate((s) => (globalThis as any).__u.b64.decodeText(s), text);
  }
  return target.evaluate((s) => (globalThis as any).__u.dn.decodeText(s), text);
}

async function decodeJSONOnPage(
  target: Page,
  format: EntryName,
  text: string,
): Promise<unknown> {
  if (format === 'base91') {
    return target.evaluate((s) => (globalThis as any).__u.decodeJSON(s), text);
  }
  if (format === 'base64') {
    return target.evaluate((s) => (globalThis as any).__u.b64.decodeJSON(s), text);
  }
  return target.evaluate((s) => (globalThis as any).__u.dn.decodeJSON(s), text);
}

beforeAll(async () => {
  const result = await build({
    stdin: {
      contents: BUNDLE_SOURCE,
      resolveDir: repoRoot,
      loader: 'js',
    },
    bundle: true,
    format: 'esm',
    charset: 'utf8',
    write: false,
  });
  const output = result.outputFiles?.[0];
  if (output === undefined) throw new Error('esbuild produced no output');
  bundle = output.text;

  browser = await chromium.launch({ channel: 'chrome', headless: true });
  page = await browser.newPage();
  await page.addScriptTag({ content: bundle, type: 'module' });
  await page.waitForFunction(() => Boolean((globalThis as any).__u));
}, TIMEOUT);

afterAll(async () => {
  if (browser !== undefined) await browser.close();
}, TIMEOUT);

describe('browser', () => {
  test(
    'every entry decodes random, zero, and empty payloads',
    async () => {
      const cases: [string, Uint8Array][] = [
        ['random', new Uint8Array(randomBytes(64 * 1024))],
        ['zero', new Uint8Array(64 * 1024)],
        ['empty', new Uint8Array(0)],
      ];

      for (const format of ENTRIES) {
        for (const [name, data] of cases) {
          const text = encode(data, { format });
          const decoded = await decodeOnPage(page, format, text);
          expect(new Uint8Array(decoded), `${format} ${name}`).toEqual(data);
        }
      }
    },
    TIMEOUT,
  );

  test(
    'decodeText returns the original UTF-8 text',
    async () => {
      const text = '日本語のテキスト 🙂 with ASCII';
      const data = new TextEncoder().encode(text);
      for (const format of ENTRIES) {
        const encoded = encode(data, { format });
        const decoded = await decodeTextOnPage(page, format, encoded);
        expect(decoded, format).toBe(text);
      }
    },
    TIMEOUT,
  );

  test(
    'decodeJSON restores an object containing Japanese',
    async () => {
      const value = {
        greeting: 'こんにちは世界',
        items: [1, 2, 3],
        nested: { ok: true, note: '日本語のテキスト' },
      };
      for (const format of ENTRIES) {
        const encoded = encodeJSON(value, { format });
        const decoded = await decodeJSONOnPage(page, format, encoded);
        expect(decoded, format).toEqual(value);
      }
    },
    TIMEOUT,
  );

  test(
    'sync decodeSync returns the original bytes',
    async () => {
      const cases: [string, Uint8Array][] = [
        ['random', new Uint8Array(randomBytes(64 * 1024))],
        ['zero', new Uint8Array(64 * 1024)],
        ['empty', new Uint8Array(0)],
      ];
      for (const [name, data] of cases) {
        const text = encode(data, { format: 'base91' });
        const decoded = await page.evaluate(
          (s) => Array.from((globalThis as any).__u.sy.decodeSync(s) as Uint8Array),
          text,
        );
        expect(new Uint8Array(decoded), name).toEqual(data);
      }
    },
    TIMEOUT,
  );

  test(
    'an inline HTML script carries a base91 string',
    async () => {
      const data = new Uint8Array(randomBytes(32 * 1024));
      const text = encode(data, { format: 'base91' });
      const inline = await browser!.newPage();
      try {
        await inline.setContent(
          '<html><body><script>window.__s = "' + text + '";</script></body></html>',
        );
        await inline.addScriptTag({ content: bundle, type: 'module' });
        await inline.waitForFunction(() => Boolean((globalThis as any).__u));
        const decoded = await inline.evaluate(async () =>
          Array.from(
            (await (globalThis as any).__u.decode(
              (globalThis as any).__s,
            )) as Uint8Array,
          ),
        );
        expect(new Uint8Array(decoded)).toEqual(data);
      } finally {
        await inline.close();
      }
    },
    TIMEOUT,
  );
});
