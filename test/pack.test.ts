import { describe, expect, test } from 'vitest';
import {
  DECODER_BYTES,
  GLOBAL_DECODER_BYTES,
  emit,
  globalFileOf,
  pack,
  packScenes,
} from '../src/pack.ts';
import type { RealCodec, RealFormat } from '../src/pack.ts';
import { unpack as deflateBase91 } from '../src/base91-entry.ts';
import { unpack as universal } from '../src/index.ts';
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

const byteLength = (s: string): number => new TextEncoder().encode(s).length;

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
    // Multibyte sample: Japanese text with an emoji exercises non-ASCII text handling
    'hello.txt': 'こんにちは世界 🙂\n',
    'nested/name with space.json': '{"a":1,"b":[true,null]}',
    'empty.txt': '',
    'image.bin': new Uint8Array([0xff, 0xfe, 0x80, 0x00, 0x81, 0x82]),
  };
}


function largeJapaneseText(target: number): string {
  const rnd = mulberry32(0x51ed270b);
  const words = [
    // Multibyte sample: Japanese words (3-byte UTF-8) so the generated text exercises non-ASCII encoding
    '吾輩', '猫', '名前', 'まだ', '無い', 'どこ', '生まれ', '記憶',
    'する', 'こと', 'ある', '日本', '東京', '学生', '先生', '人間',
    '話', '見る', '思う', '言う', '今日', '明日', '世界', '時間',
  ];
  const parts: string[] = [];
  let size = 0;
  while (size < target) {
    const word = words[Math.floor(rnd() * words.length)]!;
    parts.push(word);
    size += Buffer.byteLength(word, 'utf8');
  }
  return parts.join('');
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
        const result = await pack(source, { codec, format, embedDecoder: true });
        expect(result.codec).toBe(codec);
        expect(result.format).toBe(format);
        expect(result.entry).toBe(
          codec === 'deflate'
            ? `utfpack/${format}`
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

  test('large text chooses dense by default', async () => {
    const text = largeJapaneseText(240 * 1024);
    const result = await pack({ 'large.txt': text });
    expect(result.format).toBe('dense');
  });

  test('with ascii: true, dense is never chosen for the same text', async () => {
    const text = largeJapaneseText(240 * 1024);
    const result = await pack({ 'large.txt': text }, { ascii: true });
    expect(result.format).not.toBe('dense');
  });

  for (const emitMode of ['module', 'string', 'script', 'html'] as const) {
    test(`emit ${emitMode} with embedDecoder selects by the string plus the decoder`, async () => {
      const files = { 'large.txt': largeJapaneseText(24 * 1024) };
      const table =
        emitMode === 'script' || emitMode === 'html' ? GLOBAL_DECODER_BYTES : DECODER_BYTES;
      const automatic = await pack(files, { embedDecoder: true, emit: emitMode });
      let best: { entry: string; size: number } | undefined;
      for (const codec of codecs) {
        for (const format of formats) {
          const result = await pack(files, { codec, format });
          const size = byteLength(result.string) + table[result.entry]!;
          if (best === undefined || size < best.size) {
            best = { entry: result.entry, size };
          }
        }
      }
      expect(automatic.entry).toBe(best!.entry);
    }, 60_000);
  }

  test('rejects an unknown emit mode', async () => {
    await expect(
      pack({ 'a.txt': 'x' }, { emit: 'xml' as never }),
    ).rejects.toBeInstanceOf(TypeError);
  });

  test('rejects malformed options with TypeError', async () => {
    await expect(
      pack({ 'a.txt': 'x' }, { codec: 'zip' as never }),
    ).rejects.toBeInstanceOf(TypeError);
    await expect(
      pack({ 'a.txt': 'x' }, { format: 'hex' as never }),
    ).rejects.toBeInstanceOf(TypeError);
  });

  test('rejects values that are neither string nor Uint8Array', async () => {
    await expect(
      pack({ 'a.txt': 123 as never }),
    ).rejects.toBeInstanceOf(TypeError);
  });

  test('rejects names that are not well formed', async () => {
    await expect(pack({ '\uD800': 'x' })).rejects.toBeInstanceOf(TypeError);
  });

  test('rejects string data with a lone surrogate', async () => {
    await expect(pack({ 'a.txt': 'x\uD800' })).rejects.toThrow(
      /lone surrogate\): a\.txt/,
    );
    await expect(pack({ 'a.txt': '\uDC00y' })).rejects.toBeInstanceOf(TypeError);
    // a well-formed surrogate pair is fine
    await expect(pack({ 'a.txt': '🙂' })).resolves.toBeDefined();
  });

});

// JSON of about 10 KB: deflate is chosen if the decoder size is counted, lzma if it is not
function jsonRecords(): string {
  const rows = [];
  let x = 7;
  for (let i = 0; i < 100; i++) {
    x = (x * 1103515245 + 12345) & 0x7fffffff;
    const id = x % 500;
    rows.push({
      id: i,
      name: `user${id}`,
      email: `user${id}@example.com`,
      score: (x >> 8) % 100,
      tags: ['a', 'b', 'c'].slice(0, x % 4),
    });
  }
  return JSON.stringify(rows, null, 1);
}

