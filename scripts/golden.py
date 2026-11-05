#!/usr/bin/env python3
"""Generate test/golden.json from the generated tables.

This is an independent Python implementation of the D-1 enumerative coder and
the D-2 header/framing rules.  Run with: python3 -I scripts/golden.py
"""

import json
import random
import re
import sys
from bisect import bisect_right
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
TABLES = ROOT / "src" / "tables"
OUT = ROOT / "test" / "golden.json"

SEED = 20261022


def read_text(filename):
    return (TABLES / filename).read_text(encoding="utf-8")


def read_count(name, filename):
    m = re.search(r"export const %s = (\d+)" % re.escape(name), read_text(filename))
    if not m:
        raise SystemExit("error: %s not found in %s" % (name, filename))
    return int(m.group(1))


def read_array(name, filename):
    m = re.search(
        r"export const %s(?::\s*number\[\])?\s*=\s*\[([^\]]*)\]" % re.escape(name),
        read_text(filename),
        re.S,
    )
    if not m:
        raise SystemExit("error: %s not found in %s" % (name, filename))
    values = [int(x) for x in re.findall(r"-?\d+", m.group(1))]
    if len(values) % 2 != 0:
        raise SystemExit("error: %s has an odd number of values" % name)
    return values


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
        """Minimal L' with a(L') >= 256^r, and k' = floor(log256 a(L'))."""
        target = 256 ** r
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
        """Encode X as a length-m symbol list [(class, index), ...]."""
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
        """Encode the framed byte string B (including the 1-byte header)."""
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
            if X >= 256 ** k:
                raise SystemExit("error: value does not fit k bytes")

    def decode(self, text, pad):
        """Decode text to the framed byte string, dropping the trailing pad."""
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
            if X >= 256 ** k:
                raise SystemExit("error: decoded value does not fit k bytes")
            out += X.to_bytes(k, "big")
        if pad:
            if pad > len(out):
                raise SystemExit("error: pad exceeds decoded length")
            out = out[:-pad]
        return bytes(out)


def build_header(deflated, pad, version=0):
    return (version << 4) | ((1 if deflated else 0) << 2) | (pad & 0x03)


def build_profiles():
    chars_count = read_count("CHARS_COUNT", "chars.ts")
    chars_ranges = read_array("CHARS_RANGES", "chars.ts")
    chars = Profile(
        "chars", [chars_count], [1], [chars_ranges], 256
    )

    counts = [read_count("BYTES_COUNT_%d" % i, "bytes.ts") for i in range(1, 5)]
    ranges = [read_array("BYTES_RANGES_%d" % i, "bytes.ts") for i in range(1, 5)]
    byte_profile = Profile("bytes", counts, [1, 2, 3, 4], ranges, 1024)
    return [chars, byte_profile]


def main():
    profiles = build_profiles()
    expected_k = {"chars": 488, "bytes": 910}
    rng = random.Random(SEED)
    result = {}

    for profile in profiles:
        engine = Engine(profile)
        if engine.K != expected_k[profile.name]:
            raise SystemExit(
                "error: %s K=%d, expected %d"
                % (profile.name, engine.K, expected_k[profile.name])
            )
        entries = []
        for length in (0, 1, engine.K + 1):
            data = bytes(rng.randrange(256) for _ in range(length))
            n = len(data) + 1
            pad = engine.pad_for(n)
            header = build_header(False, pad)
            framed = bytes([header]) + data
            text, used_pad, chunks = engine.encode(framed)
            if used_pad != pad:
                raise SystemExit(
                    "error: %s pad mismatch (%d != %d)"
                    % (profile.name, used_pad, pad)
                )
            engine.verify(chunks)
            if engine.decode(text, pad) != framed:
                raise SystemExit("error: %s roundtrip failed" % profile.name)
            entries.append({"hex": data.hex(), "text": text, "compress": False})
        result[profile.name] = entries

    OUT.parent.mkdir(parents=True, exist_ok=True)
    with open(OUT, "w", encoding="utf-8") as f:
        json.dump(result, f, ensure_ascii=True, indent=2)
        f.write("\n")

    for profile in profiles:
        engine = Engine(profile)
        pads = [engine.pad_for(len(bytes.fromhex(e["hex"])) + 1) for e in result[profile.name]]
        lengths = [len(e["hex"]) // 2 for e in result[profile.name]]
        print("%s: K=%d, lengths=%s, pads=%s" % (profile.name, engine.K, lengths, pads))
    print("wrote %s" % OUT.relative_to(ROOT))
    return 0


if __name__ == "__main__":
    sys.exit(main())
