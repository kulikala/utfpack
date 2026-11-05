import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { fileURLToPath } from 'node:url';
import { describe, expect, test } from 'vitest';
import { decodeJSONSync } from '../dist/sync.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const BIN = join(ROOT, 'bin', 'utfpack.js');
const TIMEOUT = 60_000;
const FORMATS = ['base91', 'base64', 'dense'] as const;

interface RunResult {
  status: number | null;
  stdout: Buffer;
  stderr: Buffer;
}

function run(args: string[], input?: string | Uint8Array): RunResult {
  const result = spawnSync(process.execPath, [BIN, ...args], { cwd: ROOT, input });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

describe('CLI', () => {
  test(
    'encode -> decode roundtrip for every format',
    () => {
      const dir = mkdtempSync(join(tmpdir(), 'utfpack-cli-'));
      try {
        const data = randomBytes(64 * 1024);
        const input = join(dir, 'input.bin');
        writeFileSync(input, data);

        for (const format of FORMATS) {
          const encoded = join(dir, `encoded-${format}.txt`);
          const decoded = join(dir, `decoded-${format}.bin`);

          const encodeResult = run(['encode', input, '-o', encoded, '--format', format]);
          expect(encodeResult.status, format).toBe(0);
          expect(encodeResult.stderr.toString(), format).toBe('');

          const decodeResult = run(['decode', encoded, '-o', decoded, '--format', format]);
          expect(decodeResult.status, format).toBe(0);
          expect(decodeResult.stderr.toString(), format).toBe('');
          expect(readFileSync(decoded).equals(data), format).toBe(true);
        }
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
    TIMEOUT,
  );

  test(
    '--module output starts with export default and decodes',
    () => {
      const dir = mkdtempSync(join(tmpdir(), 'utfpack-cli-'));
      try {
        const data = randomBytes(64 * 1024);
        const input = join(dir, 'input.bin');
        writeFileSync(input, data);

        for (const format of FORMATS) {
          const encoded = join(dir, `module-${format}.txt`);
          const decoded = join(dir, `module-decoded-${format}.bin`);

          const encodeResult = run([
            'encode',
            input,
            '-o',
            encoded,
            '--format',
            format,
            '--module',
          ]);
          expect(encodeResult.status, format).toBe(0);

          const text = readFileSync(encoded, 'utf8');
          expect(text.startsWith('export default "'), format).toBe(true);
          expect(text.endsWith('";\n'), format).toBe(true);

          const decodeResult = run(['decode', encoded, '-o', decoded, '--format', format]);
          expect(decodeResult.status, format).toBe(0);
          expect(readFileSync(decoded).equals(data), format).toBe(true);
        }
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
    TIMEOUT,
  );

  test(
    'JSON --module .mjs imports and decodeJSONSync restores the value',
    async () => {
      const dir = mkdtempSync(join(tmpdir(), 'utfpack-cli-'));
      try {
        const value = {
          greeting: 'こんにちは世界',
          items: [1, 2, 3],
          nested: { ok: true, note: '日本語のテキスト' },
        };
        const input = join(dir, 'input.json');
        const encoded = join(dir, 'output.mjs');
        writeFileSync(input, JSON.stringify(value), 'utf8');

        const encodeResult = run([
          'encode',
          input,
          '-o',
          encoded,
          '--format',
          'base91',
          '--module',
        ]);
        expect(encodeResult.status).toBe(0);
        expect(encodeResult.stderr.toString()).toBe('');

        const mod = await import(pathToFileURL(encoded).href + `?t=${Date.now()}`);
        expect(decodeJSONSync(mod.default)).toEqual(value);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
    TIMEOUT,
  );

  test(
    'stats prints rows for all four formats',
    () => {
      const dir = mkdtempSync(join(tmpdir(), 'utfpack-cli-'));
      try {
        const input = join(dir, 'input.bin');
        writeFileSync(input, randomBytes(8 * 1024));

        const result = run(['stats', input]);
        expect(result.status).toBe(0);
        expect(result.stderr.toString()).toBe('');
        const output = result.stdout.toString();
        expect(output).toContain('input: 8192 bytes');
        expect(output).toContain('deflated (level 9): ');
        expect(output).toContain('string bytes (UTF-8)');
        expect(output).toContain('vs input');
        expect(output).toContain('vs deflated');
        expect(output).toContain('base64');
        expect(output).toContain('base91');
        expect(output).toContain('dense');
        expect(output).toContain('base122');
        expect(output).toContain('deflate:');
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
    TIMEOUT,
  );

  test(
    'decode removes trailing LF and CRLF',
    () => {
      const dir = mkdtempSync(join(tmpdir(), 'utfpack-cli-'));
      try {
        const data = randomBytes(1024);
        const input = join(dir, 'input.bin');
        writeFileSync(input, data);
        for (const eol of ['\n', '\r\n']) {
          const encoded = join(dir, 'encoded.txt');
          const decodeResult = run(['encode', input, '-o', encoded, '--format', 'base91']);
          expect(decodeResult.status).toBe(0);
          writeFileSync(encoded, readFileSync(encoded, 'utf8') + eol, 'utf8');
          const decoded = join(dir, 'decoded.bin');
          const result = run(['decode', encoded, '-o', decoded, '--format', 'base91']);
          expect(result.status, eol).toBe(0);
          expect(readFileSync(decoded).equals(data), eol).toBe(true);
        }
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
    TIMEOUT,
  );

  test(
    'dense --module roundtrip',
    () => {
      const dir = mkdtempSync(join(tmpdir(), 'utfpack-cli-'));
      try {
        const data = randomBytes(16 * 1024);
        const input = join(dir, 'input.bin');
        const encoded = join(dir, 'encoded.mjs');
        const decoded = join(dir, 'decoded.bin');
        writeFileSync(input, data);

        const encodeResult = run([
          'encode',
          input,
          '-o',
          encoded,
          '--format=dense',
          '--level=6',
          '--module',
        ]);
        expect(encodeResult.status).toBe(0);
        expect(encodeResult.stderr.toString()).toBe('');
        const text = readFileSync(encoded, 'utf8');
        expect(text.startsWith('export default "')).toBe(true);
        expect(text.endsWith('";\n')).toBe(true);

        const decodeResult = run(['decode', encoded, '-o', decoded, '--format', 'dense']);
        expect(decodeResult.status).toBe(0);
        expect(readFileSync(decoded).equals(data)).toBe(true);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
    TIMEOUT,
  );

  test(
    'stdin input with - encodes and decodes',
    () => {
      const data = randomBytes(4096);
      const encoded = run(['encode', '-', '--format=dense', '--level=6'], data);
      expect(encoded.status).toBe(0);
      expect(encoded.stderr.toString()).toBe('');
      expect(encoded.stdout.length).toBeGreaterThan(0);

      const decoded = run(['decode', '-', '--format', 'dense'], encoded.stdout);
      expect(decoded.status).toBe(0);
      expect(decoded.stderr.toString()).toBe('');
      expect(decoded.stdout.equals(data)).toBe(true);
    },
    TIMEOUT,
  );

  test(
    'missing input file exits with code 1 and a single utfpack line',
    () => {
      const dir = mkdtempSync(join(tmpdir(), 'utfpack-cli-'));
      try {
        const result = run(['encode', join(dir, 'missing.bin')]);
        expect(result.status).toBe(1);
        const stderr = result.stderr.toString();
        expect(stderr.startsWith('utfpack: ')).toBe(true);
        expect(stderr.trimEnd().split('\n')).toHaveLength(1);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
    TIMEOUT,
  );

  test(
    'unknown subcommand exits with code 1',
    () => {
      const result = run(['nonsense']);
      expect(result.status).toBe(1);
      expect(result.stderr.length).toBeGreaterThan(0);
    },
    TIMEOUT,
  );
});
