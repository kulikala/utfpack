// Pages that load a decoder file and combine it with the output of pack, in
// headless Chrome (the test fails when Chrome cannot start). The pages and the
// decoder files come from node:http servers on 127.0.0.1: no bundler, no import
// map. Which origin serves the decoder makes no difference to the output of
// pack; the cross-origin case only needs access-control-allow-origin for the
// integrity check.
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { chromium } from 'playwright-core';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { cspHashes, decoderFile, sri } from '../src/pack.ts';

const root = process.cwd();
const cdnDir = join(root, 'dist/cdn');

const combos = [
  { codec: 'deflate', format: 'base91', marker: 'A', entry: 'utfpack/base91' },
  { codec: 'deflate', format: 'base64', marker: 'B', entry: 'utfpack/base64' },
  { codec: 'deflate', format: 'dense', marker: 'C', entry: 'utfpack/dense' },
  { codec: 'lzma', format: 'base91', marker: 'D', entry: 'utfpack/lzma' },
  { codec: 'lzma', format: 'base64', marker: 'E', entry: 'utfpack/lzma-base64' },
  { codec: 'lzma', format: 'dense', marker: 'F', entry: 'utfpack/lzma-dense' },
] as const;
type Combo = (typeof combos)[number];

const packers = [
  { label: 'node', command: process.execPath, script: join(root, 'bin/utfpack.js') },
  { label: 'python', command: 'python3', script: join(root, 'python/utfpack_pack.py') },
] as const;
type Packer = (typeof packers)[number];

// ---------------------------------------------------------------- data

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

function randomBytes(length: number, seed: number): Buffer {
  const random = mulberry32(seed);
  const out = Buffer.alloc(length);
  for (let i = 0; i < length; i++) out[i] = Math.floor(random() * 256);
  return out;
}

const files: Record<string, Buffer> = {
  // Multibyte sample: Japanese text with an emoji exercises non-ASCII text handling
  'hello.txt': Buffer.from('こんにちは世界 🙂\n'.repeat(5), 'utf8'),
  'nested/notes.md': Buffer.from('# Notes\n\nHello, 世界.\n', 'utf8'),
  'image.bin': randomBytes(3000, 0x12345678),
  'empty.txt': Buffer.alloc(0),
};

/** name -> bytes, as plain arrays (what the page reports back) */
type Bytes = Record<string, number[]>;

const expectedBytes: Bytes = Object.fromEntries(
  Object.entries(files).map(([name, data]) => [name, Array.from(data)]),
);

const work = mkdtempSync(join(tmpdir(), 'utfpack-pages-'));
const input = join(work, 'in');
for (const [name, data] of Object.entries(files)) {
  mkdirSync(dirname(join(input, name)), { recursive: true });
  writeFileSync(join(input, name), data);
}

function packWith(packer: Packer, combo: Combo, args: string[]): { stdout: string; stderr: string } {
  const r = spawnSync(
    packer.command,
    [packer.script, 'pack', input, '--base', input, '--codec', combo.codec, '--format', combo.format, ...args],
    { encoding: 'utf8' },
  );
  if (r.status !== 0) throw new Error(`${packer.label} pack ${args.join(' ')}: ${r.stderr}`);
  return { stdout: r.stdout, stderr: r.stderr };
}

// ------------------------------------------------------------- servers

interface Route {
  body: string | Buffer;
  type?: string;
  headers?: Record<string, string>;
}

interface Origin {
  origin: string;
  routes: Map<string, Route>;
  /** paths of the decoder files that were requested */
  requested: string[];
}

const servers: Server[] = [];

/**
 * An http origin that serves its routes and the files of dist/cdn under
 * /dist/cdn/. `tamper` names decoder files that are sent with one byte changed.
 */
function startOrigin(opts: { tamper?: string[] } = {}): Promise<Origin> {
  const routes = new Map<string, Route>();
  const requested: string[] = [];
  return new Promise((done) => {
    const server = createServer((req, res) => {
      const path = new URL(req.url ?? '/', 'http://x').pathname;
      const decoder = /^\/dist\/cdn\/([a-z0-9-]+\.m?js)$/.exec(path);
      if (decoder !== null) {
        let body: Buffer;
        try {
          body = readFileSync(join(cdnDir, decoder[1]!));
        } catch {
          res.writeHead(404, { 'content-type': 'text/plain' });
          res.end('not found');
          return;
        }
        if (opts.tamper?.includes(decoder[1]!)) {
          const text = body.toString('utf8');
          expect(text).toContain('corrupt data');
          body = Buffer.from(text.replace('corrupt data', 'corrupt datb'), 'utf8');
        }
        requested.push(path);
        res.writeHead(200, {
          'content-type': 'text/javascript; charset=utf-8',
          'access-control-allow-origin': '*',
        });
        res.end(body);
        return;
      }
      const route = routes.get(path);
      if (route === undefined) {
        res.writeHead(404, { 'content-type': 'text/plain' });
        res.end('not found');
        return;
      }
      res.writeHead(200, {
        'content-type': route.type ?? 'text/html; charset=utf-8',
        'cache-control': 'no-store',
        ...route.headers,
      });
      res.end(route.body);
    });
    servers.push(server);
    server.listen(0, '127.0.0.1', () => {
      const port = (server.address() as AddressInfo).port;
      done({ origin: `http://127.0.0.1:${port}`, routes, requested });
    });
  });
}

