// The string format: one marker character for the codec and the format
// (format version 1), then the encoded bytes. Node and Python write the same
// strings; each single-format decoder accepts only its own marker; the
// universal decoder reads the marker and decodes all six.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, test } from 'vitest';
import { decode91 } from '../src/base91.ts';
import type { Unpacked } from '../src/container.ts';
import { decodeBytes } from '../src/engine.ts';
import { MARKERS } from '../src/entries.ts';
import { UtfpackError } from '../src/errors.ts';
import { pack } from '../src/pack.ts';
import type { RealCodec, RealFormat } from '../src/pack.ts';
import { dense } from '../src/profiles.ts';
import * as universal from '../src/index.ts';
import * as base91 from '../src/base91-entry.ts';
import * as base64 from '../src/base64.ts';
import * as denseEntry from '../src/dense.ts';
import * as lzma from '../src/lzma-entry.ts';
import * as lzmaBase64 from '../src/lzma-base64.ts';
import * as lzmaDense from '../src/lzma-dense.ts';

interface Decoder {
  unpack(s: string): Promise<Unpacked>;
  unpackSync?(s: string): Unpacked;
}

const combos: {
  codec: RealCodec;
  format: RealFormat;
  marker: string;
  entry: string;
  decoder: Decoder;
}[] = [
  { codec: 'deflate', format: 'base91', marker: 'A', entry: 'utfpack/base91', decoder: base91 },
  { codec: 'deflate', format: 'base64', marker: 'B', entry: 'utfpack/base64', decoder: base64 },
  { codec: 'deflate', format: 'dense', marker: 'C', entry: 'utfpack/dense', decoder: denseEntry },
  { codec: 'lzma', format: 'base91', marker: 'D', entry: 'utfpack/lzma', decoder: lzma },
  { codec: 'lzma', format: 'base64', marker: 'E', entry: 'utfpack/lzma-base64', decoder: lzmaBase64 },
  { codec: 'lzma', format: 'dense', marker: 'F', entry: 'utfpack/lzma-dense', decoder: lzmaDense },
];

const root = process.cwd();
const pyDir = join(root, 'python');
const pyFile = join(pyDir, 'utfpack_pack.py');
const nodeBin = join(root, 'bin/utfpack.js');

const tmpRoots: string[] = [];
afterAll(() => {
  for (const dir of tmpRoots) rmSync(dir, { recursive: true, force: true });
});
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'utfpack-format-'));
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

// python3 -I -S -c: the snippet runs after `import utfpack_pack as u`; input is JSON on stdin.
function py(code: string, input: unknown): any {
  const script =
    `import sys, json\nsys.path.insert(0, sys.argv[1])\nimport utfpack_pack as u\n` +
    `data = json.loads(sys.stdin.read() or 'null')\n${code}\n`;
  const result = spawnSync('python3', ['-I', '-S', '-c', script, pyDir], {
    encoding: 'utf8',
    input: JSON.stringify(input),
    maxBuffer: 1 << 29,
  });
  if (result.status !== 0) throw new Error(`python3 failed (${result.status}): ${result.stderr}`);
  return JSON.parse(result.stdout);
}

/** The compressed bytes inside a packed string (the part after the marker, decoded). */
function compressedBytes(string: string, format: RealFormat): Uint8Array {
  const text = string.slice(1);
  if (format === 'base91') return decode91(text);
  if (format === 'base64') return new Uint8Array(Buffer.from(text, 'base64'));
  return decodeBytes(dense, text);
}

const sample = {
  // Multibyte sample: Japanese text with an emoji exercises non-ASCII text handling
  'ja.txt': 'こんにちは世界 🙂\n日本語のテキスト\n'.repeat(8),
  'blob.bin': randomBytes(3000, 0x51ed270b),
  'empty.txt': '',
};

async function rejection(run: () => unknown): Promise<unknown> {
  try {
    await run();
  } catch (error) {
    return error;
  }
  return undefined;
}

