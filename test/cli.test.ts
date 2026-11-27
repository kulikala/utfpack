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
// Multibyte sample: Japanese text with an emoji exercises non-ASCII text handling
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
    '--string, then unpack reads the marker',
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
      expect(readFileSync(stringPath, 'utf8')[0]).toBe('B');

      const unpacked = run([
        'unpack',
        stringPath,
        '-d',
        outDir,
      ]);
      expect(unpacked.status, unpacked.stderr).toBe(0);
      expectTree(outDir);
    },
  );

  test(
    'the --embed-decoder module imports from the package entry',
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
        '--embed-decoder',
      ]);
      expect(packed.status, packed.stderr).toBe(0);
      expect(readFileSync(modulePath, 'utf8')).toContain('from"utfpack/lzma"');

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
    'the default module exports the string; the universal decoder unpacks it',
    { timeout: 120_000 },
    async () => {
      for (const codec of codecs) {
        for (const format of formats) {
          const dataPath = join(root, `data-${codec}-${format}.mjs`);
          const packed = run([
            'pack', source, '--base', source, '-o', dataPath, '--codec', codec, '--format', format,
          ]);
          expect(packed.status, packed.stderr).toBe(0);
          const pagePath = join(root, `page-${codec}-${format}.mjs`);
          writeFileSync(
            pagePath,
            `import { unpack } from 'utfpack';\nimport data from ${JSON.stringify(pathToFileURL(dataPath).href)};\nexport default await unpack(data);\n`,
          );
          const got = ((await import(pathToFileURL(pagePath).href)) as {
            default: Record<string, string | Uint8Array>;
          }).default;
          const expected = expectedRecord();
          expect(Object.keys(got).sort()).toEqual(Object.keys(expected).sort());
          for (const [name, value] of Object.entries(expected)) {
            if (typeof value === 'string') expect(got[name], name).toBe(value);
            else expect(got[name], name).toEqual(value);
          }
        }
      }
    },
  );

  test(
    'stats lists six candidates and an as-is row',
    { timeout: 120_000 },
    () => {
      const result = run(['stats', source, '--base', source]);
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout.split('\n')[0]).toBe(
        '| Candidate | String bytes | Decoder | Total | Total, non-ASCII escaped |',
      );
      expect(result.stdout).not.toMatch(/gzip|brotli/i);
      const candidateLines = result.stdout
        .split('\n')
        .filter((line) => /^\| (deflate|lzma)\//.test(line));
      expect(candidateLines).toHaveLength(6);
      expect(result.stdout).toMatch(/^\| as-is \| n\/a \| - \| n\/a \| n\/a \|$/m);
      for (const line of candidateLines) {
        const cells = line.split('|').map((cell) => cell.trim());
        const [, label, string, decoder, total, escaped] = cells;
        expect(Number(string) + Number(decoder), label).toBe(Number(total));
        expect(escaped, label).toBe(label!.endsWith('/dense') ? '-' : total);
      }
      expect(candidateLines[0]).toMatch(/^\| deflate\/base91 \| \d+ \| \d+ \| \d+ \| \d+ \|$/);
      const text = join(root, 'stats-text');
      mkdirSync(text, { recursive: true });
      writeFileSync(join(text, 'a.txt'), 'hello '.repeat(200));
      const textResult = run(['stats', text, '--base', text]);
      expect(textResult.status, textResult.stderr).toBe(0);
      expect(textResult.stdout).toMatch(/^\| as-is \| (\d+) \| - \| \1 \| \d+ \|$/m);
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
  'utfpack/base91',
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

  test('--help prints the usage of all commands', () => {
    for (const args of [['--help'], ['-h'], []]) {
      const result = spawnSync(process.execPath, [bin, ...args], { encoding: 'utf8' });
      expect(result.status).toBe(0);
      expect(result.stdout.startsWith('usage:')).toBe(true);
      for (const command of ['pack', 'decoder', 'sri', 'unpack', 'stats', 'skill']) {
        expect(result.stdout).toContain(`utfpack ${command} `);
      }
      expect(result.stdout).toContain('utfpack <command> --help');
    }
  });

  test('--help after a command lists each of its options', () => {
    const options: Record<string, string[]> = {
      pack: [
        '<paths…>', '-o <file>', '--base <dir>', '--codec <name>', '--format <name>', '--ascii',
        '--emit <mode>', '--string', '--name <ident>', '--global <ident>', '--sync',
        '--embed-decoder', '--csp', '--scene <name>=<path>',
      ],
      decoder: ['--entry <entry>', '--emit <mode>', '--global <ident>', '-o <file>'],
      sri: ['--entry <entry>', '--kind <kind>'],
      unpack: ['<file>', '-d <dir>'],
      stats: ['<paths…>', '--base <dir>'],
      skill: ['--dir <skills dir>'],
    };
    for (const [command, names] of Object.entries(options)) {
      for (const flag of ['--help', '-h']) {
        for (const args of [[command, flag], [command, 'x', flag]]) {
          const result = spawnSync(process.execPath, [bin, ...args], { encoding: 'utf8' });
          expect(result.status).toBe(0);
          expect(result.stdout.startsWith('usage:\n  utfpack ' + command + ' ')).toBe(true);
          for (const name of names) {
            const line = result.stdout.split('\n').find((l) => l.startsWith('  ' + name + ' '));
            expect(line, `${command}: ${name}`).toBeDefined();
            expect(line!.slice(2 + name.length).trim().length).toBeGreaterThan(10);
          }
          for (const line of result.stdout.split('\n')) expect(line.length).toBeLessThanOrEqual(100);
          expect(result.stdout).not.toMatch(/gzip|brotli|CDN|https?:/i);
        }
      }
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

  test('--emit script and html with --embed-decoder: the decoder comes first, then the data', async () => {
    const script = run(['pack', file, '--emit', 'script', '--codec', 'deflate', '--embed-decoder']);
    expect(script.status, script.stderr).toBe(0);
    const entry = /entry=(\S+)/.exec(script.stderr)![1]!;
    const decoder = await decoderScript(entry);
    expect(script.stdout.startsWith('var utfpack=')).toBe(true);
    expect(script.stdout).toMatch(
      new RegExp(
        `^${decoder.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\nglobalThis\\.utfpackData=utfpack\\.unpack\\("[^"\\\\\\n]*"\\);\\n$`,
      ),
    );

    const html = run(['pack', file, '--emit', 'html', '--codec', 'deflate', '--embed-decoder']);
    expect(html.status, html.stderr).toBe(0);
    expect(html.stdout.startsWith('<script>var utfpack=')).toBe(true);
    const data = script.stdout.slice(decoder.length + 1);
    expect(html.stdout).toBe(
      `<script>${decoder}</script>\n<script>${data.slice(0, -1)}</script>\n`,
    );
  });

  test('script and html are data only by default; --no-decoder, --served and --cdn are gone', () => {
    const script = run(['pack', file, '--emit', 'script', '--codec', 'deflate']);
    expect(script.status, script.stderr).toBe(0);
    expect(script.stdout).toMatch(
      /^globalThis\.utfpackData=utfpack\.unpack\("[A-C][^"\\\n]*"\);\n$/,
    );
    const html = run(['pack', file, '--emit', 'html', '--codec', 'deflate']);
    expect(html.status, html.stderr).toBe(0);
    expect(html.stdout).toBe(`<script>${script.stdout.slice(0, -1)}</script>\n`);

    for (const [option, ...value] of [
      ['--no-decoder'],
      ['--served', 'gzip'],
      ['--cdn', 'https://example.com/utfpack'],
    ]) {
      const bad = run(['pack', file, '--emit', 'html', option!, ...value]);
      expect(bad.status, option).toBe(1);
      expect(bad.stdout, option).toBe('');
      expect(bad.stderr, option).toBe(`utfpack: unknown option ${option}\n`);
    }
    const cdn = run(['cdn', '--entry', 'utfpack']);
    expect(cdn.status).toBe(1);
    expect(cdn.stderr).toBe('utfpack: unknown command: cdn\n');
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
      '--embed-decoder',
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
      'pack', file, '--emit', 'html', '--name', 'x', '--global', 'x', '--embed-decoder',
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

  test('two scenes with an embedded decoder', async () => {
    const out = join(root, 'scenes.html');
    const result = run(['pack', ...sceneArgs, '-o', out, '--codec', 'deflate', '--embed-decoder']);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stderr).toMatch(/codec=deflate format=\w+ entry=\S+ decoder=\d+ scenes: docs=\d+ one=\d+/);
    const html = readFileSync(out, 'utf8');
    expect(html.startsWith('<script>var utfpack=')).toBe(true);
    expect(html.split('var utfpack=').length - 1).toBe(1);
    expect(html).toContain('<script>globalThis.docs=utfpack.unpack("');
    expect(html).toContain('<script>globalThis.one=utfpack.unpack("');
    expect(html.split('<script>').length - 1).toBe(3);
  });

  test('scenes are data only by default; --emit script; --global; --sync', () => {
    const html = run(['pack', ...sceneArgs, '--codec', 'deflate']);
    expect(html.status, html.stderr).toBe(0);
    expect(html.stdout).not.toContain('var utfpack=');
    expect(html.stdout).not.toContain('<script src=');
    expect(html.stdout.split('<script>').length - 1).toBe(2);

    const script = run([
      'pack',
      ...sceneArgs,
      '--emit',
      'script',
      '--global',
      'g',
      '--sync',
      '--embed-decoder',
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
      '--global', 'dec', '--codec', 'deflate', '--embed-decoder',
    ]);
    expect(ok.status, ok.stderr).toBe(0);
    expect(ok.stdout).toContain('<script>globalThis.utfpack=dec.unpack("');
    const sameGlobal = run([
      'pack', '--scene', `g=${source}`, '--scene', `b=${source}`, '--global', 'g', '--embed-decoder',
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

describe('CLI defaults: data only, dense allowed', () => {
  const file = join(source, 'a.txt');

  test('pack writes a module that exports the string: no import, no URL', () => {
    const r = run(['pack', file]);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toMatch(/^export default "[A-F][^"]*";\n$/s);
    expect(r.stdout).not.toContain('import');
    expect(r.stdout).not.toContain('://');
  });

  test('--embed-decoder writes a module that imports the package entry of the format', () => {
    const fixed = ['--codec', 'deflate', '--format', 'base64'];
    const embed = run(['pack', file, '--embed-decoder', ...fixed]);
    expect(embed.status, embed.stderr).toBe(0);
    const string = run(['pack', file, '--string', ...fixed]).stdout;
    expect(string[0]).toBe('B');
    expect(embed.stdout).toBe(
      `import{unpack}from"utfpack/base64";export default unpack(${JSON.stringify(string)});\n`,
    );
    expect(run(['pack', file, ...fixed]).stdout).toBe(
      `export default ${JSON.stringify(string)};\n`,
    );
  });

  test('--embed-decoder counts the decoder when choosing', () => {
    const dir = join(root, 'records');
    mkdirSync(dir, { recursive: true });
    const rows = [];
    let x = 7;
    for (let i = 0; i < 100; i++) {
      x = (x * 1103515245 + 12345) & 0x7fffffff;
      rows.push({ id: i, name: `user${x % 500}`, email: `user${x % 500}@example.com`, score: (x >> 8) % 100 });
    }
    writeFileSync(join(dir, 'a.json'), JSON.stringify(rows, null, 1));
    for (const emit of ['module', 'html']) {
      const plain = run(['pack', dir, '--emit', emit]);
      expect(plain.status, plain.stderr).toBe(0);
      expect(plain.stderr, emit).toMatch(/codec=lzma /);
      const embed = run(['pack', dir, '--emit', emit, '--embed-decoder']);
      expect(embed.status, embed.stderr).toBe(0);
      expect(embed.stderr, emit).toMatch(/codec=deflate /);
    }
  }, 120_000);

  test('--emit html holds only the data script: no script src, no inline decoder', () => {
    const r = run(['pack', file, '--emit', 'html']);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toMatch(/^<script>globalThis\.utfpackData=utfpack\.unpack\("[A-F].*"\);<\/script>\n$/s);
    expect(r.stdout).not.toContain('<script src=');
    expect(r.stdout).not.toContain('var utfpack=');
  });

  test('--emit script holds only the data script', () => {
    const r = run(['pack', file, '--emit', 'script', '--codec', 'deflate']);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toMatch(/^globalThis\.utfpackData=utfpack\.unpack\("[^"\\\n]*"\);\n$/);
  });

  test('scene mode prints decoder=0 by default and the decoder size with --embed-decoder', () => {
    const scenes = ['--scene', `one=${file}`, '--codec', 'deflate'];
    const plain = run(['pack', ...scenes]);
    expect(plain.status, plain.stderr).toBe(0);
    expect(plain.stderr).toMatch(/decoder=0 /);
    expect(plain.stdout.startsWith('<script>globalThis.one=utfpack.unpack(')).toBe(true);
    expect(plain.stdout).not.toContain('<script src=');
    const embed = run(['pack', ...scenes, '--embed-decoder']);
    expect(embed.status, embed.stderr).toBe(0);
    expect(embed.stderr).toMatch(/decoder=[1-9]\d* /);
    expect(embed.stdout.startsWith('<script>var utfpack=')).toBe(true);
  });

  test('--global names the decoder the page defines; with --embed-decoder it renames the inline one', () => {
    const dflt = run(['pack', file, '--emit', 'html', '--global', 'x']);
    expect(dflt.status, dflt.stderr).toBe(0);
    expect(dflt.stdout).toMatch(/^<script>globalThis\.utfpackData=x\.unpack\(.*\);<\/script>\n$/s);
    expect(dflt.stdout).not.toContain('<script src=');
    expect(dflt.stdout).not.toContain('var x=');
    const embed = run(['pack', file, '--emit', 'html', '--global', 'x', '--embed-decoder']);
    expect(embed.status, embed.stderr).toBe(0);
    expect(embed.stdout.startsWith('<script>var x=')).toBe(true);
    const script = run(['pack', file, '--emit', 'script', '--global', 'x']);
    expect(script.status, script.stderr).toBe(0);
    expect(script.stdout).toContain('x.unpack(');
  });

  test('--csp prints one sha256 per inline script and needs --emit html', () => {
    const plain = run(['pack', file, '--emit', 'html', '--csp']);
    expect(plain.status, plain.stderr).toBe(0);
    const hashes = (text: string): string[] =>
      text.split('\n').filter((line) => line.startsWith("'sha256-"));
    expect(hashes(plain.stderr)).toHaveLength(1);
    const embed = run(['pack', file, '--emit', 'html', '--csp', '--embed-decoder']);
    expect(embed.status, embed.stderr).toBe(0);
    expect(hashes(embed.stderr)).toHaveLength(2);
    for (const emit of ['module', 'string', 'script']) {
      const bad = run(['pack', file, '--emit', emit, '--csp']);
      expect(bad.status, emit).toBe(1);
      expect(bad.stderr, emit).toBe(`utfpack: --csp needs --emit html, not ${emit}\n`);
    }
  });

  test('--ascii with --format dense fails', () => {
    const r = run(['pack', file, '--ascii', '--format', 'dense']);
    expect(r.status).toBe(1);
    expect(r.stdout).toBe('');
    expect(r.stderr).toBe('utfpack: --ascii cannot be combined with --format dense\n');
  });

  test('--ascii keeps dense out of auto selection; the default may choose it', () => {
    const big = join(root, 'big-japanese');
    mkdirSync(big, { recursive: true });
    const rnd = mulberry32(0x51ed270b);
    // Multibyte sample: Japanese words (3-byte UTF-8) so the generated text exercises non-ASCII encoding
    const words = ['吾輩', '猫', '名前', 'まだ', '無い', 'どこ', '生まれ', '記憶', 'する', 'こと', 'ある', '日本', '東京', '学生', '先生', '人間'];
    let text = '';
    while (Buffer.byteLength(text) < 240 * 1024) text += words[Math.floor(rnd() * words.length)];
    writeFileSync(join(big, 'big.txt'), text);
    const dflt = run(['pack', big, '--emit', 'string']);
    expect(dflt.status, dflt.stderr).toBe(0);
    expect(dflt.stderr).toMatch(/format=dense /);
    const ascii = run(['pack', big, '--emit', 'string', '--ascii']);
    expect(ascii.status, ascii.stderr).toBe(0);
    expect(ascii.stderr).not.toMatch(/format=dense /);
    expect(/^[\x20-\x7e]*$/.test(ascii.stdout)).toBe(true);
  }, 120_000);

  test('--utf8 is an unknown option', () => {
    const r = run(['pack', file, '--utf8']);
    expect(r.status).toBe(1);
    expect(r.stdout).toBe('');
    expect(r.stderr).toBe('utfpack: unknown option --utf8\n');
  });
});