describe('pack defaults: the decoder is not embedded', () => {
  const data = { 'a.json': jsonRecords() };

  test('auto selection compares only the data strings', async () => {
    const result = await pack(data);
    const all = [];
    for (const codec of codecs) {
      for (const format of formats) {
        const one = await pack(data, { codec, format });
        all.push({ entry: one.entry, bytes: byteLength(one.string) });
      }
    }
    const smallest = Math.min(...all.map((c) => c.bytes));
    expect(byteLength(result.string)).toBe(smallest);
    expect(result.codec).toBe('lzma');
  }, 60_000);

  test('embedDecoder: true adds the decoder size and can choose another entry', async () => {
    const plain = await pack(data);
    const embed = await pack(data, { embedDecoder: true });
    expect(embed.codec).toBe('deflate');
    expect(embed.entry).not.toBe(plain.entry);
    // the same pick as comparing string + DECODER_BYTES by hand
    let best: { entry: string; size: number } | undefined;
    for (const codec of codecs) {
      for (const format of formats) {
        const one = await pack(data, { codec, format });
        const size = byteLength(one.string) + DECODER_BYTES[one.entry]!;
        if (best === undefined || size < best.size) best = { entry: one.entry, size };
      }
    }
    expect(embed.entry).toBe(best!.entry);
  }, 60_000);

  test('emit html and script count GLOBAL_DECODER_BYTES only with embedDecoder', async () => {
    for (const mode of ['html', 'script'] as const) {
      const plain = await pack(data, { emit: mode });
      expect(plain.codec, mode).toBe('lzma');
      const embed = await pack(data, { emit: mode, embedDecoder: true });
      expect(embed.codec, mode).toBe('deflate');
      expect(GLOBAL_DECODER_BYTES[embed.entry]).toBeGreaterThan(0);
    }
  }, 60_000);

  test('packScenes: only the strings count by default, the decoder with embedDecoder', async () => {
    const scenes = { one: data };
    expect((await packScenes(scenes)).codec).toBe('lzma');
    expect((await packScenes(scenes, { embedDecoder: true })).codec).toBe('deflate');
  }, 60_000);

  test('result.module is data only; with embedDecoder it imports the package entry', async () => {
    for (const codec of codecs) {
      for (const format of formats) {
        const key = `${codec}/${format}`;
        const plain = await pack(files(), { codec, format });
        expect(plain.module, key).toBe(`export default ${JSON.stringify(plain.string)};\n`);
        expect(plain.module, key).not.toContain('import');
        expect(await emit(plain, 'module'), key).toBe(plain.module);
        const embed = await pack(files(), { codec, format, embedDecoder: true });
        expect(embed.string, key).toBe(plain.string);
        expect(embed.module, key).toBe(
          `import{unpack}from"${embed.entry}";export default unpack(${JSON.stringify(embed.string)});\n`,
        );
        expect(await emit(plain, 'module', { embedDecoder: true }), key).toBe(embed.module);
      }
    }
  }, 60_000);

  test('the default module evaluates to the string, which the universal decoder unpacks', async () => {
    const result = await pack(files());
    const url = `data:text/javascript;base64,${Buffer.from(result.module, 'utf8').toString('base64')}`;
    const data = ((await import(url)) as { default: string }).default;
    expect(data).toBe(result.string);
    expectUnpacked(await universal(data), files());
  });

  test('embedDecoder must be a boolean', async () => {
    await expect(
      pack({ 'a.txt': 'x' }, { embedDecoder: 'yes' as never }),
    ).rejects.toBeInstanceOf(TypeError);
  });
});

describe('pack defaults: the dense format is a candidate', () => {
  test('the default can choose dense for Japanese text', async () => {
    const text = largeJapaneseText(240 * 1024);
    const result = await pack({ 'large.txt': text });
    expect(result.format).toBe('dense');
    // dense strings leave printable ASCII
    expect(/[^\x20-\x7e]/.test(result.string)).toBe(true);
  }, 60_000);

  test('ascii: true never chooses dense and yields printable ASCII', async () => {
    const text = largeJapaneseText(240 * 1024);
    const result = await pack({ 'large.txt': text }, { ascii: true });
    expect(result.format).not.toBe('dense');
    expect(/[^\x20-\x7e]/.test(result.string)).toBe(false);
    const scenes = await packScenes(
      { a: { 'a.txt': text } },
      { ascii: true },
    );
    expect(scenes.format).not.toBe('dense');
  }, 120_000);

  test('ascii: true with format: dense is a TypeError', async () => {
    await expect(
      pack({ 'a.txt': 'x' }, { ascii: true, format: 'dense' }),
    ).rejects.toBeInstanceOf(TypeError);
    await expect(
      packScenes({ a: { 'a.txt': 'x' } }, { ascii: true, format: 'dense' }),
    ).rejects.toBeInstanceOf(TypeError);
    // ascii: false is the default
    await expect(
      pack({ 'a.txt': 'x' }, { ascii: false, format: 'dense' }),
    ).resolves.toMatchObject({ format: 'dense' });
    await expect(
      pack({ 'a.txt': 'x' }, { ascii: 1 as never }),
    ).rejects.toBeInstanceOf(TypeError);
  });

  test('ascii: true with a fixed codec still picks among base91 and base64', async () => {
    const result = await pack(files(), { ascii: true, codec: 'deflate' });
    expect(['base91', 'base64']).toContain(result.format);
  });
});
