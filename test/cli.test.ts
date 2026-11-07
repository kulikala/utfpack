import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, describe, expect, test } from 'vitest';
import { RESERVED_NAMES, decoderScript, pack } from '../src/pack.ts';
import type { RealCodec, RealFormat } from '../src/pack.ts';

const root = mkdtempSync(join(tmpdir(), 'utfpack-cli-'));
mkdirSync(join(root, 'node_modules'), { recursive: true });
symlinkSync(process.cwd(), join(root, 'node_modules', 'utfpack'), 'dir');
const source = join(root, 'source');
const bin = join(process.cwd(), 'bin/utfpack.js');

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

const binary = randomBytes(4096, 0x51ed270b);

mkdirSync(join(source, 'sub'), { recursive: true });
writeFileSync(join(source, 'a.txt'), 'こんにちは世界\n');
writeFileSync(join(source, 'z.txt'), 'Hello, 世界 🙂\n');
writeFileSync(join(source, 'sub', 'b.json'), '{"a":1,"b":[true,null]}\n');
writeFileSync(join(source, 'blob.bin'), binary);

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

function run(args: string[]): {
  status: number | null;
  stdout: string;
  stderr: string;
} {
  const result = spawnSync(process.execPath, [bin, ...args], {
    encoding: 'utf8',
  });
  return {
    status: result.status,
    stdout: result.stdout,
    stderr: result.stderr,
  };
}

function walk(dir: string, prefix = ''): string[] {
  return readdirSync(join(dir, prefix), { withFileTypes: true })
    .flatMap((entry) =>
      entry.isDirectory()
        ? walk(dir, join(prefix, entry.name))
        : [join(prefix, entry.name)],
    )
    .map((name) => name.split(sep).join('/'))
    .sort();
}

function expectTree(dir: string): void {
  const files = walk(source);
  expect(walk(dir)).toEqual(files);
  for (const file of files) {
    expect(readFileSync(join(dir, file)), file).toEqual(
      readFileSync(join(source, file)),
    );
  }
}

function expectedRecord(): Record<string, string | Uint8Array> {
  const record: Record<string, string | Uint8Array> = {};
  for (const file of walk(source)) {
    const data = readFileSync(join(source, file));
    record[file] = file.endsWith('.bin') ? new Uint8Array(data) : data.toString('utf8');
  }
  return record;
}

const codecs: RealCodec[] = ['deflate', 'lzma'];
const formats: RealFormat[] = ['base91', 'base64', 'dense'];

