import { spawnSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInThisContext } from 'node:vm';
import { afterAll, describe, expect, test } from 'vitest';
import { encode91 } from '../src/base91.ts';
import { encodeBytes } from '../src/engine.ts';
import { dense } from '../src/profiles.ts';
import {
  DECODER_BYTES,
  GLOBAL_DECODER_BYTES,
  RESERVED_NAMES,
  decoderScript,
  emit,
  emitScenes,
  globalFileOf,
} from '../src/pack.ts';
import type { PackResult, SceneResult } from '../src/pack.ts';
import { unpack as universal, unpackSync as universalSync } from '../src/index.ts';
import { unpack as deflateBase91 } from '../src/base91-entry.ts';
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

const root = process.cwd();
const pyDir = join(root, 'python');
const pyFile = join(pyDir, 'utfpack_pack.py');
const nodeBin = join(root, 'bin/utfpack.js');

const entryNames = [
  'utfpack',
  'utfpack/base91',
  'utfpack/base64',
  'utfpack/dense',
  'utfpack/lzma',
  'utfpack/lzma-base64',
  'utfpack/lzma-dense',
];

const decoders: Record<string, (s: string) => Promise<Unpacked>> = {
  utfpack: universal,
  'utfpack/base91': deflateBase91,
  'utfpack/base64': deflateBase64,
  'utfpack/dense': deflateDense,
  'utfpack/lzma': lzmaBase91,
  'utfpack/lzma-base64': lzmaBase64,
  'utfpack/lzma-dense': lzmaDense,
};
const syncDecoders: Record<string, (s: string) => Unpacked> = {
  utfpack: universalSync,
  'utfpack/lzma': lzmaBase91Sync,
  'utfpack/lzma-base64': lzmaBase64Sync,
  'utfpack/lzma-dense': lzmaDenseSync,
};

const tmpRoots: string[] = [];
afterAll(() => {
  for (const dir of tmpRoots) rmSync(dir, { recursive: true, force: true });
});

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tmpRoots.push(dir);
  return dir;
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

function randomBytes(length: number, seed: number): Uint8Array<ArrayBuffer> {
  const random = mulberry32(seed);
  const out = new Uint8Array(length);
  for (let i = 0; i < length; i++) out[i] = Math.floor(random() * 256);
  return out;
}

function hex(data: Uint8Array): string {
  return Buffer.from(data).toString('hex');
}

function japaneseText(bytes: number, seed: number): string {
  const rnd = mulberry32(seed);
  const words = [
    // Multibyte sample: Japanese words (3-byte UTF-8) so the generated text exercises non-ASCII encoding
    '吾輩', '猫', '名前', 'まだ', '無い', 'どこ', '生まれ', '記憶',
    'する', 'こと', 'ある', '日本', '東京', '学生', '先生', '人間',
  ];
  const parts: string[] = [];
  let size = 0;
  while (size < bytes) {
    const word = words[Math.floor(rnd() * words.length)]!;
    parts.push(word);
    size += 3 * word.length;
  }
  return parts.join('');
}

// python3 -I -S -c: the snippet runs after `import utfpack_pack as u`.
// `before` runs first (to block a module). Input goes in as JSON on stdin.
function py(
  code: string,
  options: { input?: unknown; before?: string; args?: string[] } = {},
): any {
  const script =
    `import sys, json\n${options.before ?? ''}\n` +
    `sys.path.insert(0, sys.argv[1])\nimport utfpack_pack as u\n` +
    `data = json.loads(sys.stdin.read() or 'null')\n${code}\n`;
  const result = spawnSync(
    'python3',
    ['-I', '-S', '-c', script, pyDir, ...(options.args ?? [])],
    {
      encoding: 'utf8',
      input: JSON.stringify(options.input ?? null),
      maxBuffer: 1 << 29,
    },
  );
  if (result.status !== 0) {
    throw new Error(`python3 failed (${result.status}): ${result.stderr}`);
  }
  return JSON.parse(result.stdout);
}

function runPy(args: string[]): {
  status: number | null;
  stdout: string;
  stderr: string;
} {
  const result = spawnSync('python3', [pyFile, ...args], {
    encoding: 'utf8',
    maxBuffer: 1 << 29,
  });
  return {
    status: result.status,
    stdout: result.stdout,
    stderr: result.stderr,
  };
}

function runNode(args: string[]): {
  status: number | null;
  stdout: string;
  stderr: string;
} {
  const result = spawnSync(process.execPath, [nodeBin, ...args], {
    encoding: 'utf8',
    maxBuffer: 1 << 29,
  });
  return {
    status: result.status,
    stdout: result.stdout,
    stderr: result.stderr,
  };
}

const dangerous: [string, (text: string) => boolean][] = [
  ['</script', (t) => t.toLowerCase().includes('</script')],
  ['<!--', (t) => t.includes('<!--')],
  ['<script', (t) => t.toLowerCase().includes('<script')],
  ['NUL', (t) => t.includes('\u0000')],
  ['CR', (t) => t.includes('\r')],
  ['U+2028', (t) => t.includes(' ')],
  ['U+2029', (t) => t.includes(' ')],
];

// Only the structural <script> and </script>; check that the content without them has no dangerous sequences
function expectSafe(text: string, label: string): void {
  const inner = text.replaceAll('<script>', '').replaceAll('</script>\n', '');
  for (const [name, check] of dangerous) {
    expect(check(inner), `${label}: ${name}`).toBe(false);
  }
}

// The Node and Python messages name the same option in their own spelling
// (embedDecoder / embed_decoder).
function sameWords(message: string): string {
  return message.replaceAll('embed_decoder', 'embedDecoder');
}

function expectedRecord(
  files: Record<string, Uint8Array>,
): Record<string, string | Uint8Array> {
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
  const out: Record<string, string | Uint8Array> = {};
  for (const [name, data] of Object.entries(files)) {
    try {
      out[name] = decoder.decode(data);
    } catch {
      out[name] = data;
    }
  }
  return out;
}

const encoder = new TextEncoder();
const sampleFiles: Record<string, Uint8Array> = {
  // Multibyte sample: Japanese text with an emoji exercises non-ASCII text handling
  'ja.txt': encoder.encode('こんにちは世界 🙂\n日本語のテキスト\n'),
  'bom.txt': new Uint8Array([0xef, 0xbb, 0xbf, ...encoder.encode('BOM 付き\n')]),
  'empty.bin': new Uint8Array(0),
  'bin/blob.bin': randomBytes(3000, 0x51ed270b),
  'sub/dir/note.md': encoder.encode('# Notes\n\nHello, 世界.\n'),
};

function hexFiles(files: Record<string, Uint8Array>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(files).map(([name, data]) => [name, hex(data)]),
  );
}

