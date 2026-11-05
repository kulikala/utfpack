import { encode, decode, chars, bytes } from '../src/index.ts';
import type { Profile } from '../src/profiles.ts';
import { deflate } from '../src/deflate.ts';
import { inflate } from '../src/inflate.ts';
import { encode as base122Encode, decode as base122Decode } from '../src/base122.ts';

const SIZE = 1 << 20;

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

function randomInput(): Uint8Array {
  const rnd = mulberry32(0x12345678);
  const data = new Uint8Array(SIZE);
  for (let i = 0; i < SIZE; i++) data[i] = Math.floor(rnd() * 256);
  return data;
}

function repeatInput(pattern: string): Uint8Array {
  const unit = new TextEncoder().encode(pattern);
  const data = new Uint8Array(SIZE);
  for (let i = 0; i < SIZE; i++) data[i] = unit[i % unit.length];
  return data;
}

function jsonInput(): Uint8Array {
  const parts: string[] = ['['];
  let length = 1;
  for (let i = 0; length < SIZE; i++) {
    const item = `${i === 0 ? '' : ','}{"id":${i},"name":"user-${i}","tags":["alpha","beta","gamma","delta"]}`;
    parts.push(item);
    length += item.length;
  }
  const text = parts.join('');
  return new TextEncoder().encode(text.slice(0, SIZE));
}

