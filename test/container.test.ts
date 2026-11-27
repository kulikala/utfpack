import fc from 'fast-check';
import { describe, expect, test } from 'vitest';
import { packContainer } from '../src/container-pack.ts';
import { unpackContainer } from '../src/container.ts';

const encoder = new TextEncoder();

const binary = new Uint8Array([0xff, 0xfe, 0x80, 0x00, 0x81]);
const empty = new Uint8Array(0);

describe('container', () => {
  test('mixed text and binary entries', () => {
    const entries = [
      // Multibyte sample: Japanese text with an emoji exercises non-ASCII text handling
      { name: 'readme.txt', data: encoder.encode('こんにちは世界 🙂\n') },
      { name: 'image.bin', data: binary },
      { name: 'data/file.txt', data: encoder.encode('a/b/c') },
      { name: 'empty.txt', data: empty },
    ];
    const packed = packContainer(entries);
    const result = unpackContainer(packed);

    expect(Object.keys(result)).toEqual([
      'readme.txt',
      'image.bin',
      'data/file.txt',
      'empty.txt',
    ]);
    expect(result['readme.txt']).toBe('こんにちは世界 🙂\n');
    expect(result['image.bin']).toEqual(binary);
    expect(result['data/file.txt']).toBe('a/b/c');
    expect(result['empty.txt']).toBe('');
  });

  test('names may contain Japanese, emoji, and slashes', () => {
    const names = [
      // Multibyte sample: Japanese path segments
      '日本語/ファイル.txt',
      'emoji-🙂-name.bin',
      'a/b/c/d.json',
      '../up.txt',
    ];
    const entries = names.map((name, i) => ({
      name,
      data: encoder.encode(`value ${i}`),
    }));
    const result = unpackContainer(packContainer(entries));
    for (let i = 0; i < names.length; i++) {
      expect(result[names[i]!]).toBe(`value ${i}`);
    }
  });

  test('a binary value is returned as a copy, not a view', () => {
    const source = new Uint8Array([0xff, 0x00, 0x01]);
    const packed = packContainer([{ name: 'b', data: source }]);
    const result = unpackContainer(packed);
    const value = result['b'];
    expect(value).toBeInstanceOf(Uint8Array);
    expect(value).toEqual(source);
    source[0] = 0x7f;
    expect(value).toEqual(new Uint8Array([0xff, 0x00, 0x01]));
  });

  test('200 small files', () => {
    const entries = Array.from({ length: 200 }, (_, i) => ({
      name: `file-${i}.txt`,
      data: encoder.encode(`contents ${i}`),
    }));
    const result = unpackContainer(packContainer(entries));
    expect(Object.keys(result)).toHaveLength(200);
    for (let i = 0; i < 200; i++) {
      expect(result[`file-${i}.txt`]).toBe(`contents ${i}`);
    }
  });

  test('duplicate names throw TypeError', () => {
    expect(() =>
      packContainer([
        { name: 'same', data: encoder.encode('a') },
        { name: 'same', data: encoder.encode('b') },
      ]),
    ).toThrow(TypeError);
  });

  test('a BOM at the start of a text entry survives the round trip', () => {
    const text = '\uFEFFhello';
    const result = unpackContainer(
      packContainer([{ name: 'bom.txt', data: encoder.encode(text) }]),
    );
    expect(result['bom.txt']).toBe(text);
  });

  test('__proto__ becomes an own property', () => {
    const result = unpackContainer(
      packContainer([{ name: '__proto__', data: encoder.encode('value') }]),
    );
    expect(Object.prototype.hasOwnProperty.call(result, '__proto__')).toBe(true);
    expect(result['__proto__']).toBe('value');
  });

  test('corrupt inputs throw "utfpack: corrupt data"', () => {
    const corrupt = [
      new Uint8Array([0x80]),
      new Uint8Array([0x05]),
      new Uint8Array([0x01, 0x05, 0x61]),
      new Uint8Array([0x01, 0x01, 0x61, 0x08]),
      new Uint8Array([0x01, 0x01, 0x61, 0x02]),
      new Uint8Array([0x00, 0x00]),
      // a declared length of 2^31 bytes (varint 2^32 = length * 2), longer than the data
      new Uint8Array([0x01, 0x01, 0x61, 0x80, 0x80, 0x80, 0x80, 0x10]),
      // the same name twice
      new Uint8Array([0x02, 0x01, 0x61, 0x00, 0x01, 0x61, 0x00]),
    ];
    for (const input of corrupt) {
      expect(() => unpackContainer(input), Array.from(input).join(',')).toThrow(
        'utfpack: corrupt data',
      );
    }
  });

  test('a text entry or name that is not valid UTF-8 throws', () => {
    // one text entry "a" whose single byte is 0xff
    expect(() => unpackContainer(new Uint8Array([0x01, 0x01, 0x61, 0x03, 0xff]))).toThrow(
      'utfpack: corrupt data',
    );
    // a name with the byte 0xff
    expect(() => unpackContainer(new Uint8Array([0x01, 0x01, 0xff, 0x00]))).toThrow(
      'utfpack: corrupt data',
    );
  });

  test('property: random names and data round trip (0 to 50 entries)', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.tuple(
            fc.stringMatching(/^[A-Za-z0-9/_-]*$/),
            fc.uint8Array({ maxLength: 128 }),
          ),
          { maxLength: 50 },
        ),
        (items) => {
          const entries = items.map(([name, data], index) => ({
            name: `${index}-${name}`,
            data,
          }));
          const result = unpackContainer(packContainer(entries));
          expect(Object.keys(result)).toEqual(entries.map((entry) => entry.name));
          for (const entry of entries) {
            const value = result[entry.name]!;
            if (typeof value === 'string') {
              expect(encoder.encode(value)).toEqual(entry.data);
            } else {
              expect(value).toEqual(entry.data);
            }
          }
        },
      ),
      { numRuns: 100 },
    );
  });
});

