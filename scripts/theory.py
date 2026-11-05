#!/usr/bin/env python3
"""Compute the theoretical UTF-8 density limits and print a Markdown table.

Run with: python3 -I scripts/theory.py
"""

import math


def positive_root(c1, c2, c3, c4):
    """Positive root of lambda^4 = c1 lambda^3 + c2 lambda^2 + c3 lambda + c4."""

    def f(x):
        return x ** 4 - c1 * x ** 3 - c2 * x ** 2 - c3 * x - c4

    lo = 1.0
    hi = float(max(c1 + c2 + c3 + c4, 2))
    while f(hi) <= 0:
        hi *= 2
    for _ in range(200):
        mid = (lo + hi) / 2
        if f(mid) > 0:
            hi = mid
        else:
            lo = mid
    return (lo + hi) / 2


def main():
    rows = [
        ("All Unicode scalar values", positive_root(128, 1920, 61440, 1048576)),
        ("base122 exclusions", positive_root(122, 1920, 61438, 1048576)),
        ("utfpack `dense`", positive_root(91, 1888, 61403, 0)),
        ("utfpack `base91`", 91.0),
        ("base122 (7 bits)", 128.0),
        ("base64 (6 bits)", 64.0),
    ]

    print("### UTF-8 bytes")
    print()
    print("| Alphabet | λ | bits/byte | UTF-8 overhead |")
    print("|---|---:|---:|---:|")
    for name, lam in rows:
        bits = math.log2(lam)
        overhead = 8 / bits - 1
        print(f"| {name} | {lam:.2f} | {bits:.3f} | +{overhead * 100:.1f}% |")
    print()
    print("Under HTTP gzip/brotli, see Benchmarks")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