describe('CLI pack and unpack', () => {
  for (const codec of codecs) {
    for (const format of formats) {
      test(
        `${codec}/${format}`,
        { timeout: 120_000 },
        () => {
          const modulePath = join(root, `mod-${codec}-${format}.mjs`);
          const outDir = join(root, `out-${codec}-${format}`);
          const packed = run([
            'pack',
            source,
            '--base',
            source,
            '-o',
            modulePath,
            '--codec',
            codec,
            '--format',
            format,
          ]);
          expect(packed.status, packed.stderr).toBe(0);

          const unpacked = run(['unpack', modulePath, '-d', outDir]);
          expect(unpacked.status, unpacked.stderr).toBe(0);
          expectTree(outDir);
        },
      );
    }
  }

  test(
    '--string with unpack --entry',
    { timeout: 120_000 },
    () => {
      const stringPath = join(root, 'payload.txt');
      const outDir = join(root, 'out-string');
      const packed = run([
        'pack',
        source,
        '--base',
        source,
        '-o',
        stringPath,
        '--string',
        '--codec',
        'deflate',
        '--format',
        'base64',
      ]);
      expect(packed.status, packed.stderr).toBe(0);

      const unpacked = run([
        'unpack',
        stringPath,
        '--entry',
        'utfpack/base64',
        '-d',
        outDir,
      ]);
      expect(unpacked.status, unpacked.stderr).toBe(0);
      expectTree(outDir);
    },
  );

  test(
    'the generated module imports from the package entry',
    { timeout: 120_000 },
    async () => {
      const modulePath = join(root, 'import-me.mjs');
      const packed = run([
        'pack',
        source,
        '--base',
        source,
        '-o',
        modulePath,
        '--codec',
        'lzma',
        '--format',
        'base91',
      ]);
      expect(packed.status, packed.stderr).toBe(0);

      const module = await import(
        pathToFileURL(modulePath).href + '?t=' + Date.now()
      );
      const got = (await module.default) as Record<
        string,
        string | Uint8Array
      >;
      const expected = expectedRecord();
      expect(Object.keys(got).sort()).toEqual(Object.keys(expected).sort());
      for (const [name, value] of Object.entries(expected)) {
        if (typeof value === 'string') expect(got[name], name).toBe(value);
        else expect(got[name], name).toEqual(value);
      }
    },
  );

  test(
    'unpack rejects a name containing ..',
    { timeout: 120_000 },
    () => {
      return pack(
        { '../evil.txt': 'do not write this' },
        { codec: 'lzma', format: 'base91' },
      ).then((result) => {
        const modulePath = join(root, 'evil.mjs');
        writeFileSync(modulePath, result.module);
        const unpacked = run([
          'unpack',
          modulePath,
          '-d',
          join(root, 'evil-out'),
        ]);
        expect(unpacked.status).toBe(1);
        expect(unpacked.stderr).toMatch(/^utfpack: /);
        expect(existsSync(join(root, 'evil.txt'))).toBe(false);
      });
    },
  );

  test(
    'stats lists six candidates and an as-is row',
    { timeout: 120_000 },
    () => {
      const result = run(['stats', source, '--base', source]);
      expect(result.status, result.stderr).toBe(0);
      const candidateLines = result.stdout
        .split('\n')
        .filter((line) => /^\| (deflate|lzma)\//.test(line));
      expect(candidateLines).toHaveLength(6);
      expect(result.stdout).toMatch(/^\| as-is \| - \| - \| n\/a \| n\/a \| n\/a \| n\/a \|$/m);
      const text = join(root, 'stats-text');
      mkdirSync(text, { recursive: true });
      writeFileSync(join(text, 'a.txt'), 'hello '.repeat(200));
      const textResult = run(['stats', text, '--base', text]);
      expect(textResult.status, textResult.stderr).toBe(0);
      expect(textResult.stdout).toMatch(/^\| as-is \| - \| - \| \d+ \| \d+ \| \d+ \| \d+ \|$/m);
    },
  );

  test(
    'errors use the utfpack prefix and exit code 1',
    { timeout: 120_000 },
    () => {
      const result = run(['pack', join(root, 'missing'), '-o', join(root, 'x.js')]);
      expect(result.status).toBe(1);
      expect(result.stderr).toMatch(/^utfpack: /);
    },
  );

  test(
    'duplicate names from repeated inputs fail',
    { timeout: 120_000 },
    () => {
      const file = join(source, 'a.txt');
      const out = join(root, 'dup.js');
      let result = run(['pack', file, file, '-o', out]);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('utfpack: duplicate name: a.txt');

      result = run(['pack', source, file, '--base', source, '-o', out]);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('utfpack: duplicate name: a.txt');
    },
  );

  test(
    'unpack rejects unsafe names before writing anything',
    { timeout: 120_000 },
    async () => {
      const cases: Record<string, string>[] = [
        { '': 'x' },
        { '.': 'x' },
        { '..': 'x' },
        { 'a/../b': 'x' },
        { '/abs.txt': 'x' },
        { 'dir/': 'x' },
        { 'nul\u0000name': 'x' },
        { 'back\\slash': 'x' },
        { 'C:/x': 'x' },
        { 'a//b': 'x' },
        { a: 'x', 'a/b': 'y' },
        { 'ok.txt': 'ok', '../evil.txt': 'evil' },
      ];
      for (let i = 0; i < cases.length; i++) {
        const result = await pack(cases[i]!, {
          codec: 'lzma',
          format: 'base91',
        });
        const modulePath = join(root, `unsafe-${i}.mjs`);
        const outDir = join(root, `unsafe-out-${i}`);
        writeFileSync(modulePath, result.module);
        const unpacked = run(['unpack', modulePath, '-d', outDir]);
        expect(unpacked.status, JSON.stringify(Object.keys(cases[i]!))).toBe(1);
        expect(unpacked.stderr).toMatch(/^utfpack: /);
        expect(existsSync(outDir)).toBe(false);
      }
    },
  );

  test(
    'the output file is excluded from the input',
    { timeout: 120_000 },
    () => {
      const dir = join(root, 'self');
      const outDir = join(root, 'self-out');
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'a.txt'), 'hello\n');
      writeFileSync(join(dir, 'bundle.js'), 'stale\n');
      const packed = run([
        'pack',
        dir,
        '--base',
        dir,
        '-o',
        join(dir, 'bundle.js'),
      ]);
      expect(packed.status, packed.stderr).toBe(0);
      const unpacked = run([
        'unpack',
        join(dir, 'bundle.js'),
        '-d',
        outDir,
      ]);
      expect(unpacked.status, unpacked.stderr).toBe(0);
      expect(walk(outDir)).toEqual(['a.txt']);
    },
  );

});

