#!/usr/bin/env python3
"""utfpack_pack.py - pack files into one JavaScript-safe string (Python side of utfpack).

Packs files (or whole folders) into a compressed string that the utfpack
decoders unpack in the browser.  The output is data only: an ES module that
exports the string, the plain string, a classic script, or an HTML fragment.
The page loads a utfpack decoder itself (from any host) and combines it with
the data; with --embed-decoder the decoder of the chosen format goes into the
output.  Only the encoder lives here; decoding runs in the browser (or in Node
with the utfpack package).  The output is character-for-character the same
format as the Node side (`utfpack pack`).

The first character of a string is a marker for the codec and the format:
deflate A base91, B base64, C dense; lzma D base91, E base64, F dense.

Requirements: Python 3.8 or newer and the standard library only.  The lzma
module is optional; without it only the deflate codec is offered.

Usage:
    python3 utfpack_pack.py pack <paths...> [-o out] [--base dir]
        [--codec auto|deflate|lzma] [--format auto|base91|base64|dense]
        [--ascii] [--emit module|string|script|html] [--string]
        [--name ident] [--global ident] [--sync] [--embed-decoder] [--csp]
    python3 utfpack_pack.py pack --scene name=path --scene name=path ...
        [-o out] [--emit script|html] [--global ident] [--sync]
        [--embed-decoder] [--csp] [--codec ...] [--format ...] [--ascii]
    python3 utfpack_pack.py decoder --entry <entry> [--emit script|html]
        [--global ident] [-o out]

Library use:
    import utfpack_pack
    result = utfpack_pack.pack({'a.txt': 'text', 'b.bin': b'\\x00\\x01'})
    module = utfpack_pack.emit(result, 'module')  # export default "<string>";
    html = utfpack_pack.emit(result, 'html')      # <script>globalThis.utfpackData=...
    scenes = utfpack_pack.pack_scenes({'one': {...}, 'two': {...}})
    page = utfpack_pack.emit_scenes(scenes, 'html')
    inline = utfpack_pack.pack(files, emit='html', embed_decoder=True)
    inline_page = utfpack_pack.emit(inline, 'html', embed_decoder=True)
    hashes = utfpack_pack.csp_hashes(inline_page)  # "'sha256-...'" per inline script

Differences from the Node side:
  * deflate comes from zlib (level 9) instead of zopfli, so deflate output is
    a little larger.
  * the "as-is" size on stderr is the unminified size (reported as
    "(not minified)").

License: MIT
"""

import base64
import hashlib
import json
import os
import re
import sys

try:
    import zlib
except ImportError:  # pragma: no cover - depends on how Python was built
    zlib = None

try:
    import lzma
except ImportError:  # liblzma was not available when this Python was built
    lzma = None

__all__ = [
    'DECODER_BYTES',
    'GLOBAL_DECODER_BYTES',
    'VERSION',
    'csp_hashes',
    'decoder_script',
    'decoder_sri',
    'emit',
    'emit_scenes',
    'pack',
    'pack_scenes',
]

# Minified decoder sizes in bytes per entry; the same values as DECODER_BYTES
# (ES modules) and GLOBAL_DECODER_BYTES (classic scripts) in src/pack.ts.
# 'utfpack' decodes all six formats, the other entries one each.
DECODER_BYTES = {
    'utfpack': 7794,
    'utfpack/base91': 1447,
    'utfpack/base64': 1143,
    'utfpack/dense': 4587,
    'utfpack/lzma': 3894,
    'utfpack/lzma-base64': 3590,
    'utfpack/lzma-dense': 7071,
}

GLOBAL_DECODER_BYTES = {
    'utfpack': 8008,
    'utfpack/base91': 1493,
    'utfpack/base64': 1189,
    'utfpack/dense': 4635,
    'utfpack/lzma': 3954,
    'utfpack/lzma-base64': 3650,
    'utfpack/lzma-dense': 7131,
}

# The package version (package.json).
VERSION = __VERSION__

# Global-version decoders (the files in dist/global), keyed by entry name.
_DECODERS = __DECODERS__

_GLOBAL_PREFIX = 'var utfpack='
_ENTRIES = tuple(DECODER_BYTES)
_CODECS = ('deflate', 'lzma')
_FORMATS = ('base91', 'base64', 'dense')
# The first character of a string: _MARKERS[codec index * 3 + format index].
_MARKERS = 'ABCDEF'
_EMIT_MODES = ('module', 'string', 'script', 'html')


def _error(message):
    return ValueError('utfpack: ' + message)


# ---------------------------------------------------------------- identifiers

