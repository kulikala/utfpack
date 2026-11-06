import { describe, expect, test } from 'vitest';
import { pack } from '../src/pack.ts';
import type { RealCodec, RealFormat } from '../src/pack.ts';
import { unpack as deflateBase91 } from '../src/index.ts';
import { unpack as deflateBase64 } from '../src/base64.ts';
import { unpack as deflateDense } from '../src/dense.ts';
import {
  unpack as lzmaBase91,
  unpackSync as lzmaBase91Sync,
} from '../src/lzma-entry.ts';
import {
  unpack as lzmaBase64,
  unpackSync as lzmaBase64Sync,
} from '../src/lzma-base64.ts';
import {
  unpack as lzmaDense,
  unpackSync as lzmaDenseSync,
} from '../src/lzma-dense.ts';
import type { Unpacked } from '../src/container.ts';

type Unpack = (s: string) => Promise<Unpacked>;
type UnpackSync = (s: string) => Unpacked;

const codecs: RealCodec[] = ['deflate', 'lzma'];
const formats: RealFormat[] = ['base91', 'base64', 'dense'];

const asyncEntries: Record<string, Unpack> = {
  'deflate/base91': deflateBase91,
  'deflate/base64': deflateBase64,
  'deflate/dense': deflateDense,
  'lzma/base91': lzmaBase91,
  'lzma/base64': lzmaBase64,
  'lzma/dense': lzmaDense,
};

const syncEntries: Partial<Record<string, UnpackSync>> = {
  'lzma/base91': lzmaBase91Sync,
  'lzma/base64': lzmaBase64Sync,
  'lzma/dense': lzmaDenseSync,
};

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

function files(): Record<string, string | Uint8Array> {
  return {
    'hello.txt': 'こんにちは世界 🙂\n',
    'nested/name with space.json': '{"a":1,"b":[true,null]}',
    'empty.txt': '',
    'image.bin': new Uint8Array([0xff, 0xfe, 0x80, 0x00, 0x81, 0x82]),
  };
}

function expectUnpacked(got: Unpacked, expected: Record<string, string | Uint8Array>): void {
  expect(Object.keys(got).sort()).toEqual(Object.keys(expected).sort());
  for (const [name, value] of Object.entries(expected)) {
    if (typeof value === 'string') {
      expect(got[name], name).toBe(value);
    } else {
      expect(got[name], name).toEqual(value);
    }
  }
}

describe('pack: fixed codec and format', () => {
  for (const codec of codecs) {
    for (const format of formats) {
      const key = `${codec}/${format}`;
      test(key, async () => {
        const source = files();
        const result = await pack(source, { codec, format });
        expect(result.codec).toBe(codec);
        expect(result.format).toBe(format);
        expect(result.entry).toBe(
          codec === 'deflate'
            ? format === 'base91'
              ? 'utfpack'
              : `utfpack/${format}`
            : format === 'base91'
              ? 'utfpack/lzma'
              : `utfpack/lzma-${format}`,
        );
        expect(result.module.startsWith('import{unpack}from"')).toBe(true);
        expect(result.module).toContain(`from"${result.entry}"`);
        expectUnpacked(await asyncEntries[key]!(result.string), source);

        const sync = syncEntries[key];
        if (sync !== undefined) {
          expectUnpacked(sync(result.string), source);
        }
      });
    }
  }
});

describe('pack: automatic choice', () => {
  test('about 200 KB of Japanese text chooses lzma', async () => {
    const rnd = mulberry32(0x51ed270b);
    const words = [
      '吾輩',
      '猫',
      '名前',
      'まだ',
      '無い',
      'どこ',
      '生まれ',
      '記憶',
      'する',
      'こと',
      'ある',
      '日本',
      '東京',
      '学生',
      '先生',
      '人間',
      '話',
      '見る',
      '思う',
      '言う',
      '今日',
      '明日',
      '世界',
      '時間',
    ];
    const parts: string[] = [];
    let size = 0;
    while (size < 200 * 1024) {
      const word = words[Math.floor(rnd() * words.length)]!;
      parts.push(word);
      size += Buffer.byteLength(word, 'utf8');
    }
    const result = await pack({ 'large.txt': parts.join('') });
    expect(result.codec).toBe('lzma');
  });

  test('about 1 KB requests deflate', async () => {
    const text = 'The quick brown fox jumps over the lazy dog. '.repeat(24);
    const result = await pack({ 'small.txt': text });
    expect(result.codec).toBe('deflate');
  });

  test('gzip serving with utf8 does not choose dense', async () => {
    const text = 'hello world '.repeat(1000);
    const result = await pack(
      { 'a.txt': text },
      { served: 'gzip', utf8: true },
    );
    expect(result.format).not.toBe('dense');
  });
});
