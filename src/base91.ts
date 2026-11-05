export const ALPHABET =
  " !#$%&'()*+,-./0123456789:;=>?@ABCDEFGHIJKLMNOPQRSTUVWXYZ[]^_abcdefghijklmnopqrstuvwxyz{|}~";

export function encode91(data: Uint8Array): string {
  let b = 0;
  let n = 0;
  let out = '';
  for (let i = 0; i < data.length; i++) {
    b |= data[i] << n;
    n += 8;
    if (n > 13) {
      let v = b & 8191;
      if (v > 88) {
        b >>= 13;
        n -= 13;
      } else {
        v = b & 16383;
        b >>= 14;
        n -= 14;
      }
      out += ALPHABET[v % 91] + ALPHABET[Math.floor(v / 91)];
    }
  }
  if (n > 0) {
    out += ALPHABET[b % 91];
    if (n > 7 || b > 90) out += ALPHABET[Math.floor(b / 91)];
  }
  return out;
}

// Index of a character in ALPHABET, computed without a lookup table:
// ALPHABET is 0x20-0x7E minus 0x22, 0x3C, 0x5C and 0x60.
export function decode91(s: string): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(s.length); // 7 bits per char at most
  let b = 0;
  let n = 0;
  let v = -1;
  let o = 0;
  for (let i = 0; i < s.length; i++) {
    const k = s.charCodeAt(i);
    if (k < 32 || k > 126 || k == 34 || k == 60 || k == 92 || k == 96) {
      throw TypeError('utfpack: invalid character');
    }
    const c = k - 32 - +(k > 34) - +(k > 60) - +(k > 92) - +(k > 96);
    if (v < 0) {
      v = c;
    } else {
      v += c * 91;
      b |= v << n;
      n += (v & 8191) > 88 ? 13 : 14;
      do {
        out[o++] = b & 255;
        b >>= 8;
        n -= 8;
      } while (n > 7);
      v = -1;
    }
  }
  if (v >= 0) out[o++] = (b | (v << n)) & 255;
  return out.subarray(0, o);
}
