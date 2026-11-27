import { runInThisContext } from 'node:vm';
import { describe, expect, test } from 'vitest';
import {
  GLOBAL_DECODER_BYTES,
  RESERVED_NAMES,
  decoderScript,
  emit,
  emitScenes,
  globalFileOf,
  pack,
  packScenes,
} from '../src/pack.ts';
import type { PackResult, RealCodec, RealFormat } from '../src/pack.ts';
import { dangerous } from '../scripts/measure.ts';

const entries = [
  'utfpack',
  'utfpack/base91',
  'utfpack/base64',
  'utfpack/dense',
  'utfpack/lzma',
  'utfpack/lzma-base64',
  'utfpack/lzma-dense',
];

// Excluding the structural <script> and </script> of the html, check that the content has no dangerous sequences
function expectSafe(text: string, label: string): void {
  text = text.replaceAll('<script>', '').replaceAll('</script>\n', '');
  for (const { label: name, test } of dangerous) {
    expect(test(text), `${label}: ${name}`).toBe(false);
  }
}

function fake(codec: 'deflate' | 'lzma', string: string): PackResult {
  const entry = codec === 'deflate' ? 'utfpack/base91' : 'utfpack/lzma';
  return {
    string,
    codec,
    format: 'base91',
    entry,
    module: `export default ${JSON.stringify(string)};\n`,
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
    // Multibyte sample: Japanese words (3-byte UTF-8) so the generated text exercises non-ASCII encoding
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
  const deflate = fake('deflate', 'Aa b#c');
  const lzma = fake('lzma', 'Dx+y');

  test('module imports the package entry with embedDecoder', async () => {
    expect(await emit(deflate, 'module', { embedDecoder: true })).toBe(
      'import{unpack}from"utfpack/base91";export default unpack("Aa b#c");\n',
    );
    expect(await emit(lzma, 'module', { embedDecoder: true })).toBe(
      'import{unpack}from"utfpack/lzma";export default unpack("Dx+y");\n',
    );
  });

  test('string', async () => {
    expect(await emit(deflate, 'string')).toBe('Aa b#c');
  });

  test('script with embedDecoder is the global decoder followed by the data script', async () => {
    const decoder = await decoderScript('utfpack/base91');
    expect(await emit(deflate, 'script', { embedDecoder: true })).toBe(
      `${decoder}\nglobalThis.utfpackData=utfpack.unpack("Aa b#c");\n`,
    );
    const up = await decoderScript('utfpack/base91', { global: 'up' });
    expect(await emit(deflate, 'script', { name: 'doc', global: 'up', embedDecoder: true })).toBe(
      `${up}\nglobalThis.doc=up.unpack("Aa b#c");\n`,
    );
    const lzmaDecoder = await decoderScript('utfpack/lzma');
    expect(await emit(lzma, 'script', { sync: true, embedDecoder: true })).toBe(
      `${lzmaDecoder}\nglobalThis.utfpackData=utfpack.unpackSync("Dx+y");\n`,
    );
  });

  test('without embedDecoder the output is the data script only', async () => {
    expect(await emit(deflate, 'script')).toBe(
      'globalThis.utfpackData=utfpack.unpack("Aa b#c");\n',
    );
    expect(
      await emit(lzma, 'html', {
        name: 'doc',
        global: 'up',
        sync: true,
      }),
    ).toBe('<script>globalThis.doc=up.unpackSync("Dx+y");</script>\n');
  });

  test('html with embedDecoder is the decoder in a script element followed by the data', async () => {
    const decoder = await decoderScript('utfpack/base91');
    const html = await emit(deflate, 'html', { embedDecoder: true });
    expectSafe(html, 'emit html');
    expect(html).toBe(
      `<script>${decoder}</script>\n` +
        '<script>globalThis.utfpackData=utfpack.unpack("Aa b#c");</script>\n',
    );
    expect(html.split('var utfpack=').length - 1).toBe(1);
    const bare = await emit(deflate, 'html');
    expect(html.endsWith(bare)).toBe(true);
  });

  test('the decoder follows the entry of the result', async () => {
    const result = await pack({ 'a.txt': 'hello' }, { codec: 'lzma', format: 'base64' });
    const html = await emit(result, 'html', { global: 'g', embedDecoder: true });
    const decoder = await decoderScript('utfpack/lzma-base64', { global: 'g' });
    expect(html.startsWith(`<script>${decoder}</script>\n<script>globalThis.`)).toBe(true);
  });

  test('real output of every codec and format has no dangerous sequence', async () => {
    const files = {
      'a.txt': '<script>alert(1)</script><!-- x -->   eval( new Function \r\n',
      'b.bin': new Uint8Array(Array.from({ length: 600 }, (_, i) => (i * 37) & 255)),
    };
    const codecs: RealCodec[] = ['deflate', 'lzma'];
    const formats: RealFormat[] = ['base91', 'base64', 'dense'];
    for (const codec of codecs) {
      for (const format of formats) {
        const result = await pack(files, { codec, format });
        const label = `${codec}/${format}`;
        expectSafe(await emit(result, 'html', { embedDecoder: true }), label);
        expectSafe(await emit(result, 'script', { embedDecoder: true }), label);
        // the default output holds only the data script
        const bare = await emit(result, 'html');
        expectSafe(bare, `${label} (no decoder)`);
        expectSafe(await emit(result, 'script'), `${label} (default script)`);
      }
    }
  });

  test('the script runs in Node and the data decodes', async () => {
    const result = await pack(
      // Multibyte sample: Japanese text exercises non-ASCII text handling
      { 'a.txt': 'こんにちは', 'n/b.bin': new Uint8Array([0xff, 0xfe, 0x80]) },
      { codec: 'deflate' },
    );
    runInThisContext(
      await emit(result, 'script', { name: 'singleDoc', global: 'singleDec', embedDecoder: true }),
    );
    const g = globalThis as unknown as Record<string, Promise<unknown>>;
    expect(await g.singleDoc).toEqual({
      'a.txt': 'こんにちは',
      'n/b.bin': new Uint8Array([0xff, 0xfe, 0x80]),
    });
  });

  test('sync needs the lzma codec (script and html only)', async () => {
    await expect(emit(deflate, 'script', { sync: true })).rejects.toThrow(
      TypeError,
    );
    await expect(emit(deflate, 'html', { sync: true })).rejects.toThrow(
      TypeError,
    );
    expect(await emit(deflate, 'module', { sync: true })).toBe(deflate.module);
  });

  test('name and global must be identifiers', async () => {
    for (const bad of ['', '1a', 'a-b', 'a b', 'a.b', 'a;b', 'a"b', '日本']) {
      await expect(emit(deflate, 'script', { name: bad }), bad).rejects.toThrow(
        /not a JS identifier/,
      );
      await expect(emit(deflate, 'html', { global: bad, embedDecoder: true }), bad).rejects.toThrow(
        /not a JS identifier/,
      );
    }
    for (const good of ['a', '_a', '$a', 'a1', 'utfpackData']) {
      await expect(
        emit(deflate, 'script', { name: good, global: `${good}G` }),
      ).resolves.toBeTypeOf('string');
    }
  });

  test('reserved words and window properties are refused and named in the error', async () => {
    expect(RESERVED_NAMES).toContain('class');
    expect(RESERVED_NAMES).toContain('__proto__');
    expect(RESERVED_NAMES).toContain('location');
    expect(RESERVED_NAMES).toContain('globalThis');
    for (const bad of RESERVED_NAMES) {
      await expect(emit(deflate, 'script', { name: bad }), bad).rejects.toThrow(
        `name is a reserved name: ${bad}`,
      );
      await expect(emit(deflate, 'html', { global: bad, embedDecoder: true }), bad).rejects.toThrow(
        `global is a reserved name: ${bad}`,
      );
      await expect(decoderScript('utfpack', { global: bad }), bad).rejects.toThrow(
        `reserved name: ${bad}`,
      );
    }
  });

  test('name equal to the global name is refused', async () => {
    await expect(emit(deflate, 'script', { name: 'utfpack' })).rejects.toThrow(
      'name is the same as the decoder global name: utfpack',
    );
    await expect(
      emit(deflate, 'html', { name: 'up', global: 'up', embedDecoder: true }),
    ).rejects.toThrow('same as the decoder global name: up');
    // module and string do not use name or global
    expect(await emit(deflate, 'module', { name: 'class', global: 'class' })).toBe(
      deflate.module,
    );
  });

  test('unknown mode', async () => {
    await expect(emit(deflate, 'xml' as 'html')).rejects.toThrow(TypeError);
  });
});

