#!/usr/bin/env python3
"""Compute theoretical density limits and print Markdown tables.

Run with: python3 -I scripts/theory.py
"""

import math
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
TABLES = ROOT / "src" / "tables"


def read_count(name, filename):
    text = (TABLES / filename).read_text(encoding="utf-8")
    m = re.search(r"export const %s = (\d+)" % re.escape(name), text)
    if not m:
        raise SystemExit("error: %s not found in %s" % (name, filename))
    return int(m.group(1))


def positive_lambda(counts, widths):
    """Positive root of lambda^4 = sum(c_w * lambda^(4-w))."""
    if len(counts) == 1 and widths[0] == 1:
        return float(counts[0])

    def f(x):
        return x ** 4 - sum(c * x ** (4 - w) for c, w in zip(counts, widths))

    lo = 1.0
    hi = float(sum(counts) + 1)
    while f(hi) <= 0:
        hi *= 2
    for _ in range(200):
        mid = (lo + hi) / 2
        if f(mid) > 0:
            hi = mid
        else:
            lo = mid
    return (lo + hi) / 2


def utf8_row(name, counts, widths):
    lam = positive_lambda(counts, widths)
    bits = math.log2(lam)
    overhead = 8 / bits - 1
    return "| %s | %.2f | %.3f | +%.1f%% |" % (name, lam, bits, overhead * 100)


def utf16_row(name, size):
    bits = math.log2(size)
    return "| %s | %.3f | %.3f |" % (name, bits, 8 / bits)


def main():
    b1 = read_count("BYTES_COUNT_1", "bytes.ts")
    b2 = read_count("BYTES_COUNT_2", "bytes.ts")
    b3 = read_count("BYTES_COUNT_3", "bytes.ts")
    b4 = read_count("BYTES_COUNT_4", "bytes.ts")
    chars_count = read_count("CHARS_COUNT", "chars.ts")

    print("### UTF-8 bytes")
    print()
    print("| Alphabet | λ | bits/byte | UTF-8 overhead |")
    print("|---|---|---|---|")
    print(utf8_row("All Unicode scalar values", [128, 1920, 61440, 1048576], [1, 2, 3, 4]))
    print(utf8_row("base122 exclusions (theory)", [122, 1920, 61438, 1048576], [1, 2, 3, 4]))
    print(utf8_row("utfpack `bytes`", [b1, b2, b3, b4], [1, 2, 3, 4]))
    print(utf8_row("Printable ASCII (95)", [95], [1]))
    print(utf8_row("base64", [64], [1]))
    print(utf8_row("base122", [128], [1]))
    print()
    print("### UTF-16 code units")
    print()
    print("| Alphabet | bits/char | chars/byte |")
    print("|---|---|---|")
    print(utf16_row("Non-surrogate BMP (63,488)", 63488))
    print(utf16_row("utfpack `chars`", chars_count))
    print(utf16_row("base32768", 32768))
    print(utf16_row("base64", 64))
    print(utf16_row("base122", 128))
    return 0


if __name__ == "__main__":
    sys.exit(main())
