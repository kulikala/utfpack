import { spawnSync } from 'node:child_process';
import {
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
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
const local = 'http://127.0.0.1:8080/npm/utfpack@0.1.0';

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
    expect(cdnBase(local, '9.9.9')).toBe(local);
    expect(cdnBase('https://example.com/a/b', '1')).toBe('https://example.com/a/b');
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
    expect(r.stdout).toMatch(/^<script src="http:\/\/127\.0\.0\.1:8080\/npm\/utfpack@0\.1\.0\/dist\/cdn\/[a-z0-9-]+\.js" integrity="sha384-[^"]+" crossorigin="anonymous"><\/script>\n<script>globalThis\.utfpackData=utfpack\.unpack\(".*"\);<\/script>\n$/s);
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

  test('pack --csp prints one sha256 per inline script to stderr', () => {
    const { file } = sample();
    const plain = cli(['pack', file, '--emit', 'html', '--csp']);
    expect(plain.status, plain.stderr).toBe(0);
    const lines = plain.stderr.split('\n').filter((l) => l.startsWith("'sha256-"));
    expect(lines).toEqual(cspHashes(plain.stdout));
    expect(lines).toHaveLength(2);

    const cdn = cli(['pack', file, '--emit', 'html', '--cdn', local, '--csp']);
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
    ];
    const good = [local, 'https://example.com/a/b', 'jsdelivr', 'unpkg'];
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
