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
import { pack } from '../src/pack.ts';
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
      expect(result.stdout).toMatch(/^\| as-is \|/m);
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
