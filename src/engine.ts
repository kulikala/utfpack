import { UtfpackError } from './errors.ts';
import type { Profile, ProfileClass } from './profiles.ts';

export interface Prepared {
  readonly L: number;
  readonly K: number;
  readonly a: readonly bigint[];
  readonly off: readonly (readonly bigint[])[];
}

interface Internal {
  readonly counts: readonly bigint[];
  readonly widths: readonly number[];
}

const preparedCache = new WeakMap<Profile, Prepared>();
const internalCache = new WeakMap<Profile, Internal>();
const rangeCache = new WeakMap<readonly number[], Uint32Array>();

function bitLength(x: bigint): number {
  return x.toString(2).length;
}

function kPrime(x: bigint): number {
  return (bitLength(x) - 1) >> 3;
}

function cumulative(ranges: readonly number[]): Uint32Array {
  let cum = rangeCache.get(ranges);
  if (cum === undefined) {
    const n = ranges.length >> 1;
    cum = new Uint32Array(n + 1);
    for (let i = 0; i < n; i++) {
      cum[i + 1] = cum[i] + ranges[i * 2 + 1];
    }
    rangeCache.set(ranges, cum);
  }
  return cum;
}

export function codePointIndex(cls: ProfileClass, cp: number): number {
  const ranges = cls.ranges;
  const cum = cumulative(ranges);
  let lo = 0;
  let hi = (ranges.length >> 1) - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const start = ranges[mid * 2];
    const len = ranges[mid * 2 + 1];
    if (cp < start) {
      hi = mid - 1;
    } else if (cp >= start + len) {
      lo = mid + 1;
    } else {
      return cum[mid] + (cp - start);
    }
  }
  return -1;
}

export function indexCodePoint(cls: ProfileClass, idx: number): number {
  const ranges = cls.ranges;
  const cum = cumulative(ranges);
  let lo = 0;
  let hi = ranges.length >> 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (cum[mid] <= idx) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }
  return ranges[lo * 2] + (idx - cum[lo]);
}

export function prepare(p: Profile): Prepared {
  const cached = preparedCache.get(p);
  if (cached !== undefined) return cached;

  const classes = p.classes;
  const nClasses = classes.length;
  const L = p.L;
  const a: bigint[] = new Array<bigint>(L + 1);
  a[0] = 1n;
  for (let m = 1; m <= L; m++) {
    let sum = 0n;
    for (let i = 0; i < nClasses; i++) {
      const w = classes[i].width;
      if (m >= w) sum += BigInt(classes[i].count) * a[m - w];
    }
    a[m] = sum;
  }

  const off: bigint[][] = new Array<bigint[]>(L + 1);
  for (let m = 0; m <= L; m++) {
    const row = new Array<bigint>(nClasses + 1);
    let acc = 0n;
    row[0] = 0n;
    for (let i = 0; i < nClasses; i++) {
      const w = classes[i].width;
      if (m >= w) acc += BigInt(classes[i].count) * a[m - w];
      row[i + 1] = acc;
    }
    off[m] = row;
  }

  const prepared: Prepared = {
    L,
    K: kPrime(a[L]),
    a,
    off,
  };
  preparedCache.set(p, prepared);
  internalCache.set(p, {
    counts: classes.map((c) => BigInt(c.count)),
    widths: classes.map((c) => c.width),
  });
  return prepared;
}

function internal(p: Profile): Internal {
  let cached = internalCache.get(p);
  if (cached === undefined) {
    prepare(p);
    cached = internalCache.get(p)!;
  }
  return cached;
}

export function tailLength(p: Profile, r: number): { L: number; k: number } {
  const prep = prepare(p);
  const target = 1n << BigInt(8 * r);
  for (let m = 1; m <= prep.L; m++) {
    if (prep.a[m] >= target) {
      return { L: m, k: kPrime(prep.a[m]) };
    }
  }
  throw new UtfpackError('bad-length');
}

