import { runInThisContext } from 'node:vm';
import { describe, expect, test } from 'vitest';
import {
  GLOBAL_DECODER_BYTES,
  decoderScript,
  emit,
  emitScenes,
  globalFileOf,
  pack,
  packScenes,
} from '../src/pack.ts';
import type { PackResult, RealCodec, RealFormat } from '../src/pack.ts';

const entries = [
  'utfpack',
  'utfpack/base64',
  'utfpack/dense',
  'utfpack/lzma',
  'utfpack/lzma-base64',
  'utfpack/lzma-dense',
];

const dangerous: [string, (text: string) => boolean][] = [
  ['</script', (t) => t.toLowerCase().includes('</script')],
  ['<!--', (t) => t.includes('<!--')],
  ['<script', (t) => t.toLowerCase().includes('<script')],
  ['NUL', (t) => t.includes('\u0000')],
  ['CR', (t) => t.includes('\r')],
  ['U+2028', (t) => t.includes(' ')],
  ['U+2029', (t) => t.includes(' ')],
  ['eval(', (t) => t.includes('eval(')],
  ['new Function', (t) => /new\s+Function/.test(t)],
];

// html の構造上の <script> と </script> は除き、中身に危険な並びが無いことを見る
function expectSafe(text: string, label: string): void {
  text = text.replaceAll('<script>', '').replaceAll('</script>\n', '');
  for (const [name, test] of dangerous) {
    expect(test(text), `${label}: ${name}`).toBe(false);
  }
}