describe('python: no external dependency', () => {
  test('python3 is available', () => {
    const result = spawnSync('python3', ['--version'], { encoding: 'utf8' });
    expect(result.status, result.stderr).toBe(0);
  });

  test('imports are all standard library; syntax is Python 3.8', () => {
    const out = py(
      `import ast, re
src = open(sys.argv[2], encoding='utf-8').read()
tree = ast.parse(src, feature_version=(3, 8))
mods = set()
for n in ast.walk(tree):
    if isinstance(n, ast.Import):
        mods.update(a.name.split('.')[0] for a in n.names)
    elif isinstance(n, ast.ImportFrom):
        assert n.level == 0
        mods.add(n.module.split('.')[0])
fixed = {'argparse', 'base64', 'bisect', 'hashlib', 'json', 'lzma', 'os',
         'pathlib', 're', 'struct', 'sys', 'zlib'}
allowed = getattr(sys, 'stdlib_module_names', None)
if allowed is None:
    allowed = fixed
bad = sorted(m for m in mods if m not in allowed)
newer = sorted(set(re.findall(
    r'\\.removeprefix\\(|\\.removesuffix\\(|\\b(?:list|dict|tuple|set|type)\\[|^\\s*match\\s', src, re.M)))
print(json.dumps({'mods': sorted(mods), 'bad': bad, 'newer': newer}))`,
      { args: [pyFile] },
    );
    expect(out.bad).toEqual([]);
    expect(out.newer).toEqual([]);
    expect(out.mods.length).toBeGreaterThan(0);
  });

  test('the generated file has no placeholder left and is built from the template', () => {
    const generated = readFileSync(pyFile, 'utf8');
    expect(generated).not.toContain('__DECODERS__');
    expect(generated).not.toContain('__VERSION__');
    expect(generated.startsWith('#!/usr/bin/env python3\n"""')).toBe(true);
    const raw = readFileSync(join(pyDir, 'utfpack_pack.template.py'), 'utf8');
    expect(raw.split('__VERSION__').length - 1).toBe(1);
    const packageVersion = (
      JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
        version: string;
      }
    ).version;
    const template = raw.replace('__VERSION__', JSON.stringify(packageVersion));
    expect(template.split('__DECODERS__').length - 1).toBe(1);
    const [head, tail] = template.split('__DECODERS__');
    expect(generated.startsWith(head!)).toBe(true);
    expect(generated.endsWith(tail!)).toBe(true);
  });

  test('pack works under python3 -I -S', () => {
    const out = py(
      `files = {k: bytes.fromhex(v) for k, v in data.items()}
r = u.pack(files, codec='deflate', format='base91')
e = u.pack(files, codec='deflate', format='base91', embed_decoder=True)
print(json.dumps({'default': r, 'embed': e}))`,
      { input: hexFiles(sampleFiles) },
    );
    expect(out.default.entry).toBe('utfpack/base91');
    expect(out.default.string[0]).toBe('A');
    expect(out.default.module).toBe(`export default ${JSON.stringify(out.default.string)};\n`);
    expect(out.embed.module).toBe(
      `import{unpack}from"utfpack/base91";export default unpack(${JSON.stringify(out.default.string)});\n`,
    );
  });

  test('without the lzma module auto picks deflate and the round trip holds', async () => {
    const text = japaneseText(300 * 1024, 7);
    const files = { 'big.txt': hex(encoder.encode(text)) };
    const code = `files = {k: bytes.fromhex(v) for k, v in data.items()}
r = u.pack(files)
print(json.dumps(r))`;
    const withLzma = py(code, { input: files });
    expect(withLzma.codec).toBe('lzma');
    const blocked = py(code, {
      input: files,
      before: "sys.modules['lzma'] = None",
    });
    expect(blocked.codec).toBe('deflate');
    expect(blocked.entry.startsWith('utfpack/lzma')).toBe(false);
    const got = await decoders[blocked.entry]!(blocked.string);
    expect(got).toEqual({ 'big.txt': text });
  }, 120_000);

  test('without lzma or zlib an explicit request fails with a clear message', () => {
    const lzmaCase = py(
      `try:
    u.pack({'a.txt': 'x'}, codec='lzma')
    print(json.dumps('no error'))
except ValueError as e:
    print(json.dumps(str(e)))`,
      { before: "sys.modules['lzma'] = None" },
    );
    expect(lzmaCase).toMatch(/lzma module/);
    const scenes = py(
      `try:
    u.pack_scenes({'a': {'a.txt': 'x'}}, codec='lzma')
    print(json.dumps('no error'))
except ValueError as e:
    print(json.dumps(str(e)))`,
      { before: "sys.modules['lzma'] = None" },
    );
    expect(scenes).toMatch(/lzma module/);
    const zlibCase = py(
      `try:
    u.pack({'a.txt': 'x'})
    print(json.dumps('no error'))
except ValueError as e:
    print(json.dumps(str(e)))`,
      { before: "sys.modules['zlib'] = None" },
    );
    expect(zlibCase).toMatch(/zlib/);
  });
});

describe('python: constants and embedded decoders match Node', () => {
  test('DECODER_BYTES and GLOBAL_DECODER_BYTES', () => {
    const out = py(
      `print(json.dumps({'d': u.DECODER_BYTES, 'g': u.GLOBAL_DECODER_BYTES}))`,
    );
    expect(out.d).toEqual(DECODER_BYTES);
    expect(out.g).toEqual(GLOBAL_DECODER_BYTES);
  });

  test('seven embedded decoders equal dist/global and have the declared size', async () => {
    const out = py(
      `print(json.dumps({e: {'raw': u._DECODERS[e], 'script': u.decoder_script(e),
 'renamed': u.decoder_script(e, 'foo$1')} for e in u.DECODER_BYTES}))`,
    );
    expect(Object.keys(out)).toEqual(entryNames);
    for (const entry of entryNames) {
      const file = readFileSync(
        join(root, 'dist/global', globalFileOf(entry)),
        'utf8',
      );
      expect(out[entry].raw, entry).toBe(file);
      expect(out[entry].script, entry).toBe(file);
      expect(Buffer.byteLength(file, 'utf8')).toBe(
        GLOBAL_DECODER_BYTES[entry],
      );
      expect(out[entry].renamed, entry).toBe(
        await decoderScript(entry, { global: 'foo$1' }),
      );
    }
  });

  test('the reserved-name list equals the Node list', () => {
    const out = py(`print(json.dumps(list(u._RESERVED_NAMES)))`);
    expect(out).toEqual([...RESERVED_NAMES]);
  });

  test('decoder_script rejects unknown entries and bad globals', () => {
    const out = py(
      `res = []
for args in [('utfpack/nope',), ('utfpack', 'a-b'), ('utfpack', ''), ('utfpack', '1a'), ('utfpack', 'class'), ('utfpack', 'location'), ('utfpack', '__proto__')]:
    try:
        u.decoder_script(*args)
        res.append('no error')
    except ValueError as e:
        res.append(str(e))
print(json.dumps(res))`,
    );
    for (const message of out as string[]) {
      expect(message).toMatch(/^utfpack: /);
    }
  });
});