# Names that are valid JS identifiers but not usable as --name, a scene name or
# --global (the same list as RESERVED_NAMES in src/pack.ts).
_RESERVED_NAMES = (
    # ECMAScript reserved words
    'break', 'case', 'catch', 'class', 'const', 'continue', 'debugger',
    'default', 'delete', 'do', 'else', 'enum', 'export', 'extends', 'false',
    'finally', 'for', 'function', 'if', 'import', 'in', 'instanceof', 'new',
    'null', 'return', 'super', 'switch', 'this', 'throw', 'true', 'try',
    'typeof', 'var', 'void', 'while', 'with', 'yield',
    # strict-mode reserved words and contextual keywords
    'let', 'static', 'implements', 'interface', 'package', 'private',
    'protected', 'public', 'await',
    # window properties
    'globalThis', 'window', 'self', 'top', 'parent', 'frames', 'opener',
    'document', 'location', 'name', 'history', 'navigator', 'screen',
    'origin', 'closed', 'length', 'status', 'frameElement', 'customElements',
    'localStorage', 'sessionStorage', 'indexedDB', 'crypto', 'performance',
    'caches',
    # built-in objects and functions of JavaScript and of the browser, which an
    # assignment would replace for the whole page (including the decoder)
    'Object', 'Function', 'Array', 'Number', 'String', 'Boolean', 'Symbol',
    'BigInt', 'Math', 'JSON', 'Reflect', 'Proxy', 'Promise', 'Date', 'RegExp',
    'Error', 'TypeError', 'RangeError', 'SyntaxError', 'ReferenceError',
    'EvalError', 'URIError', 'AggregateError', 'Map', 'Set', 'WeakMap',
    'WeakSet', 'WeakRef', 'FinalizationRegistry', 'ArrayBuffer',
    'SharedArrayBuffer', 'DataView', 'Atomics', 'Int8Array', 'Uint8Array',
    'Uint8ClampedArray', 'Int16Array', 'Uint16Array', 'Int32Array',
    'Uint32Array', 'Float16Array', 'Float32Array', 'Float64Array',
    'BigInt64Array', 'BigUint64Array', 'Intl', 'Iterator', 'isFinite', 'isNaN',
    'parseFloat', 'parseInt', 'encodeURI', 'encodeURIComponent', 'decodeURI',
    'decodeURIComponent', 'escape', 'unescape', 'console', 'fetch', 'Response',
    'Request', 'Headers', 'URL', 'URLSearchParams', 'TextDecoder', 'TextEncoder',
    'DecompressionStream', 'CompressionStream', 'ReadableStream',
    'WritableStream', 'TransformStream', 'Blob', 'File', 'FileReader', 'atob',
    'btoa', 'setTimeout', 'setInterval', 'clearTimeout', 'clearInterval',
    'queueMicrotask', 'structuredClone', 'requestAnimationFrame', 'alert',
    'confirm', 'prompt', 'open', 'close', 'print', 'postMessage', 'event',
    'external', 'module', 'require', 'exports', 'define',
    # global values and special names
    'undefined', 'NaN', 'Infinity', 'eval', 'arguments', '__proto__',
    'constructor', 'prototype', 'hasOwnProperty', 'toString', 'valueOf',
)
_RESERVED = frozenset(_RESERVED_NAMES)


def _is_identifier(value):
    # Same rule as the Node side: /^[A-Za-z_$][A-Za-z0-9_$]*$/ (ASCII only).
    if not value:
        return False
    first = value[0]
    if not (('a' <= first <= 'z') or ('A' <= first <= 'Z') or first in '_$'):
        return False
    for ch in value[1:]:
        if not (('a' <= ch <= 'z') or ('A' <= ch <= 'Z') or ('0' <= ch <= '9')
                or ch in '_$'):
            return False
    return True


def _check_identifier(value, label):
    if not isinstance(value, str) or not _is_identifier(value):
        raise _error('%s is not a JS identifier: %s' % (label, value))
    if value in _RESERVED:
        raise _error('%s is a reserved name: %s' % (label, value))


def _check_not_global(value, global_name, label):
    if value == global_name:
        raise _error('%s is the same as the decoder global name: %s'
                     % (label, value))


# ----------------------------------------------------------------- base91

_ALPHABET = ''.join(
    chr(cp) for cp in range(0x20, 0x7F) if cp not in (0x22, 0x3C, 0x5C, 0x60)
)


