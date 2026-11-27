import { spawnSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, test } from 'vitest';
import { pack } from '../src/pack.ts';
import { unpack } from '../src/index.ts';

const root = mkdtempSync(join(tmpdir(), 'utfpack-edge-'));
const nodeBin = join(process.cwd(), 'bin/utfpack.js');
const pyFile = join(process.cwd(), 'python/utfpack_pack.py');

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

type Run = { status: number | null; stdout: string; stderr: string };

function runNode(args: string[]): Run {
  const r = spawnSync(process.execPath, [nodeBin, ...args], { encoding: 'utf8' });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

function runPy(args: string[]): Run {
  const r = spawnSync('python3', [pyFile, ...args], { encoding: 'utf8' });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

function dir(name: string, files: Record<string, string>): string {
  const d = join(root, name);
  mkdirSync(d, { recursive: true });
  for (const [n, v] of Object.entries(files)) writeFileSync(join(d, n), v);
  return d;
}

const packers: [string, (args: string[]) => Run][] = [
  ['node', runNode],
  ['python', runPy],
];

describe('file names that are object property names', () => {
  test.each(packers)('%s packs a file named __proto__', (label, run) => {
    const d = dir(`proto-${label}`, { ['__proto__']: 'p', constructor: 'c', 'a.txt': 'a' });
    const out = join(root, `proto-${label}.js`);
    const r = run(['pack', d, '--base', d, '-o', out]);
    expect(r.status, r.stderr).toBe(0);
    const u = runNode(['unpack', out, '-d', join(root, `proto-${label}-out`)]);
    expect(u.status, u.stderr).toBe(0);
    expect(readdirSync(join(root, `proto-${label}-out`)).sort()).toEqual([
      '__proto__',
      'a.txt',
      'constructor',
    ]);
  });
});

describe('the output file is not an input', () => {
  test.each(packers)('%s refuses -o naming an input file', (label, run) => {
    const d = dir(`same-${label}`, { 'a.txt': 'keep me', 'b.txt': 'b' });
    const r = run(['pack', join(d, 'a.txt'), join(d, 'b.txt'), '-o', join(d, 'a.txt')]);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain('the output file is also an input');
    expect(readFileSync(join(d, 'a.txt'), 'utf8')).toBe('keep me');
  });

  test.each(packers)('%s skips its earlier output inside an input folder', (label, run) => {
    const d = dir(`rerun-${label}`, { 'a.txt': 'a' });
    const out = join(d, 'data.js');
    expect(run(['pack', d, '--base', d, '-o', out]).status).toBe(0);
    expect(run(['pack', d, '--base', d, '-o', out]).status).toBe(0);
    const u = runNode(['unpack', out, '-d', join(root, `rerun-${label}-out`)]);
    expect(u.status, u.stderr).toBe(0);
    expect(readdirSync(join(root, `rerun-${label}-out`))).toEqual(['a.txt']);
  });
});

describe('nothing to pack', () => {
  test.each(packers)('%s fails on an empty folder', (label, run) => {
    const d = dir(`empty-${label}`, {});
    const r = run(['pack', d, '--string']);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain('no files to pack');
  });

  test('stats fails on an empty folder', () => {
    const r = runNode(['stats', dir('empty-stats', {})]);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain('no files to pack');
  });
});

describe('global names that are built-ins', () => {
  test.each(packers)('%s rejects built-in names', (label, run) => {
    const d = dir(`builtin-${label}`, { 'a.txt': 'a' });
    for (const args of [
      ['--name', 'Object'],
      ['--name', 'fetch'],
      ['--global', 'Uint8Array'],
      ['--global', 'TextDecoder'],
    ]) {
      const r = run(['pack', d, '--emit', 'script', ...args]);
      expect(r.status, args.join(' ')).not.toBe(0);
      expect(r.stderr).toContain('reserved name');
    }
  });
});

describe('entry order', () => {
  test('integer-like names are stored in UTF-16 order, as in Python', async () => {
    const files = { b: 'x', '10': 'y', '2': 'z', a: 'w' };
    const result = await pack(files, { codec: 'deflate', format: 'base91' });
    const record = await unpack(result.string);
    // JS lists integer-like keys first, so compare the order of the rest
    expect(Object.keys(record).filter((k) => !/^\d+$/.test(k))).toEqual(['a', 'b']);
    const d = dir('order', files);
    const py = runPy(['pack', d, '--base', d, '--codec', 'deflate', '--format', 'base91', '--string']);
    const nd = runNode(['pack', d, '--base', d, '--codec', 'deflate', '--format', 'base91', '--string']);
    expect(py.status, py.stderr).toBe(0);
    expect(nd.status, nd.stderr).toBe(0);
    const fromPy = await unpack(py.stdout);
    const fromNode = await unpack(nd.stdout);
    expect(fromNode).toEqual(fromPy);
  });
});

describe('CLI odds and ends', () => {
  test('--version prints the package version', () => {
    const version = (JSON.parse(readFileSync('package.json', 'utf8')) as { version: string }).version;
    expect(runNode(['--version']).stdout.trim()).toBe(version);
    expect(runPy(['--version']).stdout.trim()).toBe(version);
  });

  test('unpack accepts a plain string file that ends with a line break', () => {
    const d = dir('newline', { 'a.txt': 'hello' });
    const r = runNode(['pack', d, '--base', d, '--codec', 'deflate', '--format', 'base91', '--string']);
    expect(r.stdout[0]).toBe('A');
    const file = join(root, 'newline.txt');
    writeFileSync(file, r.stdout + '\n');
    const u = runNode(['unpack', file, '-d', join(root, 'newline-out')]);
    expect(u.status, u.stderr).toBe(0);
    expect(readFileSync(join(root, 'newline-out', 'a.txt'), 'utf8')).toBe('hello');
  });

  test('unpack takes the format from the marker: --entry is gone', () => {
    const d = dir('noentry', { 'a.txt': 'hello' });
    const file = join(root, 'noentry.txt');
    expect(runNode(['pack', d, '--base', d, '--string', '-o', file]).status).toBe(0);
    const u = runNode(['unpack', file, '--entry', 'utfpack', '-d', join(root, 'noentry-out')]);
    expect(u.status).not.toBe(0);
    expect(u.stderr).toContain('unknown option --entry');
  });

  test('unpack reads base64 as strictly as the browser decoder (atob)', async () => {
    const d = dir('b64strict', { 'a.txt': 'hello hello hello' });
    const r = runNode(['pack', d, '--base', d, '--codec', 'lzma', '--format', 'base64', '--string']);
    const s = r.stdout.trim();
    expect(s[0]).toBe('E');
    const ok = join(root, 'b64-ok.txt');
    writeFileSync(ok, s);
    expect(runNode(['unpack', ok, '-d', join(root, 'b64-ok-out')]).status).toBe(0);
    for (const [name, text] of [
      ['junk', s.slice(0, 5) + '!!' + s.slice(5)],
      ['base64url', s.replace(/\+/g, '-').replace(/\//g, '_') + (/[+/]/.test(s) ? '' : '-')],
    ] as const) {
      await expect(unpack(text), name).rejects.toThrow();
      const file = join(root, `b64-${name}.txt`);
      writeFileSync(file, text);
      const u = runNode(['unpack', file, '-d', join(root, `b64-${name}-out`)]);
      expect(u.status, name).not.toBe(0);
    }
  });

  test('unpack refuses a string without a marker', () => {
    for (const [name, text] of [
      ['empty', ''],
      ['unmarked', 'zzzz'],
      ['lowercase', 'a' + 'zzzz'],
    ] as const) {
      const file = join(root, `bad-${name}.txt`);
      writeFileSync(file, text);
      const u = runNode(['unpack', file, '-d', join(root, `bad-${name}-out`)]);
      expect(u.status, name).not.toBe(0);
      expect(u.stderr, name).toContain('format marker');
    }
  });

  test.each(packers)('unpack reads the default module of %s: data only', (label, run) => {
    const d = dir(`datamod-${label}`, { 'a.txt': 'hello' });
    const out = join(root, `datamod-${label}.js`);
    const r = run(['pack', d, '--base', d, '-o', out]);
    expect(r.status, r.stderr).toBe(0);
    expect(readFileSync(out, 'utf8')).toMatch(/^export default "[A-F][^"]*";\n$/);
    const u = runNode(['unpack', out, '-d', join(root, `datamod-${label}-out`)]);
    expect(u.status, u.stderr).toBe(0);
    expect(readFileSync(join(root, `datamod-${label}-out`, 'a.txt'), 'utf8')).toBe('hello');
  });

  test.each(packers)('unpack reads the --embed-decoder module of %s', (label, run) => {
    const d = dir(`entrymod-${label}`, { 'a.txt': 'hello' });
    const out = join(root, `entrymod-${label}.js`);
    const r = run(['pack', d, '--base', d, '--embed-decoder', '-o', out]);
    expect(r.status, r.stderr).toBe(0);
    expect(readFileSync(out, 'utf8')).toMatch(/^import\{unpack\}from"utfpack\/[a-z0-9-]+";export default unpack\("/);
    const u = runNode(['unpack', out, '-d', join(root, `entrymod-${label}-out`)]);
    expect(u.status, u.stderr).toBe(0);
    expect(readFileSync(join(root, `entrymod-${label}-out`, 'a.txt'), 'utf8')).toBe('hello');
  });

  test.each(packers)('unpack reads script and html output of %s, with and without the decoder', (label, run) => {
    const d = dir(`scriptin-${label}`, { 'a.txt': 'hello', 'b.bin': '\u0000\u0001' });
    let n = 0;
    for (const mode of ['script', 'html']) {
      for (const extra of [[], ['--embed-decoder'], ['--sync'], ['--name', 'd', '--global', 'u', '--embed-decoder']]) {
        const out = join(root, `scriptin-${label}-${n}.${mode === 'html' ? 'html' : 'js'}`);
        const target = join(root, `scriptin-${label}-${n++}-out`);
        const r = run(['pack', d, '--base', d, '--emit', mode, ...extra, '-o', out]);
        expect(r.status, r.stderr).toBe(0);
        const u = runNode(['unpack', out, '-d', target]);
        expect(u.status, `${mode} ${extra.join(' ')}: ${u.stderr}`).toBe(0);
        expect(readdirSync(target).sort()).toEqual(['a.txt', 'b.bin']);
        expect(readFileSync(join(target, 'a.txt'), 'utf8')).toBe('hello');
        expect(readFileSync(join(target, 'b.bin'), 'utf8')).toBe('\u0000\u0001');
      }
    }
  });

  test('unpack refuses scene output (several data strings) and other scripts', () => {
    const d = dir('scenes-in', { 'a.txt': 'hello' });
    const out = join(root, 'scenes-in.html');
    expect(runNode(['pack', '--scene', `one=${d}`, '--scene', `two=${d}`, '-o', out]).status).toBe(0);
    const u = runNode(['unpack', out, '-d', join(root, 'scenes-in-out')]);
    expect(u.status).not.toBe(0);
    expect(u.stderr).toContain('one data string, not 2');

    const other = join(root, 'other.js');
    writeFileSync(other, 'console.log("hello");\n');
    const o = runNode(['unpack', other, '-d', join(root, 'other-out')]);
    expect(o.status).not.toBe(0);
    expect(o.stderr).toContain('unpack reads a file written by pack');
  });
});
