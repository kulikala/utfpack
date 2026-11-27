#!/usr/bin/env python3
"""Generate the fixed .lzma FORMAT_ALONE fixtures used by test/lzma.test.ts.

The FORMAT_ALONE files written by Python store an unknown uncompressed size
(0xffffffffffffffff) and end with the LZMA end marker.
"""

import lzma
import random
import string
from pathlib import Path

HERE = Path(__file__).resolve().parent.parent
OUT = HERE / "test" / "fixtures"


def lzma1(**options):
    return [{"id": lzma.FILTER_LZMA1, "preset": 6, **options}]


def mixed_data(rng):
    """Mix word noise, distant repeats, and short matches at several distances."""
    words = [
        "".join(rng.choice(string.ascii_lowercase) for _ in range(rng.randint(3, 9)))
        for _ in range(2048)
    ]

    def word():
        return rng.choice(words).encode("ascii") + b" "

    out = bytearray()
    while len(out) < 100 * 1024:
        out += word()

    distances = [17, 29, 41, 57]
    turn = 0
    while len(out) < 200 * 1024:
        for _ in range(rng.randint(2, 7)):
            out += word()

        if len(out) > 4096 and rng.random() < 0.25:
            length = rng.randint(10, 17)
            start = rng.randrange(0, len(out) - length)
            out += out[start : start + length]
            continue

        distance = distances[turn % len(distances)]
        turn += 1
        length = rng.randint(10, min(17, distance))
        for _ in range(rng.randint(1, 3)):
            out += out[-distance : -distance + length]

    return bytes(out[: 200 * 1024])


def main():
    OUT.mkdir(parents=True, exist_ok=True)

    # Multibyte sample: Japanese text (3-byte UTF-8)
    japanese = "吾輩は猫である。"
    rng = random.Random(1)
    random_data = bytes(rng.getrandbits(8) for _ in range(64 * 1024))
    mixed = mixed_data(random.Random(2))

    cases = [
        ("empty", b"", None),
        ("one-byte", b"A", None),
        ("abc-10000", b"abc" * 10000, None),
        ("random-64k", random_data, None),
        ("japanese-2000", (japanese * 2000).encode("utf-8"), None),
        ("lc0-lp2-pb0", (japanese * 300).encode("utf-8"), lzma1(lc=0, lp=2, pb=0)),
        ("lc4-lp0-pb4", (japanese * 300).encode("utf-8"), lzma1(lc=4, lp=0, pb=4)),
        ("lc0-lp4-pb4", (japanese * 300).encode("utf-8"), lzma1(lc=0, lp=4, pb=4)),
        ("lc4-lp0-pb0", (japanese * 300).encode("utf-8"), lzma1(lc=4, lp=0, pb=0)),
        ("mixed", mixed, None),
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
