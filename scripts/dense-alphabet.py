#!/usr/bin/env python3
"""Derive the dense alphabet from the Unicode character data and print its table.

The table is the string DENSE_TABLE in src/profiles.ts and in
python/utfpack_pack.template.py. Run with: python3 -I scripts/dense-alphabet.py
It needs a Python whose unicodedata follows Unicode 17.0.0, the version the
alphabet is fixed to; another version would give another alphabet.

A character is in the alphabet when every common text step leaves it, and any
sequence of such characters, as it is:

- not a control, format, surrogate, unassigned, line or paragraph separator
  character (general categories Cc, Cf, Cs, Cn, Zl, Zp); noncharacters are Cn;
- not whitespace, except U+0020, which trim() and strip() remove at either end;
- not a default ignorable character (variation selectors, Hangul fillers and
  the like), which a renderer hides and a sanitizer may remove;
- not U+FFFC or U+FFFD, the object and replacement characters, which hosts
  reject or remove as placeholders for lost content;
- not a combining mark (general categories Mn, Mc, Me), which joins the
  character before it on screen and when text is split into characters;
- unchanged by NFC, NFD, NFKC and NFKD: no character with a decomposition and
  no character that composes with the character before it;
- in the one-byte class, none of the ASCII characters that end or escape a
  JavaScript or HTML string: " < \\ `.
"""

import json
import sys
import unicodedata

UNICODE_VERSION = "17.0.0"
DIGITS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz-_"

# Default_Ignorable_Code_Point in the BMP that is not Cf (DerivedCoreProperties):
# Other_Default_Ignorable_Code_Point and the variation selectors.
DEFAULT_IGNORABLE = (
    [0x034F, 0x115F, 0x1160, 0x17B4, 0x17B5, 0x2065, 0x3164, 0xFFA0]
    + list(range(0x180B, 0x1810))
    + list(range(0xFE00, 0xFE10))
    + list(range(0xFFF0, 0xFFF9))
)
PLACEHOLDERS = (0xFFFC, 0xFFFD)
ASCII_EXCLUDED = (0x22, 0x3C, 0x5C, 0x60)


def second_of_composition():
    """Characters that canonical composition can join to the character before them."""
    seconds = set()
    for cp in range(0x110000):
        if 0xD800 <= cp <= 0xDFFF:
            continue
        mapping = unicodedata.decomposition(chr(cp))
        if mapping and not mapping.startswith("<"):
            parts = mapping.split()
            if len(parts) == 2:
                seconds.add(int(parts[1], 16))
    # Hangul vowel and trailing jamo compose algorithmically
    seconds.update(range(0x1161, 0x1176))
    seconds.update(range(0x11A8, 0x11C3))
    return seconds


def allowed(cp, seconds):
    ch = chr(cp)
    if unicodedata.category(ch) in ("Cc", "Cf", "Cs", "Cn", "Zl", "Zp", "Mn", "Mc", "Me"):
        return False
    if cp != 0x20 and (ch.isspace() or unicodedata.category(ch) == "Zs"):
        return False
    if cp in DEFAULT_IGNORABLE or cp in PLACEHOLDERS:
        return False
    if unicodedata.combining(ch) != 0 or cp in seconds:
        return False
    return all(unicodedata.is_normalized(form, ch) for form in ("NFC", "NFD", "NFKC", "NFKD"))


def runs(cps):
    out = []
    for cp in cps:
        if out and out[-1][0] + out[-1][1] == cp:
            out[-1][1] += 1
        else:
            out.append([cp, 1])
    return out


def put(n, out):
    """Little-endian base 32; a digit of 32 or more has more digits after it."""
    while n >= 32:
        out.append(DIGITS[32 + (n & 31)])
        n >>= 5
    out.append(DIGITS[n])


def table(class_runs):
    out = []
    end = 0
    for start, length in class_runs:
        put(start - end, out)
        put(length, out)
        end = start + length
    return "".join(out)


def main():
    if unicodedata.unidata_version != UNICODE_VERSION:
        print(
            "error: unicodedata follows Unicode %s; the alphabet needs %s"
            % (unicodedata.unidata_version, UNICODE_VERSION),
            file=sys.stderr,
        )
        return 1
    seconds = second_of_composition()
    classes = [
        [cp for cp in range(0x20, 0x7F) if cp not in ASCII_EXCLUDED and allowed(cp, seconds)],
        [cp for cp in range(0x80, 0x800) if allowed(cp, seconds)],
        [cp for cp in range(0x800, 0x10000) if allowed(cp, seconds)],
    ]
    for width, cps in enumerate(classes, 1):
        print("class %d: %d characters, %d ranges" % (width, len(cps), len(runs(cps))), file=sys.stderr)
    print(json.dumps([table(runs(cps)) for cps in classes], indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