const JS = 'text/javascript; charset=utf-8';

// ----------------------------------------------------------- the browser

let browser: Browser;
let site: Origin;
let other: Origin;

beforeAll(async () => {
  browser = await chromium.launch({ channel: 'chrome', headless: true });
  site = await startOrigin();
  other = await startOrigin();
}, 60_000);

afterAll(async () => {
  await browser?.close();
  for (const server of servers) {
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
  }
  rmSync(work, { recursive: true, force: true });
});

interface Opened {
  page: Page;
  console: string[];
  pageErrors: string[];
  close(): Promise<void>;
}

async function open(url: string, setup?: (context: BrowserContext) => Promise<void>): Promise<Opened> {
  const context = await browser.newContext();
  await setup?.(context);
  const page = await context.newPage();
  const seen = { console: [] as string[], pageErrors: [] as string[] };
  page.on('console', (m) => seen.console.push(m.text()));
  page.on('pageerror', (e) => seen.pageErrors.push(e.message));
  await page.goto(url, { waitUntil: 'load' });
  return { page, ...seen, close: () => context.close() };
}

// The page code of the tests stores what it decoded in window.result (a record
// or a promise of one); this reads it back as bytes.
async function resultBytes(page: Page): Promise<Bytes> {
  await page.waitForFunction(() => 'result' in globalThis, undefined, { timeout: 30_000 });
  return page.evaluate(async () => {
    const record = (await (globalThis as unknown as { result: unknown }).result) as Record<
      string,
      string | Uint8Array
    >;
    const encoder = new TextEncoder();
    return Object.fromEntries(
      Object.entries(record).map(([name, value]) => [
        name,
        Array.from(typeof value === 'string' ? encoder.encode(value) : value),
      ]),
    );
  });
}

function expectFiles(got: Bytes, label: string): void {
  expect(Object.keys(got).sort(), label).toEqual(Object.keys(expectedBytes).sort());
  for (const [name, bytes] of Object.entries(expectedBytes)) {
    expect(got[name], `${label}: ${name}`).toEqual(bytes);
  }
}

const page0 = (body: string): string => `<!doctype html>\n<meta charset="utf-8">\n${body}`;

const decoderTag = (origin: string, entry: string): string =>
  `<script src="${origin}/dist/cdn/${decoderFile(entry, 'js')}" integrity="${sri(entry, 'js')}" crossorigin="anonymous"></script>\n`;

// the page code after the data tag: it reads the global that the data tag set
const READ_DATA = '<script>window.result = utfpackData;</script>\n';

const T = { timeout: 120_000 };

// ----------------------------------------------------------------- cases

