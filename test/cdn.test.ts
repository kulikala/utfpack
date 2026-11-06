import { spawnSync } from 'node:child_process';
import {
  cpSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, test } from 'vitest';
import {
  cdnBase,
  cdnImportMap,
  cdnTag,
  cdnUrl,
  cspHashes,
  emit,
  emitScenes,
  pack,
  packScenes,
  sri,
} from '../src/pack.ts';
import { buildCdn } from '../scripts/build-cdn.mjs';

const root = process.cwd();
const nodeBin = join(root, 'bin/utfpack.js');
const pyFile = join(root, 'python/utfpack_pack.py');
const version = (
  JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
    version: string;
  }
).version;
const sriJson = JSON.parse(
  readFileSync(join(root, 'dist/cdn/sri.json'), 'utf8'),
) as Record<string, string>;

const entries = [
  'utfpack',
  'utfpack/base64',
  'utfpack/dense',
  'utfpack/lzma',
  'utfpack/lzma-base64',
  'utfpack/lzma-dense',
];
const names = ['utfpack', 'base64', 'dense', 'lzma', 'lzma-base64', 'lzma-dense'];
const jsdelivr = `https://cdn.jsdelivr.net/npm/utfpack@${version}`;
const local = `http://127.0.0.1:8080/npm/utfpack@${version}`;

const tmpRoots: string[] = [];
afterAll(() => {
  for (const dir of tmpRoots) rmSync(dir, { recursive: true, force: true });
});
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'utfpack-cdn-'));
  tmpRoots.push(dir);
  return dir;
}

