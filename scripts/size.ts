import { build } from 'esbuild';
import { constants, brotliCompressSync, gzipSync } from 'node:zlib';
import { readFileSync } from 'node:fs';
import { DECODER_BYTES, GLOBAL_DECODER_BYTES } from '../src/pack.ts';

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

interface GlobalEntry {
  entry: string;
  file: string;
  budget: number;
}

const globalEntries: GlobalEntry[] = [
  { entry: 'utfpack', file: 'utfpack.js', budget: 1300 },
  { entry: 'utfpack/base64', file: 'base64.js', budget: 1000 },
  { entry: 'utfpack/dense', file: 'dense.js', budget: 3600 },
  { entry: 'utfpack/lzma', file: 'lzma.js', budget: 4300 },
  { entry: 'utfpack/lzma-base64', file: 'lzma-base64.js', budget: 4000 },
  { entry: 'utfpack/lzma-dense', file: 'lzma-dense.js', budget: 6300 },
];

const dangerous: { label: string; test: (text: string) => boolean }[] = [
  { label: '</script', test: (t) => t.toLowerCase().includes('</script') },
  { label: '<!--', test: (t) => t.includes('<!--') },
  { label: '<script', test: (t) => t.toLowerCase().includes('<script') },
  { label: 'NUL', test: (t) => t.includes('\u0000') },
  { label: 'CR', test: (t) => t.includes('\r') },
  { label: 'U+2028', test: (t) => t.includes('\u2028') },
  { label: 'U+2029', test: (t) => t.includes('\u2029') },
  { label: 'eval(', test: (t) => t.includes('eval(') },
  { label: 'new Function', test: (t) => /new\s+Function/.test(t) },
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

  console.log('## Global decoders (dist/global)');
  console.log();
  console.log('| File | Metric | Measured | Budget / GLOBAL_DECODER_BYTES | Result |');
  console.log('|---|---|---:|---:|---|');
  const globalTexts: { file: string; text: string }[] = [];
  for (const g of globalEntries) {
    const bytes = readFileSync(new URL(`../dist/global/${g.file}`, import.meta.url));
    const text = bytes.toString('utf8');
    globalTexts.push({ file: g.file, text });
    const actual = {
      min: bytes.length,
      gzip: gzipSync(bytes, { level: 9 }).length,
      brotli: brotliCompressSync(bytes, {
        params: { [constants.BROTLI_PARAM_QUALITY]: 11 },
      }).length,
    };
    const budgetPass = actual.min <= g.budget;
    if (!budgetPass) failed = true;
    console.log(
      `| ${g.file} | min (budget) | ${actual.min} | ${g.budget} | ${budgetPass ? 'PASS' : 'FAIL'} |`,
    );
    const constant = GLOBAL_DECODER_BYTES[g.entry];
    for (const metric of ['min', 'gzip', 'brotli'] as const) {
      const expected = constant?.[metric];
      const pass = expected === actual[metric];
      if (!pass) failed = true;
      console.log(
        `| ${g.file} | ${metric} | ${actual[metric]} | ${expected ?? 'missing'} | ${pass ? 'PASS' : 'FAIL'} |`,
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
        `  correct GLOBAL_DECODER_BYTES[${JSON.stringify(g.entry)}] = { min: ${actual.min}, gzip: ${actual.gzip}, brotli: ${actual.brotli} };`,
      );
      console.log();
    }
    const starts = text.startsWith('var utfpack=');
    if (!starts) failed = true;
    console.log(
      `| ${g.file} | starts with var utfpack= | ${starts ? 'yes' : 'no'} | yes | ${starts ? 'PASS' : 'FAIL'} |`,
    );
  }
  console.log();

  console.log('## Global decoders: forbidden sequences');
  console.log();
  console.log('| File | Found | Result |');
  console.log('|---|---|---|');
  for (const { file, text } of globalTexts) {
    const found = dangerous.filter((d) => d.test(text)).map((d) => d.label);
    const clean = found.length === 0;
    if (!clean) failed = true;
    console.log(
      `| ${file} | ${clean ? 'none' : found.join(', ')} | ${clean ? 'PASS' : 'FAIL'} |`,
    );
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