describe('a page with a decoder script tag and the --emit html data tag', () => {
  for (const packer of packers) {
    test(`${packer.label}: <script src=dist/cdn/utfpack.js integrity> + data tag, all six formats`, T, async () => {
      for (const combo of combos) {
        const label = `${packer.label} ${combo.codec}/${combo.format}`;
        const dataTag = packWith(packer, combo, ['--emit', 'html']).stdout;
        expect(dataTag, label).toMatch(
          new RegExp(`^<script>globalThis\\.utfpackData=utfpack\\.unpack\\("${combo.marker}[^"]*"\\);</script>\\n$`),
        );
        const path = `/classic-${packer.label}-${combo.codec}-${combo.format}.html`;
        site.routes.set(path, { body: page0(decoderTag(site.origin, 'utfpack') + dataTag + READ_DATA) });
        const opened = await open(site.origin + path);
        try {
          expectFiles(await resultBytes(opened.page), label);
          expect(opened.pageErrors, label).toEqual([]);
        } finally {
          await opened.close();
        }
      }
      expect(site.requested).toContain('/dist/cdn/utfpack.js');
    });
  }

  test('the decoder comes from another origin: the same data tag decodes', T, async () => {
    const combo = combos[5];
    const dataTag = packWith(packers[0], combo, ['--emit', 'html']).stdout;
    site.routes.set('/other-origin.html', {
      body: page0(decoderTag(other.origin, 'utfpack') + dataTag + READ_DATA),
    });
    const opened = await open(`${site.origin}/other-origin.html`);
    try {
      expectFiles(await resultBytes(opened.page), 'cross-origin decoder');
      expect(opened.pageErrors).toEqual([]);
      expect(other.requested).toContain('/dist/cdn/utfpack.js');
    } finally {
      await opened.close();
    }
  });

  test('each single-format decoder file decodes its own format and rejects the others', T, async () => {
    const strings = Object.fromEntries(
      combos.map((combo) => [combo.marker, packWith(packers[0], combo, ['--emit', 'string']).stdout]),
    );
    for (const combo of combos) {
      const dataTag = packWith(packers[0], combo, ['--emit', 'html']).stdout;
      const path = `/single-${combo.codec}-${combo.format}.html`;
      site.routes.set(path, {
        body: page0(decoderTag(site.origin, combo.entry) + dataTag + READ_DATA),
      });
      const opened = await open(site.origin + path);
      try {
        expectFiles(await resultBytes(opened.page), combo.entry);
        const rejected = await opened.page.evaluate(
          async ({ all, own, file }) => {
            const g = globalThis as unknown as {
              utfpack: {
                unpack(s: string): Promise<unknown>;
                unpackSync?(s: string): unknown;
                UtfpackError: new (...args: never[]) => Error;
              };
            };
            // vitest rewrites a literal import(); the page needs the real one
            const dynamicImport = new Function('url', 'return import(url)') as (
              url: string,
            ) => Promise<typeof g.utfpack>;
            const module = await dynamicImport(file);
            const out: Record<string, string> = {};
            const outcome = async (run: () => unknown, Class: unknown): Promise<string> => {
              try {
                await run();
                return 'decoded';
              } catch (error) {
                const e = error as { name?: string; code?: string };
                return `${e.name}:${e.code}:${error instanceof (Class as new () => Error)}`;
              }
            };
            for (const [marker, string] of Object.entries({ ...all, empty: '', unmarked: all[own]!.slice(1) })) {
              if (marker === own) continue;
              out[`classic ${marker}`] = await outcome(() => g.utfpack.unpack(string), g.utfpack.UtfpackError);
              out[`module ${marker}`] = await outcome(() => module.unpack(string), module.UtfpackError);
              if (g.utfpack.unpackSync !== undefined) {
                out[`classic sync ${marker}`] = await outcome(
                  () => g.utfpack.unpackSync!(string),
                  g.utfpack.UtfpackError,
                );
              }
            }
            out.own = await outcome(() => module.unpack(all[own]!), module.UtfpackError);
            return out;
          },
          {
            all: strings,
            own: combo.marker,
            file: `${site.origin}/dist/cdn/${decoderFile(combo.entry, 'mjs')}`,
          },
        );
        const { own, ...others } = rejected;
        expect(own, combo.entry).toBe('decoded');
        // five other markers, the empty string and the string without its marker
        expect(Object.keys(others).length, combo.entry).toBe(combo.codec === 'lzma' ? 21 : 14);
        for (const [what, result] of Object.entries(others)) {
          expect(result, `${combo.entry} given ${what}`).toBe('UtfpackError:bad-format:true');
        }
        expect(opened.pageErrors, combo.entry).toEqual([]);
      } finally {
        await opened.close();
      }
    }
  });

  test('scenes: one decoder tag, one data tag per scene', T, async () => {
    for (const packer of packers) {
      const r = spawnSync(
        packer.command,
        [packer.script, 'pack', '--scene', `one=${input}`, '--scene', `two=${join(input, 'nested')}`],
        { encoding: 'utf8' },
      );
      expect(r.status, r.stderr).toBe(0);
      expect(r.stdout.match(/<script>/g)).toHaveLength(2);
      const path = `/scenes-${packer.label}.html`;
      site.routes.set(path, {
        body: page0(
          decoderTag(site.origin, 'utfpack') +
            r.stdout +
            '<script>window.result = one; window.second = two;</script>\n',
        ),
      });
      const opened = await open(site.origin + path);
      try {
        expectFiles(await resultBytes(opened.page), `${packer.label} scene one`);
        const second = await opened.page.evaluate(async () =>
          Object.keys(await (globalThis as unknown as { second: Promise<object> }).second),
        );
        expect(second).toEqual(['notes.md']);
        expect(opened.pageErrors).toEqual([]);
      } finally {
        await opened.close();
      }
    }
  });

  test('--sync data tags give the data at once with the universal decoder', T, async () => {
    const dataTag = packWith(packers[0], combos[3], ['--emit', 'html', '--sync']).stdout;
    expect(dataTag).toContain('utfpack.unpackSync("D');
    site.routes.set('/sync.html', {
      body: page0(
        decoderTag(site.origin, 'utfpack') +
          dataTag +
          '<script>window.wasPromise = utfpackData instanceof Promise; window.result = utfpackData;</script>\n',
      ),
    });
    const opened = await open(`${site.origin}/sync.html`);
    try {
      expectFiles(await resultBytes(opened.page), 'sync');
      expect(await opened.page.evaluate(() => (globalThis as unknown as { wasPromise: boolean }).wasPromise)).toBe(false);
    } finally {
      await opened.close();
    }
  });

  test('without DecompressionStream the universal decoder file still decodes the lzma formats', T, async () => {
    for (const combo of combos) {
      const dataTag = packWith(packers[0], combo, ['--emit', 'html']).stdout;
      const path = `/no-ds-${combo.codec}-${combo.format}.html`;
      site.routes.set(path, {
        body: page0(
          decoderTag(site.origin, 'utfpack') +
            dataTag +
            '<script>window.result = utfpackData.catch(function (e) { window.failure = e.name; return {}; });</script>\n',
        ),
      });
      const opened = await open(site.origin + path, (context) =>
        context.addInitScript(() => {
          delete (globalThis as { DecompressionStream?: unknown }).DecompressionStream;
        }),
      );
      try {
        expect(await opened.page.evaluate(() => typeof DecompressionStream)).toBe('undefined');
        const got = await resultBytes(opened.page);
        const failure = await opened.page.evaluate(
          () => (globalThis as unknown as { failure?: string }).failure,
        );
        if (combo.codec === 'lzma') {
          expectFiles(got, `${combo.codec}/${combo.format} without DecompressionStream`);
          expect(failure).toBeUndefined();
        } else {
          expect(got).toEqual({});
          expect(failure).toBe('ReferenceError');
        }
      } finally {
        await opened.close();
      }
    }
  });
});

