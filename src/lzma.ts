// Synchronous LZMA decoder for the .lzma "alone" container.
// Structure follows the LZMA SDK LzmaSpec.cpp (Igor Pavlov, public domain).

const TOP = 0x1000000;
const CORRUPT = 'utfpack: corrupt LZMA data';

function bad(): never {
  throw new Error(CORRUPT);
}

function probs(n: number): Uint16Array {
  return new Uint16Array(n).fill(1024);
}

class Range {
  private readonly src: Uint8Array;
  private pos: number;
  private range: number;
  private code: number;

  constructor(src: Uint8Array) {
    if (src.length < 5 || src[0] !== 0) bad();
    this.src = src;
    this.pos = 5;
    this.range = 0xffffffff;
    this.code =
      ((src[1]! << 24) | (src[2]! << 16) | (src[3]! << 8) | src[4]!) >>> 0;
  }

  private byte(): number {
    if (this.pos >= this.src.length) bad();
    return this.src[this.pos++]!;
  }

  private normalize(): void {
    if (this.range < TOP) {
      this.range = (this.range << 8) >>> 0;
      this.code = ((this.code << 8) | this.byte()) >>> 0;
    }
  }

  bit(p: Uint16Array, i: number): number {
    const prob = p[i]!;
    const bound = (this.range >>> 11) * prob;
    if (this.code < bound) {
      this.range = bound;
      p[i] = prob + ((2048 - prob) >> 5);
      this.normalize();
      return 0;
    }
    this.range = (this.range - bound) >>> 0;
    this.code = (this.code - bound) >>> 0;
    p[i] = prob - (prob >> 5);
    this.normalize();
    return 1;
  }

  direct(n: number): number {
    let result = 0;
    while (n-- > 0) {
      this.range >>>= 1;
      if (this.code >= this.range) {
        this.code = (this.code - this.range) >>> 0;
        result = (result << 1) | 1;
      } else {
        result <<= 1;
      }
      this.normalize();
    }
    return result;
  }
}

function tree(r: Range, p: Uint16Array, off: number, n: number): number {
  let m = 1;
  for (let i = 0; i < n; i++) m = (m << 1) | r.bit(p, off + m);
  return m - (1 << n);
}

function revTree(r: Range, p: Uint16Array, off: number, n: number): number {
  let m = 1;
  let symbol = 0;
  for (let i = 0; i < n; i++) {
    const b = r.bit(p, off + m);
    m = (m << 1) | b;
    symbol |= b << i;
  }
  return symbol;
}