def encode_base91(data):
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
            out.append(_ALPHABET[v % 91])
            out.append(_ALPHABET[v // 91])
    if n:
        out.append(_ALPHABET[b % 91])
        if n > 7 or b > 90:
            out.append(_ALPHABET[b // 91])
    return ''.join(out)


def encode_base64(data):
    return base64.b64encode(bytes(data)).decode('ascii')


# ------------------------------------------------------------------ dense
#
# Enumerative coding over three character classes (1, 2 and 3 UTF-8 bytes
# wide) in blocks of L = 1024 bytes of output; the same profile as `dense` in
# src/profiles.ts.

# The table is DENSE_TABLE in src/profiles.ts, derived by
# scripts/dense-alphabet.py. Each class is a list of ranges: the gap from the
# end of the previous range, then the length, each a little-endian base-32
# number whose digits of 32 or more are followed by more digits.
_DENSE_TABLE = (
    "W121P1V131U",
    "X57111211124231316191625261916251H2K29161827262I2OW12D2JP162G2a1226Ey39V625Rm34133311HH177P517P3123162113143A1V1M2113143N2B7t12D42226262C22s11c12k11323k111121219R46HAB1155a1LG144d2111G128162214W1211UTv2B1Eh19732",
    "WW2M4191317F1P511B5W1Gg1w1b117121531I1F22T48222M17113431G1H24O76422M17112122Y119A2311E9131M17121531I1F24C71B8222M17121531X134IB11633121132111232333CM1LLA8131N1G31Q312224A7A39131N1A1531U3124A12H9131f121G2431A4Q5I3O191127VA41Cm111C88Db1211151O111A11A125119A42W1C1B2R1111142314141414141C13O125n18161Db1c114KN443132734DC11A4e111512i11Y3No1Rc4142711142f1142X1142711142F1v1142Z25T3Q6s2262WK1S3v27IDJ329IED13Fq1W193A6A6B5A6v2752Y1115c2AVX113g125Bi14Q6B3v17t1h1A6A6Et2111111111131X1H81T9C3UDu1Me1NF3-15h12BB1L41612315i131B1I1SD1Y1X84w26m81151C3183212411183D17X281PY2131B12252311111114131716456m19124A2I1U3q114121N1115212G1212111M111A52222622222Y14m1464x12_7MBW5Xf11d33b31t42c82n3325j111512u181FN9717171717171717X1-2Y1Q141p2z7G1f16611351B111111111111111111111112111116212121212M12612C111111111111111111111112111116212121212M12437h1W32Ec29He28l11WCjaS3t19yAKl141AU4m2268m31i3O32813141N544A6u1Ao1QCOD1c18POU7l1ED1B471P1f1N3184A2V3o11132252111OG55C6262697171i149124p3814AszAN4n1aW2We6k821112A1111223eCX1hBIW22s18j13b22i11",
)
_DENSE_DIGITS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz-_"


def _expand_table(s):
    ranges = []
    pos = [0]

    def number():
        n = 0
        shift = 0
        while True:
            d = _DENSE_DIGITS.index(s[pos[0]])
            pos[0] += 1
            if d < 32:
                return n + (d << shift)
            n += (d - 32) << shift
            shift += 5

    end = 0
    while pos[0] < len(s):
        start = end + number()
        length = number()
        ranges.append((start, length))
        end = start + length
    return ranges


_DENSE_RANGES = tuple(_expand_table(t) for t in _DENSE_TABLE)
_DENSE_COUNTS = tuple(sum(length for _, length in r) for r in _DENSE_RANGES)
_DENSE_WIDTHS = (1, 2, 3)
_DENSE_L = 1024


def _log256_floor(value):
    if value <= 0:
        raise _error('log256 of a non-positive value')
    return (value.bit_length() - 1) // 8


class _Dense(object):
    def __init__(self):
        counts = _DENSE_COUNTS
        widths = _DENSE_WIDTHS
        n = len(counts)
        L = _DENSE_L

        self.chars = []
        for ranges, count in zip(_DENSE_RANGES, counts):
            table = []
            for start, length in ranges:
                table.extend(chr(start + k) for k in range(length))
            if len(table) != count:
                raise _error('dense range total %d != count %d'
                             % (len(table), count))
            self.chars.append(table)

        a = [0] * (L + 1)
        a[0] = 1
        for m in range(1, L + 1):
            total = 0
            for i in range(n):
                if m >= widths[i]:
                    total += counts[i] * a[m - widths[i]]
            a[m] = total
        self.a = a
        self.K = _log256_floor(a[L])

        off = []
        for m in range(L + 1):
            row = [0] * (n + 1)
            running = 0
            for i in range(n):
                if m >= widths[i]:
                    running += counts[i] * a[m - widths[i]]
                row[i + 1] = running
            off.append(row)
        self.off = off

    def tail_length(self, r):
        target = 256 ** r
        lo, hi = 1, _DENSE_L
        if self.a[hi] < target:
            raise _error('no tail length for r=%d' % r)
        while lo < hi:
            mid = (lo + hi) // 2
            if self.a[mid] >= target:
                hi = mid
            else:
                lo = mid + 1
        return lo, _log256_floor(self.a[lo])

    def encode_block(self, X, m):
        counts = _DENSE_COUNTS
        widths = _DENSE_WIDTHS
        chars = self.chars
        off = self.off
        out = []
        while m > 0:
            row = off[m]
            i = 0
            while i < 2 and X >= row[i + 1]:
                i += 1
            X, idx = divmod(X - row[i], counts[i])
            m -= widths[i]
            out.append(chars[i][idx])
        if m != 0 or X != 0:
            raise _error('leftover value while encoding')
        out.reverse()
        return ''.join(out)

    def encode(self, data):
        K = self.K
        blocks = []
        pos = 0
        n = len(data)
        while n - pos >= K:
            X = int.from_bytes(data[pos:pos + K], 'big')
            blocks.append(self.encode_block(X, _DENSE_L))
            pos += K
        r = n - pos
        if r > 0:
            Lp, k = self.tail_length(r)
            X = int.from_bytes(bytes(data[pos:]) + b'\x00' * (k - r), 'big')
            blocks.append(self.encode_block(X, Lp))
        return ''.join(blocks)


_dense_engine = None


def encode_dense(data):
    global _dense_engine
    if _dense_engine is None:
        _dense_engine = _Dense()
    return _dense_engine.encode(bytes(data))


def _encode_format(data, codec, fmt):
    # the marker of the codec and format, then the encoded bytes
    marker = _MARKERS[_CODECS.index(codec) * 3 + _FORMATS.index(fmt)]
    if fmt == 'base91':
        return marker + encode_base91(data)
    if fmt == 'base64':
        return marker + encode_base64(data)
    return marker + encode_dense(data)


# -------------------------------------------------------------- container

def _varint(value):
    out = bytearray()
    while value >= 0x80:
        out.append((value & 0x7F) | 0x80)
        value >>= 7
    out.append(value)
    return bytes(out)


def _is_text(data):
    try:
        data.decode('utf-8')
        return True
    except UnicodeDecodeError:
        return False


def _prepare_entries(files):
    entries = []
    for name, data in files.items():
        if not isinstance(name, str):
            raise _error('file name must be a string: %r' % (name,))
        if isinstance(data, str):
            try:
                data = data.encode('utf-8')
            except UnicodeEncodeError:
                raise _error('malformed file data (lone surrogate): %s' % name)
        elif isinstance(data, (bytes, bytearray, memoryview)):
            data = bytes(data)
        else:
            raise _error('file data must be a str or bytes')
        entries.append((name, data))
    # UTF-16 code unit order of the names, the same order as the Node packer.
    entries.sort(key=lambda item: _utf16_key(item[0]))
    return entries


def pack_container(entries):
    """Container (D-1): varint(count), then per entry varint(name bytes), the
    name (UTF-8), varint(length * 2 + text flag), then all data."""
    seen = set()
    head = [_varint(len(entries))]
    body = []
    for name, data in entries:
        if name in seen:
            raise _error('duplicate entry name: %s' % name)
        seen.add(name)
        try:
            raw_name = name.encode('utf-8')
        except UnicodeEncodeError:
            raise _error('malformed file name: %s' % name)
        head.append(_varint(len(raw_name)))
        head.append(raw_name)
        head.append(_varint(len(data) * 2 + (1 if _is_text(data) else 0)))
        body.append(data)
    return b''.join(head) + b''.join(body)


# ------------------------------------------------------------ compression

def _need_zlib():
    if zlib is None:
        raise _error('the zlib module is required (this Python was built '
                     'without zlib)')


def _compress_deflate(data):
    _need_zlib()
    c = zlib.compressobj(9, zlib.DEFLATED, -15, 9)
    return c.compress(data) + c.flush()


def _compress_lzma(data):
    if lzma is None:
        raise _error('this Python has no lzma module (it was built without '
                     'liblzma); use --codec deflate')
    raw = lzma.compress(
        data,
        format=lzma.FORMAT_RAW,
        filters=[{'id': lzma.FILTER_LZMA1, 'preset': 9 | lzma.PRESET_EXTREME}],
    )
    lc, lp, pb = 3, 0, 2
    header = bytes([(pb * 5 + lp) * 9 + lc]) \
        + (64 * 1024 * 1024).to_bytes(4, 'little') \
        + len(data).to_bytes(8, 'little')
    return header + raw


def _compress(data, codec):
    if codec == 'deflate':
        return _compress_deflate(data)
    return _compress_lzma(data)


def _entry_of(codec, fmt):
    # the package entry of the decoder for one codec and format
    if codec == 'deflate':
        return 'utfpack/' + fmt
    return 'utfpack/lzma' if fmt == 'base91' else 'utfpack/lzma-' + fmt


def _decoder_size(table, entry):
    if entry not in table:
        raise _error('no decoder size for %s' % entry)
    return table[entry]


def _validate_options(codec, fmt, emit_mode='module'):
    if codec not in ('auto',) + _CODECS:
        raise _error('unknown codec: %s' % (codec,))
    if fmt not in ('auto',) + _FORMATS:
        raise _error('unknown format: %s' % (fmt,))
    if emit_mode not in _EMIT_MODES:
        raise _error('unknown emit mode: %s' % (emit_mode,))


def _candidates(codec, fmt, ascii_only):
    if codec == 'auto':
        codecs = ['deflate'] + (['lzma'] if lzma is not None else [])
    else:
        codecs = [codec]
    formats = list(_FORMATS) if fmt == 'auto' else [fmt]
    if ascii_only and fmt == 'dense':
        raise _error('ascii cannot be combined with the dense format')
    allow_dense = not ascii_only
    return codecs, formats, allow_dense


def _select(containers, codec, fmt, ascii_only, table, embed_decoder):
    # Encode every container with each allowed codec and format and keep the
    # smallest candidate: the sum of the strings in UTF-8 bytes, plus the
    # decoder of the entry with embed_decoder.  The first candidate wins a tie.
    codecs, formats, allow_dense = _candidates(codec, fmt, ascii_only)
    best = None
    for c in codecs:
        # compress once per container and codec (not once per format)
        data = [_compress(container, c) for container in containers]
        for f in formats:
            if f == 'dense' and not allow_dense:
                continue
            entry = _entry_of(c, f)
            strings = [_encode_format(d, c, f) for d in data]
            size = _decoder_size(table, entry) if embed_decoder else 0
            for s in strings:
                size += len(s.encode('utf-8'))
            if best is None or size < best['size']:
                best = {'codec': c, 'format': f, 'entry': entry,
                        'strings': strings, 'size': size}
    if best is None:
        raise _error('no candidate format')
    return best


def pack(files, codec='auto', format='auto', ascii=False, emit='module',
         embed_decoder=False):
    """Pack `files` (name -> str or bytes) into one string.

    ascii=True leaves the dense format out, so the string is printable ASCII.
    By default the output is data only, the page loads a decoder itself, and
    the smallest string (in UTF-8 bytes) is chosen.  embed_decoder=True says
    the decoder of the chosen format goes into the output or the bundle:
    `emit` 'script' and 'html' then add GLOBAL_DECODER_BYTES to each
    candidate, 'module' and 'string' DECODER_BYTES.

    Returns {'string', 'codec', 'format', 'entry', 'module'}; 'entry' is the
    package entry of the decoder for this codec and format alone.
    """
    _validate_options(codec, format, emit)
    table = GLOBAL_DECODER_BYTES if emit in ('script', 'html') \
        else DECODER_BYTES
    container = pack_container(_prepare_entries(files))
    best = _select([container], codec, format, ascii, table, embed_decoder)
    string = best['strings'][0]
    return {
        'string': string,
        'codec': best['codec'],
        'format': best['format'],
        'entry': best['entry'],
        'module': _module_text(string,
                               best['entry'] if embed_decoder else None),
    }


def pack_scenes(scenes, codec='auto', format='auto', ascii=False,
                emit='script', embed_decoder=False):
    """Pack several scenes (name -> files) with one shared codec and format.

    Returns {'codec', 'format', 'entry', 'strings'} where strings maps each
    scene name to its string.  Scenes are always rendered as script or html, so
    with embed_decoder=True the candidates count GLOBAL_DECODER_BYTES (`emit`
    is accepted for symmetry with pack()).
    """
    _validate_options(codec, format, emit)
    names = list(scenes)
    if not names:
        raise _error('no scenes')
    for n in names:
        if not scenes[n]:
            raise _error('empty scene: %s' % (n,))
    containers = [pack_container(_prepare_entries(scenes[n])) for n in names]
    best = _select(containers, codec, format, ascii, GLOBAL_DECODER_BYTES,
                   embed_decoder)
    return {
        'codec': best['codec'],
        'format': best['format'],
        'entry': best['entry'],
        'strings': dict(zip(names, best['strings'])),
    }


# ------------------------------------------------------------------- emit

def _json_string(s):
    # Same as JS JSON.stringify for a well-formed string: escapes ", \,
    # control characters; leaves U+2028, U+2029 and non-ASCII as they are.
    return json.dumps(s, ensure_ascii=False)


def decoder_script(entry, global_name='utfpack'):
    """The global-version decoder for `entry` (no trailing newline)."""
    text = _DECODERS.get(entry)
    if text is None:
        raise _error('unknown entry: %s' % (entry,))
    if global_name is not None:
        _check_identifier(global_name, 'global')
    if not text.startswith(_GLOBAL_PREFIX):
        raise _error('decoder for %s does not start with %s'
                     % (entry, _GLOBAL_PREFIX))
    if global_name is None or global_name == 'utfpack':
        return text
    return 'var %s=%s' % (global_name, text[len(_GLOBAL_PREFIX):])


def decoder_sri(entry):
    """`sha384-<base64>` of the classic decoder of an entry (UTF-8); equals the
    value in dist/cdn/sri.json for `<name>.js`, whatever host serves the file."""
    digest = hashlib.sha384(decoder_script(entry).encode('utf-8')).digest()
    return 'sha384-' + base64.b64encode(digest).decode('ascii')


_INLINE_SCRIPT = re.compile(r'<script>(.*?)</script>', re.S)


def csp_hashes(html):
    """The CSP source expressions ("'sha256-...'") of the inline scripts in an
    html output, in order."""
    return ["'sha256-%s'" % base64.b64encode(
        hashlib.sha256(body.encode('utf-8')).digest()).decode('ascii')
        for body in _INLINE_SCRIPT.findall(html)]


def _module_text(string, entry=None):
    # data only, or with `entry` a module that imports that package entry
    if entry is None:
        return 'export default %s;\n' % _json_string(string)
    return 'import{unpack}from%s;export default unpack(%s);\n' % (
        _json_string(entry), _json_string(string))


def _emit_text(string, mode, name, global_name, sync):
    fn = 'unpackSync' if sync else 'unpack'
    script = 'globalThis.%s=%s.%s(%s);\n' % (
        name, global_name, fn, _json_string(string))
    if mode == 'script':
        return script
    return '<script>' + script[:-1] + '</script>\n'


def _check_emit_options(codec, global_name, sync):
    global_name = 'utfpack' if global_name is None else global_name
    _check_identifier(global_name, 'global')
    sync = bool(sync)
    if sync and codec != 'lzma':
        raise _error('sync needs the lzma codec')
    return global_name, sync


def _decoder_prefix(entry, mode, global_name):
    text = decoder_script(entry, global_name)
    return text + '\n' if mode == 'script' \
        else '<script>' + text + '</script>\n'


def emit(result, mode, name='utfpackData', global_name='utfpack', sync=False,
         embed_decoder=False):
    """Render a pack() result as 'module', 'string', 'script' or 'html'.

    The output is data only: 'module' is `export default "<string>";`,
    'script' and 'html' hold the data script that calls the decoder global,
    which the page loads before it.  embed_decoder=True puts the decoder of
    the chosen format into the output: 'script' and 'html' start with the
    inline classic decoder, 'module' imports the package entry
    ('utfpack/lzma') for a bundler and exports the unpacked data.
    """
    if mode not in _EMIT_MODES:
        raise _error('unknown emit mode: %s' % (mode,))
    embed = bool(embed_decoder)
    if mode == 'module':
        return _module_text(result['string'],
                            result['entry'] if embed else None)
    if mode == 'string':
        return result['string']
    name = 'utfpackData' if name is None else name
    _check_identifier(name, 'name')
    global_name, sync = _check_emit_options(
        result['codec'], global_name, sync)
    _check_not_global(name, global_name, 'name')
    prefix = _decoder_prefix(result['entry'], mode, global_name) \
        if embed else ''
    return prefix + _emit_text(result['string'], mode, name, global_name, sync)


def emit_scenes(result, mode, global_name='utfpack', sync=False,
                embed_decoder=False):
    """Render a pack_scenes() result: one data script per scene (mode 'script'
    or 'html'), after the inline decoder with embed_decoder=True."""
    if mode not in ('script', 'html'):
        raise _error('unknown emit mode: %s' % (mode,))
    global_name, sync = _check_emit_options(
        result['codec'], global_name, sync)
    names = list(result['strings'])
    for name in names:
        _check_identifier(name, 'scene name')
        _check_not_global(name, global_name, 'scene name')
    out = [_decoder_prefix(result['entry'], mode, global_name)
           if embed_decoder else '']
    for name in names:
        out.append(_emit_text(result['strings'][name], mode, name,
                              global_name, sync))
    return ''.join(out)


# -------------------------------------------------------------------- CLI

class _CliError(Exception):
    pass


def _fail(message):
    raise _CliError(message)


def _utf16_key(s):
    # JS compares strings by UTF-16 code unit; this key sorts the same way.
    return s.encode('utf-16-be', 'surrogatepass')


def _skip_symlink(path):
    sys.stderr.write('utfpack: skipping symlink: %s\n' % path)


def _file_id(path):
    try:
        stat = os.stat(path)
    except OSError:
        return None
    return (stat.st_dev, stat.st_ino)


def _make_exclude(output):
    # The output file, so that a later run does not pack its own output. The
    # device and inode also catch symlinks and case-insensitive paths.
    if output is None:
        return None
    return (os.path.abspath(output), _file_id(output))


def _is_excluded(path, exclude):
    if exclude is None:
        return False
    if os.path.abspath(path) == exclude[0]:
        return True
    return exclude[1] is not None and _file_id(path) == exclude[1]


def _walk(directory, out, exclude):
    with os.scandir(directory) as it:
        entries = sorted(it, key=lambda e: _utf16_key(e.name))
    for entry in entries:
        path = os.path.join(directory, entry.name)
        if entry.is_symlink():
            _skip_symlink(path)
        elif entry.is_dir(follow_symlinks=False):
            _walk(path, out, exclude)
        elif entry.is_file(follow_symlinks=False):
            if not _is_excluded(path, exclude):
                out.append(path)


def _collect(paths, base_option, exclude=None):
    if not paths:
        _fail('no input paths')
    explicit_base = None if base_option is None else os.path.abspath(base_option)
    found = []
    for given in paths:
        absolute = os.path.abspath(given)
        if not os.path.exists(absolute):
            _fail('no such file or directory: %s' % given)
        if os.path.islink(absolute):
            _skip_symlink(given)
            continue
        base = explicit_base if explicit_base is not None \
            else os.path.dirname(absolute)
        files = []
        if os.path.isdir(absolute):
            _walk(absolute, files, exclude)
        elif os.path.isfile(absolute):
            if _is_excluded(absolute, exclude):
                _fail('the output file is also an input: %s' % given)
            files.append(absolute)
        else:
            _fail('not a regular file or directory: %s' % given)
        for file in files:
            name = os.path.relpath(file, base).replace(os.sep, '/')
            if name in ('', '.', '..') or name.startswith('../'):
                _fail('%s is outside the base directory' % file)
            with open(file, 'rb') as handle:
                found.append((name, handle.read()))
    found.sort(key=lambda item: _utf16_key(item[0]))
    for i in range(1, len(found)):
        if found[i][0] == found[i - 1][0]:
            _fail('duplicate name: %s' % found[i][0])
    return found


def _as_is_size(files):
    texts = {}
    for name, data in files:
        try:
            text = data.decode('utf-8')
        except UnicodeDecodeError:
            return None
        if text.startswith('\ufeff'):
            text = text[1:]
        texts[name] = text
    source = 'export default %s;' % json.dumps(
        texts, ensure_ascii=False, separators=(',', ':'))
    return len(source.encode('utf-8'))


def _write_output(output, content):
    raw = content.encode('utf-8')
    if output is None:
        sys.stdout.flush()
        sys.stdout.buffer.write(raw)
        sys.stdout.buffer.flush()
    else:
        with open(output, 'wb') as handle:
            handle.write(raw)


def _pack_codec(args, script_output):
    # --sync works for lzma strings only: for script / html output a missing
    # --codec becomes lzma, and deflate with --sync is refused before packing.
    # With module / string output --sync is not used.
    sync = script_output and args.sync
    codec = args.codec if args.codec is not None \
        else ('lzma' if sync else 'auto')
    if sync and codec == 'deflate':
        _fail('--sync needs the lzma codec')
    return codec


def _check_output_args(args, mode):
    # same rules as the Node CLI
    if args.csp and mode != 'html':
        _fail('--csp needs --emit html, not %s' % mode)
    if args.ascii and args.format == 'dense':
        _fail('--ascii cannot be combined with --format dense')


def _write_csp(args, content):
    if args.csp:
        for value in csp_hashes(content):
            sys.stderr.write(value + '\n')


def _command_pack_scenes(args, output):
    if args.paths:
        _fail('--scene cannot be combined with input paths')
    if args.base is not None:
        _fail('--scene cannot be combined with --base')
    if args.name is not None:
        _fail('--scene cannot be combined with --name')
    if args.string:
        _fail('--scene cannot be combined with --string')
    emit_mode = args.emit if args.emit is not None else 'html'
    if emit_mode not in ('script', 'html'):
        _fail('--scene needs --emit script or html, not %s' % emit_mode)
    codec = _pack_codec(args, True)
    if args.global_name is not None:
        _check_identifier(args.global_name, '--global')
    _check_output_args(args, emit_mode)

    exclude = _make_exclude(output)
    record = {}
    for spec in args.scene:
        eq = spec.find('=')
        if eq <= 0:
            _fail('--scene needs <name>=<path>: %s' % spec)
        name, path = spec[:eq], spec[eq + 1:]
        _check_identifier(name, 'scene name')
        _check_not_global(name, args.global_name or 'utfpack', 'scene name')
        if name in record:
            _fail('duplicate scene name: %s' % name)
        if path == '':
            _fail('--scene needs <name>=<path>: %s' % spec)
        is_directory = os.path.isdir(path)
        files = _collect([path], path if is_directory else None, exclude)
        record[name] = dict(files)

    result = pack_scenes(record, codec=codec, format=args.format,
                         ascii=args.ascii, emit=emit_mode,
                         embed_decoder=args.embed_decoder)
    content = emit_scenes(result, emit_mode, global_name=args.global_name,
                          sync=args.sync, embed_decoder=args.embed_decoder)
    _write_output(output, content)

    decoder_bytes = GLOBAL_DECODER_BYTES[result['entry']] \
        if args.embed_decoder else 0
    scene_bytes = ' '.join(
        '%s=%d' % (name, len(string.encode('utf-8')))
        for name, string in result['strings'].items())
    sys.stderr.write(
        'codec=%s format=%s entry=%s decoder=%d scenes: %s output=%d\n' % (
            result['codec'], result['format'], result['entry'],
            decoder_bytes, scene_bytes, len(content.encode('utf-8'))))
    _write_csp(args, content)


def _command_pack(args):
    output = args.output
    if args.scene:
        _command_pack_scenes(args, output)
        return
    if args.string and args.emit is not None and args.emit != 'string':
        _fail('--string conflicts with --emit ' + args.emit)
    mode = 'string' if args.string else (args.emit or 'module')
    script_output = mode in ('script', 'html')
    codec = _pack_codec(args, script_output)
    _check_output_args(args, mode)
    # --name and --global are used (and checked) for script and html only
    name = args.name if args.name is not None else 'utfpackData'
    global_name = args.global_name if args.global_name is not None \
        else 'utfpack'
    if script_output:
        _check_identifier(name, '--name')
        _check_identifier(global_name, '--global')
        _check_not_global(name, global_name, '--name')

    files = _collect(args.paths, args.base, _make_exclude(output))
    if not files:
        _fail('no files to pack')
    result = pack(dict(files), codec=codec, format=args.format,
                  ascii=args.ascii, emit=mode,
                  embed_decoder=args.embed_decoder)
    content = emit(result, mode, name=name, global_name=global_name,
                   sync=args.sync, embed_decoder=args.embed_decoder)
    _write_output(output, content)

    size = _as_is_size(files)
    as_is = 'n/a' if size is None else '%d (not minified)' % size
    sys.stderr.write('codec=%s format=%s entry=%s output=%d as-is=%s\n' % (
        result['codec'], result['format'], result['entry'],
        len(content.encode('utf-8')), as_is))
    _write_csp(args, content)


def _command_decoder(args):
    if args.paths:
        _fail('decoder takes no input paths')
    if args.entry is None:
        _fail('decoder needs --entry <entry>')
    if args.entry not in _ENTRIES:
        _fail('unknown entry: %s' % args.entry)
    mode = args.emit if args.emit is not None else 'script'
    if mode not in ('script', 'html'):
        _fail('decoder needs --emit script or html, not %s' % mode)
    if args.global_name is not None:
        _check_identifier(args.global_name, '--global')
    text = decoder_script(args.entry, args.global_name)
    content = text + '\n' if mode == 'script' \
        else '<script>' + text + '</script>\n'
    _write_output(args.output, content)


def _build_parser():
    import argparse

    class Parser(argparse.ArgumentParser):
        def error(self, message):
            # usage errors look like every other error: one line, exit code 1
            sys.stderr.write('utfpack: %s\n' % message)
            raise SystemExit(1)

    parser = Parser(
        prog='utfpack_pack.py',
        description=('Pack files into one JavaScript-safe string for the '
                     'utfpack decoders (encoder only; decoding runs in the '
                     'browser).'),
        epilog=('Notes: deflate uses zlib level 9. The "as-is" size on stderr '
                'is not minified.'),
        allow_abbrev=False,
    )
    parser.add_argument('--version', action='version', version=VERSION)
    parser.add_argument('command', choices=('pack', 'decoder'),
                        help='pack: pack files or scenes; decoder: print a '
                             'bundled global-version decoder')
    parser.add_argument('paths', nargs='*', help='files or folders to pack')
    parser.add_argument('-o', '--output', metavar='OUT',
                        help='output file (default: stdout)')
    parser.add_argument('--base', metavar='DIR',
                        help='names are relative to DIR (default: the parent '
                             'of each path)')
    parser.add_argument('--codec', choices=('auto', 'deflate', 'lzma'),
                        help='default auto; with --sync default lzma')
    parser.add_argument('--format',
                        choices=('auto', 'base91', 'base64', 'dense'),
                        default='auto')
    parser.add_argument('--ascii', action='store_true',
                        help='leave out the dense format, so the output is '
                             'printable ASCII')
    parser.add_argument('--emit', choices=_EMIT_MODES,
                        help='module (default), string, script or html; with '
                             '--scene or decoder: script or html')
    parser.add_argument('--string', action='store_true',
                        help='same as --emit string')
    parser.add_argument('--name', metavar='IDENT',
                        help='global variable that receives the data '
                             '(script and html output; default utfpackData)')
    parser.add_argument('--global', dest='global_name', metavar='IDENT',
                        help='global name of the decoder (default utfpack)')
    parser.add_argument('--sync', action='store_true',
                        help='use unpackSync (script and html output; lzma only)')
    parser.add_argument('--scene', action='append', metavar='NAME=PATH',
                        help='one scene; give it twice or more')
    parser.add_argument('--embed-decoder', action='store_true',
                        help='put the decoder of the chosen format into the '
                             'output and count its size when choosing (script '
                             'and html: the inline decoder; module: an import '
                             'of the package entry for a bundler)')
    parser.add_argument('--csp', action='store_true',
                        help='html output: print the sha256 of each inline '
                             'script to stderr (for CSP script-src)')
    parser.add_argument('--entry', choices=_ENTRIES, metavar='ENTRY',
                        help='decoder: one of ' + ', '.join(_ENTRIES))
    return parser


def main(argv=None):
    parser = _build_parser()
    args = parser.parse_intermixed_args(argv)
    try:
        if args.command == 'pack':
            _command_pack(args)
        else:
            _command_decoder(args)
    except (_CliError, ValueError, OSError) as error:
        message = str(error)
        if message.startswith('utfpack: '):
            message = message[len('utfpack: '):]
        sys.stderr.write('utfpack: %s\n' % message)
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())
