import { build } from 'esbuild';
import { constants, brotliCompressSync, gzipSync } from 'node:zlib';
import { DECODER_BYTES } from '../src/pack.ts';

interface Entry {
  entry: string;
  label: string;
  deflate: boolean;
  budget: number;
}

interface Measured {
  raw: number;
  gzip: number;
  brotli: number;
  inputs: Record<string, { bytesInOutput: number }>;
}

const entries: Entry[] = [
  { entry: 'utfpack', label: 'deflate + base91', deflate: true, budget: 1100 },
  { entry: 'utfpack/base64', label: 'deflate + base64', deflate: true, budget: 800 },
  { entry: 'utfpack/dense', label: 'deflate + dense', deflate: true, budget: 3300 },
  { entry: 'utfpack/lzma', label: 'LZMA + base91', deflate: false, budget: 3600 },
  { entry: 'utfpack/lzma-base64', label: 'LZMA + base64', deflate: false, budget: 3300 },
  { entry: 'utfpack/lzma-dense', label: 'LZMA + dense', deflate: false, budget: 5800 },
];

async function measure(entry: string): Promise<Measured> {
  const result = await build({
    stdin: {
      contents: `import{unpack}from"${entry}";export{unpack};`,
      resolveDir: process.cwd(),
      sourcefile: 'entry.js',
      loader: 'js',
    },
    bundle: true,
    minify: true,
    format: 'esm',
    platform: 'browser',
    write: false,
    metafile: true,
    logLevel: 'silent',
  });

  const output = result.outputFiles?.[0];
  if (output === undefined) throw new Error('esbuild produced no output');
  const bytes = Buffer.from(output.contents);
  const metafile = result.metafile;
  if (metafile === undefined) throw new Error('esbuild produced no metafile');
  const outputMeta = Object.values(metafile.outputs)[0];

  return {
    raw: bytes.length,
    gzip: gzipSync(bytes, { level: 9 }).length,
    brotli: brotliCompressSync(bytes, {
      params: { [constants.BROTLI_PARAM_QUALITY]: 11 },
    }).length,
    inputs: outputMeta?.inputs ?? {},
  };
}

function matching(
  inputs: Record<string, { bytesInOutput: number }>,
  patterns: readonly string[],
): string[] {
  return Object.keys(inputs).filter((path) =>
    patterns.some((pattern) => path.includes(pattern)),
  );
}

async function main(): Promise<void> {
  const measured: Measured[] = [];
  for (const entry of entries) measured.push(await measure(entry.entry));

  let failed = false;

  console.log('## Decoder bundle size');
  console.log();
  console.log('| Entry | Codec + format | Raw bytes | gzip -9 | brotli 11 | Budget | Result |');
  console.log('|---|---|---:|---:|---:|---:|---|');
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i]!;
    const m = measured[i]!;
    const pass = m.raw <= entry.budget;
    if (!pass) failed = true;
    console.log(
      `| ${entry.entry} | ${entry.label} | ${m.raw} | ${m.gzip} | ${m.brotli} | ${entry.budget} | ${
        pass ? 'PASS' : 'FAIL'
      } |`,
    );
  }
  console.log();

  console.log('## DECODER_BYTES (src/pack.ts)');
  console.log();
  console.log('| Entry | Metric | Measured | DECODER_BYTES | Result |');
  console.log('|---|---|---:|---:|---|');
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i]!;
    const m = measured[i]!;
    const constant = DECODER_BYTES[entry.entry];
    const actual = { min: m.raw, gzip: m.gzip, brotli: m.brotli };
    for (const metric of ['min', 'gzip', 'brotli'] as const) {
      const expected = constant?.[metric];
      const pass = expected === actual[metric];
      if (!pass) failed = true;
      console.log(
        `| ${entry.entry} | ${metric} | ${actual[metric]} | ${expected ?? 'missing'} | ${
          pass ? 'PASS' : 'FAIL'
        } |`,
      );
    }
    if (
      constant === undefined ||
      constant.min !== actual.min ||
      constant.gzip !== actual.gzip ||
      constant.brotli !== actual.brotli
    ) {
      console.log();
      console.log(
        `  correct DECODER_BYTES[${JSON.stringify(entry.entry)}] = { min: ${actual.min}, gzip: ${actual.gzip}, brotli: ${actual.brotli} };`,
      );
      console.log();
    }
  }
  console.log();

  console.log('## Import boundary checks');
  console.log();
  console.log('| Check | Measured | Result |');
  console.log('|---|---|---|');

  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i]!;
    const m = measured[i]!;
    const forbidden = ['@gfx/zopfli', 'node_modules/lzma', 'lzma-d-min'];
    const bad = matching(m.inputs, forbidden);
    const clean = bad.length === 0;
    if (!clean) failed = true;
    console.log(
      `| ${entry.entry}: no @gfx/zopfli or npm lzma | ${clean ? 'none' : bad.join(', ')} | ${
        clean ? 'PASS' : 'FAIL'
      } |`,
    );
  }

  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i]!;
    if (!entry.deflate) continue;
    const bad = matching(measured[i]!.inputs, ['lzma', 'zopfli']);
    const clean = bad.length === 0;
    if (!clean) failed = true;
    console.log(
      `| ${entry.entry}: no lzma or zopfli | ${clean ? 'none' : bad.join(', ')} | ${
        clean ? 'PASS' : 'FAIL'
      } |`,
    );
  }
  console.log();

  if (failed) process.exitCode = 1;
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  if (message.includes('Could not resolve')) {
    console.error('run npm run build');
  } else {
    console.error(message);
  }
  process.exitCode = 1;
});