function cli(args: string[]): { status: number | null; stdout: string; stderr: string } {
  const r = spawnSync('node', [nodeBin, ...args], { encoding: 'utf8' });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

function python(args: string[]): { status: number | null; stdout: string; stderr: string } {
  const r = spawnSync('python3', ['-I', pyFile, ...args], { encoding: 'utf8' });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

function sample(): { dir: string; file: string } {
  const dir = tempDir();
  const file = join(dir, 'a.txt');
  writeFileSync(file, 'こんにちは世界 hello\n'.repeat(20));
  return { dir, file };
}

// 10 KB ほどの JSON。単一のデータで、復号器を数えると deflate、数えないと lzma が選ばれる大きさ
function jsonRecords(): string {
  const rows = [];
  let x = 7;
  for (let i = 0; i < 100; i++) {
    x = (x * 1103515245 + 12345) & 0x7fffffff;
    const id = x % 500;
    rows.push({
      id: i,
      name: `user${id}`,
      email: `user${id}@example.com`,
      score: (x >> 8) % 100,
      tags: ['a', 'b', 'c'].slice(0, x % 4),
    });
  }
  return JSON.stringify(rows, null, 1);
}

// dist の tsc 出力・global だけを写した、cdn の無い一時パッケージ（node_modules は元のものを指す）
function copyPackage(withScript: boolean): string {
  const dir = tempDir();
  cpSync(join(root, 'dist'), join(dir, 'dist'), {
    recursive: true,
    filter: (src) => !src.startsWith(join(root, 'dist/cdn')),
  });
  cpSync(join(root, 'package.json'), join(dir, 'package.json'));
  symlinkSync(join(root, 'node_modules'), join(dir, 'node_modules'));
  if (withScript) {
    cpSync(join(root, 'scripts/build-cdn.mjs'), join(dir, 'scripts/build-cdn.mjs'));
  }
  return dir;
}

describe('build-cdn', () => {
  test('writes the .js, .mjs and sri.json for all six entries', () => {
    expect(readdirSync(join(root, 'dist/cdn')).sort()).toEqual(
      [...names.flatMap((n) => [`${n}.js`, `${n}.mjs`]), 'sri.json'].sort(),
    );
    for (const name of names) {
      expect(readFileSync(join(root, `dist/cdn/${name}.js`))).toEqual(
        readFileSync(join(root, `dist/global/${name}.js`)),
      );
      const text = readFileSync(join(root, `dist/cdn/${name}.mjs`), 'utf8');
      expect(text, `${name}.mjs import`).not.toMatch(/(?:^|[;}\n])\s*import\s*[\w$*{"'(]/);
      expect(text, `${name}.mjs unpack`).toMatch(/export\s*\{[^}]*\bunpack\b/);
      if (name.startsWith('lzma')) {
        expect(text, `${name}.mjs unpackSync`).toMatch(/export\s*\{[^}]*\bunpackSync\b/);
      }
    }
    expect(Object.keys(sriJson).sort()).toEqual(
      names.flatMap((n) => [`${n}.js`, `${n}.mjs`]).sort(),
    );
    for (const value of Object.values(sriJson)) {
      expect(value).toMatch(/^sha384-[A-Za-z0-9+/]{64}$/);
    }
  });

  test('runs when started through a symlink to the package', () => {
    const dir = copyPackage(true);
    const link = join(tempDir(), 'link');
    symlinkSync(dir, link);
    const r = spawnSync('node', [join(link, 'scripts/build-cdn.mjs')], { encoding: 'utf8' });
    expect(r.status, r.stderr).toBe(0);
    expect(readFileSync(join(dir, 'dist/cdn/sri.json'), 'utf8')).toBe(
      readFileSync(join(root, 'dist/cdn/sri.json'), 'utf8'),
    );
  }, 60_000);

  test('sri and cdnTag say "run npm run build" when dist/cdn/sri.json is missing', () => {
    const dir = copyPackage(false);
    const code =
      `import { sri, cdnTag } from ${JSON.stringify(join(dir, 'dist/pack.js'))};\n` +
      `for (const f of [() => sri('utfpack', 'js'), () => cdnTag('utfpack', 'jsdelivr')]) {\n` +
      `  try { f(); console.log('no error'); } catch (e) { console.log(e.message); }\n` +
      `}\n`;
    const r = spawnSync('node', ['--input-type=module', '-e', code], { encoding: 'utf8' });
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout.trim().split('\n')).toEqual([
      'utfpack: dist/cdn/sri.json not found (run npm run build)',
      'utfpack: dist/cdn/sri.json not found (run npm run build)',
    ]);
  });

  test('building twice gives an identical sri.json (and the dist value)', async () => {
    const a = tempDir();
    const b = tempDir();
    const first = await buildCdn({ outDir: a });
    const second = await buildCdn({ outDir: b });
    expect(readFileSync(join(a, 'sri.json'), 'utf8')).toBe(
      readFileSync(join(b, 'sri.json'), 'utf8'),
    );
    expect(first).toEqual(second);
    expect(first).toEqual(sriJson);
    for (const file of readdirSync(a)) {
      expect(readFileSync(join(a, file)), file).toEqual(readFileSync(join(b, file)));
    }
  }, 60_000);
});

describe('cdnBase, cdnUrl, sri, cdnTag, cdnImportMap', () => {
  test('cdnBase shorthands and URLs', () => {
    expect(cdnBase('jsdelivr', '1.2.3')).toBe('https://cdn.jsdelivr.net/npm/utfpack@1.2.3');
    expect(cdnBase('unpkg', '1.2.3')).toBe('https://unpkg.com/utfpack@1.2.3');
    expect(cdnBase('jsdelivr', version)).toBe(jsdelivr);
    expect(cdnBase(local, version)).toBe(local);
    expect(cdnBase('https://example.com/a/b', '1')).toBe('https://example.com/a/b');
    expect(cdnBase('https://example.com:8443/a/b', '1')).toBe('https://example.com:8443/a/b');
    expect(cdnBase('https://[::1]:8080/x', '1')).toBe('https://[::1]:8080/x');
    expect(cdnBase('https://example.com/npm/utfpack@1.2.3', '1.2.3')).toBe(
      'https://example.com/npm/utfpack@1.2.3',
    );
    // 版の入らない URL は、どの版の URL でもかまわない（自分のホストの置き方に任せる）
    expect(cdnBase('https://example.com/vendor/utfpack', '1.2.3')).toBe(
      'https://example.com/vendor/utfpack',
    );
  });

  test('cdnBase requires the installed version in a utfpack@<version> URL', () => {
    for (const bad of [
      'https://unpkg.com/utfpack@0.1',
      'https://unpkg.com/utfpack@latest',
      'https://unpkg.com/utfpack@1.2.4',
      'https://unpkg.com/utfpack@',
      'https://unpkg.com/utfpack@1.2.3-beta.1',
      'https://cdn.jsdelivr.net/npm/utfpack@1.2/x',
    ]) {
      expect(() => cdnBase(bad, '1.2.3'), bad).toThrow(
        /pin the exact version 1\.2\.3 in the CDN URL/,
      );
    }
    // 既定の版は package.json のもの
    expect(() => cdnBase('https://unpkg.com/utfpack@0.0.1')).toThrow(
      new RegExp(`pin the exact version ${version.replaceAll('.', '\\.')} in the CDN URL`),
    );
    expect(cdnBase(`https://unpkg.com/utfpack@${version}`)).toBe(`https://unpkg.com/utfpack@${version}`);
  });

  test('cdnBase rejects anything else', () => {
    for (const bad of [
      '',
      'cdnjs',
      'ftp://example.com/x',
      '//example.com/x',
      'example.com/x',
      'https://example.com/',
      'https://example.com/x/',
      'https://',
      'https:///x',
      'https://example.com/x y',
      'https://example.com/x"y',
      "https://example.com/x'y",
      'https://example.com/<x>',
      'https://example.com/x?y=1',
      'https://example.com/x#y',
      'https://example.com/x&y',
      'https://example.com/x\\y',
      'https://例え.jp/x',
      'https://user:pass@example.com/x',
      'https://user@example.com/x',
      'https://@example.com/x',
      'https://:@example.com/x',
      'https://:',
      'https://:80/x',
      'https://@x',
      'https://example.com:99999/x',
      'https://example.com:ab/x',
      'http://@:/x',
    ]) {
      expect(() => cdnBase(bad, '1'), JSON.stringify(bad)).toThrow(TypeError);
    }
  });

  test('cdnUrl, sri and cdnTag follow dist/cdn/sri.json', () => {
    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i]!;
      const name = names[i]!;
      expect(cdnUrl(local, entry, 'js')).toBe(`${local}/dist/cdn/${name}.js`);
      expect(cdnUrl('unpkg', entry, 'mjs')).toBe(
        `https://unpkg.com/utfpack@${version}/dist/cdn/${name}.mjs`,
      );
      expect(sri(entry, 'js')).toBe(sriJson[`${name}.js`]);
      expect(sri(entry, 'mjs')).toBe(sriJson[`${name}.mjs`]);
      expect(cdnTag(entry, local)).toBe(
        `<script src="${local}/dist/cdn/${name}.js" integrity="${sriJson[`${name}.js`]}" crossorigin="anonymous"></script>\n`,
      );
    }
    expect(() => cdnUrl(local, 'utfpack/nope', 'js')).toThrow(TypeError);
    expect(() => sri('utfpack', 'css' as 'js')).toThrow(TypeError);
  });

  test('cdnImportMap maps bare entry names to .mjs URLs with integrity', () => {
    const html = cdnImportMap(['utfpack/lzma', 'utfpack'], local);
    expect(html.startsWith('<script type="importmap">')).toBe(true);
    expect(html.endsWith('</script>\n')).toBe(true);
    const json = JSON.parse(html.slice('<script type="importmap">'.length, -'</script>\n'.length));
    expect(json).toEqual({
      imports: {
        'utfpack/lzma': `${local}/dist/cdn/lzma.mjs`,
        utfpack: `${local}/dist/cdn/utfpack.mjs`,
      },
      integrity: {
        [`${local}/dist/cdn/lzma.mjs`]: sriJson['lzma.mjs'],
        [`${local}/dist/cdn/utfpack.mjs`]: sriJson['utfpack.mjs'],
      },
    });
    expect(() => cdnImportMap([], local)).toThrow(TypeError);
    expect(() => cdnImportMap(['utfpack', 'utfpack'], local)).toThrow(TypeError);
  });
});

describe('emit with cdn', () => {
  const files = { 'a.txt': 'こんにちは世界\n'.repeat(10) };

  test('html puts the CDN tag in place of the inline decoder', async () => {
    const result = await pack(files, { emit: 'html' });
    const html = await emit(result, 'html', { cdn: local });
    const data = await emit(result, 'html', { decoder: false });
    expect(html).toBe(cdnTag(result.entry, local) + data);
    expect(html).not.toContain('var utfpack=');
    expect(cspHashes(html)).toEqual(cspHashes(data));
  });

  test('module imports the .mjs URL', async () => {
    const result = await pack(files);
    const module = await emit(result, 'module', { cdn: local });
    const file = cdnUrl(local, result.entry, 'mjs');
    expect(module).toBe(
      `import{unpack}from${JSON.stringify(file)};export default unpack(${JSON.stringify(result.string)});\n`,
    );
    expect(await emit(result, 'module', { cdn: 'jsdelivr' })).toContain(
      `${jsdelivr}/dist/cdn/`,
    );
  });

  test('script, string, no decoder and a decoder global are TypeErrors', async () => {
    const result = await pack(files);
    for (const mode of ['script', 'string'] as const) {
      await expect(emit(result, mode, { cdn: local })).rejects.toThrow(TypeError);
    }
    await expect(emit(result, 'html', { cdn: local, decoder: false })).rejects.toThrow(
      TypeError,
    );
    await expect(emit(result, 'html', { cdn: local, global: 'u' })).rejects.toThrow(TypeError);
    await expect(emit(result, 'html', { cdn: 'https://x.test/' })).rejects.toThrow(TypeError);
    // the global name utfpack is what the CDN file defines
    await expect(emit(result, 'html', { cdn: local, global: 'utfpack' })).resolves.toContain(
      'integrity="sha384-',
    );
  });

  test('auto selection does not count the decoder when it comes from a CDN', async () => {
    const data = { 'a.json': jsonRecords() };
    const inline = await pack(data, { emit: 'html' });
    const cdn = await pack(data, { emit: 'html', cdn: true });
    // the decoder on the page makes deflate (small decoder) the smaller page;
    // without it only the data string counts and lzma wins
    expect(inline.codec).toBe('deflate');
    expect(cdn.codec).toBe('lzma');
    expect(cdn.string.length).toBeLessThan(inline.string.length);
    const module = await pack(data, { emit: 'module', cdn: true });
    expect(module.codec).toBe('lzma');
    expect((await pack(data)).codec).toBe('deflate');
    // the page that is emitted is the smaller one
    const withCdn = await emit(cdn, 'html', { cdn: local });
    const withoutCdn = await emit(inline, 'html');
    expect(Buffer.byteLength(withCdn)).toBeLessThan(Buffer.byteLength(withoutCdn));
    await expect(pack(data, { cdn: 'yes' as unknown as boolean })).rejects.toThrow(TypeError);
  });

  test('scenes: auto selection does not count the decoder with a CDN', async () => {
    const scenes = { one: { 'a.json': jsonRecords() } };
    expect((await packScenes(scenes, { emit: 'html' })).codec).toBe('deflate');
    expect((await packScenes(scenes, { emit: 'html', cdn: true })).codec).toBe('lzma');
  });

  test('scenes: the tag, then one script per scene', async () => {
    const scenes = await packScenes({
      one: { 'a.txt': 'one' },
      two: { 'b.txt': 'two' },
    });
    const html = await emitScenes(scenes, 'html', { cdn: local });
    expect(html.startsWith(cdnTag(scenes.entry, local))).toBe(true);
    expect(html).not.toContain('var utfpack=');
    expect(html.match(/<script>/g)?.length).toBe(2);
    await expect(emitScenes(scenes, 'script', { cdn: local })).rejects.toThrow(TypeError);
  });

  test('cspHashes: sha256 of each inline script in order, skipping the tag', async () => {
    const result = await pack({ 'a.txt': 'x' }, { emit: 'html' });
    const html = await emit(result, 'html');
    const hashes = cspHashes(html);
    expect(hashes).toHaveLength(2);
    expect(cspHashes('<script src="x"></script>\n')).toEqual([]);
    const { createHash } = await import('node:crypto');
    const body = html.slice('<script>'.length, html.indexOf('</script>'));
    expect(hashes[0]).toBe(`'sha256-${createHash('sha256').update(body).digest('base64')}'`);
  });
});

describe('CLI', () => {
  test('pack --cdn --emit html', () => {
    const { file } = sample();
    const r = cli(['pack', file, '--emit', 'html', '--cdn', local]);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toMatch(
      new RegExp(
        `^<script src="http://127\\.0\\.0\\.1:8080/npm/utfpack@${version.replaceAll('.', '\\.')}/dist/cdn/[a-z0-9-]+\\.js" integrity="sha384-[^"]+" crossorigin="anonymous"></script>\n<script>globalThis\\.utfpackData=utfpack\\.unpack\\(".*"\\);</script>\n$`,
        's',
      ),
    );
    expect(r.stdout).not.toContain('var utfpack=');
  });

  test('pack --cdn jsdelivr (default emit module) imports the .mjs', () => {
    const { file } = sample();
    const r = cli(['pack', file, '--cdn', 'jsdelivr']);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toMatch(
      new RegExp(`^import\\{unpack\\}from"${jsdelivr.replaceAll('.', '\\.')}/dist/cdn/[a-z0-9-]+\\.mjs";export default unpack\\(".*"\\);\\n$`, 's'),
    );
  });

  test('pack --cdn with script, string, --no-decoder, --global or a bad base fails', () => {
    const { file } = sample();
    for (const args of [
      ['--emit', 'script', '--cdn', local],
      ['--string', '--cdn', local],
      ['--emit', 'html', '--cdn', local, '--no-decoder'],
      ['--emit', 'html', '--cdn', local, '--global', 'u'],
      ['--emit', 'html', '--cdn', 'https://x.test/'],
      ['--cdn', 'ftp://x.test'],
    ]) {
      const r = cli(['pack', file, ...args]);
      expect(r.status, args.join(' ')).toBe(1);
      expect(r.stdout, args.join(' ')).toBe('');
      expect(r.stderr, args.join(' ')).toMatch(/^utfpack: /);
    }
  });

  test('pack --cdn chooses by the data string alone (the decoder is not on the page)', () => {
    const dir = tempDir();
    const file = join(dir, 'a.json');
    writeFileSync(file, jsonRecords());
    const inline = cli(['pack', file, '--emit', 'html']);
    expect(inline.status, inline.stderr).toBe(0);
    expect(inline.stderr).toMatch(/codec=deflate /);
    for (const emitMode of ['html', 'module']) {
      const r = cli(['pack', file, '--emit', emitMode, '--cdn', local]);
      expect(r.status, r.stderr).toBe(0);
      expect(r.stderr, emitMode).toMatch(/codec=lzma /);
      expect(r.stdout, emitMode).toContain('/dist/cdn/lzma.');
    }
    const scenes = cli(['pack', '--scene', `one=${file}`, '--cdn', local]);
    expect(scenes.status, scenes.stderr).toBe(0);
    expect(scenes.stderr).toMatch(/codec=lzma .*decoder=0 /);
  });

  test('pack --cdn rejects an unpinned version and an unusable URL', () => {
    const { file } = sample();
    for (const base of [
      'https://unpkg.com/utfpack@0.0.1',
      'https://unpkg.com/utfpack@latest',
      'https://unpkg.com/utfpack@0.1',
      'https://user:pass@x.test/npm',
      'https://@x.test/npm',
      'https://:',
      'https://x.test:99999/npm',
    ]) {
      for (const args of [
        ['pack', file, '--emit', 'html', '--cdn', base],
        ['pack', file, '--cdn', base],
        ['cdn', '--entry', 'utfpack', '--base', base],
      ]) {
        const r = cli(args);
        expect(r.status, `${args.join(' ')}`).toBe(1);
        expect(r.stdout).toBe('');
        expect(r.stderr).toMatch(/^utfpack: /);
      }
    }
    const pin = cli(['pack', file, '--cdn', 'https://unpkg.com/utfpack@0.0.1']);
    expect(pin.stderr).toContain(`pin the exact version ${version} in the CDN URL`);
    const pinned = cli(['pack', file, '--emit', 'html', '--cdn', `https://unpkg.com/utfpack@${version}`]);
    expect(pinned.status, pinned.stderr).toBe(0);
  });

  test('pack --csp prints one sha256 per inline script to stderr', () => {
    const { file } = sample();
    // the codec and format are fixed so that the data script is the same with and without --cdn
    const fixed = ['--codec', 'deflate', '--format', 'base64'];
    const plain = cli(['pack', file, '--emit', 'html', '--csp', ...fixed]);
    expect(plain.status, plain.stderr).toBe(0);
    const lines = plain.stderr.split('\n').filter((l) => l.startsWith("'sha256-"));
    expect(lines).toEqual(cspHashes(plain.stdout));
    expect(lines).toHaveLength(2);

    const cdn = cli(['pack', file, '--emit', 'html', '--cdn', local, '--csp', ...fixed]);
    expect(cdn.status, cdn.stderr).toBe(0);
    const cdnLines = cdn.stderr.split('\n').filter((l) => l.startsWith("'sha256-"));
    expect(cdnLines).toHaveLength(1);
    expect(cdnLines[0]).toBe(lines[1]);

    for (const emitMode of ['module', 'script', 'string']) {
      const r = cli(['pack', file, '--emit', emitMode, '--csp']);
      expect(r.status, emitMode).toBe(1);
    }
  });

  test('pack --scene with --cdn and --csp', () => {
    const { dir, file } = sample();
    const second = join(dir, 'b.txt');
    writeFileSync(second, 'second scene\n');
    const r = cli([
      'pack', '--scene', `one=${file}`, '--scene', `two=${second}`,
      '--cdn', local, '--csp',
    ]);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout.match(/<script>/g)).toHaveLength(2);
    expect(r.stdout.startsWith('<script src="')).toBe(true);
    expect(r.stderr.split('\n').filter((l) => l.startsWith("'sha256-"))).toEqual(
      cspHashes(r.stdout),
    );
  });

  test('cdn command', () => {
    const tag = cli(['cdn', '--entry', 'utfpack/lzma']);
    expect(tag.status, tag.stderr).toBe(0);
    expect(tag.stdout).toBe(cdnTag('utfpack/lzma', 'jsdelivr'));
    expect(cli(['cdn', '--entry', 'utfpack/lzma', '--base', 'unpkg']).stdout).toBe(
      cdnTag('utfpack/lzma', 'unpkg'),
    );
    expect(cli(['cdn', '--entry', 'utfpack/lzma', '--base', local, '--emit', 'tag']).stdout).toBe(
      cdnTag('utfpack/lzma', local),
    );
    expect(cli(['cdn', '--entry', 'utfpack/dense', '--emit', 'importmap', '--base', local]).stdout).toBe(
      cdnImportMap(['utfpack/dense'], local),
    );
    expect(
      cli(['cdn', '--entry', 'utfpack', '--entry', 'utfpack/lzma', '--emit', 'importmap']).stdout,
    ).toBe(cdnImportMap(['utfpack', 'utfpack/lzma'], 'jsdelivr'));
    expect(cli(['cdn', '--entry', 'utfpack/lzma', '--emit', 'url']).stdout).toBe(
      `${jsdelivr}/dist/cdn/lzma.js\n`,
    );
    expect(cli(['cdn', '--entry', 'utfpack/lzma', '--emit', 'url', '--kind', 'mjs']).stdout).toBe(
      `${jsdelivr}/dist/cdn/lzma.mjs\n`,
    );
    expect(cli(['cdn', '--entry', 'utfpack/base64', '--emit', 'sri']).stdout).toBe(
      `${sriJson['base64.js']}\n`,
    );
    expect(
      cli(['cdn', '--entry', 'utfpack/base64', '--emit', 'sri', '--kind', 'mjs']).stdout,
    ).toBe(`${sriJson['base64.mjs']}\n`);
  });

  test('cdn --emit importmap --csp prints the sha256 of the exact script text to stderr', async () => {
    const { createHash } = await import('node:crypto');
    for (const args of [
      ['--entry', 'utfpack/lzma'],
      ['--entry', 'utfpack', '--entry', 'utfpack/base64', '--base', local],
    ]) {
      const r = cli(['cdn', ...args, '--emit', 'importmap', '--csp']);
      expect(r.status, r.stderr).toBe(0);
      const open = '<script type="importmap">';
      const text = r.stdout.slice(open.length, r.stdout.indexOf('</script>'));
      expect(r.stdout.startsWith(open)).toBe(true);
      const expected = `'sha256-${createHash('sha256').update(text, 'utf8').digest('base64')}'`;
      expect(r.stderr).toBe(`${expected}\n`);
      expect(cspHashes(r.stdout)).toEqual([expected]);
      // the stdout is the same with and without --csp
      expect(r.stdout).toBe(cli(['cdn', ...args, '--emit', 'importmap']).stdout);
    }
  });

  test('cdn --csp without --emit importmap is an error', () => {
    for (const emitMode of ['tag', 'url', 'sri']) {
      const r = cli(['cdn', '--entry', 'utfpack', '--emit', emitMode, '--csp']);
      expect(r.status, emitMode).toBe(1);
      expect(r.stdout, emitMode).toBe('');
      expect(r.stderr, emitMode).toMatch(/^utfpack: --csp needs --emit importmap/);
    }
    expect(cli(['cdn', '--entry', 'utfpack', '--csp']).status).toBe(1);
  });

  test('cdn command errors', () => {
    for (const args of [
      [],
      ['--entry', 'utfpack/nope'],
      ['--entry', 'utfpack', '--emit', 'html'],
      ['--entry', 'utfpack', '--base', 'https://x.test/'],
      ['--entry', 'utfpack', '--entry', 'utfpack/lzma', '--emit', 'tag'],
      ['--entry', 'utfpack', '--kind', 'css'],
      ['--entry', 'utfpack', 'extra'],
    ]) {
      const r = cli(['cdn', ...args]);
      expect(r.status, args.join(' ')).toBe(1);
      expect(r.stderr, args.join(' ')).toMatch(/^utfpack: /);
    }
  });
});