const allEntries = [
  'utfpack',
  'utfpack/base64',
  'utfpack/dense',
  'utfpack/lzma',
  'utfpack/lzma-base64',
  'utfpack/lzma-dense',
];

describe('CLI skill', () => {
  test('prints the skill and writes it under --dir', () => {
    const expected = readFileSync('skills/utfpack/SKILL.md', 'utf8');
    expect(expected.startsWith('---\nname: utfpack\ndescription: Use when ')).toBe(true);
    const printed = spawnSync(process.execPath, [bin, 'skill'], { encoding: 'utf8' });
    expect(printed.status).toBe(0);
    expect(printed.stdout).toBe(expected);
    const dir = join(root, 'skills-out');
    const written = spawnSync(process.execPath, [bin, 'skill', '--dir', dir], { encoding: 'utf8' });
    expect(written.status).toBe(0);
    expect(written.stdout.trim()).toBe(join(dir, 'utfpack', 'SKILL.md'));
    expect(readFileSync(join(dir, 'utfpack', 'SKILL.md'), 'utf8')).toBe(expected);
    const bad = spawnSync(process.execPath, [bin, 'skill', 'x'], { encoding: 'utf8' });
    expect(bad.status).toBe(1);
  });

  test('--help after a command prints the usage', () => {
    for (const command of ['pack', 'unpack', 'skill']) {
      const result = spawnSync(process.execPath, [bin, command, '--help'], { encoding: 'utf8' });
      expect(result.status).toBe(0);
      expect(result.stdout.startsWith('usage:')).toBe(true);
    }
  });
});

describe('CLI decoder', () => {
  test('script (default) copies the bundled decoder', async () => {
    for (const entry of allEntries) {
      const result = run(['decoder', '--entry', entry]);
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toBe((await decoderScript(entry)) + '\n');
      expect(result.stdout.startsWith('var utfpack=')).toBe(true);
    }
  });

  test('html wraps the decoder in one script element', async () => {
    const result = run(['decoder', '--entry', 'utfpack/lzma', '--emit', 'html']);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toBe(
      `<script>${await decoderScript('utfpack/lzma')}</script>\n`,
    );
  });

  test('--global renames the variable and -o writes a file', async () => {
    const out = join(root, 'decoder-foo.js');
    const result = run([
      'decoder',
      '--entry',
      'utfpack/base64',
      '--global',
      'foo',
      '-o',
      out,
    ]);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toBe('');
    expect(readFileSync(out, 'utf8')).toBe(
      (await decoderScript('utfpack/base64', { global: 'foo' })) + '\n',
    );
    expect(readFileSync(out, 'utf8').startsWith('var foo=')).toBe(true);
  });

  test('bad arguments exit with code 1', () => {
    for (const args of [
      ['decoder'],
      ['decoder', '--entry', 'utfpack/nope'],
      ['decoder', '--entry', 'utfpack', '--global', 'a-b'],
      ['decoder', '--entry', 'utfpack', '--emit', 'module'],
    ]) {
      const result = run(args);
      expect(result.status, args.join(' ')).toBe(1);
      expect(result.stderr).toMatch(/^utfpack: /);
    }
  });
});

