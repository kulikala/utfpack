import { describe, expect, test } from 'vitest';
import { transformSync } from 'esbuild';
import { ALPHABET, encode91 } from '../src/base91.ts';
import { encode } from '../src/encode.ts';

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

function bodyLength(code: string): number {
  return Buffer.byteLength(code.endsWith('\n') ? code.slice(0, -1) : code);
}

function evaluateModule(code: string): unknown {
  return new Function(code.replace('export default', 'return'))();
}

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

describe('base91 embedding safety', () => {
  const s = encode91(randomBytes(10 * 1024, 0x12345678));

  test('JSON.stringify leaves the string unchanged', () => {
    expect(JSON.stringify(s)).toBe('"' + s + '"');
  });

  test('double-quoted JavaScript literal', () => {
    expect(new Function('return "' + s + '"')()).toBe(s);
  });

  test('single-quoted JavaScript literal after escaping apostrophes', () => {
    const escaped = s.replace(/'/g, "\\'");
    expect(new Function("return '" + escaped + "'")()).toBe(s);
  });

  test('esbuild minify with the default and utf8 charsets does not grow it', () => {
    const src = 'export default "' + s + '";';
    const srcBytes = Buffer.byteLength(src);
    for (const code of [
      transformSync(src, { minify: true }).code,
      transformSync(src, { minify: true, charset: 'utf8' }).code,
    ]) {
      expect(bodyLength(code)).toBeLessThanOrEqual(srcBytes - 1);
      expect(evaluateModule(code)).toBe(s);
    }
  });
});

describe('other formats do not grow under esbuild', () => {
  test('utf8 output with charset utf8', () => {
    const s = encode(randomBytes(10 * 1024, 0x9e3779b9), { format: 'utf8' });
    const src = 'export default "' + s + '";';
    const code = transformSync(src, { minify: true, charset: 'utf8' }).code;
    expect(Buffer.byteLength(code)).toBeLessThanOrEqual(Buffer.byteLength(src));
  });

  test('base64 output with the default charset', () => {
    const s = encode(randomBytes(10 * 1024, 0xdeadbeef), { format: 'base64' });
    const src = 'export default "' + s + '";';
    const code = transformSync(src, { minify: true }).code;
    expect(Buffer.byteLength(code)).toBeLessThanOrEqual(Buffer.byteLength(src));
  });
});
