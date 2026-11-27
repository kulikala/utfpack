import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { DECODER_BYTES, GLOBAL_DECODER_BYTES } from '../src/pack.ts';
import {
  cdnMjsEntries,
  dangerous,
  esmEntries,
  globalEntries,
  measureCdnFile,
  measureEsm,
  measureGlobalFile,
} from '../scripts/measure.ts';

// Byte size after minify uses the same measurement as scripts/size.ts (scripts/measure.ts)

function pythonConstants(): {
  d: typeof DECODER_BYTES;
  g: typeof GLOBAL_DECODER_BYTES;
} {
  const code =
    'import sys, json\n' +
    'sys.path.insert(0, sys.argv[1])\n' +
    'import utfpack_pack as u\n' +
    "print(json.dumps({'d': u.DECODER_BYTES, 'g': u.GLOBAL_DECODER_BYTES}))\n";
  const result = spawnSync(
    'python3',
    ['-I', '-S', '-c', code, join(process.cwd(), 'python')],
    { encoding: 'utf8' },
  );
  expect(result.status, result.stderr).toBe(0);
  return JSON.parse(result.stdout);
}

describe('decoder sizes', () => {
  test('seven entries: the universal decoder and one per format', () => {
    const entries = [
      'utfpack',
      'utfpack/base91',
      'utfpack/base64',
      'utfpack/dense',
      'utfpack/lzma',
      'utfpack/lzma-base64',
      'utfpack/lzma-dense',
    ];
    expect(Object.keys(DECODER_BYTES)).toEqual(entries);
    expect(Object.keys(GLOBAL_DECODER_BYTES)).toEqual(entries);
    expect(esmEntries.map((e) => e.entry)).toEqual(entries);
    expect(globalEntries.map((e) => e.entry)).toEqual(entries);
    expect(cdnMjsEntries.map((e) => e.entry)).toEqual(entries);
  });

  for (const { entry, budget } of esmEntries) {
    test(`${entry}: DECODER_BYTES equals the measured ESM bundle, within ${budget} bytes`, async () => {
      const m = await measureEsm(entry);
      expect(m.min, `${entry} budget`).toBeLessThanOrEqual(budget);
      expect(m.min, `correct DECODER_BYTES[${JSON.stringify(entry)}]`).toBe(
        DECODER_BYTES[entry],
      );
    });
  }

  for (const { entry, file, budget } of globalEntries) {
    test(`${file}: GLOBAL_DECODER_BYTES equals the measured file, within ${budget} bytes`, () => {
      const m = measureGlobalFile(file);
      expect(m.min, `${file} budget`).toBeLessThanOrEqual(budget);
      expect(m.min, `correct GLOBAL_DECODER_BYTES[${JSON.stringify(entry)}]`).toBe(
        GLOBAL_DECODER_BYTES[entry],
      );
    });
  }

  test('the Python constants equal the Node constants', () => {
    const python = pythonConstants();
    expect(python.d).toEqual(DECODER_BYTES);
    expect(python.g).toEqual(GLOBAL_DECODER_BYTES);
  });
});

describe('dist/cdn modules', () => {
  for (const { file, budget } of cdnMjsEntries) {
    test(`${file}: within ${budget} bytes and free of forbidden sequences`, () => {
      const m = measureCdnFile(file);
      expect(m.min, `${file} min`).toBeLessThanOrEqual(budget);
      const found = dangerous.filter((d) => d.test(m.text)).map((d) => d.label);
      expect(found, `${file} forbidden sequences`).toEqual([]);
    });
  }
});
