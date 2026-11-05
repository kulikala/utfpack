import { build, transformSync } from 'esbuild';
import {
  brotliCompressSync,
  constants,
  deflateRawSync,
  gzipSync,
} from 'node:zlib';
import { encode91 } from '../src/base91.ts';
import { encodeBytes } from '../src/engine.ts';
import { frame } from '../src/frame.ts';
import { dense } from '../src/profiles.ts';
import { encode as encode122 } from '../src/base122.ts';

type FormatName = 'base64' | 'base91' | 'dense' | 'base122';
type RuntimeFormat = 'base64' | 'base91' | 'dense';

const FORMATS: FormatName[] = ['base64', 'base91', 'dense', 'base122'];
const RUNTIME_FORMATS: RuntimeFormat[] = ['base64', 'base91', 'dense'];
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
    case 'dense':
      return encodeBytes(dense, frame(dense, z, true));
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
  utf8Charset: Cell;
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
    const utf8Charset = transform(source, 'utf8');
    const utf8Buffer = Buffer.from(utf8Charset.code, 'utf8');
    return {
      format,
      text,
      identity,
      utf8Charset,
      gzip: gzipSync(utf8Buffer, { level: 9 }).length,
      brotli: brotliCompressSync(utf8Buffer, {
        params: { [constants.BROTLI_PARAM_QUALITY]: 11 },
      }).length,
    };
  });
}

interface JsonBaseline {
  text: number;
  minified: number;
  gzip: number;
  brotli: number;
}

function measureJsonBaseline(payload: Payload): JsonBaseline {
  const source = `export default ${payload.json};`;
  const minified = transform(source);
  const buffer = Buffer.from(minified.code, 'utf8');
  return {
    text: Buffer.byteLength(payload.json, 'utf8'),
    minified: minified.bytes,
    gzip: gzipSync(buffer, { level: 9 }).length,
    brotli: brotliCompressSync(buffer, {
      params: { [constants.BROTLI_PARAM_QUALITY]: 11 },
    }).length,
  };
}

interface RuntimeSize {
  raw: number;
  gzip: number;
}

async function runtimeSizes(): Promise<Record<RuntimeFormat, RuntimeSize>> {
  const sources: Record<RuntimeFormat, string> = {
    base64: "import { decode } from 'utfpack/base64'; export { decode };",
    base91: "import { decode } from 'utfpack'; export { decode };",
    dense: "import { decode } from 'utfpack/dense'; export { decode };",
  };
  const sizes = {} as Record<RuntimeFormat, RuntimeSize>;
  for (const format of RUNTIME_FORMATS) {
    const result = await build({
      stdin: { contents: sources[format], resolveDir: process.cwd() },
      bundle: true,
      minify: true,
      format: 'esm',
      write: false,
    });
    const output = result.outputFiles?.[0];
    if (output === undefined) throw new Error('esbuild produced no output');
    const bytes = Buffer.from(output.text, 'utf8');
    sizes[format] = { raw: bytes.length, gzip: gzipSync(bytes, { level: 9 }).length };
  }
  return sizes;
}

type Decoder = (s: string) => Promise<Uint8Array<ArrayBuffer>>;

async function loadDecoders(): Promise<Record<RuntimeFormat, Decoder>> {
  const index = await import('../dist/index.js');
  const b64 = await import('../dist/base64.js');
  const denseEntry = await import('../dist/dense.js');
  return {
    base91: index.decode,
    base64: b64.decode,
    dense: denseEntry.decode,
  };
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

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[(sorted.length - 1) >> 1];
}

async function speed(
  payload: Payload,
  format: RuntimeFormat,
  text: string,
  decoders: Record<RuntimeFormat, Decoder>,
): Promise<number> {
  const expected = new TextEncoder().encode(payload.json);
  const times: number[] = [];
  for (let trial = 0; trial < 3; trial++) {
    const start = performance.now();
    const output = await decoders[format](text);
    times.push(performance.now() - start);
    if (!sameBytes(output, expected)) {
      throw new Error(`${format} decode mismatch for ${payload.label}`);
    }
  }
  return median(times);
}