export function lzmaDecode(src: Uint8Array): Uint8Array<ArrayBuffer> {
  if (src.length < 13) bad();

  const props = src[0]!;
  if (props >= 9 * 5 * 5) bad();
  const lc = props % 9;
  const lp = Math.floor(props / 9) % 5;
  const pb = Math.floor(props / 45);

  const lo =
    (src[5]! | (src[6]! << 8) | (src[7]! << 16) | (src[8]! << 24)) >>> 0;
  const hi =
    (src[9]! | (src[10]! << 8) | (src[11]! << 16) | (src[12]! << 24)) >>> 0;
  const known = !(lo === 0xffffffff && hi === 0xffffffff);
  const total = hi * 0x100000000 + lo;

  const r = new Range(src.subarray(13));

  const isMatch = probs(12 << 4);
  const isRep = probs(12);
  const isRepG0 = probs(12);
  const isRepG1 = probs(12);
  const isRepG2 = probs(12);
  const isRep0Long = probs(12 << 4);
  const posSlot = probs(4 << 6);
  const specPos = probs(128 - 14);
  const align = probs(16);
  const lenChoice = probs(2);
  const lenLow = probs(16 << 3);
  const lenMid = probs(16 << 3);
  const lenHigh = probs(256);
  const repChoice = probs(2);
  const repLow = probs(16 << 3);
  const repMid = probs(16 << 3);
  const repHigh = probs(256);
  const literal = probs(0x300 << (lc + lp));

  const pbMask = (1 << pb) - 1;
  const lpMask = (1 << lp) - 1;

  const decodeLen = (
    choice: Uint16Array,
    low: Uint16Array,
    mid: Uint16Array,
    high: Uint16Array,
    state: number,
  ): number => {
    if (r.bit(choice, 0) === 0) return tree(r, low, state << 3, 3);
    if (r.bit(choice, 1) === 0) return 8 + tree(r, mid, state << 3, 3);
    return 16 + tree(r, high, 0, 8);
  };

  let out: Uint8Array<ArrayBuffer>;
  let dynamic = false;
  if (known) {
    // LZMA can exceed a 1000:1 ratio on repetitive data, so the declared size is
    // not capped; an impossible size fails here as corrupt data.
    try {
      out = new Uint8Array(total);
    } catch {
      bad();
    }
  } else {
    out = new Uint8Array(1 << 16);
    dynamic = true;
  }
  let pos = 0;

  const ensure = (n: number): void => {
    if (pos + n <= out.length) return;
    if (!dynamic) bad();
    let size = out.length;
    while (size < pos + n) size *= 2;
    const next = new Uint8Array(size);
    next.set(out);
    out = next;
  };

  let state = 0;
  let rep0 = 0;
  let rep1 = 0;
  let rep2 = 0;
  let rep3 = 0;

  for (;;) {
    if (known && pos === total) break;

    const posState = pos & pbMask;
    if (r.bit(isMatch, (state << 4) + posState) === 0) {
      const prev = pos === 0 ? 0 : out[pos - 1]!;
      const litState = ((pos & lpMask) << lc) + (prev >>> (8 - lc));
      const base = litState * 768;
      let symbol = 1;
      if (state < 7) {
        do {
          symbol = (symbol << 1) | r.bit(literal, base + symbol);
        } while (symbol < 0x100);
      } else {
        if (rep0 >= pos) bad();
        let matchByte = out[pos - rep0 - 1]!;
        do {
          const matchBit = (matchByte >>> 7) & 1;
          matchByte = (matchByte << 1) & 0xff;
          const bit = r.bit(literal, base + ((1 + matchBit) << 8) + symbol);
          symbol = (symbol << 1) | bit;
          if (matchBit !== bit) {
            while (symbol < 0x100) {
              symbol = (symbol << 1) | r.bit(literal, base + symbol);
            }
            break;
          }
        } while (symbol < 0x100);
      }
      ensure(1);
      out[pos++] = symbol;
      state = state < 4 ? 0 : state < 10 ? state - 3 : state - 6;
      continue;
    }

    let len: number;
    if (r.bit(isRep, state) !== 0) {
      len = 0;
      if (r.bit(isRepG0, state) === 0) {
        if (r.bit(isRep0Long, (state << 4) + posState) === 0) {
          state = state < 7 ? 9 : 11;
          len = 1;
        }
      } else {
        let dist: number;
        if (r.bit(isRepG1, state) === 0) {
          dist = rep1;
        } else {
          if (r.bit(isRepG2, state) === 0) {
            dist = rep2;
          } else {
            dist = rep3;
            rep3 = rep2;
          }
          rep2 = rep1;
        }
        rep1 = rep0;
        rep0 = dist;
      }
      if (len === 0) {
        len = decodeLen(repChoice, repLow, repMid, repHigh, posState) + 2;
        state = state < 7 ? 8 : 11;
      }
    } else {
      rep3 = rep2;
      rep2 = rep1;
      rep1 = rep0;
      const lv = decodeLen(lenChoice, lenLow, lenMid, lenHigh, posState);
      len = lv + 2;
      state = state < 7 ? 7 : 10;

      const lpState = lv < 4 ? lv : 3;
      const slot = tree(r, posSlot, lpState << 6, 6);
      if (slot < 4) {
        rep0 = slot;
      } else {
        const n = (slot >>> 1) - 1;
        rep0 = (2 | (slot & 1)) * 2 ** n;
        if (slot < 14) {
          rep0 += revTree(r, specPos, rep0 - slot - 1, n);
        } else {
          rep0 += r.direct(n - 4) * 16;
          rep0 += revTree(r, align, 0, 4);
        }
      }
      if (rep0 === 0xffffffff) {
        if (known && pos !== total) bad();
        break;
      }
    }

    if (rep0 >= pos) bad();
    ensure(len);
    let from = pos - rep0 - 1;
    for (let i = 0; i < len; i++) out[pos++] = out[from++]!;
  }

  return dynamic ? out.slice(0, pos) : out;
}