describe('Python', () => {
  test('VERSION equals package.json', () => {
    const r = spawnSync(
      'python3',
      ['-I', '-S', '-c', 'import sys\nsys.path.insert(0, sys.argv[1])\nimport utfpack_pack as u\nprint(u.VERSION)', join(root, 'python')],
      { encoding: 'utf8' },
    );
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout.trim()).toBe(version);
  });

  test('the SRI of every embedded decoder equals sri.json for the .js files', () => {
    const code =
      'import sys, json\n' +
      'sys.path.insert(0, sys.argv[1])\n' +
      'import utfpack_pack as u\n' +
      "print(json.dumps({e: u.decoder_sri(e) for e in ['utfpack','utfpack/base64','utfpack/dense','utfpack/lzma','utfpack/lzma-base64','utfpack/lzma-dense']}))\n";
    const r = spawnSync('python3', ['-I', '-S', '-c', code, join(root, 'python')], {
      encoding: 'utf8',
    });
    expect(r.status, r.stderr).toBe(0);
    const got = JSON.parse(r.stdout) as Record<string, string>;
    for (let i = 0; i < entries.length; i++) {
      expect(got[entries[i]!], entries[i]).toBe(sriJson[`${names[i]}.js`]);
      expect(got[entries[i]!], entries[i]).toBe(sri(entries[i]!, 'js'));
    }
  });

  test('tag output equals the Node tag for the same entry', () => {
    const { file } = sample();
    for (const base of ['jsdelivr', 'unpkg', local]) {
      const r = python(['pack', file, '--emit', 'html', '--cdn', base, '--csp']);
      expect(r.status, r.stderr).toBe(0);
      const entry = /entry=(\S+)/.exec(r.stderr)![1]!;
      const [tag, data] = r.stdout.split('\n');
      expect(tag + '\n').toBe(cdnTag(entry, base));
      expect(data).toMatch(/^<script>globalThis\.utfpackData=utfpack\.unpack\(".*"\);<\/script>$/);
      expect(r.stdout).not.toContain('var utfpack=');
      expect(r.stderr.split('\n').filter((l) => l.startsWith("'sha256-"))).toEqual(
        cspHashes(r.stdout),
      );
    }
  });

  test('--csp hashes equal the Node computation over the same output', () => {
    const { file } = sample();
    const r = python(['pack', file, '--emit', 'html', '--csp']);
    expect(r.status, r.stderr).toBe(0);
    const lines = r.stderr.split('\n').filter((l) => l.startsWith("'sha256-"));
    expect(lines).toHaveLength(2);
    expect(lines).toEqual(cspHashes(r.stdout));
  });

  test('scenes with --cdn', () => {
    const { dir, file } = sample();
    const second = join(dir, 'b.txt');
    writeFileSync(second, 'second scene\n');
    const r = python(['pack', '--scene', `one=${file}`, '--scene', `two=${second}`, '--cdn', local]);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout.startsWith('<script src="')).toBe(true);
    expect(r.stdout.match(/<script>/g)).toHaveLength(2);
  });

  test('--cdn chooses by the data string alone (the decoder is not on the page)', () => {
    const dir = tempDir();
    const file = join(dir, 'a.json');
    writeFileSync(file, jsonRecords());
    const r = python(['pack', file, '--emit', 'html', '--cdn', local]);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stderr).toMatch(/codec=lzma /);
    expect(r.stdout).toContain('/dist/cdn/lzma.js');
    const scenes = python(['pack', '--scene', `one=${file}`, '--cdn', local]);
    expect(scenes.status, scenes.stderr).toBe(0);
    expect(scenes.stderr).toMatch(/codec=lzma .*decoder=0 /);
    const code =
      'import sys\n' +
      'sys.path.insert(0, sys.argv[1])\n' +
      'import utfpack_pack as u\n' +
      'data = {"a.json": open(sys.argv[2], encoding="utf-8").read()}\n' +
      'print(u.pack(data, emit="html", cdn=True)["codec"], u.pack_scenes({"one": data}, emit="html", cdn=True)["codec"])\n';
    const direct = spawnSync('python3', ['-I', '-S', '-c', code, join(root, 'python'), file], {
      encoding: 'utf8',
    });
    expect(direct.status, direct.stderr).toBe(0);
    expect(direct.stdout.trim()).toBe('lzma lzma');
  });

  test('--cdn rejects an unpinned version and an unusable URL', () => {
    const { file } = sample();
    for (const base of [
      'https://unpkg.com/utfpack@0.0.1',
      'https://unpkg.com/utfpack@latest',
      'https://user:pass@x.test/npm',
      'https://@x.test/npm',
      'https://:',
      'https://x.test:99999/npm',
    ]) {
      const r = python(['pack', file, '--emit', 'html', '--cdn', base]);
      expect(r.status, base).toBe(1);
      expect(r.stdout).toBe('');
      expect(r.stderr).toMatch(/^utfpack: /);
    }
    const pin = python(['pack', file, '--emit', 'html', '--cdn', 'https://unpkg.com/utfpack@0.0.1']);
    expect(pin.stderr).toContain(`pin the exact version ${version} in the CDN URL`);
    const pinned = python(['pack', file, '--emit', 'html', '--cdn', `https://unpkg.com/utfpack@${version}`]);
    expect(pinned.status, pinned.stderr).toBe(0);
  });

  test('module and script output with --cdn, a bad base and --csp on non-html are errors', () => {
    const { file } = sample();
    for (const args of [
      ['--cdn', 'jsdelivr'],
      ['--emit', 'module', '--cdn', local],
      ['--emit', 'script', '--cdn', local],
      ['--emit', 'string', '--cdn', local],
      ['--emit', 'html', '--cdn', local, '--no-decoder'],
      ['--emit', 'html', '--cdn', local, '--global', 'u'],
      ['--emit', 'html', '--cdn', 'https://x.test/'],
      ['--emit', 'script', '--csp'],
    ]) {
      const r = python(['pack', file, ...args]);
      expect(r.status, args.join(' ')).toBe(1);
      expect(r.stdout, args.join(' ')).toBe('');
      expect(r.stderr, args.join(' ')).toMatch(/^utfpack: /);
    }
  });

  test('cdn base validation matches Node', () => {
    const bad = [
      'cdnjs', 'ftp://example.com/x', 'https://example.com/', 'https://', 'https:///x',
      'https://example.com/x y', 'https://example.com/x"y', 'https://example.com/<x>',
      'https://example.com/x?y=1', 'https://example.com/x#y', 'https://例え.jp/x',
      'https://user:pass@example.com/x', 'https://user@example.com/x',
      'https://@example.com/x', 'https://:@example.com/x', 'https://:',
      'https://@x', 'https://example.com:99999/x', 'https://example.com:ab/x',
      'https://unpkg.com/utfpack@0.0.1', 'https://unpkg.com/utfpack@latest',
      'https://unpkg.com/utfpack@', `https://unpkg.com/utfpack@${version}-beta.1`,
    ];
    const good = [
      local, 'https://example.com/a/b', 'https://example.com:8443/a/b',
      'https://[::1]:8080/x', 'https://example.com/vendor/utfpack',
      `https://unpkg.com/utfpack@${version}`, 'jsdelivr', 'unpkg',
    ];
    const code =
      'import sys, json\n' +
      'sys.path.insert(0, sys.argv[1])\n' +
      'import utfpack_pack as u\n' +
      'out = {}\n' +
      'for b in json.loads(sys.argv[2]):\n' +
      '    try:\n' +
      '        out[b] = u.cdn_base(b)\n' +
      '    except Exception:\n' +
      '        out[b] = None\n' +
      'print(json.dumps(out))\n';
    const r = spawnSync(
      'python3',
      ['-I', '-S', '-c', code, join(root, 'python'), JSON.stringify([...bad, ...good])],
      { encoding: 'utf8' },
    );
    expect(r.status, r.stderr).toBe(0);
    const got = JSON.parse(r.stdout) as Record<string, string | null>;
    for (const b of bad) expect(got[b], b).toBeNull();
    for (const b of good) expect(got[b], b).toBe(cdnBase(b, version));
  });
});
