import { beforeAll, describe, expect, test } from 'vitest';
import { transformSync } from 'esbuild';
import { ALPHABET } from '../src/base91.ts';
import { pack } from '../src/pack.ts';
import type { RealFormat } from '../src/pack.ts';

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

function randomBytes(n: number, seed: number): Uint8Array {
  const rnd = mulberry32(seed);
  const out = new Uint8Array(n);
  for (let i = 0; i < n; i++) out[i] = Math.floor(rnd() * 256);
  return out;
}

function evaluateModule(code: string): unknown {
  return new Function(code.replace('export default', 'return'))();
}

const data = randomBytes(10 * 1024, 0x12345678);
const strings = new Map<RealFormat, string>();

beforeAll(async () => {
  for (const format of ['base91', 'base64', 'dense'] as RealFormat[]) {
    const result = await pack({ 'payload.bin': data }, { codec: 'deflate', format });
    strings.set(format, result.string);
  }
}, 120_000);

describe('base91 alphabet (I-3)', () => {
  test('91 ascending printable ASCII characters', () => {
    expect(ALPHABET).toHaveLength(91);
    expect(new Set(ALPHABET).size).toBe(91);
    const cps = Array.from(ALPHABET, (ch) => ch.codePointAt(0)!);
    for (let i = 1; i < cps.length; i++) {
      expect(cps[i]).toBeGreaterThan(cps[i - 1]);
    }
    for (const cp of cps) {
      expect(cp).toBeGreaterThanOrEqual(0x20);
      expect(cp).toBeLessThanOrEqual(0x7e);
    }
    for (const ch of ['"', '<', '\\', '`']) {
      expect(ALPHABET).not.toContain(ch);
    }
  });
});

describe('packed strings embed safely', () => {
  for (const format of ['base91', 'base64', 'dense'] as RealFormat[]) {
    test(`${format}: quotes, JSON, and JavaScript literals`, () => {
      const s = strings.get(format)!;
      expect(s).not.toContain('"');
      expect(s).not.toContain('\\');
      expect(JSON.stringify(s)).toBe('"' + s + '"');
      expect(new Function('return "' + s + '"')()).toBe(s);
      const escaped = s.replace(/'/g, "\\'");
      expect(new Function("return '" + escaped + "'")()).toBe(s);
    });

    test(`${format}: esbuild keeps the string`, () => {
      const s = strings.get(format)!;
      const src = 'export default "' + s + '";';
      const srcBytes = Buffer.byteLength(src, 'utf8');
      const defaultCode = transformSync(src, { minify: true }).code;
      const utf8Code = transformSync(src, { minify: true, charset: 'utf8' }).code;
      expect(evaluateModule(defaultCode)).toBe(s);
      expect(evaluateModule(utf8Code)).toBe(s);
      expect(Buffer.byteLength(utf8Code, 'utf8')).toBeLessThanOrEqual(srcBytes);
    });
  }

  test('base91: the default and utf8 charsets have the same delta', () => {
    const s = strings.get('base91')!;
    const src = 'export default "' + s + '";';
    const srcBytes = Buffer.byteLength(src, 'utf8');
    const defaultCode = transformSync(src, { minify: true }).code;
    const utf8Code = transformSync(src, { minify: true, charset: 'utf8' }).code;
    const defaultDelta = Buffer.byteLength(defaultCode, 'utf8') - srcBytes;
    const utf8Delta = Buffer.byteLength(utf8Code, 'utf8') - srcBytes;
    expect(utf8Delta).toBe(defaultDelta);
  });

  test('base64 does not grow under the default charset', () => {
    const s = strings.get('base64')!;
    const src = 'export default "' + s + '";';
    const srcBytes = Buffer.byteLength(src, 'utf8');
    const code = transformSync(src, { minify: true }).code;
    expect(Buffer.byteLength(code, 'utf8')).toBeLessThanOrEqual(srcBytes);
  });
});