describe('decoderScript', () => {
  test('seven entries map to seven files, sizes match the files', async () => {
    const files = new Set(entries.map((entry) => globalFileOf(entry)));
    expect(files.size).toBe(7);
    for (const entry of entries) {
      const text = await decoderScript(entry);
      expect(text.startsWith('var utfpack=')).toBe(true);
      expect(Buffer.byteLength(text, 'utf8')).toBe(
        GLOBAL_DECODER_BYTES[entry],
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
    for (const name of ['constructor', '__proto__', 'toString']) {
      await expect(decoderScript(name), name).rejects.toThrow(`unknown entry: ${name}`);
    }
  });
});

describe('packScenes and emitScenes', () => {
  test('small scenes choose deflate with one shared entry', async () => {
    const result = await packScenes({
      a: { 'a.txt': 'hello' },
      b: { 'b.txt': 'こんにちは世界' },
    });
    expect(result.codec).toBe('deflate');
    expect(result.entry).toBe(`utfpack/${result.format}`);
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

  test('emitScenes html with embedDecoder holds one decoder and every scene', async () => {
    const result = await packScenes({
      a: { 'a.txt': 'hello' },
      b: { 'b.txt': 'world' },
    });
    const html = await emitScenes(result, 'html', { embedDecoder: true });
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

    const bare = await emitScenes(result, 'html');
    expect(bare).not.toContain('var utfpack=');
    expect(bare.split('<script>').length - 1).toBe(2);
    expect(html.endsWith(bare)).toBe(true);
  });

  test('emitScenes script with embedDecoder concatenates the decoder and scene scripts', async () => {
    const result = await packScenes(
      { a: { 'a.txt': 'hello' }, b: { 'b.txt': 'world' } },
      { codec: 'lzma' },
    );
    const script = await emitScenes(result, 'script', {
      global: 'g',
      sync: true,
      embedDecoder: true,
    });
    const decoder = await decoderScript(result.entry, { global: 'g' });
    expect(script).toBe(
      `${decoder}\n` +
        `globalThis.a=g.unpackSync(${JSON.stringify(result.strings.a)});\n` +
        `globalThis.b=g.unpackSync(${JSON.stringify(result.strings.b)});\n`,
    );
  });

  test('emitScenes refuses reserved scene names and a scene named like the decoder', async () => {
    const result = await packScenes(
      { a: { 'a.txt': 'x' } },
      { codec: 'deflate' },
    );
    for (const bad of RESERVED_NAMES) {
      await expect(
        emitScenes({ ...result, strings: { [bad]: 'x' } }, 'html', {
          embedDecoder: true,
        }),
        bad,
      ).rejects.toThrow(`scene name is a reserved name: ${bad}`);
      await expect(
        emitScenes(result, 'html', { global: bad, embedDecoder: true }),
        bad,
      ).rejects.toThrow(`global is a reserved name: ${bad}`);
    }
    await expect(
      emitScenes({ ...result, strings: { utfpack: 'x', b: 'y' } }, 'script'),
    ).rejects.toThrow('scene name is the same as the decoder global name: utfpack');
    await expect(
      emitScenes({ ...result, strings: { g: 'x' } }, 'script', { global: 'g' }),
    ).rejects.toThrow('same as the decoder global name: g');
    // another global name frees the scene name
    await expect(
      emitScenes({ ...result, strings: { utfpack: 'x' } }, 'script', {
        global: 'dec',
      }),
    ).resolves.toContain('globalThis.utfpack=dec.unpack(');
  });

  test('an empty scene is an error', async () => {
    await expect(
      packScenes({ a: { 'a.txt': 'x' }, b: {} }),
    ).rejects.toThrow('empty scene: b');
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
        embedDecoder: true,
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

describe('emit defaults: data only', () => {
  const deflate = fake('deflate', 'Aa b#c');
  const lzma = fake('lzma', 'Dx+y');

  test('module exports the string; no import, no URL', async () => {
    expect(await emit(deflate, 'module')).toBe('export default "Aa b#c";\n');
    expect(await emit(lzma, 'module')).toBe('export default "Dx+y";\n');
    expect(await emit(lzma, 'module', { embedDecoder: false })).toBe(await emit(lzma, 'module'));
  });

  test('html is the data script only: no script src, no inline decoder', async () => {
    const html = await emit(deflate, 'html');
    expect(html).toBe('<script>globalThis.utfpackData=utfpack.unpack("Aa b#c");</script>\n');
    expect(html).not.toContain('<script src=');
    expect(html).not.toContain('var utfpack=');
    expect(await emit(lzma, 'html', { sync: true, name: 'doc' })).toBe(
      '<script>globalThis.doc=utfpack.unpackSync("Dx+y");</script>\n',
    );
    // the global name is the one the page gives its decoder
    expect(await emit(deflate, 'html', { global: 'up' })).toBe(
      '<script>globalThis.utfpackData=up.unpack("Aa b#c");</script>\n',
    );
    expect(await emit(deflate, 'html', { global: 'utfpack' })).toBe(html);
  });

  test('script is the data script only', async () => {
    expect(await emit(deflate, 'script')).toBe(
      'globalThis.utfpackData=utfpack.unpack("Aa b#c");\n',
    );
    expect(await emit(deflate, 'script', { global: 'up', name: 'doc' })).toBe(
      'globalThis.doc=up.unpack("Aa b#c");\n',
    );
  });

  test('string is the string', async () => {
    expect(await emit(deflate, 'string')).toBe('Aa b#c');
    expect(await emit(deflate, 'string', { embedDecoder: true })).toBe('Aa b#c');
  });

  test('embedDecoder: true is the inline decoder (script, html) and the package import (module)', async () => {
    const decoder = await decoderScript('utfpack/base91');
    expect(await emit(deflate, 'script', { embedDecoder: true })).toBe(
      `${decoder}\nglobalThis.utfpackData=utfpack.unpack("Aa b#c");\n`,
    );
    expect(await emit(deflate, 'html', { embedDecoder: true })).toBe(
      `<script>${decoder}</script>\n<script>globalThis.utfpackData=utfpack.unpack("Aa b#c");</script>\n`,
    );
    expect(await emit(deflate, 'module', { embedDecoder: true })).toBe(
      'import{unpack}from"utfpack/base91";export default unpack("Aa b#c");\n',
    );
  });

  test('emitScenes: html and script hold only the data scripts', async () => {
    const scenes = await packScenes({
      a: { 'a.txt': 'hello' },
      b: { 'b.txt': 'world' },
    });
    const html = await emitScenes(scenes, 'html');
    expect(html).not.toContain('<script src=');
    expect(html).not.toContain('var utfpack=');
    expect(html.match(/<script>/g)).toHaveLength(2);
    const script = await emitScenes(scenes, 'script');
    expect(script).toBe(
      `globalThis.a=utfpack.unpack(${JSON.stringify(scenes.strings.a)});\n` +
        `globalThis.b=utfpack.unpack(${JSON.stringify(scenes.strings.b)});\n`,
    );
    const embedded = await emitScenes(scenes, 'html', { embedDecoder: true });
    expect(embedded.endsWith(html)).toBe(true);
    expect(embedded.startsWith(`<script>${await decoderScript(scenes.entry)}</script>\n`)).toBe(true);
  });

  test('embedDecoder must be a boolean', async () => {
    await expect(emit(deflate, 'html', { embedDecoder: 1 as never })).rejects.toBeInstanceOf(
      TypeError,
    );
    const scenes = await packScenes({ a: { 'a.txt': 'x' } }, { codec: 'deflate' });
    await expect(
      emitScenes(scenes, 'html', { embedDecoder: 'yes' as never }),
    ).rejects.toBeInstanceOf(TypeError);
  });

  test('the script output with the universal decoder decodes in Node', async () => {
    const universal = await decoderScript('utfpack', { global: 'universalDec' });
    runInThisContext(universal);
    for (const codec of ['deflate', 'lzma'] as const) {
      for (const format of ['base91', 'base64', 'dense'] as const) {
        const result = await pack(
          { 'a.txt': 'こんにちは', 'n/b.bin': new Uint8Array([0xff, 0xfe, 0x80]) },
          { codec, format },
        );
        const name = `uni_${codec}_${format}`;
        runInThisContext(await emit(result, 'script', { name, global: 'universalDec' }));
        const g = globalThis as unknown as Record<string, Promise<unknown>>;
        expect(await g[name], name).toEqual({
          'a.txt': 'こんにちは',
          'n/b.bin': new Uint8Array([0xff, 0xfe, 0x80]),
        });
      }
    }
  });
});
