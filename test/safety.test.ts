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

  test('esbuild keeps the same constant byte delta for both charsets', () => {
    const src = 'export default "' + s + '";';
    const srcBytes = Buffer.byteLength(src, 'utf8');
    const defaultCode = transformSync(src, { minify: true }).code;
    const utf8Code = transformSync(src, { minify: true, charset: 'utf8' }).code;
    const defaultDelta = Buffer.byteLength(defaultCode, 'utf8') - srcBytes;
    const utf8Delta = Buffer.byteLength(utf8Code, 'utf8') - srcBytes;
    expect(utf8Delta).toBe(defaultDelta);
    expect(evaluateModule(defaultCode)).toBe(s);
    expect(evaluateModule(utf8Code)).toBe(s);
  });
});

describe('dense embedding safety', () => {
  const s = encode(randomBytes(10 * 1024, 0x9e3779b9), { format: 'dense' });

  test('JSON.stringify leaves the string unchanged', () => {
    expect(JSON.stringify(s)).toBe('"' + s + '"');
  });

  test('double-quoted JavaScript literal', () => {
    expect(new Function('return "' + s + '"')()).toBe(s);
  });

  test('esbuild output with charset utf8 evaluates to the same string', () => {
    const src = 'export default "' + s + '";';
    const code = transformSync(src, { minify: true, charset: 'utf8' }).code;
    expect(evaluateModule(code)).toBe(s);
  });
});

describe('other formats do not grow under esbuild', () => {
  test('dense output with charset utf8', () => {
    const s = encode(randomBytes(10 * 1024, 0x9e3779b9), { format: 'dense' });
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

  test('encode rejects unknown formats and levels', () => {
    const data = new Uint8Array([1, 2, 3]);
    expect(() => encode(data, { format: 'nope' as never })).toThrow(TypeError);
    for (const level of [0, 10, 1.5, NaN]) {
      expect(() => encode(data, { level })).toThrow(RangeError);
    }
  });
});