describe('the marker', () => {
  test('the six markers are A to F, in the order codec then format', () => {
    expect(MARKERS).toBe('ABCDEF');
    expect(combos.map((c) => c.marker).join('')).toBe(MARKERS);
  });

  for (const combo of combos) {
    test(`${combo.codec}/${combo.format} starts with ${combo.marker}; Python writes the identical string`, async () => {
      const result = await pack(sample, { codec: combo.codec, format: combo.format });
      expect(result.string[0]).toBe(combo.marker);
      expect(result.entry).toBe(combo.entry);
      // the rest of the string is the encoded bytes alone
      const body = result.string.slice(1);
      if (combo.format === 'base91') expect(body).toMatch(/^[\x20-\x7e]*$/);
      if (combo.format === 'base64') expect(body).toMatch(/^[A-Za-z0-9+/]*={0,2}$/);

      // Python and Node compress differently (zlib and liblzma against zopfli
      // and the lzma package), so the same compressed bytes go through the
      // Python encoder: marker and encoding must give the identical string.
      const bytes = compressedBytes(result.string, combo.format);
      const out = py(
        `raw = bytes.fromhex(data['hex'])
r = u.pack({'ja.txt': data['text'], 'blob.bin': bytes.fromhex(data['blob']), 'empty.txt': ''},
           codec=data['codec'], format=data['format'])
print(json.dumps({'same': u._encode_format(raw, data['codec'], data['format']),
                  'own': r['string'], 'entry': r['entry'], 'markers': u._MARKERS}))`,
        {
          hex: Buffer.from(bytes).toString('hex'),
          text: sample['ja.txt'],
          blob: Buffer.from(sample['blob.bin']).toString('hex'),
          codec: combo.codec,
          format: combo.format,
        },
      );
      expect(out.markers).toBe(MARKERS);
      expect(out.same).toBe(result.string);
      expect(out.own[0]).toBe(combo.marker);
      expect(out.entry).toBe(combo.entry);
      // Python's own string decodes with the decoder of the format and with the universal one
      expect(await combo.decoder.unpack(out.own)).toEqual(sample);
      expect(await universal.unpack(out.own)).toEqual(sample);
    });
  }

  test('the CLIs write the marker in every output form', () => {
    const dir = tempDir();
    const file = join(dir, 'a.txt');
    writeFileSync(file, 'hello hello hello\n');
    for (const [label, command, script] of [
      ['node', process.execPath, nodeBin],
      ['python', 'python3', pyFile],
    ] as const) {
      for (const combo of combos) {
        const fixed = ['--codec', combo.codec, '--format', combo.format];
        const run = (args: string[]): string => {
          const r = spawnSync(command, [script, 'pack', file, ...fixed, ...args], { encoding: 'utf8' });
          expect(r.status, `${label} ${args.join(' ')}: ${r.stderr}`).toBe(0);
          return r.stdout;
        };
        const string = run(['--emit', 'string']);
        const where = `${label} ${combo.codec}/${combo.format}`;
        expect(string[0], where).toBe(combo.marker);
        const quoted = JSON.stringify(string);
        expect(run([]), where).toBe(`export default ${quoted};\n`);
        expect(run(['--embed-decoder']), where).toBe(
          `import{unpack}from"${combo.entry}";export default unpack(${quoted});\n`,
        );
        expect(run(['--emit', 'script']), where).toBe(`globalThis.utfpackData=utfpack.unpack(${quoted});\n`);
        expect(run(['--emit', 'html']), where).toBe(
          `<script>globalThis.utfpackData=utfpack.unpack(${quoted});</script>\n`,
        );
      }
    }
  }, 120_000);
});

