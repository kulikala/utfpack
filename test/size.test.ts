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

// min・gzip -9・brotli 11 は scripts/size.ts と同じ計測（scripts/measure.ts）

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
  for (const { entry } of esmEntries) {
    test(`${entry}: DECODER_BYTES equals the measured ESM bundle`, async () => {
      const m = await measureEsm(entry);
      expect(
        { min: m.min, gzip: m.gzip, brotli: m.brotli },
        `correct DECODER_BYTES[${JSON.stringify(entry)}]`,
      ).toEqual(DECODER_BYTES[entry]);
    });
  }

  for (const { entry, file } of globalEntries) {
    test(`${file}: GLOBAL_DECODER_BYTES equals the measured file`, () => {
      const m = measureGlobalFile(file);
      expect(
        { min: m.min, gzip: m.gzip, brotli: m.brotli },
        `correct GLOBAL_DECODER_BYTES[${JSON.stringify(entry)}]`,
      ).toEqual(GLOBAL_DECODER_BYTES[entry]);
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
