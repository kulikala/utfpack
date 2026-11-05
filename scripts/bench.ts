import { build, transformSync } from 'esbuild';
import {
  brotliCompressSync,
  constants,
  deflateRawSync,
  gzipSync,
  inflateRawSync,
} from 'node:zlib';
import { decode91, encode91 } from '../src/base91.ts';
import { decodeBytes, encodeBytes } from '../src/engine.ts';
import { frame, unframe } from '../src/frame.ts';
import { utf8 } from '../src/profiles.ts';
import { decode as decode122, encode as encode122 } from '../src/base122.ts';

type FormatName = 'base64' | 'base91' | 'utf8' | 'base122';

const FORMATS: FormatName[] = ['base64', 'base91', 'utf8', 'base122'];
const RUNTIME_FORMATS: FormatName[] = ['base64', 'base91', 'utf8'];
const TARGETS = [1024, 10 * 1024, 100 * 1024, 1024 * 1024];
const LABELS = ['1 KiB', '10 KiB', '100 KiB', '1 MiB'];
const MAX_DECODE_MS = 1000;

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

interface Payload {
  label: string;
  target: number;
  json: string;
  z: Uint8Array<ArrayBuffer>;
}

function buildPayloads(): Payload[] {
  const rnd = mulberry32(0x12345678);
  const parts: string[] = [];
  let nextId = 0;

  function more(count: number): void {
    for (let k = 0; k < count; k++) {
      const id = nextId++;
      const obj = {
        id,
        name: 'user' + Math.floor(rnd() * 0x100000000).toString(36),
        score: Math.round(rnd() * 1000000) / 100,
        tags: [
          't' + Math.floor(rnd() * 20),
          'u' + Math.floor(rnd() * 20),
          'v' + Math.floor(rnd() * 20),
        ],
      };
      parts.push(JSON.stringify(obj));
    }
  }

  const prefix = (n: number): string => '[' + parts.slice(0, n).join(',') + ']';
  const deflatedLength = (n: number): number =>
    deflateRawSync(Buffer.from(prefix(n), 'utf8'), { level: 9 }).length;

  let upper = 1024;
  more(upper);
  while (deflatedLength(upper) < TARGETS[TARGETS.length - 1]) {
    more(upper);
    upper *= 2;
    if (upper > 2_000_000) {
      throw new Error('payload generation did not reach 1 MiB');
    }
  }

  const payloads: Payload[] = [];
  for (let t = 0; t < TARGETS.length; t++) {
    const target = TARGETS[t];
    let lo = 1;
    let hi = upper;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (deflatedLength(mid) >= target) hi = mid;
      else lo = mid + 1;
    }
    let count = lo;
    while (count > 1 && deflatedLength(count - 1) >= target) count--;
    const json = prefix(count);
    const z = deflateRawSync(Buffer.from(json, 'utf8'), { level: 9 });
    payloads.push({
      label: LABELS[t],
      target,
      json,
      z: new Uint8Array(z),
    });
  }
  return payloads;
}

function formatString(format: FormatName, z: Uint8Array): string {
  switch (format) {
    case 'base64':
      return Buffer.from(z).toString('base64');
    case 'base91':
      return encode91(z);
    case 'utf8':
      return encodeBytes(utf8, frame(utf8, z, true));
    case 'base122':
      return new TextDecoder().decode(encode122(z));
  }
}

interface Cell {
  bytes: number;
  code: string;
}

interface FormatResult {
  format: FormatName;
  text: string;
  identity: Cell;
  utf8: Cell;
  gzip: number;
  brotli: number;
}

function transform(source: string, charset?: 'utf8'): Cell {
  const result = transformSync(source, {
    loader: 'js',
    format: 'esm',
    minify: true,
    ...(charset === undefined ? {} : { charset }),
  });
  return { bytes: Buffer.byteLength(result.code, 'utf8'), code: result.code };
}

function measurePayload(payload: Payload): FormatResult[] {
  return FORMATS.map((format) => {
    const text = formatString(format, payload.z);
    const source = `export default ${JSON.stringify(text)};`;
    const identity = transform(source);
    const utf8Cell = transform(source, 'utf8');
    const utf8Buffer = Buffer.from(utf8Cell.code, 'utf8');
    return {
      format,
      text,
      identity,
      utf8: utf8Cell,
      gzip: gzipSync(utf8Buffer, { level: 9 }).length,
      brotli: brotliCompressSync(utf8Buffer, {
        params: { [constants.BROTLI_PARAM_QUALITY]: 11 },
      }).length,
    };
  });
}