describe('python: encoders equal the Node encoders', () => {
  test('base91, base64 and dense on random bytes', () => {
    const lengths = [0, 1, 13, 14, 1000, 5000];
    const inputs = lengths.map((n, i) => randomBytes(n, 0x1000 + i));
    const out = py(
      `res = []
for h in data:
    b = bytes.fromhex(h)
    res.append({'base91': u.encode_base91(b), 'base64': u.encode_base64(b),
                'dense': u.encode_dense(b)})
print(json.dumps(res))`,
      { input: inputs.map(hex) },
    );
    inputs.forEach((bytes, i) => {
      const label = `length ${bytes.length}`;
      expect(out[i].base91, label).toBe(encode91(bytes));
      expect(out[i].base64, label).toBe(Buffer.from(bytes).toString('base64'));
      expect(out[i].dense, label).toBe(encodeBytes(dense, bytes));
    });
  });

  test('dense on every tail length up to one block', () => {
    const lengths = [2, 3, 7, 100, 871, 872, 873, 1744, 1745];
    const inputs = lengths.map((n, i) => randomBytes(n, 0x2000 + i));
    const out = py(
      `print(json.dumps([u.encode_dense(bytes.fromhex(h)) for h in data]))`,
      { input: inputs.map(hex) },
    );
    inputs.forEach((bytes, i) => {
      expect(out[i], `length ${bytes.length}`).toBe(encodeBytes(dense, bytes));
    });
  });
});

describe('python: pack round trips through the JS decoders', () => {
  const combos: { codec: string; format: string; entry: string }[] = [
    { codec: 'deflate', format: 'base91', entry: 'utfpack/base91' },
    { codec: 'deflate', format: 'base64', entry: 'utfpack/base64' },
    { codec: 'deflate', format: 'dense', entry: 'utfpack/dense' },
    { codec: 'lzma', format: 'base91', entry: 'utfpack/lzma' },
    { codec: 'lzma', format: 'base64', entry: 'utfpack/lzma-base64' },
    { codec: 'lzma', format: 'dense', entry: 'utfpack/lzma-dense' },
  ];

  test('six codec x format pairs', async () => {
    const out = py(
      `files = {k: bytes.fromhex(v) for k, v in data['files'].items()}
res = [u.pack(files, codec=c, format=f, embed_decoder=True) for c, f in data['combos']]
dflt = [u.pack(files, codec=c, format=f) for c, f in data['combos']]
print(json.dumps({'res': res, 'dflt': dflt}))`,
      {
        input: {
          files: hexFiles(sampleFiles),
          combos: combos.map((c) => [c.codec, c.format]),
        },
      },
    );
    const want = expectedRecord(sampleFiles);
    for (let i = 0; i < combos.length; i++) {
      const combo = combos[i]!;
      const result = out.res[i] as PackResult;
      const label = `${combo.codec}/${combo.format}`;
      // the default module is data only
      expect(out.dflt[i].module, label).toBe(
        `export default ${JSON.stringify(out.dflt[i].string)};\n`,
      );
      expect(out.dflt[i].string, label).toBe(result.string);
      expect(result.string[0], label).toBe('ABCDEF'[i]);
      expect(await universal(result.string), `${label} (universal)`).toEqual(want);
      expect(result.codec, label).toBe(combo.codec);
      expect(result.format, label).toBe(combo.format);
      expect(result.entry, label).toBe(combo.entry);
      expect(result.module.startsWith('import{unpack}from"'), label).toBe(true);
      expect(result.module, label).toBe(
        `import{unpack}from"${combo.entry}";export default unpack(${JSON.stringify(result.string)});\n`,
      );
      expect(await decoders[combo.entry]!(result.string), label).toEqual(want);
      const sync = syncDecoders[combo.entry];
      if (sync !== undefined) expect(sync(result.string), label).toEqual(want);
    }
  }, 120_000);

  test('str data, auto selection; dense is a candidate unless ascii', async () => {
    const out = py(
      `files = {'a.txt': 'こんにちは', 'b.bin': bytes([0, 255, 128]), 'c/d.txt': ''}
res = [u.pack(files), u.pack(files, ascii=True), u.pack(files, embed_decoder=True),
       u.pack(files, emit='html', embed_decoder=True)]
print(json.dumps(res))`,
    );
    for (const result of out as PackResult[]) {
      expect(await decoders[result.entry]!(result.string)).toEqual({
        'a.txt': 'こんにちは',
        'b.bin': new Uint8Array([0, 255, 128]),
        'c/d.txt': '',
      });
    }
    // ascii leaves dense out of auto selection
    expect((out[1] as PackResult).format).not.toBe('dense');
  });

  test('4 MiB of zeros packed with LZMA in Python is read by the JS decoder', () => {
    const size = 4 * 1024 * 1024;
    const out = py(
      `r = u.pack({'zero.bin': bytes(%d)}, codec='lzma', format='base91')
print(json.dumps(r))`.replace('%d', String(size)),
    );
    const got = lzmaBase91Sync(out.string)['zero.bin'] as Uint8Array;
    expect(got.length).toBe(size);
    expect(Buffer.compare(Buffer.from(got), Buffer.alloc(size))).toBe(0);
  }, 120_000);

  test('invalid input is rejected', () => {
    const out = py(
      `res = []
def attempt(fn):
    try:
        fn()
        res.append('no error')
    except ValueError as e:
        res.append(str(e))
attempt(lambda: u.pack({'a\\ud800.txt': b'x'}))
attempt(lambda: u.pack({'a.txt': 'x\\ud800'}))
attempt(lambda: u.pack({'a.txt': b'x'}, codec='zip'))
attempt(lambda: u.pack({'a.txt': b'x'}, format='base85'))
attempt(lambda: u.pack({'a.txt': 1}))
attempt(lambda: u.pack_scenes({}))
attempt(lambda: u.pack_scenes({'a': {'a.txt': b'x'}, 'b': {}}))
attempt(lambda: u.pack({'a.txt': b'x'}, emit='xml'))
print(json.dumps(res))`,
    );
    for (const message of out as string[]) {
      expect(message).toMatch(/^utfpack: /);
    }
    expect(out).toContain('utfpack: empty scene: b');
    expect(out).toContain('utfpack: malformed file data (lone surrogate): a.txt');
  });

  test('served is not an option of pack and pack_scenes', () => {
    const out = py(
      `res = []
for fn in (lambda: u.pack({'a.txt': b'x'}, served='gzip'),
           lambda: u.pack_scenes({'a': {'a.txt': b'x'}}, served='none'),
           lambda: u.emit(u.pack({'a.txt': b'x'}), 'html', cdn='https://example.com'),
           lambda: u.emit(u.pack({'a.txt': b'x'}), 'html', decoder=False)):
    try:
        fn()
        res.append('no error')
    except TypeError as e:
        res.append('TypeError')
print(json.dumps(res))`,
    );
    expect(out).toEqual(['TypeError', 'TypeError', 'TypeError', 'TypeError']);
  });

  test('with embed_decoder the string plus the decoder is the smallest; without it the string alone', () => {
    const out = py(
      `files = {'a.txt': 'x' * 3000}
res = {}
for mode in ('module', 'string', 'script', 'html'):
    table = u.GLOBAL_DECODER_BYTES if mode in ('script', 'html') else u.DECODER_BYTES
    best = None
    smallest = None
    for c in ('deflate', 'lzma'):
        for f in ('base91', 'base64', 'dense'):
            r = u.pack(files, codec=c, format=f)
            size = len(r['string'].encode('utf-8'))
            if smallest is None or size < smallest[0]:
                smallest = (size, r['entry'])
            size += table[r['entry']]
            if best is None or size < best[0]:
                best = (size, r['entry'])
    res[mode + '/embed'] = [u.pack(files, emit=mode, embed_decoder=True)['entry'], best[1]]
    res[mode + '/plain'] = [u.pack(files, emit=mode)['entry'], smallest[1]]
print(json.dumps(res))`,
    );
    expect(Object.keys(out)).toHaveLength(8);
    for (const [label, [chosen, wanted]] of Object.entries(out as Record<string, string[]>)) {
      expect(chosen, label).toBe(wanted);
    }
  });
});