describe('CLI pack output shapes', () => {
  const file = join(source, 'a.txt');

  test('--emit script and html: the decoder comes first, then the data', async () => {
    const script = run(['pack', file, '--emit', 'script', '--codec', 'deflate']);
    expect(script.status, script.stderr).toBe(0);
    const entry = /entry=(\S+)/.exec(script.stderr)![1]!;
    const decoder = await decoderScript(entry);
    expect(script.stdout.startsWith('var utfpack=')).toBe(true);
    expect(script.stdout).toMatch(
      new RegExp(
        `^${decoder.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\nglobalThis\\.utfpackData=utfpack\\.unpack\\("[^"\\\\\\n]*"\\);\\n$`,
      ),
    );

    const html = run(['pack', file, '--emit', 'html', '--codec', 'deflate']);
    expect(html.status, html.stderr).toBe(0);
    expect(html.stdout.startsWith('<script>var utfpack=')).toBe(true);
    const data = script.stdout.slice(decoder.length + 1);
    expect(html.stdout).toBe(
      `<script>${decoder}</script>\n<script>${data.slice(0, -1)}</script>\n`,
    );
  });

  test('--no-decoder leaves the decoder out of script and html', () => {
    const script = run([
      'pack', file, '--emit', 'script', '--codec', 'deflate', '--no-decoder',
    ]);
    expect(script.status, script.stderr).toBe(0);
    expect(script.stdout).toMatch(
      /^globalThis\.utfpackData=utfpack\.unpack\("[^"\\\n]*"\);\n$/,
    );
    const html = run([
      'pack', file, '--emit', 'html', '--codec', 'deflate', '--no-decoder',
    ]);
    expect(html.status, html.stderr).toBe(0);
    expect(html.stdout).toBe(`<script>${script.stdout.slice(0, -1)}</script>\n`);

    for (const emit of ['module', 'string']) {
      const bad = run(['pack', file, '--emit', emit, '--no-decoder']);
      expect(bad.status, emit).toBe(1);
      expect(bad.stderr).toMatch(/^utfpack: --no-decoder needs --emit script or html/);
    }
  });

  test('--name and --global', () => {
    const result = run([
      'pack',
      file,
      '--emit',
      'script',
      '--codec',
      'deflate',
      '--name',
      'doc',
      '--global',
      'up',
    ]);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout.startsWith('var up=')).toBe(true);
    expect(result.stdout).toContain('\nglobalThis.doc=up.unpack("');
    for (const flag of ['--name', '--global']) {
      const bad = run(['pack', file, '--emit', 'script', flag, '1x']);
      expect(bad.status, flag).toBe(1);
      expect(bad.stderr).toBe(`utfpack: ${flag} is not a JS identifier: 1x\n`);
    }
  });

  test('reserved names, and a name equal to --global, exit 1 naming the identifier', () => {
    // one name of each class (the library tests walk the whole list)
    for (const bad of ['class', 'await', 'location', 'globalThis', '__proto__', 'eval']) {
      expect(RESERVED_NAMES).toContain(bad);
      for (const flag of ['--name', '--global']) {
        const result = run(['pack', file, '--emit', 'script', flag, bad]);
        expect(result.status, `${flag} ${bad}`).toBe(1);
        expect(result.stderr).toBe(`utfpack: ${flag} is a reserved name: ${bad}\n`);
      }
      const decoder = run(['decoder', '--entry', 'utfpack', '--global', bad]);
      expect(decoder.status, `decoder --global ${bad}`).toBe(1);
      expect(decoder.stderr).toBe(`utfpack: --global is a reserved name: ${bad}\n`);
    }
    const same = run(['pack', file, '--emit', 'html', '--name', 'utfpack']);
    expect(same.status).toBe(1);
    expect(same.stderr).toBe(
      'utfpack: --name is the same as the decoder global name: utfpack\n',
    );
    const sameCustom = run([
      'pack', file, '--emit', 'html', '--name', 'x', '--global', 'x',
    ]);
    expect(sameCustom.status).toBe(1);
    expect(sameCustom.stderr).toContain('same as the decoder global name: x');
  });

  test('--name and --global are checked only when they are used', () => {
    for (const emit of ['module', 'string']) {
      const result = run([
        'pack', file, '--emit', emit, '--name', 'class', '--global', '1x', '--codec', 'deflate',
      ]);
      expect(result.status, `${emit}: ${result.stderr}`).toBe(0);
    }
  });

  test('--string is the same as --emit string', () => {
    const a = run(['pack', file, '--string', '--codec', 'deflate']);
    const b = run(['pack', file, '--emit', 'string', '--codec', 'deflate']);
    expect(a.status, a.stderr).toBe(0);
    expect(b.status, b.stderr).toBe(0);
    expect(a.stdout).toBe(b.stdout);
    expect(a.stdout.endsWith('\n')).toBe(false);
  });

  test('--sync uses unpackSync and needs lzma', () => {
    const ok = run(['pack', file, '--emit', 'script', '--codec', 'lzma', '--sync']);
    expect(ok.status, ok.stderr).toBe(0);
    expect(ok.stdout).toContain('utfpack.unpackSync("');

    const auto = run(['pack', file, '--emit', 'html', '--sync']);
    expect(auto.status, auto.stderr).toBe(0);
    expect(auto.stdout).toContain('utfpack.unpackSync("');

    const bad = run(['pack', file, '--emit', 'script', '--codec', 'deflate', '--sync']);
    expect(bad.status).toBe(1);
    expect(bad.stderr).toBe('utfpack: --sync needs the lzma codec\n');
  });

  test('--sync narrows auto to lzma for script and html only', () => {
    const script = run(['pack', file, '--emit', 'script', '--sync']);
    expect(script.status, script.stderr).toBe(0);
    expect(script.stderr).toMatch(/codec=lzma /);
    // module and string do not use sync: a small input stays deflate
    for (const emit of ['module', 'string']) {
      const result = run(['pack', file, '--emit', emit, '--sync']);
      expect(result.status, result.stderr).toBe(0);
      expect(result.stderr, emit).toMatch(/codec=deflate /);
    }
  });

  test('--sync with deflate is refused before any file is read', () => {
    const result = run([
      'pack', join(root, 'missing'), '--emit', 'html', '--codec', 'deflate', '--sync',
    ]);
    expect(result.status).toBe(1);
    expect(result.stderr).toBe('utfpack: --sync needs the lzma codec\n');
  });

  test('unknown --emit exits with code 1', () => {
    const result = run(['pack', file, '--emit', 'xml']);
    expect(result.status).toBe(1);
  });
});