describe('single-format decoders check the marker', () => {
  let strings: Record<string, string>;

  async function packed(): Promise<Record<string, string>> {
    if (strings === undefined) {
      strings = {};
      for (const combo of combos) {
        strings[combo.marker] = (await pack(sample, { codec: combo.codec, format: combo.format })).string;
      }
    }
    return strings;
  }

  for (const combo of combos) {
    test(`${combo.entry} decodes ${combo.marker} and rejects everything else with bad-format`, async () => {
      const all = await packed();
      expect(await combo.decoder.unpack(all[combo.marker]!)).toEqual(sample);
      if (combo.codec === 'lzma') {
        expect(combo.decoder.unpackSync!(all[combo.marker]!)).toEqual(sample);
      } else {
        expect(combo.decoder.unpackSync).toBeUndefined();
      }

      const own = all[combo.marker]!;
      const wrong: [string, string][] = [
        ...combos
          .filter((other) => other.marker !== combo.marker)
          .map((other): [string, string] => [`marker ${other.marker}`, all[other.marker]!]),
        // the data of this format under another marker, and without a marker
        ...[...MARKERS]
          .filter((m) => m !== combo.marker)
          .map((m): [string, string] => [`own data marked ${m}`, m + own.slice(1)]),
        ['unmarked', own.slice(1)],
        ['empty', ''],
        ['lower case marker', combo.marker.toLowerCase() + own.slice(1)],
        ['unknown marker G', 'G' + own.slice(1)],
        ['unknown marker 1', '1' + own.slice(1)],
        ['a space first', ' ' + own],
      ];
      for (const [label, string] of wrong) {
        // "unmarked" may by chance start with this marker; then it is not a wrong-marker case
        if (string[0] === combo.marker) continue;
        const error = await rejection(() => combo.decoder.unpack(string));
        expect(error, `${combo.entry} unpack: ${label}`).toBeInstanceOf(UtfpackError);
        expect((error as UtfpackError).code, `${combo.entry} unpack: ${label}`).toBe('bad-format');
        expect((error as UtfpackError).name).toBe('UtfpackError');
        if (combo.decoder.unpackSync !== undefined) {
          const sync = await rejection(() => combo.decoder.unpackSync!(string));
          expect(sync, `${combo.entry} unpackSync: ${label}`).toBeInstanceOf(UtfpackError);
          expect((sync as UtfpackError).code, `${combo.entry} unpackSync: ${label}`).toBe('bad-format');
        }
      }
      // not a string at all
      for (const value of [undefined, null, 1, ['A']]) {
        const error = await rejection(() => combo.decoder.unpack(value as never));
        expect(error, String(value)).toBeInstanceOf(UtfpackError);
        expect((error as UtfpackError).code).toBe('bad-format');
      }
    });
  }

  test('unpack reports a wrong marker as a rejected promise, unpackSync throws', async () => {
    const all = await packed();
    const promise = lzma.unpack(all.A!);
    expect(promise).toBeInstanceOf(Promise);
    await expect(promise).rejects.toMatchObject({ code: 'bad-format' });
    expect(() => lzma.unpackSync(all.A!)).toThrow(UtfpackError);
  });
});