export function padFor(p: Profile, n: number): number {
  const prep = prepare(p);
  const K = prep.K;
  if (K === 0) return 0;
  const r = n % K;
  if (r === 0) return 0;
  const tail = tailLength(p, r);
  return tail.k - r;
}

function bytesToBigInt(bytes: Uint8Array): bigint {
  if (bytes.length === 0) return 0n;
  let hex = '';
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i].toString(16).padStart(2, '0');
  }
  return BigInt('0x' + hex);
}

function bigIntToBytes(x: bigint, k: number): Uint8Array<ArrayBuffer> {
  if (k === 0) return new Uint8Array(0);
  const out = new Uint8Array(k);
  let hex = x.toString(16);
  if (hex.length > k * 2) throw new UtfpackError('bad-value');
  hex = hex.padStart(k * 2, '0');
  for (let i = 0; i < k; i++) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function encodeBlock(p: Profile, prep: Prepared, X: bigint, m: number): string {
  const classes = p.classes;
  const nClasses = classes.length;
  const counts = internal(p).counts;
  const parts: string[] = [];
  let x = X;
  let mm = m;
  while (mm > 0) {
    const row = prep.off[mm];
    let i = 0;
    if (nClasses > 1) {
      while (i < nClasses - 1 && x >= row[i + 1]) i++;
    }
    const y = x - row[i];
    const c = counts[i];
    const idx = Number(y % c);
    x = y / c;
    mm -= classes[i].width;
    parts.push(String.fromCodePoint(indexCodePoint(classes[i], idx)));
  }
  parts.reverse();
  return parts.join('');
}

export function encodeBytes(p: Profile, data: Uint8Array): string {
  const prep = prepare(p);
  const K = prep.K;
  const blocks: string[] = [];
  let pos = 0;
  while (K > 0 && data.length - pos >= K) {
    const X = bytesToBigInt(data.subarray(pos, pos + K));
    blocks.push(encodeBlock(p, prep, X, prep.L));
    pos += K;
  }
  const r = data.length - pos;
  if (r > 0) {
    const tail = tailLength(p, r);
    const buf = new Uint8Array(tail.k);
    buf.set(data.subarray(pos, pos + r), 0);
    const X = bytesToBigInt(buf);
    blocks.push(encodeBlock(p, prep, X, tail.L));
  }
  return blocks.join('');
}

function blockBytes(X: bigint, k: number): Uint8Array<ArrayBuffer> {
  if (X >= 1n << BigInt(8 * k)) throw new UtfpackError('bad-value');
  return bigIntToBytes(X, k);
}

export function decodeBytes(p: Profile, text: string): Uint8Array<ArrayBuffer> {
  if (text.length === 0) throw new UtfpackError('bad-length');
  const prep = prepare(p);
  const classes = p.classes;
  const nClasses = classes.length;
  const counts = internal(p).counts;
  const widths = internal(p).widths;
  const L = prep.L;
  const K = prep.K;

  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let X = 0n;
  let m = 0;

  for (let pos = 0; pos < text.length; ) {
    const cp = text.codePointAt(pos)!;
    pos += cp > 0xffff ? 2 : 1;

    let cls = -1;
    let idx = -1;
    for (let i = 0; i < nClasses; i++) {
      const found = codePointIndex(classes[i], cp);
      if (found >= 0) {
        cls = i;
        idx = found;
        break;
      }
    }
    if (cls < 0) throw new UtfpackError('invalid-char');

    const nm = m + widths[cls];
    if (nm > L) throw new UtfpackError('bad-length');
    X = prep.off[nm][cls] + X * counts[cls] + BigInt(idx);
    m = nm;

    if (m === L) {
      chunks.push(blockBytes(X, K));
      X = 0n;
      m = 0;
    }
  }

  if (m > 0) {
    chunks.push(blockBytes(X, kPrime(prep.a[m])));
  }

  let total = 0;
  for (const chunk of chunks) total += chunk.length;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}