describe('CLI pack scenes', () => {
  const sceneArgs = [
    '--scene',
    `docs=${source}`,
    '--scene',
    `one=${join(source, 'a.txt')}`,
  ];

  test('two scenes with a decoder', async () => {
    const out = join(root, 'scenes.html');
    const result = run(['pack', ...sceneArgs, '-o', out, '--codec', 'deflate']);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stderr).toMatch(/codec=deflate format=\w+ entry=\S+ decoder=\d+ scenes: docs=\d+ one=\d+/);
    const html = readFileSync(out, 'utf8');
    expect(html.startsWith('<script>var utfpack=')).toBe(true);
    expect(html.split('var utfpack=').length - 1).toBe(1);
    expect(html).toContain('<script>globalThis.docs=utfpack.unpack("');
    expect(html).toContain('<script>globalThis.one=utfpack.unpack("');
    expect(html.split('<script>').length - 1).toBe(3);
  });

  test('--no-decoder omits the decoder; --emit script; --global; --sync', () => {
    const html = run(['pack', ...sceneArgs, '--no-decoder', '--codec', 'deflate']);
    expect(html.status, html.stderr).toBe(0);
    expect(html.stdout).not.toContain('var utfpack=');
    expect(html.stdout.split('<script>').length - 1).toBe(2);

    const script = run([
      'pack',
      ...sceneArgs,
      '--emit',
      'script',
      '--global',
      'g',
      '--sync',
    ]);
    expect(script.status, script.stderr).toBe(0);
    expect(script.stdout.startsWith('var g=')).toBe(true);
    expect(script.stdout).toContain('\nglobalThis.docs=g.unpackSync("');
    expect(script.stdout).toContain('\nglobalThis.one=g.unpackSync("');
  });

  test('the scene files are the same files as a single pack', async () => {
    const result = run(['pack', ...sceneArgs, '--codec', 'deflate', '--format', 'base64']);
    expect(result.status, result.stderr).toBe(0);
    const single = await pack(expectedRecord(), {
      codec: 'deflate',
      format: 'base64',
    });
    expect(result.stdout).toContain(JSON.stringify(single.string));
  });

  test('scene mode with input paths exits with code 1', () => {
    const result = run(['pack', source, ...sceneArgs]);
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/^utfpack: /);
  });

  test('bad scene arguments exit with code 1', () => {
    for (const args of [
      ['--scene', `a-b=${source}`],
      ['--scene', source],
      ['--scene', `a=${source}`, '--scene', `a=${source}`],
      ['--scene', `a=${join(root, 'missing')}`],
      ['--scene', `a=${source}`, '--emit', 'module'],
      ['--scene', `a=${source}`, '--base', source],
    ]) {
      const result = run(['pack', ...args]);
      expect(result.status, args.join(' ')).toBe(1);
      expect(result.stderr).toMatch(/^utfpack: /);
    }
  });

  test('--no-decoder without --emit script or html exits with code 1', () => {
    const result = run(['pack', join(source, 'a.txt'), '--no-decoder']);
    expect(result.status).toBe(1);
  });

  test('a scene named like a reserved word or like --global exits with code 1', () => {
    for (const bad of ['utfpack', 'class', '__proto__', 'location', 'globalThis']) {
      const result = run(['pack', '--scene', `${bad}=${source}`, '--scene', `b=${source}`]);
      expect(result.status, bad).toBe(1);
      expect(result.stderr, bad).toMatch(
        new RegExp(`^utfpack: scene name is (a reserved name|the same as the decoder global name): ${bad}\n$`),
      );
    }
    const ok = run([
      'pack', '--scene', `utfpack=${source}`, '--scene', `b=${source}`,
      '--global', 'dec', '--codec', 'deflate',
    ]);
    expect(ok.status, ok.stderr).toBe(0);
    expect(ok.stdout).toContain('<script>globalThis.utfpack=dec.unpack("');
    const sameGlobal = run([
      'pack', '--scene', `g=${source}`, '--scene', `b=${source}`, '--global', 'g',
    ]);
    expect(sameGlobal.status).toBe(1);
    expect(sameGlobal.stderr).toContain('same as the decoder global name: g');
  });

  test('an empty scene exits with code 1', () => {
    const empty = join(root, 'empty-scene');
    mkdirSync(empty, { recursive: true });
    const result = run(['pack', '--scene', `a=${source}`, '--scene', `b=${empty}`]);
    expect(result.status).toBe(1);
    expect(result.stderr).toBe('utfpack: empty scene: b\n');
  });

  test('--sync with deflate exits with code 1 before packing', () => {
    const result = run([...['pack'], ...sceneArgs, '--codec', 'deflate', '--sync']);
    expect(result.status).toBe(1);
    expect(result.stderr).toBe('utfpack: --sync needs the lzma codec\n');
  });
});