describe('the universal decoder', () => {
  test('unpack decodes all six formats; unpackSync the lzma ones', async () => {
    for (const combo of combos) {
      const label = `${combo.codec}/${combo.format}`;
      const { string } = await pack(sample, { codec: combo.codec, format: combo.format });
      expect(await universal.unpack(string), label).toEqual(sample);
      if (combo.codec === 'lzma') {
        expect(universal.unpackSync(string), label).toEqual(sample);
      } else {
        const error = await rejection(() => universal.unpackSync(string));
        expect(error, label).toBeInstanceOf(UtfpackError);
        expect((error as UtfpackError).code, label).toBe('bad-format');
        expect((error as UtfpackError).message, label).toMatch(/unpackSync needs an lzma string/);
      }
    }
  });

  test('an empty string, an unknown marker and a non-string are bad-format', async () => {
    const { string } = await pack(sample, { codec: 'lzma', format: 'base91' });
    for (const bad of ['', 'G' + string.slice(1), 'a' + string.slice(1), string.slice(1).replace(/^[A-F]+/, ''), '\u0000', '🙂']) {
      const error = await rejection(() => universal.unpack(bad));
      expect(error, JSON.stringify(bad.slice(0, 8))).toBeInstanceOf(UtfpackError);
      expect((error as UtfpackError).code).toBe('bad-format');
      expect(() => universal.unpackSync(bad)).toThrow(UtfpackError);
    }
    for (const value of [undefined, null, 65, {}]) {
      await expect(universal.unpack(value as never)).rejects.toMatchObject({ code: 'bad-format' });
    }
  });

  test('LZMA strings decode without DecompressionStream; deflate strings need it', async () => {
    const saved = globalThis.DecompressionStream;
    const strings: [string, string][] = [];
    for (const combo of combos) {
      strings.push([combo.codec, (await pack(sample, { codec: combo.codec, format: combo.format })).string]);
    }
    // any use of DecompressionStream fails while it is replaced
    let touched = 0;
    Object.defineProperty(globalThis, 'DecompressionStream', {
      configurable: true,
      get() {
        touched++;
        throw new ReferenceError('DecompressionStream is not defined');
      },
    });
    try {
      for (const [codec, string] of strings) {
        if (codec === 'lzma') {
          const before = touched;
          expect(await universal.unpack(string)).toEqual(sample);
          expect(universal.unpackSync(string)).toEqual(sample);
          expect(touched, 'the LZMA path does not look at DecompressionStream').toBe(before);
        } else {
          const before = touched;
          await expect(universal.unpack(string)).rejects.toBeInstanceOf(ReferenceError);
          expect(touched).toBe(before + 1);
        }
      }
    } finally {
      Object.defineProperty(globalThis, 'DecompressionStream', {
        configurable: true,
        writable: true,
        value: saved,
      });
    }
    expect(await universal.unpack(strings[0]![1])).toEqual(sample);
  });

  test('the deflate path is DecompressionStream("deflate-raw")', () => {
    const source = readFileSync(join(root, 'src/entries.ts'), 'utf8');
    expect(source).toContain("new DecompressionStream('deflate-raw')");
    expect(source.split('DecompressionStream').length - 1).toBe(1);
    for (const file of ['index.ts', 'base91-entry.ts', 'base64.ts', 'dense.ts', 'lzma-entry.ts', 'lzma-base64.ts', 'lzma-dense.ts', 'lzma.ts']) {
      // only comments may name it outside entries.ts
      const code = readFileSync(join(root, 'src', file), 'utf8').replace(/^\s*\/\/.*$/gm, '');
      expect(code, file).not.toContain('DecompressionStream');
    }
  });
});