describe('python: emit equals the Node emit character by character', () => {
  const strings = [
    'a b#c',
    'x+y',
    'quote " back\\slash \u0001 \u007f     \n\t 🙂 日本語',
    '',
  ];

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

  test('module, string, script and html', async () => {
    type Case = {
      result: PackResult;
      mode: string;
      name?: string;
      global?: string;
      sync?: boolean;
      embed?: boolean;
    };
    const cases: Case[] = [];
    for (const codec of ['deflate', 'lzma'] as const) {
      for (const string of strings) {
        for (const mode of ['module', 'string', 'script', 'html', 'xml']) {
          cases.push({ result: fake(codec, string), mode });
          cases.push({
            result: fake(codec, string),
            mode,
            name: 'doc',
            global: 'up$1',
          });
          cases.push({ result: fake(codec, string), mode, sync: true });
          cases.push({
            result: fake(codec, string),
            mode,
            name: 'doc',
            global: 'up$1',
            sync: true,
          });
          cases.push({ result: fake(codec, string), mode, name: 'utfpack' });
          cases.push({ result: fake(codec, string), mode, name: 'x', global: 'x' });
          for (const bad of ['', '1a', 'a-b', 'a b', 'a.b', 'a;b', 'a"b', '日本']) {
            cases.push({ result: fake(codec, string), mode, name: bad });
            cases.push({ result: fake(codec, string), mode, global: bad });
          }
        }
      }
    }
    for (const bad of RESERVED_NAMES) {
      cases.push({ result: fake('deflate', strings[0]!), mode: 'script', name: bad });
      cases.push({ result: fake('deflate', strings[0]!), mode: 'html', global: bad });
    }
    // every case runs by default and with embedDecoder
    const base = cases.slice();
    for (const c of base) {
      cases.push({ ...c, embed: true });
      cases.push({ ...c, embed: false });
    }
    const out = py(
      `res = []
for c in data:
    kw = {}
    if 'name' in c: kw['name'] = c['name']
    if 'global' in c: kw['global_name'] = c['global']
    if 'sync' in c: kw['sync'] = c['sync']
    if 'embed' in c: kw['embed_decoder'] = c['embed']
    try:
        res.append({'ok': u.emit(c['result'], c['mode'], **kw)})
    except ValueError as e:
        res.append({'error': str(e)})
print(json.dumps(res))`,
      { input: cases },
    );
    let ok = 0;
    for (let i = 0; i < cases.length; i++) {
      const c = cases[i]!;
      const label = JSON.stringify({ ...c, result: c.result.codec });
      let expected: string | undefined;
      let message = '';
      try {
        expected = await emit(c.result, c.mode as 'html', {
          ...(c.name === undefined ? {} : { name: c.name }),
          ...(c.global === undefined ? {} : { global: c.global }),
          ...(c.sync === undefined ? {} : { sync: c.sync }),
          ...(c.embed === undefined ? {} : { embedDecoder: c.embed }),
        });
      } catch (error) {
        expected = undefined;
        message = (error as Error).message;
      }
      if (expected === undefined) {
        expect(sameWords(out[i].error), label).toBe(sameWords(message));
      } else {
        expect(out[i].ok, label).toBe(expected);
        ok++;
      }
    }
    expect(ok).toBeGreaterThan(200);
    // the two module forms
    const data = fake('lzma', 'Dx+y');
    expect(await emit(data, 'module')).toBe('export default "Dx+y";\n');
    expect(await emit(data, 'module', { embedDecoder: true })).toBe(
      'import{unpack}from"utfpack/lzma";export default unpack("Dx+y");\n',
    );
  });

  test('scenes: script and html with and without the embedded decoder', async () => {
    type Case = {
      result: SceneResult;
      mode: string;
      global?: string;
      sync?: boolean;
      embed?: boolean;
    };
    const cases: Case[] = [];
    for (const entry of entryNames) {
      const codec = entry.startsWith('utfpack/lzma') ? 'lzma' : 'deflate';
      const format = entry.endsWith('base64')
        ? 'base64'
        : entry.endsWith('dense')
          ? 'dense'
          : 'base91';
      const result: SceneResult = {
        codec,
        format,
        entry,
        strings: { one: 'a b#c', sceneTwo: strings[2]!, $three: '' },
      };
      for (const mode of ['script', 'html', 'module']) {
        cases.push({ result, mode });
        cases.push({ result, mode, global: 'g$1', sync: true });
        cases.push({ result, mode, global: 'a-b' });
      }
      cases.push({
        result: { ...result, strings: { 'a-b': 'x' } },
        mode: 'html',
      });
      cases.push({ result: { ...result, strings: { utfpack: 'x' } }, mode: 'html' });
      cases.push({
        result: { ...result, strings: { g: 'x' } },
        mode: 'script',
        global: 'g',
      });
      cases.push({
        result: { ...result, strings: { utfpack: 'x' } },
        mode: 'script',
        global: 'dec',
      });
    }
    for (const bad of RESERVED_NAMES) {
      const base = {
        codec: 'deflate',
        format: 'base91',
        entry: 'utfpack/base91',
      } as const;
      cases.push({ result: { ...base, strings: { [bad]: 'x' } }, mode: 'html' });
      cases.push({ result: { ...base, strings: { a: 'x' } }, mode: 'script', global: bad });
    }
    const base = cases.slice();
    for (const c of base) {
      cases.push({ ...c, embed: true });
    }
    const out = py(
      `res = []
for c in data:
    kw = {}
    if 'global' in c: kw['global_name'] = c['global']
    if 'sync' in c: kw['sync'] = c['sync']
    if 'embed' in c: kw['embed_decoder'] = c['embed']
    try:
        res.append({'ok': u.emit_scenes(c['result'], c['mode'], **kw)})
    except ValueError as e:
        res.append({'error': str(e)})
print(json.dumps(res))`,
      { input: cases },
    );
    let ok = 0;
    for (let i = 0; i < cases.length; i++) {
      const c = cases[i]!;
      const label = JSON.stringify({ ...c, result: c.result.entry });
      let expected: string | undefined;
      let message = '';
      try {
        expected = await emitScenes(c.result, c.mode as 'html', {
          ...(c.global === undefined ? {} : { global: c.global }),
          ...(c.sync === undefined ? {} : { sync: c.sync }),
          ...(c.embed === undefined ? {} : { embedDecoder: c.embed }),
        });
      } catch (error) {
        expected = undefined;
        message = (error as Error).message;
      }
      if (expected === undefined) {
        expect(sameWords(out[i].error), label).toBe(sameWords(message));
      } else {
        expect(out[i].ok, label).toBe(expected);
        ok++;
      }
    }
    expect(ok).toBeGreaterThanOrEqual(50);
  });

  test('pack_scenes picks one entry for every scene and the output decodes in Node', async () => {
    const files = {
      sceneOne: {
        'a.txt': hex(encoder.encode('こんにちは')),
        'n/b.bin': hex(new Uint8Array([0xff, 0xfe, 0x80])),
      },
      sceneTwo: { 'c.txt': hex(encoder.encode('world')) },
    };
    for (const codec of ['deflate', 'lzma']) {
      const out = py(
        `scenes = {s: {k: bytes.fromhex(v) for k, v in f.items()} for s, f in data['files'].items()}
r = u.pack_scenes(scenes, codec=data['codec'])
r['script'] = u.emit_scenes(r, 'script', global_name='pyDec_' + data['codec'], embed_decoder=True)
print(json.dumps(r))`,
        { input: { files, codec } },
      );
      expect(out.codec).toBe(codec);
      expect(Object.keys(out.strings)).toEqual(['sceneOne', 'sceneTwo']);
      runInThisContext(out.script);
      const g = globalThis as unknown as Record<
        string,
        Promise<Record<string, unknown>>
      >;
      expect(await g.sceneOne).toEqual({
        'a.txt': 'こんにちは',
        'n/b.bin': new Uint8Array([0xff, 0xfe, 0x80]),
      });
      expect(await g.sceneTwo).toEqual({ 'c.txt': 'world' });
    }
  });
});

