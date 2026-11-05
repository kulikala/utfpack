import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, test } from 'vitest';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const BIN = join(ROOT, 'bin', 'utfpack.js');

function run(args: string[]): { status: number | null; stdout: Buffer; stderr: Buffer } {
  const result = spawnSync(process.execPath, [BIN, ...args], { cwd: ROOT });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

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

function fixture(): { dir: string; input: string; data: Buffer } {
  const dir = mkdtempSync(join(tmpdir(), 'utfpack-cli-'));
  const rnd = mulberry32(0x12345678);
  const data = Buffer.alloc(64 * 1024);
  for (let i = 0; i < data.length; i++) data[i] = Math.floor(rnd() * 256);
  const input = join(dir, 'input.bin');
  writeFileSync(input, data);
  return { dir, input, data };
}

describe('CLI', () => {
  for (const profile of ['chars', 'bytes'] as const) {
    for (const noCompress of [false, true]) {
      test(
        `${profile}: encode -> UTF-8 file -> decode roundtrip (no-compress ${noCompress})`,
        () => {
          const { dir, input, data } = fixture();
          try {
            const encoded = join(dir, `${profile}-${noCompress}.txt`);
            const decoded = join(dir, `${profile}-${noCompress}.bin`);
            const encodeArgs = ['encode', input, '-o', encoded, '--profile', profile];
            if (noCompress) encodeArgs.push('--no-compress');

            const encodeResult = run(encodeArgs);
            expect(encodeResult.status).toBe(0);
            expect(encodeResult.stderr.toString()).toBe('');

            const text = readFileSync(encoded, 'utf8');
            expect(text.length).toBeGreaterThan(0);
            expect(readFileSync(encoded).length).toBeGreaterThan(0);

            const decodeResult = run(['decode', encoded, '-o', decoded, '--profile', profile]);
            expect(decodeResult.status).toBe(0);
            expect(decodeResult.stderr.toString()).toBe('');
            expect(readFileSync(decoded).equals(data)).toBe(true);
          } finally {
            rmSync(dir, { recursive: true, force: true });
          }
        },
        60_000,
      );
    }
  }

  test(
    'stats prints base64, base122, utfpack chars and utfpack bytes rows',
    () => {
      const { dir, input } = fixture();
      try {
        const result = run(['stats', input]);
        expect(result.status).toBe(0);
        const output = result.stdout.toString();
        expect(output).toContain('base64');
        expect(output).toContain('base122');
        expect(output).toContain('utfpack chars');
        expect(output).toContain('utfpack bytes');
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
    60_000,
  );

  test(
    'unknown subcommand exits with code 1',
    () => {
      const result = run(['nonsense']);
      expect(result.status).toBe(1);
      expect(result.stderr.length).toBeGreaterThan(0);
    },
    60_000,
  );
});
