import { DECODER_BYTES, GLOBAL_DECODER_BYTES } from '../src/pack.ts';
import {
  dangerous,
  esmEntries as entries,
  cdnMjsEntries,
  globalEntries,
  measureCdnFile,
  measureEsm,
  measureGlobalFile,
} from './measure.ts';
import type { Measured } from './measure.ts';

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
  for (const entry of entries) measured.push(await measureEsm(entry.entry));

  let failed = false;

  console.log('## Decoder bundle size');
  console.log();
  console.log('| Entry | Codec + format | Raw bytes | gzip -9 | brotli 11 | Budget | Result |');
  console.log('|---|---|---:|---:|---:|---:|---|');
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i]!;
    const m = measured[i]!;
    const pass = m.min <= entry.budget;
    if (!pass) failed = true;
    console.log(
      `| ${entry.entry} | ${entry.label} | ${m.min} | ${m.gzip} | ${m.brotli} | ${entry.budget} | ${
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
    const actual = { min: m.min, gzip: m.gzip, brotli: m.brotli };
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
    const measuredFile = measureGlobalFile(g.file);
    const text = measuredFile.text;
    globalTexts.push({ file: g.file, text });
    const actual = {
      min: measuredFile.min,
      gzip: measuredFile.gzip,
      brotli: measuredFile.brotli,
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

  console.log('## CDN modules (dist/cdn/*.mjs)');
  console.log();
  console.log('| File | Raw bytes | gzip -9 | brotli 11 | Budget | Result |');
  console.log('|---|---:|---:|---:|---:|---|');
  const cdnTexts: { file: string; text: string }[] = [];
  for (const c of cdnMjsEntries) {
    const m = measureCdnFile(c.file);
    cdnTexts.push({ file: c.file, text: m.text });
    const pass = m.min <= c.budget;
    if (!pass) failed = true;
    console.log(
      `| ${c.file} | ${m.min} | ${m.gzip} | ${m.brotli} | ${c.budget} | ${pass ? 'PASS' : 'FAIL'} |`,
    );
  }
  console.log();

  console.log('## CDN modules: forbidden sequences');
  console.log();
  console.log('| File | Found | Result |');
  console.log('|---|---|---|');
  for (const { file, text } of cdnTexts) {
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
