#!/usr/bin/env python3
"""Generate test/golden.json with an independent Python implementation.

Covers the base91 format (D-1) and the dense enumerative format (D-3) without
deflate and without a frame.  Run with: python3 -I scripts/golden.py
"""

import json
import random
import re
import sys
from bisect import bisect_right
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "test" / "golden.json"

SEED = 20261106
DIGITS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz-_"

ALPHABET = "".join(
    chr(cp) for cp in range(0x20, 0x7F) if cp not in (0x22, 0x3C, 0x5C, 0x60)
)


def base91_encode(data):
    b = 0
    n = 0
    out = []
    for byte in data:
        b |= byte << n
        n += 8
        if n > 13:
            v = b & 8191
            if v > 88:
                b >>= 13
                n -= 13
            else:
                v = b & 16383
                b >>= 14
                n -= 14
            out.append(ALPHABET[v % 91])
            out.append(ALPHABET[v // 91])
    if n:
        out.append(ALPHABET[b % 91])
        if n > 7 or b > 90:
            out.append(ALPHABET[b // 91])
    return "".join(out)


class Alphabet:
    """Maps an in-class index to a code point via a flat [start, length, ...]."""

    def __init__(self, ranges, expected_count):
        self.starts = []
        self.prefix = []
        self.lengths = []
        total = 0
        for i in range(0, len(ranges), 2):
            self.starts.append(ranges[i])
            self.lengths.append(ranges[i + 1])
            self.prefix.append(total)
            total += ranges[i + 1]
        if total != expected_count:
            raise SystemExit(
                "error: range total %d != count %d" % (total, expected_count)
            )
        self.index = {}
        for j, start in enumerate(self.starts):
            for k in range(self.lengths[j]):
                self.index[start + k] = self.prefix[j] + k

    def code_point(self, idx):
        j = bisect_right(self.prefix, idx) - 1
        return self.starts[j] + (idx - self.prefix[j])


class Profile:
    def __init__(self, name, counts, widths, ranges_list, L):
        self.name = name
        self.counts = counts
        self.widths = widths
        self.L = L
        self.alphabets = [
            Alphabet(ranges, count) for count, ranges in zip(counts, ranges_list)
        ]
        self.lookup = {}
        for i, alphabet in enumerate(self.alphabets):
            for cp, idx in alphabet.index.items():
                self.lookup[cp] = (i, idx)


def log256_floor(value):
    if value <= 0:
        raise SystemExit("error: log256 of non-positive value")
    return (value.bit_length() - 1) // 8


class Engine:
    def __init__(self, profile):
        self.p = profile
        self.c = profile.counts
        self.w = profile.widths
        self.L = profile.L
        n = len(self.c)

        a = [0] * (self.L + 1)
        a[0] = 1
        for m in range(1, self.L + 1):
            total = 0
            for i in range(n):
                if m >= self.w[i]:
                    total += self.c[i] * a[m - self.w[i]]
            a[m] = total
        self.a = a
        self.K = log256_floor(a[self.L])

        off = [[0] * (n + 1) for _ in range(self.L + 1)]
        for m in range(self.L + 1):
            running = 0
            for i in range(n):
                if m >= self.w[i]:
                    running += self.c[i] * a[m - self.w[i]]
                off[m][i + 1] = running
        self.off = off

    def tail_length(self, r):
        target = 256**r
        lo, hi = 1, self.L
        if self.a[hi] < target:
            raise SystemExit("error: no tail length for r=%d" % r)
        while lo < hi:
            mid = (lo + hi) // 2
            if self.a[mid] >= target:
                hi = mid
            else:
                lo = mid + 1
        Lp = lo
        return Lp, log256_floor(self.a[Lp])

    def pad_for(self, n):
        r = n % self.K
        if r == 0:
            return 0
        _, k = self.tail_length(r)
        return k - r

    def encode_x(self, m, X):
        symbols = []
        while m > 0:
            row = self.off[m]
            i = bisect_right(row, X) - 1
            if i < 0 or i >= len(self.c):
                raise SystemExit("error: cannot encode value at m=%d" % m)
            if not (row[i] <= X < row[i + 1]):
                raise SystemExit("error: value out of range at m=%d" % m)
            Y = X - row[i]
            idx = Y % self.c[i]
            X = Y // self.c[i]
            m -= self.w[i]
            symbols.append((i, idx))
        if m != 0 or X != 0:
            raise SystemExit("error: leftover value while encoding")
        return symbols[::-1]

    def decode_symbols(self, symbols):
        X = 0
        m = 0
        for i, idx in symbols:
            X = self.off[m + self.w[i]][i] + X * self.c[i] + idx
            m += self.w[i]
        return X, m

    def encode(self, data):
        chunks = []
        n = len(data)
        q, r = divmod(n, self.K)
        pos = 0
        for _ in range(q):
            X = int.from_bytes(data[pos : pos + self.K], "big")
            chunks.append((self.L, self.K, X, self.encode_x(self.L, X)))
            pos += self.K
        tail_pad = 0
        if r:
            Lp, k = self.tail_length(r)
            tail_pad = k - r
            X = int.from_bytes(data[pos:] + b"\x00" * tail_pad, "big")
            chunks.append((Lp, k, X, self.encode_x(Lp, X)))

        parts = []
        for _, _, _, symbols in chunks:
            for i, idx in symbols:
                parts.append(chr(self.p.alphabets[i].code_point(idx)))
        return "".join(parts), tail_pad, chunks

    def verify(self, chunks):
        for Lp, k, X, symbols in chunks:
            back, m = self.decode_symbols(symbols)
            if m != Lp or back != X:
                raise SystemExit("error: encode/decode mismatch")
            if X >= 256**k:
                raise SystemExit("error: value does not fit k bytes")

    def decode(self, text, pad):
        chunks = []
        current = []
        width = 0
        for ch in text:
            pair = self.p.lookup.get(ord(ch))
            if pair is None:
                raise SystemExit("error: character not in table")
            i, idx = pair
            w = self.w[i]
            if width + w > self.L:
                raise SystemExit("error: bad chunk length")
            current.append((i, idx))
            width += w
            if width == self.L:
                chunks.append(current)
                current = []
                width = 0
        if current:
            chunks.append(current)

        out = bytearray()
        for symbols in chunks:
            m = sum(self.w[i] for i, _ in symbols)
            X, _ = self.decode_symbols(symbols)
            k = log256_floor(self.a[m])
            if X >= 256**k:
                raise SystemExit("error: decoded value does not fit k bytes")
            out += X.to_bytes(k, "big")
        if pad:
            if pad > len(out):
                raise SystemExit("error: pad exceeds decoded length")
            out = out[:-pad]
        return bytes(out)


def dense_table():
    """The ranges of the three classes, read from DENSE_TABLE in src/profiles.ts."""
    source = (ROOT / "src" / "profiles.ts").read_text(encoding="utf-8")
    block = re.search(r"DENSE_TABLE: readonly string\[\] = \[(.*?)\];", source, re.S)
    if block is None:
        raise SystemExit("error: DENSE_TABLE not found in src/profiles.ts")
    classes = []
    for text in json.loads("[" + block.group(1).strip().rstrip(",") + "]"):
        ranges = []
        end = 0
        values = []
        n = shift = 0
        for ch in text:
            d = DIGITS.index(ch)
            if d >= 32:
                n += (d - 32) << shift
                shift += 5
            else:
                values.append(n + (d << shift))
                n = shift = 0
        for i in range(0, len(values), 2):
            start = end + values[i]
            ranges += [start, values[i + 1]]
            end = start + values[i + 1]
        classes.append(ranges)
    return classes


def build_dense_profile():
    ranges = dense_table()
    counts = [sum(r[1::2]) for r in ranges]
    return Profile("dense", counts, [1, 2, 3], ranges, 1024)


def main():
    profile = build_dense_profile()
    engine = Engine(profile)
    K = engine.K
    lengths = [0, 1, 2, 13, 14, 100, K + 1]
    dense_lengths = [1, 2, 13, 14, 100, K, K + 1]

    rng = random.Random(SEED)
    result = {"base91": [], "dense": []}

    for length in lengths:
        data = bytes(rng.randrange(256) for _ in range(length))
        result["base91"].append(
            {"hex": data.hex(), "text": base91_encode(data)}
        )

    for length in dense_lengths:
        data = bytes(rng.randrange(256) for _ in range(length))
        text, used_pad, chunks = engine.encode(data)
        if used_pad != 0 or engine.pad_for(len(data)) != 0:
            raise SystemExit("error: dense pad is not zero")
        engine.verify(chunks)
        if engine.decode(text, 0) != data:
            raise SystemExit("error: dense roundtrip failed")
        result["dense"].append({"hex": data.hex(), "text": text})

    OUT.parent.mkdir(parents=True, exist_ok=True)
    with open(OUT, "w", encoding="utf-8") as f:
        json.dump(result, f, ensure_ascii=True, indent=2)
        f.write("\n")

    print("alphabet: %d chars" % len(ALPHABET))
    print("dense: K=%d, lengths=%s" % (K, dense_lengths))
    print("wrote %s" % OUT.relative_to(ROOT))
    return 0


if __name__ == "__main__":
    sys.exit(main())