function smallestTotal(
  rows: FormatResult[],
  runtime: Record<RuntimeFormat, RuntimeSize>,
  gzip: boolean,
): { format: FormatName; total: number } {
  let best: { format: FormatName; total: number } | undefined;
  for (const row of rows) {
    if (!RUNTIME_FORMATS.includes(row.format as RuntimeFormat)) continue;
    const runtimeSize = runtime[row.format as RuntimeFormat];
    const total = gzip
      ? runtimeSize.gzip + row.gzip
      : runtimeSize.raw + row.utf8Charset.bytes;
    if (best === undefined || total < best.total) best = { format: row.format, total };
  }
  if (best === undefined) throw new Error('no runtime formats');
  return best;
}

async function main(): Promise<void> {
  const payloads = buildPayloads();
  const runtime = await runtimeSizes();
  const decoders = await loadDecoders();

  console.log('## Decode runtime size (minified ESM)');
  console.log();
  console.log('| Metric | base64 | base91 | dense |');
  console.log('|---|---:|---:|---:|');
  console.log(
    `| min | ${runtime.base64.raw} | ${runtime.base91.raw} | ${runtime.dense.raw} |`,
  );
  console.log(
    `| gzip | ${runtime.base64.gzip} | ${runtime.base91.gzip} | ${runtime.dense.gzip} |`,
  );
  console.log();

  const measured = payloads.map((payload) => ({
    payload,
    baseline: measureJsonBaseline(payload),
    rows: measurePayload(payload),
  }));

  console.log('## JSON as-is baseline');
  console.log();
  for (const { payload, baseline } of measured) {
    console.log(
      `${payload.label}: JSON text: ${baseline.text} bytes; minified: ${baseline.minified} bytes; gzip -9: ${baseline.gzip} bytes; brotli 11: ${baseline.brotli} bytes`,
    );
  }
  console.log();

  console.log('## Minified `export default` module size');
  console.log();
  console.log(
    '| Payload | Format | default charset | utf8 charset | gzip -9 (utf8 charset) | brotli 11 (utf8 charset) |',
  );
  console.log('|---|---|---:|---:|---:|---:|');
  for (const { payload, rows } of measured) {
    for (const row of rows) {
      console.log(
        `| ${payload.label} (${payload.z.length} B) | ${row.format} | ${cell(
          row.identity.bytes,
          payload.z.length,
        )} | ${cell(row.utf8Charset.bytes, payload.z.length)} | ${cell(
          row.gzip,
          payload.z.length,
        )} | ${cell(row.brotli, payload.z.length)} |`,
      );
    }
  }
  console.log();

  console.log('## Smallest total (runtime + string)');
  console.log();
  console.log('| Payload | JSON as-is (min / gzip) | Uncompressed | gzip -9 |');
  console.log('|---|---:|---|---|');
  for (const { payload, baseline, rows } of measured) {
    const raw = smallestTotal(rows, runtime, false);
    const zipped = smallestTotal(rows, runtime, true);
    console.log(
      `| ${payload.label} | ${baseline.minified} B / ${baseline.gzip} B | ${raw.format} (${raw.total} B) | ${zipped.format} (${zipped.total} B) |`,
    );
  }
  console.log();
  console.log('base122 is a size reference only and is excluded from the totals and timings.');
  console.log();

  const big = measured[measured.length - 1];
  console.log(`## Decode time (${big.payload.label}, median of 3)`);
  console.log();
  console.log('| Format | Median ms |');
  console.log('|---|---:|');
  let failed = false;
  for (const row of big.rows) {
    if (!RUNTIME_FORMATS.includes(row.format as RuntimeFormat)) continue;
    const ms = await speed(
      big.payload,
      row.format as RuntimeFormat,
      row.text,
      decoders,
    );
    if (ms > MAX_DECODE_MS) {
      failed = true;
      console.error(
        `${row.format} decode ${ms.toFixed(1)} ms exceeds ${MAX_DECODE_MS} ms`,
      );
    }
    console.log(`| ${row.format} | ${ms.toFixed(1)} |`);
  }
  console.log();

  if (failed) process.exitCode = 1;
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(message);
  process.exitCode = 1;
});
