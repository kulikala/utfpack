// The decoder files of dist/cdn (a classic script and an ES module per entry),
// their Subresource Integrity values, `utfpack sri`, and the CSP hashes of html
// output. The integrity value belongs to the file, whatever host serves it.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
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
import * as packApi from '../src/pack.ts';
import { ENTRIES, cspHashes, decoderFile, emit, pack, sri } from '../src/pack.ts';
import { buildCdn } from '../scripts/build-cdn.mjs';

const root = process.cwd();
const nodeBin = join(root, 'bin/utfpack.js');
const pyFile = join(root, 'python/utfpack_pack.py');
const version = (
  JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { version: string }
).version;
const sriJson = JSON.parse(
  readFileSync(join(root, 'dist/cdn/sri.json'), 'utf8'),
) as Record<string, string>;

const entries = [
  'utfpack',
  'utfpack/base91',
  'utfpack/base64',
  'utfpack/dense',
  'utfpack/lzma',
  'utfpack/lzma-base64',
  'utfpack/lzma-dense',
];
const names = ['utfpack', 'base91', 'base64', 'dense', 'lzma', 'lzma-base64', 'lzma-dense'];
// the files whose decoder handles LZMA strings export unpackSync too
const syncNames = ['utfpack', 'lzma', 'lzma-base64', 'lzma-dense'];

const tmpRoots: string[] = [];
afterAll(() => {
  for (const dir of tmpRoots) rmSync(dir, { recursive: true, force: true });
});
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'utfpack-sri-'));
  tmpRoots.push(dir);
  return dir;
}

type Run = { status: number | null; stdout: string; stderr: string };