describe('python: CLI', () => {
  const dir = tempDir('utfpack-py-');
  const source = join(dir, 'source');
  mkdirSync(join(source, 'sub'), { recursive: true });
  writeFileSync(join(source, 'a.txt'), 'こんにちは世界\n');
  writeFileSync(join(source, 'z.txt'), 'Hello, 世界 🙂\n');
  writeFileSync(join(source, 'sub', 'b.json'), '{"a":1,"b":[true,null]}\n');
  const textOnly = join(dir, 'text-only');
  mkdirSync(textOnly);
  writeFileSync(join(textOnly, 'a.txt'), 'こんにちは世界\n');
  writeFileSync(join(textOnly, 'b.txt'), '﻿BOM 付き\n');
  const blob = randomBytes(4096, 0x77777777);
  writeFileSync(join(source, 'blob.bin'), blob);

  function readTree(base: string, rel = ''): Record<string, Buffer> {
    const out: Record<string, Buffer> = {};
    for (const entry of readdirSync(join(base, rel)).sort()) {
      const path = rel === '' ? entry : `${rel}/${entry}`;
      if (statSync(join(base, path)).isDirectory()) {
        Object.assign(out, readTree(base, path));
      } else {
        out[path] = readFileSync(join(base, path));
      }
    }
    return out;
  }

  test('--help prints the usage', () => {
    const result = runPy(['--help']);
    expect(result.status).toBe(0);
    expect(result.stdout).toMatch(/usage:/);
    expect(result.stdout).toMatch(/--scene/);
    expect(result.stdout).toMatch(/--embed-decoder/);
    expect(result.stdout).not.toMatch(/--no-decoder|--served|--cdn|brotli|gzip|https?:/);
  });

  test('pack a folder as a module, then the Node CLI unpacks it', () => {
    const out = join(dir, 'out-module.js');
    const result = runPy(['pack', source, '-o', out, '--codec', 'deflate']);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stderr).toMatch(
      /^codec=deflate format=\w+ entry=utfpack\S* output=\d+ as-is=n\/a\n$/,
    );
    const text = readFileSync(out, 'utf8');
    expect(text).toMatch(/^export default "[A-C][^"]*";\n$/);
    const target = join(dir, 'unpacked');
    const unpacked = runNode(['unpack', out, '-d', target]);
    expect(unpacked.status, unpacked.stderr).toBe(0);
    const tree = readTree(target);
    expect(Object.keys(tree)).toEqual([
      'source/a.txt',
      'source/blob.bin',
      'source/sub/b.json',
      'source/z.txt',
    ]);
    expect(tree['source/a.txt']!.toString('utf8')).toBe('こんにちは世界\n');
    expect(Buffer.compare(tree['source/blob.bin']!, Buffer.from(blob))).toBe(0);
  });

  test('all-text input reports the as-is size as not minified', () => {
    const result = runPy(['pack', textOnly, '--emit', 'string', '--codec', 'deflate']);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stderr).toMatch(
      /^codec=deflate format=\w+ entry=\S+ output=\d+ as-is=\d+ \(not minified\)\n$/,
    );
    const m = /as-is=(\d+)/.exec(result.stderr)!;
    const source = `export default ${JSON.stringify({
      'text-only/a.txt': 'こんにちは世界\n',
      'text-only/b.txt': 'BOM 付き\n',
    })};`;
    expect(Number(m[1])).toBe(Buffer.byteLength(source, 'utf8'));
    expect(result.stdout).not.toMatch(/[\r\n]/);
  });

  test('--emit html and script have no dangerous sequence', () => {
    for (const mode of ['html', 'script']) {
      for (const format of ['base91', 'base64', 'dense']) {
        const result = runPy([
          'pack',
          source,
          '--emit',
          mode,
          '--format',
          format,
          '--codec',
          'lzma',
          '--sync',
          '--name',
          'docs',
          '--embed-decoder',
        ]);
        expect(result.status, result.stderr).toBe(0);
        expectSafe(result.stdout, `${mode}/${format}`);
        expect(result.stdout.startsWith(mode === 'html' ? '<script>var utfpack=' : 'var utfpack=')).toBe(true);
        expect(result.stdout).toMatch(/(^|\n)(<script>)?globalThis\.docs=utfpack\.unpackSync\("/);
        if (mode === 'html') {
          expect(result.stdout.endsWith('</script>\n')).toBe(true);
        }
      }
    }
  });

  test('a single data set: --embed-decoder puts the decoder first, the default is the data alone', () => {
    const file = join(source, 'a.txt');
    // the format is fixed so that the data script is the same with and without the decoder
    const html = runPy(['pack', file, '--emit', 'html', '--codec', 'deflate', '--format', 'base91', '--embed-decoder']);
    expect(html.status, html.stderr).toBe(0);
    expect(html.stdout.startsWith('<script>var utfpack=')).toBe(true);
    expect(html.stdout.split('<script>').length - 1).toBe(2);
    expect(html.stdout.startsWith(`<script>${readFileSync(join(root, 'dist/global/base91.js'), 'utf8')}</script>\n`)).toBe(true);
    const bare = runPy([
      'pack', file, '--emit', 'html', '--codec', 'deflate', '--format', 'base91',
    ]);
    expect(bare.status, bare.stderr).toBe(0);
    expect(html.stdout.endsWith(bare.stdout)).toBe(true);
    expect(bare.stdout.startsWith('<script>globalThis.utfpackData=utfpack.unpack("A')).toBe(true);
  });

  test('--sync narrows auto to lzma for script and html only', () => {
    const file = join(source, 'a.txt');
    const script = runPy(['pack', file, '--emit', 'script', '--sync']);
    expect(script.status, script.stderr).toBe(0);
    expect(script.stderr).toMatch(/codec=lzma /);
    const module = runPy(['pack', file, '--emit', 'module', '--sync']);
    expect(module.status, module.stderr).toBe(0);
    expect(module.stderr).toMatch(/codec=deflate /);
    const bad = runPy(['pack', join(dir, 'missing'), '--emit', 'html', '--codec', 'deflate', '--sync']);
    expect(bad.status).toBe(1);
    expect(bad.stderr).toBe('utfpack: --sync needs the lzma codec\n');
  });

  test('names: reserved words, --global and a name equal to it exit 1 naming the identifier', () => {
    const file = join(source, 'a.txt');
    for (const bad of ['class', 'await', 'location', 'globalThis', '__proto__', 'eval']) {
      for (const flag of ['--name', '--global']) {
        const result = runPy(['pack', file, '--emit', 'script', flag, bad]);
        expect(result.status, `${flag} ${bad}`).toBe(1);
        expect(result.stderr).toBe(`utfpack: ${flag} is a reserved name: ${bad}\n`);
      }
      const scene = runPy(['pack', '--scene', `${bad}=${file}`, '--scene', `b=${file}`]);
      expect(scene.status, `scene ${bad}`).toBe(1);
      expect(scene.stderr).toBe(`utfpack: scene name is a reserved name: ${bad}\n`);
    }
    const same = runPy(['pack', file, '--emit', 'html', '--name', 'utfpack']);
    expect(same.status).toBe(1);
    expect(same.stderr).toBe(
      'utfpack: --name is the same as the decoder global name: utfpack\n',
    );
    const sceneSame = runPy(['pack', '--scene', `utfpack=${file}`, '--scene', `b=${file}`]);
    expect(sceneSame.status).toBe(1);
    expect(sceneSame.stderr).toBe(
      'utfpack: scene name is the same as the decoder global name: utfpack\n',
    );
    // name and global are checked only when they are used
    const unused = runPy([
      'pack', file, '--emit', 'module', '--name', 'class', '--global', '1x', '--codec', 'deflate',
    ]);
    expect(unused.status, unused.stderr).toBe(0);
  });

  test('an empty scene exits 1', () => {
    const empty = join(dir, 'empty-scene');
    mkdirSync(empty, { recursive: true });
    const result = runPy(['pack', '--scene', `a=${source}`, '--scene', `b=${empty}`]);
    expect(result.status).toBe(1);
    expect(result.stderr).toBe('utfpack: empty scene: b\n');
  });

  test('--scene twice makes decoder + scenes, safe to embed', () => {
    const sceneA = join(dir, 'sceneA');
    mkdirSync(join(sceneA, 'n'), { recursive: true });
    writeFileSync(join(sceneA, 'x.txt'), '<script>alert(1)</script><!--   \r\n');
    writeFileSync(join(sceneA, 'n', 'y.bin'), randomBytes(500, 0x1234));
    const sceneB = join(dir, 'scene-b.txt');
    writeFileSync(sceneB, 'plain ascii\n');
    const out = join(dir, 'scenes.html');
    const result = runPy([
      'pack',
      '--scene',
      `alpha=${sceneA}`,
      '--scene',
      `beta=${sceneB}`,
      '-o',
      out,
      '--emit',
      'html',
      '--embed-decoder',
    ]);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stderr).toMatch(
      /^codec=\w+ format=\w+ entry=\S+ decoder=\d+ scenes: alpha=\d+ beta=\d+ output=\d+\n$/,
    );
    const html = readFileSync(out, 'utf8');
    expect(html.startsWith('<script>var utfpack=')).toBe(true);
    expect(html.split('var utfpack=').length - 1).toBe(1);
    expect(html.split('<script>').length - 1).toBe(3);
    expect(html.split('</script>').length - 1).toBe(3);
    expectSafe(html, 'scenes html');
    expect(html).toContain('<script>globalThis.alpha=utfpack.unpack("');
    expect(html).toContain('<script>globalThis.beta=utfpack.unpack("');
    const bytes = Number(/output=(\d+)/.exec(result.stderr)![1]);
    expect(bytes).toBe(Buffer.byteLength(html, 'utf8'));

    const bare = runPy([
      'pack',
      '--scene',
      `alpha=${sceneA}`,
      '--scene',
      `beta=${sceneB}`,
      '--emit',
      'html',
    ]);
    expect(bare.status, bare.stderr).toBe(0);
    expect(bare.stdout).not.toContain('var utfpack=');
    expect(bare.stderr).toMatch(/decoder=0 /);
  });

  test('scene script decodes in Node (file scene named by its file name)', async () => {
    const sceneDir = join(dir, 'vmScene');
    mkdirSync(sceneDir, { recursive: true });
    writeFileSync(join(sceneDir, 'k.txt'), 'こんにちは');
    const sceneFile = join(dir, 'single.txt');
    writeFileSync(sceneFile, 'world');
    const result = runPy([
      'pack',
      '--scene',
      `pyVmOne=${sceneDir}`,
      '--scene',
      `pyVmTwo=${sceneFile}`,
      '--emit',
      'script',
      '--global',
      'pyVmDec',
      '--codec',
      'lzma',
      '--sync',
      '--embed-decoder',
    ]);
    expect(result.status, result.stderr).toBe(0);
    runInThisContext(result.stdout);
    const g = globalThis as unknown as Record<string, Record<string, unknown>>;
    expect(g.pyVmOne).toEqual({ 'k.txt': 'こんにちは' });
    expect(g.pyVmTwo).toEqual({ 'single.txt': 'world' });
  });

  test('decoder command equals the Node CLI', { timeout: 120_000 }, () => {
    for (const entry of entryNames) {
      for (const extra of [
        [],
        ['--emit', 'html'],
        ['--emit', 'script', '--global', 'foo'],
        ['--emit', 'html', '--global', 'a$1'],
      ]) {
        const args = ['decoder', '--entry', entry, ...extra];
        const python = runPy(args);
        const node = runNode(args);
        expect(python.status, `${args.join(' ')}: ${python.stderr}`).toBe(0);
        expect(python.stdout, args.join(' ')).toBe(node.stdout);
      }
    }
    const out = join(dir, 'decoder.js');
    expect(runPy(['decoder', '--entry', 'utfpack', '-o', out]).status).toBe(0);
    expect(readFileSync(out, 'utf8')).toBe(
      `${readFileSync(join(root, 'dist/global/utfpack.js'), 'utf8')}\n`,
    );
  });

  test('errors exit 1 with a utfpack: line', () => {
    const other = join(dir, 'other.txt');
    writeFileSync(other, 'x');
    const cases: string[][] = [
      ['pack', join(dir, 'missing')],
      ['pack'],
      ['pack', source, '--emit', 'script', '--name', 'a-b'],
      ['pack', source, '--emit', 'script', '--global', '1a'],
      ['pack', source, '--emit', 'script', '--name', 'class'],
      ['pack', source, '--emit', 'html', '--global', 'location'],
      ['pack', source, '--emit', 'html', '--name', 'utfpack'],
      ['pack', source, '--no-decoder'],
      ['pack', source, '--cdn', 'https://example.com/utfpack'],
      ['pack', source, '--codec', 'zip'],
      ['pack', source, '--format', 'base85'],
      ['pack', source, '--served', 'br'],
      ['pack', source, '--emit', 'xml'],
      ['pack', source, '--no-such-option'],
      ['decoder', '--entry', 'utfpack/nope'],
      ['pack', source, '--string', '--emit', 'html'],
      ['pack', source, '--codec', 'deflate', '--sync', '--emit', 'script'],
      ['pack', '--scene', `a=${other}`, '--scene', `a=${other}`],
      ['pack', '--scene', `a-b=${other}`],
      ['pack', '--scene', `a=${other}`, source],
      ['pack', '--scene', `a=${other}`, '--emit', 'module'],
      ['pack', '--scene', `a=${other}`, '--name', 'x'],
      ['pack', '--scene', 'a='],
      ['pack', '--scene', 'noequals'],
      ['decoder'],
      ['decoder', '--entry', 'utfpack', '--emit', 'module'],
      ['decoder', '--entry', 'utfpack', '--global', 'a-b'],
    ];
    for (const args of cases) {
      const result = runPy(args);
      const label = args.join(' ');
      // Both argparse usage errors and other errors give exit code 1 and one line starting with utfpack:
      expect(result.status, label).toBe(1);
      expect(result.stderr, label).toMatch(/^utfpack: .*\n$/);
    }
  }, 60_000);

  test('symlinks are skipped with a message; duplicate names are refused', () => {
    const tree = join(dir, 'links');
    mkdirSync(tree);
    writeFileSync(join(tree, 'real.txt'), 'real');
    symlinkSync(join(tree, 'real.txt'), join(tree, 'link.txt'));
    const result = runPy(['pack', tree, '--emit', 'string', '--codec', 'deflate']);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stderr).toMatch(/utfpack: skipping symlink: .*link\.txt\n/);

    const first = join(dir, 'dup1');
    const second = join(dir, 'dup2');
    mkdirSync(first);
    mkdirSync(second);
    writeFileSync(join(first, 'same.txt'), '1');
    writeFileSync(join(second, 'same.txt'), '2');
    // the same file name in different folders is fine when --base keeps the folder in the name
    const distinct = runPy(['pack', first, second, '--base', dir, '--emit', 'string']);
    expect(distinct.status, distinct.stderr).toBe(0);
    const clash = runPy([
      'pack',
      join(first, 'same.txt'),
      join(second, 'same.txt'),
      '--emit',
      'string',
    ]);
    expect(clash.status).toBe(1);
    expect(clash.stderr).toMatch(/^utfpack: duplicate name: same\.txt\n$/);
  });
});