describe('a module page that imports the decoder and the data module', () => {
  for (const packer of packers) {
    test(`${packer.label}: import { unpack } from dist/cdn/utfpack.mjs + import data, all six formats`, T, async () => {
      for (const combo of combos) {
        const label = `${packer.label} ${combo.codec}/${combo.format}`;
        const data = packWith(packer, combo, ['--emit', 'module']).stdout;
        expect(data, label).toMatch(new RegExp(`^export default "${combo.marker}[^"]*";\\n$`));
        const dir = `/module-${packer.label}-${combo.codec}-${combo.format}`;
        site.routes.set(`${dir}/data.js`, { body: data, type: JS });
        site.routes.set(`${dir}/index.html`, {
          body: page0(
            '<script type="module">\n' +
              `import { unpack } from '${site.origin}/dist/cdn/utfpack.mjs';\n` +
              "import data from './data.js';\n" +
              'const files = await unpack(data);\n' +
              'window.result = files;\n' +
              '</script>\n',
          ),
        });
        const opened = await open(`${site.origin}${dir}/index.html`);
        try {
          expectFiles(await resultBytes(opened.page), label);
          expect(opened.pageErrors, label).toEqual([]);
          expect(await opened.page.evaluate(() => document.querySelector('script[type=importmap]'))).toBeNull();
        } finally {
          await opened.close();
        }
      }
      expect(site.requested).toContain('/dist/cdn/utfpack.mjs');
    });
  }

  test('the decoder module comes from another origin, with integrity on a modulepreload link', T, async () => {
    const combo = combos[2];
    const data = packWith(packers[0], combo, ['--emit', 'module']).stdout;
    site.routes.set('/module-other/data.js', { body: data, type: JS });
    const url = `${other.origin}/dist/cdn/utfpack.mjs`;
    site.routes.set('/module-other/index.html', {
      body: page0(
        `<link rel="modulepreload" href="${url}" integrity="${sri('utfpack', 'mjs')}" crossorigin="anonymous">\n` +
          '<script type="module">\n' +
          `import { unpack } from '${url}';\n` +
          "import data from './data.js';\n" +
          'window.result = await unpack(data);\n' +
          '</script>\n',
      ),
    });
    const opened = await open(`${site.origin}/module-other/index.html`);
    try {
      expectFiles(await resultBytes(opened.page), 'cross-origin module');
      expect(opened.pageErrors).toEqual([]);
      expect(other.requested).toContain('/dist/cdn/utfpack.mjs');
    } finally {
      await opened.close();
    }
  });
});