async function runtimeSizes(): Promise<Record<'base91' | 'base64' | 'utf8', number>> {
  const sources: Record<'base91' | 'base64' | 'utf8', string> = {
    base64: "import { decode } from 'utfpack/base64'; export { decode };",
    base91: "import { decode } from 'utfpack'; export { decode };",
    utf8: "import { decode } from 'utfpack/utf8'; export { decode };",
  };
  const sizes = {} as Record<'base91' | 'base64' | 'utf8', number>;
  for (const format of RUNTIME_FORMATS as ('base91' | 'base64' | 'utf8')[]) {
    const result = await build({
      stdin: { contents: sources[format], resolveDir: process.cwd() },
      bundle: true,
      minify: true,
      format: 'esm',
      write: false,
    });
    const output = result.outputFiles?.[0];
    if (output === undefined) throw new Error('esbuild produced no output');
    sizes[format] = Buffer.byteLength(output.text, 'utf8');
  }
  return sizes;
}

function ratio(value: number, denominator: number): string {
  if (denominator === 0) return '0.0%';
  return ((value / denominator) * 100 - 100).toFixed(1) + '%';
}

function cell(value: number, denominator: number): string {
  return `${value} (${ratio(value, denominator)})`;
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function decodePayload(format: FormatName, text: string): Uint8Array {
  let z: Uint8Array;
  switch (format) {
    case 'base91':
      z = decode91(text);
      break;
    case 'base64':
      z = new Uint8Array(Buffer.from(text, 'base64'));
      break;
    case 'utf8': {
      const { deflated, body } = unframe(decodeBytes(utf8, text));
      if (!deflated) return body;
      z = body;
      break;
    }
    case 'base122':
      z = decode122(new TextEncoder().encode(text));
      break;
  }
  return new Uint8Array(inflateRawSync(z));
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[(sorted.length - 1) >> 1];
}

function speed(payload: Payload, format: FormatName, text: string): number {
  const expected = new TextEncoder().encode(payload.json);
  const times: number[] = [];
  for (let trial = 0; trial < 3; trial++) {
    const start = performance.now();
    const output = decodePayload(format, text);
    times.push(performance.now() - start);
    if (!sameBytes(output, expected)) {
      throw new Error(`${format} decode mismatch for ${payload.label}`);
    }
  }
  return median(times);
}

function smallestTotal(
  rows: FormatResult[],
  runtime: Record<'base91' | 'base64' | 'utf8', number>,
  gzip: boolean,
): { format: FormatName; total: number } {
  let best: { format: FormatName; total: number } | undefined;
  for (const row of rows) {
    if (!RUNTIME_FORMATS.includes(row.format)) continue;
    const runtimeBytes = runtime[row.format as 'base91' | 'base64' | 'utf8'];
    const total = runtimeBytes + (gzip ? row.gzip : row.utf8.bytes);
    if (best === undefined || total < best.total) best = { format: row.format, total };
  }
  if (best === undefined) throw new Error('no runtime formats');
  return best;
}

async function main(): Promise<void> {
  const payloads = buildPayloads();
  const runtime = await runtimeSizes();

  console.log('## Decode runtime size (minified ESM)');
  console.log();
  console.log('| Metric | base64 | base91 | utf8 |');
  console.log('|---|---:|---:|---:|');
  console.log(
    `| Decode runtime bytes | ${runtime.base64} | ${runtime.base91} | ${runtime.utf8} |`,
  );
  console.log();

  const measured = payloads.map((payload) => ({
    payload,
    rows: measurePayload(payload),
  }));

  console.log('## Minified `export default` module size');
  console.log();
  console.log(
    '| Payload | Format | default charset | utf8 charset | gzip -9 | brotli 11 |',
  );
  console.log('|---|---|---:|---:|---:|---:|');
  for (const { payload, rows } of measured) {
    for (const row of rows) {
      console.log(
        `| ${payload.label} (${payload.z.length} B) | ${row.format} | ${cell(
          row.identity.bytes,
          payload.z.length,
        )} | ${cell(row.utf8.bytes, payload.z.length)} | ${cell(
          row.gzip,
          payload.z.length,
        )} | ${cell(row.brotli, payload.z.length)} |`,
      );
    }
  }
  console.log();

  console.log('## Smallest total (runtime + string)');
  console.log();
  console.log('| Payload | Uncompressed | gzip -9 |');
  console.log('|---|---|---|');
  for (const { payload, rows } of measured) {
    const raw = smallestTotal(rows, runtime, false);
    const zipped = smallestTotal(rows, runtime, true);
    console.log(
      `| ${payload.label} | ${raw.format} (${raw.total} B) | ${zipped.format} (${zipped.total} B) |`,
    );
  }
  console.log();
  console.log('base122 is a size reference only and is excluded from the totals.');
  console.log();

  const big = measured[measured.length - 1];
  console.log(`## Decode time (${big.payload.label}, median of 3)`);
  console.log();
  console.log('| Format | Median ms | Result |');
  console.log('|---|---:|---|');
  let failed = false;
  for (const row of big.rows) {
    const ms = speed(big.payload, row.format, row.text);
    const pass = ms <= MAX_DECODE_MS;
    if (!pass) failed = true;
    console.log(`| ${row.format} | ${ms.toFixed(1)} | ${pass ? 'PASS' : 'FAIL'} |`);
  }
  console.log();

  if (failed) process.exitCode = 1;
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(message);
  process.exitCode = 1;
});
