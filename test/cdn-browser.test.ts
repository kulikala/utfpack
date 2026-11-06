// CDN 配信の検証表。Chrome（headless）が起動できなければ失敗する。
// CDN の役を node:http の 2 つめのサーバーが務める（jsDelivr・unpkg と同じヘッダー）。
// 要件（f の実測で確かめる）: CDN は access-control-allow-origin を返すこと。
// integrity は CORS で取得したときだけ検査され、ESM の import は常に CORS で取得するため。
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { brotliCompressSync } from 'node:zlib';
import { chromium } from 'playwright-core';
import type { Browser, Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { cdnImportMap, cspHashes } from '../src/pack.ts';

const root = process.cwd();
const nodeBin = join(root, 'bin/utfpack.js');
const distDir = join(root, 'dist');
const version = (
  JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { version: string }
).version;
const cdnPath = `/npm/utfpack@${version}`;

const combos = [
  { codec: 'deflate', format: 'base91', entry: 'utfpack' },
  { codec: 'deflate', format: 'base64', entry: 'utfpack/base64' },
  { codec: 'deflate', format: 'dense', entry: 'utfpack/dense' },
  { codec: 'lzma', format: 'base91', entry: 'utfpack/lzma' },
  { codec: 'lzma', format: 'base64', entry: 'utfpack/lzma-base64' },
  { codec: 'lzma', format: 'dense', entry: 'utfpack/lzma-dense' },
] as const;
const lzma = combos[3];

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

type Plain = Record<string, string | number[]>;

const sceneFiles: Record<string, Record<string, string | Buffer>> = {
  one: {
    'hello.txt': 'こんにちは世界 🙂\n'.repeat(5),
    'nested/notes.md': '# Notes\n\nHello, 世界.\n',
  },
  two: {
    'image.bin': randomBytes(3000, 0x12345678),
    'readme.txt': 'second scene\n',
  },
};

function plainOf(files: Record<string, string | Buffer>): Plain {
  return Object.fromEntries(
    Object.entries(files).map(([name, data]) => [
      name,
      typeof data === 'string' ? data : Array.from(data),
    ]),
  );
}

const expectedScenes: Record<string, Plain> = {
  one: plainOf(sceneFiles.one!),
  two: plainOf(sceneFiles.two!),
};
const expectedAll: Plain = { ...expectedScenes.one, ...expectedScenes.two };

const work = mkdtempSync(join(tmpdir(), 'utfpack-cdn-browser-'));

function writeTree(base: string, files: Record<string, string | Buffer>): void {
  for (const [name, data] of Object.entries(files)) {
    const path = join(base, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, data);
  }
}

writeTree(join(work, 'scenes/one'), sceneFiles.one!);
writeTree(join(work, 'scenes/two'), sceneFiles.two!);
writeTree(join(work, 'all'), { ...sceneFiles.one!, ...sceneFiles.two! });

function cli(args: string[]): { stdout: string; stderr: string } {
  const r = spawnSync('node', [nodeBin, ...args], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`utfpack ${args.join(' ')}: ${r.stderr}`);
  return { stdout: r.stdout, stderr: r.stderr };
}

function sceneHtml(
  combo: { codec: string; format: string },
  extra: string[],
): { html: string; hashes: string[] } {
  const r = cli([
    'pack', '--scene', `one=${join(work, 'scenes/one')}`, '--scene', `two=${join(work, 'scenes/two')}`,
    '--emit', 'html', '--codec', combo.codec, '--format', combo.format, ...extra,
  ]);
  return {
    html: r.stdout,
    hashes: r.stderr.split('\n').filter((line) => line.startsWith("'sha256-")),
  };
}

// ------------------------------------------------------------- servers

interface Cdn {
  port: number;
  base: string;
  log: { path: string; status: number; encoding: string }[];
  close(): Promise<void>;
}

interface CdnOptions {
  cors?: boolean;
  corp?: boolean;
  tamper?: string[];
}

const servers: Server[] = [];

function listen(handler: (req: IncomingMessage, res: ServerResponse) => void): Promise<Server> {
  return new Promise((resolveListen) => {
    const server = createServer(handler);
    servers.push(server);
    server.listen(0, '127.0.0.1', () => resolveListen(server));
  });
}

function closeServer(server: Server): Promise<void> {
  return new Promise((done) => {
    server.closeAllConnections();
    server.close(() => done());
  });
}

const MIME: Record<string, string> = {
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
};

async function startCdn(opts: CdnOptions = {}): Promise<Cdn> {
  const { cors = true, corp = true, tamper = [] } = opts;
  const log: Cdn['log'] = [];
  const server = await listen((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    const prefix = `${cdnPath}/dist/`;
    let body: Buffer | undefined;
    let ext = '';
    if (url.pathname.startsWith(prefix)) {
      const file = resolve(distDir, decodeURIComponent(url.pathname.slice(prefix.length)));
      if (file.startsWith(distDir + sep)) {
        try {
          if (statSync(file).isFile()) {
            body = readFileSync(file);
            ext = file.slice(file.lastIndexOf('.'));
            if (tamper.some((name) => file.endsWith(`${sep}${name}`))) {
              const text = body.toString('utf8');
              expect(text).toContain('corrupt data');
              body = Buffer.from(text.replace('corrupt data', 'corrupt datb'), 'utf8');
            }
          }
        } catch {
          // not found
        }
      }
    }
    if (body === undefined) {
      log.push({ path: url.pathname, status: 404, encoding: '' });
      res.writeHead(404, { 'content-type': 'text/plain' });
      res.end('not found');
      return;
    }
    const headers: Record<string, string> = {
      'content-type': MIME[ext] ?? 'application/octet-stream',
      'x-content-type-options': 'nosniff',
      'cache-control': 'public, max-age=31536000, immutable',
      vary: 'accept-encoding',
    };
    if (cors) headers['access-control-allow-origin'] = '*';
    if (corp) headers['cross-origin-resource-policy'] = 'cross-origin';
    let encoding = 'identity';
    if (/\bbr\b/.test(String(req.headers['accept-encoding'] ?? ''))) {
      body = brotliCompressSync(body);
      headers['content-encoding'] = 'br';
      encoding = 'br';
    }
    log.push({ path: url.pathname, status: 200, encoding });
    res.writeHead(200, headers);
    res.end(body);
  });
  const port = (server.address() as AddressInfo).port;
  return {
    port,
    base: `http://127.0.0.1:${port}${cdnPath}`,
    log,
    close: () => closeServer(server),
  };
}

interface Route {
  body: string | Buffer;
  type?: string;
  headers?: Record<string, string>;
}

interface Pages {
  port: number;
  origin: string;
  routes: Map<string, Route>;
  close(): Promise<void>;
}

async function startPages(): Promise<Pages> {
  const routes = new Map<string, Route>();
  const server = await listen((req, res) => {
    const route = routes.get(new URL(req.url ?? '/', 'http://x').pathname);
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
  const port = (server.address() as AddressInfo).port;
  return { port, origin: `http://127.0.0.1:${port}`, routes, close: () => closeServer(server) };
}

// ----------------------------------------------------------- the browser

let browser: Browser;

beforeAll(async () => {
  browser = await chromium.launch({ channel: 'chrome', headless: true });
}, 60_000);

afterAll(async () => {
  await browser?.close();
  for (const server of servers) await closeServer(server).catch(() => undefined);
  rmSync(work, { recursive: true, force: true });
  console.log(`Chrome ${browser?.version?.() ?? ''} against local CDN origin (version ${version})`);
  console.table(summary);
});

interface Observation {
  errors: string[]; // 'error' events on script elements (capture on window)
  console: string[];
  pageErrors: string[];
}

// 'error' イベント（script 要素の読み込み失敗）は window の capture で拾う。
// CSP の頁にはこの script を置かない（インラインは hash の無いものを許さないため）。
const CAPTURE = `<script>window.__scriptErrors=[];addEventListener('error',function(e){if(e.target&&e.target.tagName==='SCRIPT')__scriptErrors.push(e.target.src||'inline')},true)</script>\n`;

async function open(url: string, setup?: (page: Page) => void): Promise<{ page: Page; seen: Observation; close(): Promise<void> }> {
  const context = await browser.newContext();
  const page = await context.newPage();
  const seen: Observation = { errors: [], console: [], pageErrors: [] };
  page.on('console', (m) => seen.console.push(m.text()));
  page.on('pageerror', (e) => seen.pageErrors.push(e.message));
  setup?.(page);
  await page.goto(url, { waitUntil: 'load' });
  return {
    page,
    seen,
    close: () => context.close(),
  };
}

async function scriptErrors(page: Page): Promise<string[]> {
  return page.evaluate(() => (globalThis as unknown as { __scriptErrors?: string[] }).__scriptErrors ?? []);
}

async function decodeGlobals(page: Page, names: string[]): Promise<Record<string, Plain>> {
  return page.evaluate(async (list) => {
    const out: Record<string, Plain> = {};
    for (const name of list) {
      const record = (await (globalThis as unknown as Record<string, Promise<Record<string, unknown>>>)[name]) as Record<string, unknown>;
      out[name] = Object.fromEntries(
        Object.entries(record).map(([key, value]) => [
          key,
          typeof value === 'string' ? value : Array.from(value as Uint8Array),
        ]),
      );
    }
    return out;
  }, names);
}

const page0 = (body: string, head = ''): string =>
  `<!doctype html>\n<meta charset="utf-8">\n${head}${body}`;

// -------------------------------------------------------------- summary

const summary: { case: string; result: string; observed: string }[] = [];

async function record(name: string, body: () => Promise<string>): Promise<void> {
  try {
    const observed = await body();
    summary.push({ case: name, result: 'pass', observed });
  } catch (error) {
    summary.push({
      case: name,
      result: 'fail',
      observed: error instanceof Error ? error.message.split('\n')[0]! : String(error),
    });
    throw error;
  }
}

const T = { timeout: 120_000 };

// ----------------------------------------------------------------- cases

describe('CDN delivery in Chrome', () => {
  test('a. classic tag + inline data scripts (scenes), http, all six entries', T, async () => {
    await record('a. classic tag, scenes, http (6 entries)', async () => {
      const cdn = await startCdn();
      const pages = await startPages();
      try {
        for (const combo of combos) {
          const { html } = sceneHtml(combo, ['--cdn', cdn.base]);
          expect(html).not.toContain('var utfpack=');
          pages.routes.set(`/${combo.codec}-${combo.format}.html`, { body: page0(html) });
          const { page, seen, close } = await open(`${pages.origin}/${combo.codec}-${combo.format}.html`);
          try {
            const got = await decodeGlobals(page, ['one', 'two']);
            expect(got, combo.entry).toEqual(expectedScenes);
            expect(seen.pageErrors, combo.entry).toEqual([]);
          } finally {
            await close();
          }
        }
        const ok = cdn.log.filter((e) => e.status === 200);
        expect(ok.length).toBeGreaterThanOrEqual(6);
        expect(ok.some((e) => e.encoding === 'br'), 'brotli was negotiated').toBe(true);
        return `6/6 entries decode both scenes; ${ok.length} CDN responses 200, encodings ${[...new Set(ok.map((e) => e.encoding))].join('+')}`;
      } finally {
        await cdn.close();
        await pages.close();
      }
    });
  });

  test('b. classic tag from file://', T, async () => {
    await record('b. classic tag, scenes, file://', async () => {
      const cdn = await startCdn();
      try {
        for (const combo of combos) {
          const { html } = sceneHtml(combo, ['--cdn', cdn.base]);
          const file = join(work, `b-${combo.codec}-${combo.format}.html`);
          writeFileSync(file, page0(html));
          const { page, seen, close } = await open(pathToFileURL(file).href);
          try {
            expect(await page.evaluate(() => location.protocol)).toBe('file:');
            expect(await decodeGlobals(page, ['one', 'two']), combo.entry).toEqual(expectedScenes);
            expect(seen.pageErrors, combo.entry).toEqual([]);
          } finally {
            await close();
          }
        }
        return '6/6 entries decode from a file:// page (CDN over http with CORS)';
      } finally {
        await cdn.close();
      }
    });
  });

  test('c. ESM direct import (data.mjs), http and file://', T, async () => {
    await record('c1. ESM direct import, http (6 entries)', async () => {
      const cdn = await startCdn();
      const pages = await startPages();
      try {
        for (const combo of combos) {
          const mod = cli(['pack', join(work, 'all'), '--base', join(work, 'all'), '--emit', 'module',
            '--codec', combo.codec, '--format', combo.format, '--cdn', cdn.base]).stdout;
          expect(mod.startsWith(`import{unpack}from"${cdn.base}/dist/cdn/`)).toBe(true);
          const name = `${combo.codec}-${combo.format}`;
          pages.routes.set(`/${name}.mjs`, { body: mod, type: 'text/javascript; charset=utf-8' });
          pages.routes.set(`/${name}.html`, {
            body: page0(`<script type="module">import files from './${name}.mjs';window.result=files;</script>\n`),
          });
          const { page, seen, close } = await open(`${pages.origin}/${name}.html`);
          try {
            expect(await decodeGlobals(page, ['result']), combo.entry).toEqual({ result: expectedAll });
            expect(seen.pageErrors, combo.entry).toEqual([]);
          } finally {
            await close();
          }
        }
        return '6/6 entries decode through import from the CDN .mjs';
      } finally {
        await cdn.close();
        await pages.close();
      }
    });

    await record('c2. ESM direct import, file:// (module inline in the page)', async () => {
      const cdn = await startCdn();
      try {
        const mod = cli(['pack', join(work, 'all'), '--base', join(work, 'all'), '--emit', 'module',
          '--codec', lzma.codec, '--format', lzma.format, '--cdn', cdn.base]).stdout;
        // file:// から ./data.mjs を import するのは Chrome の CORS が止める（下で確かめる）。
        // 頁の中の module script に data.mjs の中身を置けば、CDN からの import は file:// でも通る。
        const inline = join(work, 'c2-inline.html');
        writeFileSync(
          inline,
          page0(`<script type="module">${mod.replace('export default ', 'window.result=')}</script>\n`),
        );
        const a = await open(pathToFileURL(inline).href);
        try {
          expect(await a.page.evaluate(() => location.protocol)).toBe('file:');
          expect(await decodeGlobals(a.page, ['result'])).toEqual({ result: expectedAll });
        } finally {
          await a.close();
        }

        writeFileSync(join(work, 'c2-data.mjs'), mod);
        const external = join(work, 'c2-external.html');
        writeFileSync(
          external,
          page0(`<script type="module">import files from './c2-data.mjs';window.result=files;</script>\n`),
        );
        const b = await open(pathToFileURL(external).href);
        try {
          const defined = await b.page.evaluate(() => typeof (globalThis as unknown as { result?: unknown }).result);
          expect(defined, 'a file:// page cannot import ./data.mjs').toBe('undefined');
          expect(b.seen.console.join('\n')).toMatch(/CORS|origin 'null'|blocked/i);
        } finally {
          await b.close();
        }
        return 'inline module on file:// decodes; importing ./data.mjs from file:// is blocked by Chrome (CORS, origin null)';
      } finally {
        await cdn.close();
      }
    });
  });

  test('d. import map with integrity + unchanged default module output', T, async () => {
    await record('d. import map + integrity, default module output, http (6 entries)', async () => {
      const cdn = await startCdn();
      const pages = await startPages();
      try {
        const map = cdnImportMap(combos.map((c) => c.entry), cdn.base);
        let imports = '';
        combos.forEach((combo, i) => {
          const mod = cli(['pack', join(work, 'all'), '--base', join(work, 'all'), '--emit', 'module',
            '--codec', combo.codec, '--format', combo.format]).stdout;
          expect(mod.startsWith(`import{unpack}from"${combo.entry}";`)).toBe(true);
          pages.routes.set(`/data-${i}.js`, { body: mod, type: 'text/javascript; charset=utf-8' });
          imports += `import f${i} from '/data-${i}.js';window.r${i}=f${i};`;
        });
        pages.routes.set('/d.html', {
          body: page0(`<script type="module">${imports}</script>\n`, map),
        });
        const { page, seen, close } = await open(`${pages.origin}/d.html`);
        try {
          const names = combos.map((_, i) => `r${i}`);
          const got = await decodeGlobals(page, names);
          for (const name of names) expect(got[name], name).toEqual(expectedAll);
          expect(seen.pageErrors).toEqual([]);
        } finally {
          await close();
        }
        const mjs = cdn.log.filter((e) => e.status === 200 && e.path.endsWith('.mjs')).length;
        expect(mjs).toBe(6);
        return `6/6 bare specifiers resolved to the CDN .mjs through the import map (${mjs} .mjs responses)`;
      } finally {
        await cdn.close();
        await pages.close();
      }
    });
  });

  test('e. tampered decoder is rejected by integrity', T, async () => {
    await record('e1. tampered classic decoder (integrity)', async () => {
      const cdn = await startCdn({ tamper: ['lzma.js'] });
      const pages = await startPages();
      try {
        const { html } = sceneHtml(lzma, ['--cdn', cdn.base]);
        pages.routes.set('/e1.html', { body: page0(html, CAPTURE) });
        const { page, seen, close } = await open(`${pages.origin}/e1.html`);
        try {
          expect(await page.evaluate(() => typeof (globalThis as unknown as { utfpack?: unknown }).utfpack)).toBe('undefined');
          expect(await page.evaluate(() => typeof (globalThis as unknown as { one?: unknown }).one)).toBe('undefined');
          const errors = await scriptErrors(page);
          expect(errors.some((src) => src.endsWith('/lzma.js')), `error event on the decoder script: ${errors.join()}`).toBe(true);
          expect(cdn.log.some((e) => e.path.endsWith('/lzma.js') && e.status === 200), 'the tampered file was served').toBe(true);
          const message = seen.console.find((m) => /integrity/i.test(m)) ?? '';
          expect(message).not.toBe('');
          return `no global utfpack, error event on lzma.js; console: ${message.slice(0, 90)}`;
        } finally {
          await close();
        }
      } finally {
        await cdn.close();
        await pages.close();
      }
    });

    await record('e3. control: the same tampered module imported without integrity runs', async () => {
      // e2 と同じ改ざんした lzma.mjs を、integrity なし（c1 の直接 import）で読む。
      // 改ざんは構文を壊さないので動く。e2 が止まった原因は integrity だと確定する。
      const cdn = await startCdn({ tamper: ['lzma.mjs'] });
      const pages = await startPages();
      try {
        const mod = cli(['pack', join(work, 'all'), '--base', join(work, 'all'), '--emit', 'module',
          '--codec', lzma.codec, '--format', lzma.format, '--cdn', cdn.base]).stdout;
        expect(mod.startsWith(`import{unpack}from"${cdn.base}/dist/cdn/lzma.mjs"`)).toBe(true);
        pages.routes.set('/e3.mjs', { body: mod, type: 'text/javascript; charset=utf-8' });
        pages.routes.set('/e3.html', {
          body: page0(`<script type="module">import files from './e3.mjs';window.result=files;</script>\n`, CAPTURE),
        });
        const { page, seen, close } = await open(`${pages.origin}/e3.html`);
        try {
          expect(await decodeGlobals(page, ['result'])).toEqual({ result: expectedAll });
          expect(cdn.log.some((e) => e.path.endsWith('/lzma.mjs') && e.status === 200), 'the tampered file was served').toBe(true);
          expect(seen.console.filter((m) => /integrity|digest/i.test(m))).toEqual([]);
          expect(seen.pageErrors).toEqual([]);
          return 'tampered lzma.mjs served (200) and runs without integrity: e2 was stopped by integrity';
        } finally {
          await close();
        }
      } finally {
        await cdn.close();
        await pages.close();
      }
    });

    await record('e2. tampered module (import map integrity)', async () => {
      const cdn = await startCdn({ tamper: ['lzma.mjs'] });
      const pages = await startPages();
      try {
        const mod = cli(['pack', join(work, 'all'), '--base', join(work, 'all'), '--emit', 'module',
          '--codec', lzma.codec, '--format', lzma.format]).stdout;
        pages.routes.set('/data.js', { body: mod, type: 'text/javascript; charset=utf-8' });
        pages.routes.set('/e2.html', {
          body: page0(`<script type="module">import files from '/data.js';window.result=files;</script>\n`,
            CAPTURE + cdnImportMap([lzma.entry], cdn.base)),
        });
        const { page, seen, close } = await open(`${pages.origin}/e2.html`);
        try {
          expect(await page.evaluate(() => typeof (globalThis as unknown as { result?: unknown }).result)).toBe('undefined');
          expect(cdn.log.some((e) => e.path.endsWith('/lzma.mjs') && e.status === 200), 'the tampered file was served').toBe(true);
          const message = seen.console.find((m) => /integrity|digest/i.test(m)) ?? '';
          expect(message).not.toBe('');
          return `import rejected (no result); console: ${message.slice(0, 90)}`;
        } finally {
          await close();
        }
      } finally {
        await cdn.close();
        await pages.close();
      }
    });
  });

  test('f. CDN without access-control-allow-origin', T, async () => {
    await record('f. CDN without ACAO: classic with crossorigin and ESM import fail', async () => {
      const cdn = await startCdn({ cors: false });
      const pages = await startPages();
      try {
        const { html } = sceneHtml(lzma, ['--cdn', cdn.base]);
        pages.routes.set('/f1.html', { body: page0(html, CAPTURE) });
        const a = await open(`${pages.origin}/f1.html`);
        let classic = '';
        try {
          expect(await a.page.evaluate(() => typeof (globalThis as unknown as { utfpack?: unknown }).utfpack)).toBe('undefined');
          const errors = await scriptErrors(a.page);
          expect(errors.some((src) => src.endsWith('/lzma.js')), errors.join()).toBe(true);
          classic = a.seen.console.find((m) => /CORS|Access-Control/i.test(m)) ?? '';
          expect(classic).not.toBe('');
        } finally {
          await a.close();
        }

        const mod = cli(['pack', join(work, 'all'), '--base', join(work, 'all'), '--emit', 'module',
          '--codec', lzma.codec, '--format', lzma.format, '--cdn', cdn.base]).stdout;
        pages.routes.set('/f.mjs', { body: mod, type: 'text/javascript; charset=utf-8' });
        pages.routes.set('/f2.html', {
          body: page0(`<script type="module">import files from './f.mjs';window.result=files;</script>\n`, CAPTURE),
        });
        const b = await open(`${pages.origin}/f2.html`);
        try {
          expect(await b.page.evaluate(() => typeof (globalThis as unknown as { result?: unknown }).result)).toBe('undefined');
          expect(b.seen.console.some((m) => /CORS|Access-Control/i.test(m))).toBe(true);
        } finally {
          await b.close();
        }
        return `both fail (CORS block). classic console: ${classic.slice(0, 80)}`;
      } finally {
        await cdn.close();
        await pages.close();
      }
    });
  });

  test('g. COEP require-corp + COOP same-origin page', T, async () => {
    const headers = {
      'cross-origin-embedder-policy': 'require-corp',
      'cross-origin-opener-policy': 'same-origin',
    };
    await record('g1. COEP require-corp, CDN sends CORP cross-origin', async () => {
      const cdn = await startCdn({ corp: true });
      const pages = await startPages();
      try {
        const { html } = sceneHtml(lzma, ['--cdn', cdn.base]);
        pages.routes.set('/g1.html', { body: page0(html), headers });
        const { page, seen, close } = await open(`${pages.origin}/g1.html`);
        try {
          expect(await page.evaluate(() => crossOriginIsolated), 'crossOriginIsolated').toBe(true);
          expect(await decodeGlobals(page, ['one', 'two'])).toEqual(expectedScenes);
          expect(seen.pageErrors).toEqual([]);
          return 'crossOriginIsolated=true and both scenes decode';
        } finally {
          await close();
        }
      } finally {
        await cdn.close();
        await pages.close();
      }
    });

    await record('g2. COEP require-corp, CDN without CORP (CORS only)', async () => {
      // 参考: crossorigin 付きの取得は CORS の取得なので、CORP が無くても COEP を満たす
      const cdn = await startCdn({ corp: false });
      const pages = await startPages();
      try {
        const { html } = sceneHtml(lzma, ['--cdn', cdn.base]);
        pages.routes.set('/g2.html', { body: page0(html), headers });
        const { page, close } = await open(`${pages.origin}/g2.html`);
        try {
          expect(await page.evaluate(() => crossOriginIsolated)).toBe(true);
          expect(await decodeGlobals(page, ['one', 'two'])).toEqual(expectedScenes);
          return 'also works: a crossorigin (CORS) request is exempt from the CORP check';
        } finally {
          await close();
        }
      } finally {
        await cdn.close();
        await pages.close();
      }
    });
  });

  test('h. CSP script-src with the --csp hashes', T, async () => {
    await record('h1. CSP script-src self + CDN + hashes (CDN tag)', async () => {
      const cdn = await startCdn();
      const pages = await startPages();
      try {
        const { html, hashes } = sceneHtml(lzma, ['--cdn', cdn.base, '--csp']);
        expect(hashes).toHaveLength(2);
        expect(hashes).toEqual(cspHashes(html));
        const policy = (list: string[]): string =>
          `script-src 'self' http://127.0.0.1:${cdn.port} ${list.join(' ')}`.trim();
        pages.routes.set('/h1.html', {
          body: page0(html),
          headers: { 'content-security-policy': policy(hashes) },
        });
        pages.routes.set('/h1-nohash.html', {
          body: page0(html),
          headers: { 'content-security-policy': policy([]) },
        });

        const withHashes = await open(`${pages.origin}/h1.html`);
        try {
          expect(await decodeGlobals(withHashes.page, ['one', 'two'])).toEqual(expectedScenes);
          expect(withHashes.seen.console.filter((m) => /Content Security Policy/i.test(m))).toEqual([]);
        } finally {
          await withHashes.close();
        }

        const without = await open(`${pages.origin}/h1-nohash.html`);
        let refused = '';
        try {
          expect(await without.page.evaluate(() => typeof (globalThis as unknown as { one?: unknown }).one)).toBe('undefined');
          expect(await without.page.evaluate(() => typeof (globalThis as unknown as { utfpack?: unknown }).utfpack), 'the CDN decoder itself still loads').toBe('object');
          refused =
            without.seen.console.find((m) => /inline script.*Content Security Policy/i.test(m)) ?? '';
          expect(refused).not.toBe('');
        } finally {
          await without.close();
        }
        return `with hashes: scenes decode, no CSP violation; without: inline data scripts blocked ("${refused.slice(0, 60)}...")`;
      } finally {
        await cdn.close();
        await pages.close();
      }
    });

    await record('h2. CSP with the inline decoder hashed too (no --cdn)', async () => {
      const pages = await startPages();
      try {
        const { html, hashes } = sceneHtml(lzma, ['--csp']);
        expect(hashes).toHaveLength(3);
        pages.routes.set('/h2.html', {
          body: page0(html),
          headers: { 'content-security-policy': `script-src ${hashes.join(' ')}` },
        });
        const { page, seen, close } = await open(`${pages.origin}/h2.html`);
        try {
          expect(await decodeGlobals(page, ['one', 'two'])).toEqual(expectedScenes);
          expect(seen.console.filter((m) => /Content Security Policy/i.test(m))).toEqual([]);
          return '3 hashes (decoder + 2 scenes) allow a page with script-src and no other source';
        } finally {
          await close();
        }
      } finally {
        await pages.close();
      }
    });
  });
});