function cli(args: string[]): Run {
  const r = spawnSync('node', [nodeBin, ...args], { encoding: 'utf8' });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

function python(args: string[]): Run {
  const r = spawnSync('python3', ['-I', pyFile, ...args], { encoding: 'utf8' });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

function pythonEval(code: string): Run {
  const r = spawnSync(
    'python3',
    ['-I', '-S', '-c', `import sys, json\nsys.path.insert(0, sys.argv[1])\nimport utfpack_pack as u\n${code}`, join(root, 'python')],
    { encoding: 'utf8' },
  );
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

function sample(): string {
  const file = join(tempDir(), 'a.txt');
  // Multibyte sample: Japanese text with an emoji exercises non-ASCII text handling
  writeFileSync(file, 'こんにちは世界 hello\n'.repeat(20));
  return file;
}

// A temporary package with only the tsc output of dist and global, without dist/cdn (node_modules points to the original)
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

describe('the entries', () => {
  test('seven entries: utfpack for all formats and one per format', () => {
    expect(ENTRIES).toEqual(entries);
    const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
      exports: Record<string, unknown>;
    } & Record<string, unknown>;
    expect(Object.keys(pkg.exports)).toEqual([
      '.',
      './base91',
      './base64',
      './dense',
      './lzma',
      './lzma-base64',
      './lzma-dense',
      './pack',
      './package.json',
    ]);
    // no field of package.json names a host or a default file for one
    expect(pkg.unpkg).toBeUndefined();
    expect(pkg.jsdelivr).toBeUndefined();
  });

  test('every package entry resolves and exports unpack (unpackSync where LZMA is decoded)', async () => {
    const code =
      `const out = {};\n` +
      `for (const entry of ${JSON.stringify(entries)}) {\n` +
      `  const m = await import(entry);\n` +
      `  out[entry] = Object.keys(m).sort();\n` +
      `}\n` +
      `console.log(JSON.stringify(out));\n`;
    // run inside the package so that "utfpack/…" resolves through package.json exports
    const r = spawnSync('node', ['--input-type=module', '-e', code], { encoding: 'utf8', cwd: root });
    expect(r.status, r.stderr).toBe(0);
    const got = JSON.parse(r.stdout) as Record<string, string[]>;
    for (let i = 0; i < entries.length; i++) {
      expect(got[entries[i]!], entries[i]).toEqual(
        syncNames.includes(names[i]!)
          ? ['UtfpackError', 'unpack', 'unpackSync']
          : ['UtfpackError', 'unpack'],
      );
    }
  });

  test('the host-URL API is gone', () => {
    for (const name of ['cdnBase', 'cdnUrl', 'cdnTag', 'cdnImportMap', 'estimate']) {
      expect(name in packApi, name).toBe(false);
    }
    const r = pythonEval(
      "print(json.dumps([n for n in ('cdn_base', 'cdn_url', 'cdn_mjs_url', 'cdn_tag', '_estimate') if hasattr(u, n)]))",
    );
    expect(r.status, r.stderr).toBe(0);
    expect(JSON.parse(r.stdout)).toEqual([]);
  });
});

describe('build-cdn', () => {
  test('writes the .js, .mjs and sri.json for all seven entries', () => {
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
      expect(/export\s*\{[^}]*\bunpackSync\b/.test(text), `${name}.mjs unpackSync`).toBe(
        syncNames.includes(name),
      );
      // the files name no host
      for (const file of [`${name}.js`, `${name}.mjs`]) {
        expect(readFileSync(join(root, 'dist/cdn', file), 'utf8'), file).not.toMatch(/https?:\/\//);
      }
    }
    expect(Object.keys(sriJson).sort()).toEqual(
      names.flatMap((n) => [`${n}.js`, `${n}.mjs`]).sort(),
    );
    for (const [file, value] of Object.entries(sriJson)) {
      expect(value).toMatch(/^sha384-[A-Za-z0-9+/]{64}$/);
      const digest = createHash('sha384').update(readFileSync(join(root, 'dist/cdn', file))).digest('base64');
      expect(value, file).toBe(`sha384-${digest}`);
    }
  });

  test('only the LZMA-free files use DecompressionStream, with deflate-raw', () => {
    for (const name of names) {
      const text = readFileSync(join(root, `dist/cdn/${name}.mjs`), 'utf8');
      const uses = text.includes('new DecompressionStream("deflate-raw")');
      expect(uses, name).toBe(!name.startsWith('lzma'));
      expect(text.split('DecompressionStream').length - 1, name).toBe(uses ? 1 : 0);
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

  test('sri says "run npm run build" when dist/cdn/sri.json is missing', () => {
    const dir = copyPackage(false);
    const code =
      `import { sri } from ${JSON.stringify(join(dir, 'dist/pack.js'))};\n` +
      `try { sri('utfpack', 'js'); console.log('no error'); } catch (e) { console.log(e.message); }\n`;
    const r = spawnSync('node', ['--input-type=module', '-e', code], { encoding: 'utf8' });
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout.trim()).toBe('utfpack: dist/cdn/sri.json not found (run npm run build)');
    const command = spawnSync('node', [join(dir, 'dist/cli.js'), 'sri'], { encoding: 'utf8' });
    expect(command.status).toBe(1);
    expect(command.stderr).toBe('utfpack: dist/cdn/sri.json not found (run npm run build)\n');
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

describe('sri and decoderFile', () => {
  test('follow dist/cdn/sri.json', () => {
    for (let i = 0; i < entries.length; i++) {
      for (const kind of ['js', 'mjs'] as const) {
        expect(decoderFile(entries[i]!, kind)).toBe(`${names[i]}.${kind}`);
        expect(sri(entries[i]!, kind)).toBe(sriJson[`${names[i]}.${kind}`]);
      }
    }
  });

  test('unknown entries and kinds are TypeErrors', () => {
    expect(() => sri('utfpack/nope', 'js')).toThrow(TypeError);
    expect(() => sri('constructor', 'js')).toThrow('unknown entry: constructor');
    expect(() => sri('utfpack', 'ts' as never)).toThrow(TypeError);
    expect(() => decoderFile('utfpack/lzma', 'css' as never)).toThrow(TypeError);
  });
});

describe('utfpack sri', () => {
  const line = (name: string): string => `${name} ${sriJson[name]}`;

  test('without options: every file of dist/cdn, the .js then the .mjs of each entry', () => {
    const r = cli(['sri']);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stderr).toBe('');
    expect(r.stdout).toBe(names.flatMap((n) => [line(`${n}.js`), line(`${n}.mjs`)]).join('\n') + '\n');
    expect(r.stdout.trim().split('\n')).toHaveLength(14);
    expect(r.stdout).not.toMatch(/https?:|<script|integrity=/);
    for (const row of r.stdout.trim().split('\n')) {
      expect(row).toMatch(/^[a-z0-9-]+\.m?js sha384-[A-Za-z0-9+/]{64}$/);
    }
  });

  test('--entry (repeatable) and --kind narrow the list', () => {
    expect(cli(['sri', '--entry', 'utfpack']).stdout).toBe(
      `${line('utfpack.js')}\n${line('utfpack.mjs')}\n`,
    );
    expect(cli(['sri', '--entry', 'utfpack', '--kind', 'js']).stdout).toBe(`${line('utfpack.js')}\n`);
    expect(cli(['sri', '--entry', 'utfpack/lzma', '--entry', 'utfpack/base91', '--kind', 'mjs']).stdout).toBe(
      `${line('lzma.mjs')}\n${line('base91.mjs')}\n`,
    );
    expect(cli(['sri', '--kind', 'mjs']).stdout).toBe(names.map((n) => line(`${n}.mjs`)).join('\n') + '\n');
    // an entry given twice is printed once
    expect(cli(['sri', '--entry', 'utfpack', '--entry', 'utfpack', '--kind', 'js']).stdout).toBe(
      `${line('utfpack.js')}\n`,
    );
  });

  test('the values are the sha384 of the files', () => {
    for (const row of cli(['sri']).stdout.trim().split('\n')) {
      const [file, value] = row.split(' ');
      const digest = createHash('sha384').update(readFileSync(join(root, 'dist/cdn', file!))).digest('base64');
      expect(value, file).toBe(`sha384-${digest}`);
    }
  });

  test('errors', () => {
    for (const [args, message] of [
      [['sri', '--entry', 'utfpack/nope'], 'unknown entry: utfpack/nope'],
      [['sri', '--entry', 'lzma'], 'unknown entry: lzma'],
      [['sri', '--kind', 'css'], 'unknown kind: css'],
      [['sri', 'x'], 'sri takes no input paths'],
      [['sri', '--cdn', 'https://example.com'], 'unknown option --cdn'],
      [['sri', '--emit', 'tag'], 'unknown option --emit'],
      [['sri', '--csp'], 'unknown option --csp'],
    ] as const) {
      const r = cli([...args]);
      expect(r.status, args.join(' ')).toBe(1);
      expect(r.stdout, args.join(' ')).toBe('');
      expect(r.stderr, args.join(' ')).toBe(`utfpack: ${message}\n`);
    }
  });
});

describe('cspHashes and pack --csp', () => {
  test('cspHashes: sha256 of each inline script in order', async () => {
    const result = await pack({ 'a.txt': 'x' }, { emit: 'html', embedDecoder: true });
    const html = await emit(result, 'html', { embedDecoder: true });
    const hashes = cspHashes(html);
    expect(hashes).toHaveLength(2);
    // the default output is the data script alone
    expect(cspHashes(await emit(result, 'html'))).toEqual([hashes[1]]);
    // a script with a src is not inline
    expect(cspHashes('<script src="x"></script>\n')).toEqual([]);
    const body = html.slice('<script>'.length, html.indexOf('</script>'));
    expect(hashes[0]).toBe(`'sha256-${createHash('sha256').update(body).digest('base64')}'`);
  });

  test('pack --csp prints one sha256 per inline script to stderr, the same in Node and Python', () => {
    const file = sample();
    // zlib and zopfli give different deflate streams, so only the counts and the rule are compared
    for (const run of [cli, python]) {
      const embed = run(['pack', file, '--emit', 'html', '--embed-decoder', '--csp', '--codec', 'deflate', '--format', 'base64']);
      expect(embed.status, embed.stderr).toBe(0);
      const lines = embed.stderr.split('\n').filter((l) => l.startsWith("'sha256-"));
      expect(lines).toEqual(cspHashes(embed.stdout));
      expect(lines).toHaveLength(2);

      const plain = run(['pack', file, '--emit', 'html', '--csp', '--codec', 'deflate', '--format', 'base64']);
      expect(plain.status, plain.stderr).toBe(0);
      const plainLines = plain.stderr.split('\n').filter((l) => l.startsWith("'sha256-"));
      expect(plainLines).toEqual([lines[1]]);

      const scenes = run(['pack', '--scene', `one=${file}`, '--scene', `two=${file}`, '--csp']);
      expect(scenes.status, scenes.stderr).toBe(0);
      const sceneLines = scenes.stderr.split('\n').filter((l) => l.startsWith("'sha256-"));
      expect(sceneLines).toEqual(cspHashes(scenes.stdout));
      expect(sceneLines).toHaveLength(2);

      for (const emitMode of ['module', 'script', 'string']) {
        const r = run(['pack', file, '--emit', emitMode, '--csp']);
        expect(r.status, emitMode).toBe(1);
        expect(r.stderr, emitMode).toBe(`utfpack: --csp needs --emit html, not ${emitMode}\n`);
      }
    }
  });
});

describe('Python', () => {
  test('VERSION equals package.json', () => {
    const r = pythonEval('print(u.VERSION)');
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout.trim()).toBe(version);
  });

  test('the SRI of every embedded decoder equals sri.json for the .js files', () => {
    const r = pythonEval('print(json.dumps({e: u.decoder_sri(e) for e in u._DECODERS}))');
    expect(r.status, r.stderr).toBe(0);
    const got = JSON.parse(r.stdout) as Record<string, string>;
    expect(Object.keys(got)).toEqual(entries);
    for (let i = 0; i < entries.length; i++) {
      expect(got[entries[i]!], entries[i]).toBe(sriJson[`${names[i]}.js`]);
      expect(got[entries[i]!], entries[i]).toBe(sri(entries[i]!, 'js'));
    }
  });

  test('--cdn, --served and --no-decoder are unknown options; cdn and sri are not commands', () => {
    const file = sample();
    for (const args of [
      ['pack', file, '--cdn', 'https://example.com/utfpack'],
      ['pack', file, '--served', 'gzip'],
      ['pack', file, '--emit', 'html', '--no-decoder'],
      ['cdn', '--entry', 'utfpack'],
      ['sri'],
    ]) {
      const r = python(args);
      expect(r.status, args.join(' ')).toBe(1);
      expect(r.stdout, args.join(' ')).toBe('');
      expect(r.stderr, args.join(' ')).toMatch(/^utfpack: /);
    }
  });
});
