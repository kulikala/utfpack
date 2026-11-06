#!/usr/bin/env python3
"""Generate the fixed .lzma FORMAT_ALONE fixtures used by test/lzma.test.ts.

The FORMAT_ALONE files written by Python store an unknown uncompressed size
(0xffffffffffffffff) and end with the LZMA end marker.
"""

import lzma
import random
from pathlib import Path

HERE = Path(__file__).resolve().parent.parent
OUT = HERE / "test" / "fixtures"


def lzma1(**options):
    return [{"id": lzma.FILTER_LZMA1, "preset": 6, **options}]


def main():
    OUT.mkdir(parents=True, exist_ok=True)

    japanese = "吾輩は猫である。"
    rng = random.Random(1)
    random_data = bytes(rng.getrandbits(8) for _ in range(64 * 1024))

    cases = [
        ("empty", b"", None),
        ("one-byte", b"A", None),
        ("abc-10000", b"abc" * 10000, None),
        ("random-64k", random_data, None),
        ("japanese-2000", (japanese * 2000).encode("utf-8"), None),
        ("lc0-lp2-pb0", (japanese * 300).encode("utf-8"), lzma1(lc=0, lp=2, pb=0)),
        ("lc4-lp0-pb4", (japanese * 300).encode("utf-8"), lzma1(lc=4, lp=0, pb=4)),
    ]

    for name, data, filters in cases:
        options = {"format": lzma.FORMAT_ALONE}
        if filters is not None:
            options["filters"] = filters
        packed = lzma.compress(data, **options)
        (OUT / f"{name}.bin").write_bytes(data)
        (OUT / f"{name}.lzma").write_bytes(packed)
        print(f"{name}: {len(data)} -> {len(packed)} bytes")


if __name__ == "__main__":
    main()