interface Result {
  input: string;
  deflated: boolean;
  method: string;
  utf8Bytes: number;
  utf16Units: number;
  encodeMs: number;
  decodeMs: number;
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[(sorted.length - 1) >> 1];
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function base64Encode(data: Uint8Array): string {
  return Buffer.from(data).toString('base64');
}

function base64Decode(text: string): Uint8Array {
  return Buffer.from(text, 'base64');
}

function inflateIfNeeded(data: Uint8Array, deflated: boolean): Uint8Array {
  return deflated ? inflate(data) : data;
}

function runBase64(input: Uint8Array, deflated: boolean): Result {
  const encodeTimes: number[] = [];
  const decodeTimes: number[] = [];
  let text = '';
  let decoded: Uint8Array = new Uint8Array(0);

  for (let trial = 0; trial < 3; trial++) {
    const t0 = performance.now();
    const payload = deflated ? deflate(input, 9) : input;
    text = base64Encode(payload);
    const t1 = performance.now();
    decoded = inflateIfNeeded(base64Decode(text), deflated);
    const t2 = performance.now();
    encodeTimes.push(t1 - t0);
    decodeTimes.push(t2 - t1);
    if (!sameBytes(decoded, input)) throw new Error('base64 roundtrip mismatch');
  }

  return {
    input: '',
    deflated,
    method: 'base64',
    utf8Bytes: Buffer.byteLength(text, 'utf8'),
    utf16Units: text.length,
    encodeMs: median(encodeTimes),
    decodeMs: median(decodeTimes),
  };
}

function runBase122(input: Uint8Array, deflated: boolean): Result {
  const encodeTimes: number[] = [];
  const decodeTimes: number[] = [];
  let encoded = new Uint8Array(0);
  let decoded: Uint8Array = new Uint8Array(0);

  for (let trial = 0; trial < 3; trial++) {
    const t0 = performance.now();
    const payload = deflated ? deflate(input, 9) : input;
    encoded = base122Encode(payload);
    const t1 = performance.now();
    decoded = inflateIfNeeded(base122Decode(encoded), deflated);
    const t2 = performance.now();
    encodeTimes.push(t1 - t0);
    decodeTimes.push(t2 - t1);
    if (!sameBytes(decoded, input)) throw new Error('base122 roundtrip mismatch');
  }

  return {
    input: '',
    deflated,
    method: 'base122',
    utf8Bytes: encoded.length,
    utf16Units: new TextDecoder('utf-8').decode(encoded).length,
    encodeMs: median(encodeTimes),
    decodeMs: median(decodeTimes),
  };
}

function runUtfpack(
  input: Uint8Array,
  profile: Profile,
  deflated: boolean,
  method: string,
): Result {
  const encodeTimes: number[] = [];
  const decodeTimes: number[] = [];
  let text = '';
  let decoded: Uint8Array = new Uint8Array(0);

  for (let trial = 0; trial < 3; trial++) {
    const t0 = performance.now();
    text = encode(input, { profile, compress: deflated ? true : false, level: 9 });
    const t1 = performance.now();
    decoded = decode(text, { profile });
    const t2 = performance.now();
    encodeTimes.push(t1 - t0);
    decodeTimes.push(t2 - t1);
    if (!sameBytes(decoded, input)) throw new Error(`${method} roundtrip mismatch`);
  }

  return {
    input: '',
    deflated,
    method,
    utf8Bytes: Buffer.byteLength(text, 'utf8'),
    utf16Units: text.length,
    encodeMs: median(encodeTimes),
    decodeMs: median(decodeTimes),
  };
}

function runInput(name: string, input: Uint8Array): Result[] {
  const results: Result[] = [];
  for (const deflated of [false, true]) {
    for (const result of [
      runBase64(input, deflated),
      runBase122(input, deflated),
      runUtfpack(input, chars, deflated, 'utfpack chars'),
      runUtfpack(input, bytes, deflated, 'utfpack bytes'),
    ]) {
      result.input = name;
      results.push(result);
    }
  }
  return results;
}

function ratio(value: number, input: number): string {
  return input === 0 ? '0.0000' : (value / input).toFixed(4);
}

function fixed(value: number, digits: number): string {
  return value.toFixed(digits);
}

function main(): void {
  const inputs: [string, Uint8Array][] = [
    ['random', randomInput()],
    ['english', repeatInput('The quick brown fox jumps over the lazy dog. ')],
    ['json', jsonInput()],
  ];

  const results: Result[] = [];
  for (const [name, data] of inputs) {
    results.push(...runInput(name, data));
  }

  console.log('## Benchmarks');
  console.log();
  console.log(
    '| Input | Deflate | Method | UTF-8 bytes | UTF-8 / input | UTF-16 units | UTF-16 / input | Encode ms | Decode ms |',
  );
  console.log('|---|---|---|---:|---:|---:|---:|---:|---:|');
  for (const r of results) {
    console.log(
      `| ${r.input} | ${r.deflated ? 'yes' : 'no'} | ${r.method} | ${r.utf8Bytes} | ${ratio(
        r.utf8Bytes,
        SIZE,
      )} | ${r.utf16Units} | ${ratio(r.utf16Units, SIZE)} | ${fixed(r.encodeMs, 1)} | ${fixed(
        r.decodeMs,
        1,
      )} |`,
    );
  }
  console.log();

  const checks: [string, number, number, boolean][] = [];
  const get = (input: string, deflated: boolean, method: string): Result => {
    const found = results.find(
      (r) => r.input === input && r.deflated === deflated && r.method === method,
    );
    if (found === undefined) throw new Error(`missing result: ${input}/${method}`);
    return found;
  };

  const randomChars = get('random', false, 'utfpack chars');
  const randomBytes = get('random', false, 'utfpack bytes');
  checks.push([
    'random, no deflate: utfpack chars UTF-16 units <= 0.53 x input bytes',
    randomChars.utf16Units,
    0.53 * SIZE,
    randomChars.utf16Units <= 0.53 * SIZE,
  ]);
  checks.push([
    'random, no deflate: utfpack bytes UTF-8 bytes <= 1.13 x input bytes',
    randomBytes.utf8Bytes,
    1.13 * SIZE,
    randomBytes.utf8Bytes <= 1.13 * SIZE,
  ]);

  for (const r of results) {
    if (r.method !== 'utfpack chars' && r.method !== 'utfpack bytes') continue;
    checks.push([
      `${r.input}, ${r.deflated ? 'deflate' : 'no deflate'}: ${r.method} decode <= 1000 ms`,
      r.decodeMs,
      1000,
      r.decodeMs <= 1000,
    ]);
    checks.push([
      `${r.input}, ${r.deflated ? 'deflate' : 'no deflate'}: ${r.method} encode <= 5000 ms`,
      r.encodeMs,
      5000,
      r.encodeMs <= 5000,
    ]);
  }

  console.log('## Thresholds');
  console.log();
  console.log('| Check | Measured | Limit | Result |');
  console.log('|---|---:|---:|---|');
  let failed = false;
  for (const [label, value, limit, pass] of checks) {
    if (!pass) failed = true;
    console.log(`| ${label} | ${fixed(value, 1)} | ${fixed(limit, 1)} | ${pass ? 'PASS' : 'FAIL'} |`);
  }
  console.log();

  console.log('## Measured density (random 1 MiB, no deflate)');
  console.log();
  console.log('| Method | bits / UTF-8 byte | bits / UTF-16 unit |');
  console.log('|---|---:|---:|');
  for (const r of results) {
    if (r.input !== 'random' || r.deflated) continue;
    console.log(
      `| ${r.method} | ${fixed((8 * SIZE) / r.utf8Bytes, 3)} | ${fixed(
        (8 * SIZE) / r.utf16Units,
        3,
      )} |`,
    );
  }

  if (failed) process.exitCode = 1;
}

main();