describe('integrity and CSP', () => {
  test('a tampered decoder file is refused by the integrity value; without integrity it would run', T, async () => {
    const bad = await startOrigin({ tamper: ['utfpack.js'] });
    const dataTag = packWith(packers[0], combos[3], ['--emit', 'html']).stdout;
    bad.routes.set('/tampered.html', {
      body: page0(
        decoderTag(bad.origin, 'utfpack') +
          '<script>window.decoderType = typeof utfpack;</script>\n' +
          dataTag,
      ),
    });
    bad.routes.set('/control.html', {
      body: page0(
        `<script src="${bad.origin}/dist/cdn/utfpack.js"></script>\n` + dataTag + READ_DATA,
      ),
    });
    const refused = await open(`${bad.origin}/tampered.html`);
    try {
      expect(await refused.page.evaluate(() => (globalThis as unknown as { decoderType: string }).decoderType)).toBe('undefined');
      expect(await refused.page.evaluate(() => typeof (globalThis as unknown as { utfpackData?: unknown }).utfpackData)).toBe('undefined');
      expect(refused.console.some((m) => /integrity/i.test(m)), refused.console.join('\n')).toBe(true);
      expect(bad.requested).toContain('/dist/cdn/utfpack.js');
    } finally {
      await refused.close();
    }
    // the change keeps the syntax valid: only the integrity value stopped it
    const control = await open(`${bad.origin}/control.html`);
    try {
      expectFiles(await resultBytes(control.page), 'tampered decoder without integrity');
    } finally {
      await control.close();
    }
  });

  test('pack --csp: the hashes allow the data tags under script-src', T, async () => {
    for (const packer of packers) {
      const { stdout: dataTag, stderr } = packWith(packer, combos[5], ['--emit', 'html', '--csp']);
      const hashes = stderr.split('\n').filter((line) => line.startsWith("'sha256-"));
      expect(hashes, packer.label).toEqual(cspHashes(dataTag));
      expect(hashes).toHaveLength(1);
      const body = page0(decoderTag(site.origin, 'utfpack') + dataTag + READ_DATA);
      const reader = cspHashes(READ_DATA);
      site.routes.set(`/csp-${packer.label}.html`, {
        body,
        headers: { 'content-security-policy': `script-src ${site.origin} ${hashes.join(' ')} ${reader.join(' ')}` },
      });
      site.routes.set(`/csp-${packer.label}-nohash.html`, {
        body,
        headers: { 'content-security-policy': `script-src ${site.origin} ${reader.join(' ')}` },
      });
      const allowed = await open(`${site.origin}/csp-${packer.label}.html`);
      try {
        expectFiles(await resultBytes(allowed.page), `${packer.label} csp`);
        expect(allowed.console.filter((m) => /Content Security Policy/i.test(m))).toEqual([]);
      } finally {
        await allowed.close();
      }
      const blocked = await open(`${site.origin}/csp-${packer.label}-nohash.html`);
      try {
        expect(await blocked.page.evaluate(() => typeof (globalThis as unknown as { utfpack?: unknown }).utfpack)).toBe('object');
        expect(await blocked.page.evaluate(() => typeof (globalThis as unknown as { utfpackData?: unknown }).utfpackData)).toBe('undefined');
        expect(blocked.console.some((m) => /Content Security Policy/i.test(m))).toBe(true);
      } finally {
        await blocked.close();
      }
    }
  });

  test('--embed-decoder --csp: the hashes alone allow a page with no other script source', T, async () => {
    const { stdout: html, stderr } = packWith(packers[0], combos[3], ['--emit', 'html', '--embed-decoder', '--csp']);
    const hashes = stderr.split('\n').filter((line) => line.startsWith("'sha256-"));
    expect(hashes).toHaveLength(2);
    expect(html.startsWith('<script>var utfpack=')).toBe(true);
    site.routes.set('/csp-embed.html', {
      body: page0(html + READ_DATA),
      headers: { 'content-security-policy': `script-src ${hashes.join(' ')} ${cspHashes(READ_DATA).join(' ')}` },
    });
    const opened = await open(`${site.origin}/csp-embed.html`);
    try {
      expectFiles(await resultBytes(opened.page), 'embedded decoder under CSP');
      expect(opened.console.filter((m) => /Content Security Policy/i.test(m))).toEqual([]);
    } finally {
      await opened.close();
    }
  });
});
