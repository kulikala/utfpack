import { build } from 'esbuild';
import { gzipSync } from 'node:zlib';

interface InputInfo {
  bytesInOutput: number;
}

interface BuildOutcome {
  text: string;
  raw: number;
  gzip: number;
  inputs: Record<string, InputInfo>;
}

async function bundle(contents: string, minify: boolean): Promise<BuildOutcome> {
  const result = await build({
    stdin: { contents, resolveDir: process.cwd() },
    bundle: true,
    minify,
    format: 'esm',
    charset: 'utf8',
    metafile: true,
    write: false,
  });

  const output = result.outputFiles[0];
  const text = output.text;
  const metafile = result.metafile;
  if (metafile === undefined) throw new Error('missing esbuild metafile');
  const outputMeta = Object.values(metafile.outputs)[0];
  const bytes = Buffer.from(text, 'utf8');

  return {
    text,
    raw: bytes.length,
    gzip: gzipSync(bytes, { level: 9 }).length,
    inputs: outputMeta.inputs,
  };
}

function sumInputs(inputs: Record<string, InputInfo>, needle: string): number {
  let total = 0;
  for (const [path, info] of Object.entries(inputs)) {
    if (path.includes(needle)) total += info.bytesInOutput;
  }
  return total;
}

function main(): void {
  const entries: [string, string][] = [
    ['(a) decode', "import { decode } from 'utfpack'; export { decode };"],
    ['(b) decode + bytes', "import { decode, bytes } from 'utfpack'; export { decode, bytes };"],
    ['(c) decodeAsync (native)', "import { decodeAsync } from 'utfpack/native'; export { decodeAsync };"],
  ];

  const run = async (): Promise<void> => {
    const outcomes: BuildOutcome[] = [];
    for (const [, source] of entries) {
      outcomes.push(await bundle(source, true));
    }
    const unminifiedA = await bundle(entries[0][1], false);

    console.log('## Bundle size');
    console.log();
    console.log('| Entry | Raw bytes | gzip bytes |');
    console.log('|---|---:|---:|');
    for (let i = 0; i < entries.length; i++) {
      console.log(`| ${entries[i][0]} | ${outcomes[i].raw} | ${outcomes[i].gzip} |`);
    }
    console.log();

    const a = outcomes[0];
    const c = outcomes[2];
    const tablesBytesA = sumInputs(a.inputs, 'tables/bytes');
    const fflateA = sumInputs(a.inputs, 'fflate');
    const fflateC = sumInputs(c.inputs, 'fflate');
    const hasDeflateSync = unminifiedA.text.includes('deflateSync');
    const hasEncodeBytes = unminifiedA.text.includes('encodeBytes');

    const checks: [string, string, number | string, boolean][] = [
      ['(a) raw bytes <= 16384', String(a.raw), 16384, a.raw <= 16384],
      ['(a) bytes table contribution = 0', String(tablesBytesA), 0, tablesBytesA === 0],
      ['(a) fflate contribution <= 5120', String(fflateA), 5120, fflateA <= 5120],
      ['(c) fflate contribution = 0', String(fflateC), 0, fflateC === 0],
      ['(a) unminified output has no deflateSync', hasDeflateSync ? 'present' : 'absent', 'absent', !hasDeflateSync],
      ['(a) unminified output has no encodeBytes', hasEncodeBytes ? 'present' : 'absent', 'absent', !hasEncodeBytes],
    ];

    console.log('## Checks');
    console.log();
    console.log('| Check | Measured | Limit | Result |');
    console.log('|---|---:|---:|---|');
    let failed = false;
    for (const [label, measured, limit, pass] of checks) {
      if (!pass) failed = true;
      console.log(`| ${label} | ${measured} | ${limit} | ${pass ? 'PASS' : 'FAIL'} |`);
    }
    console.log();

    if (failed) process.exitCode = 1;
  };

  run().catch((err: unknown) => {
    const message = err instanceof Error ? err.message : String(err);
    if (message.includes('Could not resolve')) {
      console.error('Could not resolve utfpack from dist/. Run npm run build first.');
    } else {
      console.error(message);
    }
    process.exitCode = 1;
  });
}

main();