describe('round trips', () => {
  const lengths = [0, 1, 2, 3, 13, 14, 100, 871, 872, 873, 5000, 70000];

  test('Node: random bytes of many lengths, every format, both kinds of decoder', async () => {
    for (const combo of combos) {
      for (let i = 0; i < lengths.length; i++) {
        const data = randomBytes(lengths[i]!, 0x3000 + i);
        // Multibyte sample: a Japanese file name exercises non-ASCII names
        const files = { 'r.bin': data, 'name 日本.bin': randomBytes(7, i) };
        const { string } = await pack(files, { codec: combo.codec, format: combo.format });
        const label = `${combo.codec}/${combo.format} length ${lengths[i]}`;
        expect(string[0], label).toBe(combo.marker);
        const got = await universal.unpack(string);
        expect(Buffer.compare(Buffer.from(got['r.bin'] as Uint8Array), Buffer.from(data)), label).toBe(0);
        expect(got['name 日本.bin'], label).toEqual(files['name 日本.bin']);
        expect(await combo.decoder.unpack(string), label).toEqual(got);
      }
    }
  }, 300_000);

  test('Python: random bytes of many lengths, every format, decoded in Node', async () => {
    const inputs = lengths.map((n, i) => Buffer.from(randomBytes(n, 0x4000 + i)).toString('hex'));
    const out = py(
      `res = []
for c in ('deflate', 'lzma'):
    for f in ('base91', 'base64', 'dense'):
        res.append([u.pack({'r.bin': bytes.fromhex(h)}, codec=c, format=f)['string'] for h in data])
print(json.dumps(res))`,
      inputs,
    );
    for (let c = 0; c < combos.length; c++) {
      const combo = combos[c]!;
      for (let i = 0; i < lengths.length; i++) {
        const string = out[c][i] as string;
        const label = `${combo.codec}/${combo.format} length ${lengths[i]}`;
        expect(string[0], label).toBe(combo.marker);
        const got = (await universal.unpack(string))['r.bin'];
        // an empty file and a file of valid UTF-8 come back as a string
        const bytes = typeof got === 'string' ? Buffer.from(got, 'utf8') : Buffer.from(got!);
        expect(bytes.toString('hex'), label).toBe(inputs[i]);
        expect(await combo.decoder.unpack(string), label).toEqual(await universal.unpack(string));
      }
    }
  }, 300_000);

  // datasets/ is rebuilt by scripts/make-datasets.sh and is not in the repository
  const textDir = join(root, 'datasets/text');
  const haveDatasets = existsSync(textDir);
  // words.txt (2.5 MB) and the two largest texts are left to scripts/archive-compare.mjs
  const names = haveDatasets
    ? readdirSync(textDir).filter((name) => readFileSync(join(textDir, name)).length <= 100 * 1024).sort()
    : [];

  function expectDataset(got: Unpacked, label: string): void {
    expect(Object.keys(got).sort(), label).toEqual(names);
    for (const name of names) {
      const want = readFileSync(join(textDir, name));
      const value = got[name]!;
      const bytes = typeof value === 'string' ? Buffer.from(value, 'utf8') : Buffer.from(value);
      expect(Buffer.compare(bytes, want), `${label}: ${name}`).toBe(0);
    }
  }

  test.skipIf(!haveDatasets)('Node: the files of datasets/text, every format', async () => {
    expect(names.length).toBeGreaterThanOrEqual(3);
    const files = Object.fromEntries(names.map((name) => [name, new Uint8Array(readFileSync(join(textDir, name)))]));
    for (const combo of combos) {
      const label = `node ${combo.codec}/${combo.format}`;
      const { string } = await pack(files, { codec: combo.codec, format: combo.format });
      expect(string[0], label).toBe(combo.marker);
      expectDataset(await universal.unpack(string), label);
      expectDataset(await combo.decoder.unpack(string), `${label} (${combo.entry})`);
    }
  }, 600_000);

  test.skipIf(!haveDatasets)('Python: the files of datasets/text, every format, decoded in Node', async () => {
    const dir = tempDir();
    for (const combo of combos) {
      const label = `python ${combo.codec}/${combo.format}`;
      const out = join(dir, `${combo.codec}-${combo.format}.txt`);
      const r = spawnSync(
        'python3',
        [pyFile, 'pack', ...names.map((name) => join(textDir, name)), '--emit', 'string', '--codec', combo.codec, '--format', combo.format, '-o', out],
        { encoding: 'utf8' },
      );
      expect(r.status, r.stderr).toBe(0);
      const string = readFileSync(out, 'utf8');
      expect(string[0], label).toBe(combo.marker);
      expectDataset(await universal.unpack(string), label);
      expectDataset(await combo.decoder.unpack(string), `${label} (${combo.entry})`);
      // and back to files with the Node CLI, which reads the marker
      const target = join(dir, `${combo.codec}-${combo.format}-out`);
      const u = spawnSync(process.execPath, [nodeBin, 'unpack', out, '-d', target], { encoding: 'utf8' });
      expect(u.status, u.stderr).toBe(0);
      for (const name of names) {
        expect(Buffer.compare(readFileSync(join(target, name)), readFileSync(join(textDir, name))), `${label}: ${name}`).toBe(0);
      }
    }
  }, 600_000);
});