describe('python: defaults equal Node (data only, dense allowed)', () => {
  const dir = tempDir('utfpack-py-defaults-');
  const records = join(dir, 'records.json');
  {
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
    writeFileSync(records, JSON.stringify(rows, null, 1));
  }
  const small = join(dir, 'small.txt');
  writeFileSync(small, 'こんにちは世界 hello\n'.repeat(20));
  const big = join(dir, 'big-japanese.txt');
  writeFileSync(big, japaneseText(240 * 1024, 0x51ed270b));

  // the data string differs between the compressors; the rest of the output is the same
  // (the marker stays: it is the same for the same codec and format)
  const shape = (text: string): string =>
    text.replace(/(unpack(?:Sync)?\(|export default )"([A-F])[^"]*"/g, '$1"$2…"');
  const pick = (stderr: string): string =>
    /codec=(\w+) format=(\w+) entry=(\S+)/.exec(stderr)!.slice(1).join(' ');

  test('the default module exports the string, like Node', () => {
    for (const file of [small, records]) {
      const py = runPy(['pack', file]);
      const nd = runNode(['pack', file]);
      expect(py.status, py.stderr).toBe(0);
      expect(nd.status, nd.stderr).toBe(0);
      expect(py.stdout).toMatch(/^export default "[A-F][^"]*";\n$/);
      expect(py.stdout).not.toContain('import');
      expect(py.stdout).not.toContain('://');
      expect(pick(py.stderr), file).toBe(pick(nd.stderr));
      expect(shape(py.stdout)).toBe(shape(nd.stdout));
      expect(shape(py.stdout)).toMatch(/^export default "[A-F]…";\n$/);
    }
  });

  test('the default html has only the data script: no script src, no inline decoder, like Node', () => {
    for (const file of [small, records]) {
      const py = runPy(['pack', file, '--emit', 'html']);
      const nd = runNode(['pack', file, '--emit', 'html']);
      expect(py.status, py.stderr).toBe(0);
      expect(py.stdout).not.toContain('<script src=');
      expect(py.stdout).not.toContain('integrity=');
      expect(py.stdout).not.toContain('var utfpack=');
      expect(py.stdout).toMatch(/^<script>globalThis\.utfpackData=utfpack\.unpack\(".*"\);<\/script>\n$/s);
      expect(pick(py.stderr), file).toBe(pick(nd.stderr));
      expect(shape(py.stdout)).toBe(shape(nd.stdout));
    }
  });

  test('the default script holds only the data script, like Node', () => {
    const py = runPy(['pack', small, '--emit', 'script']);
    const nd = runNode(['pack', small, '--emit', 'script']);
    expect(py.status, py.stderr).toBe(0);
    expect(py.stdout.startsWith('globalThis.utfpackData=utfpack.unpack("')).toBe(true);
    expect(pick(py.stderr)).toBe(pick(nd.stderr));
    expect(shape(py.stdout)).toBe(shape(nd.stdout));
  });

  test('--embed-decoder gives the package import and the inline decoder, like Node', () => {
    for (const file of [small, records]) {
      for (const mode of ['module', 'html', 'script']) {
        const args = ['pack', file, '--emit', mode, '--embed-decoder'];
        const py = runPy(args);
        const nd = runNode(args);
        expect(py.status, `${mode}: ${py.stderr}`).toBe(0);
        expect(pick(py.stderr), `${mode} ${file}`).toBe(pick(nd.stderr));
        expect(shape(py.stdout), `${mode} ${file}`).toBe(shape(nd.stdout));
      }
    }
    const module = runPy(['pack', small, '--embed-decoder']);
    expect(module.stdout).toMatch(/^import\{unpack\}from"utfpack\/[a-z0-9-]+";export default unpack\("[A-F]/);
  });

  test('the decoder size changes the pick the same way as in Node', () => {
    const plain = runPy(['pack', records, '--emit', 'html']);
    const embed = runPy(['pack', records, '--emit', 'html', '--embed-decoder']);
    expect(plain.stderr).toMatch(/codec=lzma /);
    expect(embed.stderr).toMatch(/codec=deflate /);
  });

  test('dense is a candidate by default and --ascii leaves it out', () => {
    const dflt = runPy(['pack', big, '--emit', 'string']);
    const nd = runNode(['pack', big, '--emit', 'string']);
    expect(dflt.status, dflt.stderr).toBe(0);
    expect(dflt.stderr).toMatch(/format=dense /);
    expect(nd.stderr).toMatch(/format=dense /);
    const ascii = runPy(['pack', big, '--emit', 'string', '--ascii']);
    expect(ascii.status, ascii.stderr).toBe(0);
    expect(ascii.stderr).not.toMatch(/format=dense /);
    expect(/^[\x20-\x7e]*$/.test(ascii.stdout)).toBe(true);
  }, 120_000);

  test('--ascii --format dense and --utf8 fail; --global names the decoder of the page', () => {
    const cases: [string[], RegExp][] = [
      [['--ascii', '--format', 'dense'], /^utfpack: --ascii cannot be combined with --format dense\n$/],
      [['--utf8'], /^utfpack: .*--utf8/],
    ];
    for (const [args, message] of cases) {
      const py = runPy(['pack', small, ...args]);
      expect(py.status, args.join(' ')).toBe(1);
      expect(py.stdout, args.join(' ')).toBe('');
      expect(py.stderr, args.join(' ')).toMatch(message);
    }
    const ok = runPy(['pack', small, '--emit', 'html', '--global', 'x', '--embed-decoder']);
    expect(ok.status, ok.stderr).toBe(0);
    expect(ok.stdout.startsWith('<script>var x=')).toBe(true);
    const dflt = runPy(['pack', small, '--emit', 'html', '--global', 'x']);
    const nd = runNode(['pack', small, '--emit', 'html', '--global', 'x']);
    expect(dflt.status, dflt.stderr).toBe(0);
    expect(dflt.stdout).toMatch(/^<script>globalThis\.utfpackData=x\.unpack\(".*"\);<\/script>\n$/s);
    expect(shape(dflt.stdout)).toBe(shape(nd.stdout));
  });

  test('the Python API: defaults, ascii and embed_decoder', () => {
    const out = py(
      `files = {'a.txt': 'こんにちは'}
d = u.pack(files)
e = u.pack(files, embed_decoder=True)
errors = []
def attempt(fn):
    try:
        fn()
        errors.append('no error')
    except ValueError as err:
        errors.append(str(err))
attempt(lambda: u.pack(files, ascii=True, format='dense'))
attempt(lambda: u.emit(d, 'html', name='utfpack'))
attempt(lambda: u.emit(d, 'html', sync=True))
html_up = u.emit(d, 'html', global_name='up')
print(json.dumps({'d': d, 'e': e, 'errors': errors,
                  'module': u.emit(d, 'module'), 'embedded': u.emit(d, 'module', embed_decoder=True),
                  'asc': u.pack(files, ascii=True)['format'], 'html_up': html_up}))`,
    );
    expect(out.d.module).toBe(`export default ${JSON.stringify(out.d.string)};\n`);
    expect(out.module).toBe(out.d.module);
    expect(out.html_up).toBe(
      `<script>globalThis.utfpackData=up.unpack(${JSON.stringify(out.d.string)});</script>\n`,
    );
    expect(out.e.module).toBe(
      `import{unpack}from"${out.e.entry}";export default unpack(${JSON.stringify(out.e.string)});\n`,
    );
    expect(out.embedded).toBe(
      `import{unpack}from"${out.d.entry}";export default unpack(${JSON.stringify(out.d.string)});\n`,
    );
    expect(out.asc).not.toBe('dense');
    for (const message of out.errors as string[]) expect(message).toMatch(/^utfpack: /);
    expect(out.errors).toHaveLength(3);
  });
});