function fake(codec: 'deflate' | 'lzma', string: string): PackResult {
  const entry = codec === 'deflate' ? 'utfpack' : 'utfpack/lzma';
  return {
    string,
    codec,
    format: 'base91',
    entry,
    module: `import{unpack}from"${entry}";export default unpack(${JSON.stringify(string)});\n`,
  };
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

function largeText(): string {
  const rnd = mulberry32(0x51ed270b);
  const words = [
    '吾輩', '猫', '名前', 'まだ', '無い', 'どこ', '生まれ', '記憶',
    'する', 'こと', 'ある', '日本', '東京', '学生', '先生', '人間',
    '話', '見る', '思う', '言う', '今日', '明日', '世界', '時間',
  ];
  const parts: string[] = [];
  let size = 0;
  while (size < 200 * 1024) {
    const word = words[Math.floor(rnd() * words.length)]!;
    parts.push(word);
    size += Buffer.byteLength(word, 'utf8');
  }
  return parts.join('');
}

describe('emit', () => {
  const deflate = fake('deflate', 'a b#c');
  const lzma = fake('lzma', 'x+y');

  test('module', () => {
    expect(emit(deflate, 'module')).toBe(
      'import{unpack}from"utfpack";export default unpack("a b#c");\n',
    );
    expect(emit(lzma, 'module')).toBe(
      'import{unpack}from"utfpack/lzma";export default unpack("x+y");\n',
    );
  });

  test('string', () => {
    expect(emit(deflate, 'string')).toBe('a b#c');
  });

  test('script', () => {
    expect(emit(deflate, 'script')).toBe(
      'globalThis.utfpackData=utfpack.unpack("a b#c");\n',
    );
    expect(emit(deflate, 'script', { name: 'doc', global: 'up' })).toBe(
      'globalThis.doc=up.unpack("a b#c");\n',
    );
    expect(emit(lzma, 'script', { sync: true })).toBe(
      'globalThis.utfpackData=utfpack.unpackSync("x+y");\n',
    );
  });

  test('html', () => {
    expectSafe(emit(deflate, 'html'), 'emit html');
    expect(emit(deflate, 'html')).toBe(
      '<script>globalThis.utfpackData=utfpack.unpack("a b#c");</script>\n',
    );
    expect(emit(lzma, 'html', { name: 'doc', global: 'up', sync: true })).toBe(
      '<script>globalThis.doc=up.unpackSync("x+y");</script>\n',
    );
  });

  test('real output of every codec and format has no dangerous sequence', async () => {
    const files = {
      'a.txt': '<script>alert(1)</script><!-- x --> \u2028 eval( new Function \r\n',
      'b.bin': new Uint8Array(Array.from({ length: 600 }, (_, i) => (i * 37) & 255)),
    };
    const codecs: RealCodec[] = ['deflate', 'lzma'];
    const formats: RealFormat[] = ['base91', 'base64', 'dense'];
    for (const codec of codecs) {
      for (const format of formats) {
        const result = await pack(files, { codec, format });
        const label = `${codec}/${format}`;
        expectSafe(emit(result, 'html'), label);
        expectSafe(emit(result, 'script'), label);
      }
    }
  });

  test('sync needs the lzma codec', () => {
    expect(() => emit(deflate, 'script', { sync: true })).toThrow(TypeError);
    expect(() => emit(deflate, 'html', { sync: true })).toThrow(TypeError);
  });

  test('name and global must be identifiers', () => {
    for (const bad of ['', '1a', 'a-b', 'a b', 'a.b', 'a;b', 'a"b', '日本']) {
      expect(() => emit(deflate, 'script', { name: bad }), bad).toThrow(
        TypeError,
      );
      expect(() => emit(deflate, 'html', { global: bad }), bad).toThrow(
        TypeError,
      );
    }
    for (const good of ['a', '_a', '$a', 'a1', 'utfpackData']) {
      expect(() => emit(deflate, 'script', { name: good, global: good })).not
        .toThrow();
    }
  });

  test('unknown mode', () => {
    expect(() => emit(deflate, 'xml' as 'html')).toThrow(TypeError);
  });
});

describe('decoderScript', () => {
  test('six entries map to six files, sizes match the files', async () => {
    const files = new Set(entries.map((entry) => globalFileOf(entry)));
    expect(files.size).toBe(6);
    for (const entry of entries) {
      const text = await decoderScript(entry);
      expect(text.startsWith('var utfpack=')).toBe(true);
      expect(Buffer.byteLength(text, 'utf8')).toBe(
        GLOBAL_DECODER_BYTES[entry]!.min,
      );
      expectSafe(text, entry);
    }
  });

  test('global rewrites only the leading var', async () => {
    const plain = await decoderScript('utfpack/lzma');
    const renamed = await decoderScript('utfpack/lzma', { global: 'foo$1' });
    expect(renamed).toBe('var foo$1=' + plain.slice('var utfpack='.length));
    expect(await decoderScript('utfpack/lzma', { global: 'utfpack' })).toBe(
      plain,
    );
  });

  test('rejects bad global and unknown entry', async () => {
    await expect(
      decoderScript('utfpack', { global: 'a-b' }),
    ).rejects.toThrow(TypeError);
    await expect(decoderScript('utfpack', { global: '' })).rejects.toThrow(
      TypeError,
    );
    await expect(decoderScript('utfpack/nope')).rejects.toThrow(TypeError);
  });
});

describe('packScenes and emitScenes', () => {
  test('small scenes choose deflate with one shared entry', async () => {
    const result = await packScenes({
      a: { 'a.txt': 'hello' },
      b: { 'b.txt': 'こんにちは世界' },
    });
    expect(result.codec).toBe('deflate');
    expect(result.entry).toBe(
      result.format === 'base91' ? 'utfpack' : `utfpack/${result.format}`,
    );
    expect(Object.keys(result.strings)).toEqual(['a', 'b']);
  });

  test('a large scene makes the whole set lzma', async () => {
    const result = await packScenes({
      small: { 'a.txt': 'hello' },
      large: { 'large.txt': largeText() },
      other: { 'b.txt': 'world' },
    });
    expect(result.codec).toBe('lzma');
    expect(result.entry.startsWith('utfpack/lzma')).toBe(true);
    expect(Object.keys(result.strings)).toEqual(['small', 'large', 'other']);
  }, 120_000);

  test('options restrict the candidates', async () => {
    const result = await packScenes(
      { a: { 'a.txt': 'hello' }, b: { 'b.txt': 'world' } },
      { codec: 'lzma', format: 'base64' },
    );
    expect(result.codec).toBe('lzma');
    expect(result.format).toBe('base64');
    expect(result.entry).toBe('utfpack/lzma-base64');
    await expect(packScenes({})).rejects.toThrow(TypeError);
  });

  test('emitScenes html holds one decoder and every scene', async () => {
    const result = await packScenes({
      a: { 'a.txt': 'hello' },
      b: { 'b.txt': 'world' },
    });
    const html = await emitScenes(result, 'html');
    const decoder = await decoderScript(result.entry);
    expect(html.startsWith(`<script>${decoder}</script>\n`)).toBe(true);
    expect(html.split('var utfpack=').length - 1).toBe(1);
    expect(html.split('<script>').length - 1).toBe(3);
    expect(html.split('</script>').length - 1).toBe(3);
    expect(html).toContain(
      `<script>globalThis.a=utfpack.unpack(${JSON.stringify(result.strings.a)});</script>\n`,
    );
    expect(html).toContain(
      `<script>globalThis.b=utfpack.unpack(${JSON.stringify(result.strings.b)});</script>\n`,
    );
    expectSafe(html, 'scenes html');
    expect(html.replaceAll('<script>', '').replaceAll('</script>\n', '')).not
      .toMatch(/<\/?script/i);

    const bare = await emitScenes(result, 'html', { decoder: false });
    expect(bare).not.toContain('var utfpack=');
    expect(bare.split('<script>').length - 1).toBe(2);
    expect(html.endsWith(bare)).toBe(true);
  });

  test('emitScenes script concatenates the decoder and scene scripts', async () => {
    const result = await packScenes(
      { a: { 'a.txt': 'hello' }, b: { 'b.txt': 'world' } },
      { codec: 'lzma' },
    );
    const script = await emitScenes(result, 'script', {
      global: 'g',
      sync: true,
    });
    const decoder = await decoderScript(result.entry, { global: 'g' });
    expect(script).toBe(
      `${decoder}\n` +
        `globalThis.a=g.unpackSync(${JSON.stringify(result.strings.a)});\n` +
        `globalThis.b=g.unpackSync(${JSON.stringify(result.strings.b)});\n`,
    );
  });

  test('emitScenes rejects bad scene names, sync with deflate, bad global', async () => {
    const result = await packScenes(
      { a: { 'a.txt': 'x' } },
      { codec: 'deflate' },
    );
    await expect(
      emitScenes({ ...result, strings: { 'a-b': 'x' } }, 'html'),
    ).rejects.toThrow(TypeError);
    await expect(emitScenes(result, 'html', { sync: true })).rejects.toThrow(
      TypeError,
    );
    await expect(emitScenes(result, 'html', { global: '1x' })).rejects.toThrow(
      TypeError,
    );
  });

  for (const codec of ['deflate', 'lzma'] as const) {
    test(`the scene script decodes in Node (${codec})`, async () => {
      const result = await packScenes(
        {
          sceneOne: { 'a.txt': 'こんにちは', 'n/b.bin': new Uint8Array([0xff, 0xfe, 0x80]) },
          sceneTwo: { 'c.txt': 'world' },
        },
        { codec },
      );
      const script = await emitScenes(result, 'script', {
        global: `dec_${codec}`,
        sync: false,
      });
      runInThisContext(script);
      const g = globalThis as unknown as Record<string, Promise<Record<string, unknown>>>;
      expect(await g.sceneOne).toEqual({
        'a.txt': 'こんにちは',
        'n/b.bin': new Uint8Array([0xff, 0xfe, 0x80]),
      });
      expect(await g.sceneTwo).toEqual({ 'c.txt': 'world' });
    });
  }
});
