#!/usr/bin/env python3
"""utfpack_pack.py - pack files into one JavaScript-safe string (Python side of utfpack).

Packs files (or whole folders) into a compressed string that the utfpack
decoders unpack in the browser: as an ES module, as a plain string, as a
classic script, or as a self-contained HTML fragment.  Only the encoder lives
here; decoding runs in the browser (or in Node with the utfpack package).
The output is character-for-character the same format as the Node side
(`utfpack pack`).

Requirements: Python 3.8 or newer and the standard library only.  The lzma
module is optional; without it only the deflate codec is offered.

Usage:
    python3 utfpack_pack.py pack <paths...> [-o out] [--base dir]
        [--codec auto|deflate|lzma] [--format auto|base91|base64|dense]
        [--served none|gzip|brotli] [--utf8]
        [--emit module|string|script|html] [--string]
        [--name ident] [--global ident] [--sync] [--no-decoder]
        [--cdn jsdelivr|unpkg|url] [--csp]
    python3 utfpack_pack.py pack --scene name=path --scene name=path ...
        [-o out] [--emit script|html] [--global ident] [--sync] [--no-decoder]
        [--cdn jsdelivr|unpkg|url] [--csp]
        [--codec ...] [--format ...] [--served ...] [--utf8]
    python3 utfpack_pack.py decoder --entry <entry> [--emit script|html]
        [--global ident] [-o out]

Library use:
    import utfpack_pack
    result = utfpack_pack.pack({'a.txt': 'text', 'b.bin': b'\\x00\\x01'},
                               emit='html')
    html = utfpack_pack.emit(result, 'html')  # decoder + data
    data_only = utfpack_pack.emit(result, 'html', decoder=False)
    scenes = utfpack_pack.pack_scenes({'one': {...}, 'two': {...}})
    page = utfpack_pack.emit_scenes(scenes, 'html')
    cdn_page = utfpack_pack.emit(result, 'html', cdn='jsdelivr')  # <script src integrity>
    hashes = utfpack_pack.csp_hashes(html)  # "'sha256-...'" per inline script

Differences from the Node side:
  * deflate comes from zlib (level 9) instead of zopfli, so deflate output is
    a little larger.
  * brotli is not in the standard library.  With --served brotli the string
    sizes used to choose among candidates are approximated by gzip sizes; the
    decoder sizes still use the brotli figures.
  * --cdn works for html output only (the classic decoder, with its sha384
    computed here); module output has no .mjs to point at, so it is an error.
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
import urllib.parse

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
    'cdn_base',
    'cdn_tag',
    'cdn_url',
    'csp_hashes',
    'decoder_script',
    'decoder_sri',
    'emit',
    'emit_scenes',
    'pack',
    'pack_scenes',
]

# Decoder sizes in bytes (minified, gzip -9, brotli 11) per entry; the same
# values as DECODER_BYTES and GLOBAL_DECODER_BYTES in src/pack.ts.
DECODER_BYTES = {
    'utfpack': {'min': 1097, 'gzip': 676, 'brotli': 616},
    'utfpack/base64': {'min': 793, 'gzip': 501, 'brotli': 439},
    'utfpack/dense': {'min': 2934, 'gzip': 1494, 'brotli': 1368},
    'utfpack/lzma': {'min': 3572, 'gzip': 1855, 'brotli': 1725},
    'utfpack/lzma-base64': {'min': 3268, 'gzip': 1702, 'brotli': 1573},
    'utfpack/lzma-dense': {'min': 5407, 'gzip': 2649, 'brotli': 2444},
}

GLOBAL_DECODER_BYTES = {
    'utfpack': {'min': 1128, 'gzip': 685, 'brotli': 623},
    'utfpack/base64': {'min': 824, 'gzip': 513, 'brotli': 449},
    'utfpack/dense': {'min': 2980, 'gzip': 1508, 'brotli': 1381},
    'utfpack/lzma': {'min': 3650, 'gzip': 1877, 'brotli': 1750},
    'utfpack/lzma-base64': {'min': 3346, 'gzip': 1725, 'brotli': 1597},
    'utfpack/lzma-dense': {'min': 5490, 'gzip': 2669, 'brotli': 2479},
}

# The package version (package.json), used by the jsdelivr and unpkg shorthands.
VERSION = __VERSION__

# Global-version decoders (the files in dist/global), keyed by entry name.
_DECODERS = __DECODERS__

_GLOBAL_PREFIX = 'var utfpack='
_ENTRIES = tuple(DECODER_BYTES)
_CODECS = ('deflate', 'lzma')
_FORMATS = ('base91', 'base64', 'dense')
_SERVED = ('none', 'gzip', 'brotli')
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
    import base64
    return base64.b64encode(bytes(data)).decode('ascii')


# ------------------------------------------------------------------ dense
#
# Enumerative coding over three character classes (1, 2 and 3 UTF-8 bytes
# wide) in blocks of L = 1024 bytes of output; the same profile as `dense` in
# src/profiles.ts.

_DENSE_COUNTS = (91, 1888, 61403)
_DENSE_WIDTHS = (1, 2, 3)
_DENSE_RANGES = (
    (0x20, 2, 0x23, 25, 0x3D, 31, 0x5D, 3, 0x61, 30),
    (0xA0, 1888),
    (
        0x800, 0x1828,
        0x202A, 0xB7D6,
        0xE000, 0x1DD0,
        0xFDF0, 0x10F,
        0xFF00, 0xFE,
    ),
)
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
            for i in range(0, len(ranges), 2):
                start = ranges[i]
                table.extend(chr(start + k) for k in range(ranges[i + 1]))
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


def _encode_format(data, fmt):
    if fmt == 'base91':
        return encode_base91(data)
    if fmt == 'base64':
        return encode_base64(data)
    return encode_dense(data)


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
    if codec == 'deflate':
        return 'utfpack' if fmt == 'base91' else 'utfpack/' + fmt
    return 'utfpack/lzma' if fmt == 'base91' else 'utfpack/lzma-' + fmt


def _gzip_size(raw):
    _need_zlib()
    c = zlib.compressobj(9, zlib.DEFLATED, 31)
    return len(c.compress(raw) + c.flush())


def _string_cost(s, served):
    raw = s.encode('utf-8')
    if served == 'none':
        return len(raw)
    # brotli is not in the standard library: gzip stands in for it.
    return _gzip_size(raw)


def _estimate(s, entry, served, table=None, decoder_on_page=True):
    cost = _string_cost(s, served)
    if not decoder_on_page:
        return cost
    decoder = (DECODER_BYTES if table is None else table)[entry]
    return cost + decoder['min' if served == 'none' else served]


def _decoder_bytes_of(entry, served, on_page=True):
    if not on_page:
        return 0
    decoder = GLOBAL_DECODER_BYTES.get(entry)
    if decoder is None:
        raise _error('no decoder size for %s' % entry)
    return decoder['min' if served == 'none' else served]


def _validate_options(codec, fmt, served, emit_mode='module'):
    if codec not in ('auto',) + _CODECS:
        raise _error('unknown codec: %s' % (codec,))
    if fmt not in ('auto',) + _FORMATS:
        raise _error('unknown format: %s' % (fmt,))
    if served not in _SERVED:
        raise _error('unknown served: %s' % (served,))
    if emit_mode not in _EMIT_MODES:
        raise _error('unknown emit mode: %s' % (emit_mode,))


def _candidates(codec, fmt, utf8):
    if codec == 'auto':
        codecs = ['deflate'] + (['lzma'] if lzma is not None else [])
    else:
        codecs = [codec]
    formats = list(_FORMATS) if fmt == 'auto' else [fmt]
    allow_dense = True if fmt != 'auto' else bool(utf8)
    return codecs, formats, allow_dense


def pack(files, codec='auto', format='auto', served='none', utf8=False,
         emit='module', cdn=False):
    """Pack `files` (name -> str or bytes) into one string.

    `emit` says how the result will be rendered: 'script' and 'html' choose
    among the candidates with GLOBAL_DECODER_BYTES (the decoder that goes into
    the page), 'module' and 'string' with DECODER_BYTES.  cdn=True says the
    decoder is loaded from a CDN, so the page does not carry it: the decoder
    counts as 0 bytes and only the data string sizes are compared.

    Returns {'string', 'codec', 'format', 'entry', 'module'}.
    """
    _validate_options(codec, format, served, emit)
    table = GLOBAL_DECODER_BYTES if emit in ('script', 'html') else None
    container = pack_container(_prepare_entries(files))
    codecs, formats, allow_dense = _candidates(codec, format, utf8)

    best = None
    for c in codecs:
        data = _compress(container, c)
        for f in formats:
            if f == 'dense' and not allow_dense:
                continue
            entry = _entry_of(c, f)
            string = _encode_format(data, f)
            size = _estimate(string, entry, served, table, not cdn)
            if best is None or size < best['size']:
                best = {'codec': c, 'format': f, 'entry': entry,
                        'string': string, 'size': size}
    if best is None:
        raise _error('no candidate format')

    module = 'import{unpack}from"%s";export default unpack(%s);\n' % (
        best['entry'], _json_string(best['string']))
    return {
        'string': best['string'],
        'codec': best['codec'],
        'format': best['format'],
        'entry': best['entry'],
        'module': module,
    }


def pack_scenes(scenes, codec='auto', format='auto', served='none',
                utf8=False, emit='script', cdn=False):
    """Pack several scenes (name -> files) with one shared codec and format.

    Returns {'codec', 'format', 'entry', 'strings'} where strings maps each
    scene name to its string.  Scenes are always rendered as script or html, so
    the candidates are chosen with GLOBAL_DECODER_BYTES (`emit` is accepted for
    symmetry with pack()).  cdn=True counts the decoder as 0 bytes (it is
    loaded from a CDN).
    """
    _validate_options(codec, format, served, emit)
    names = list(scenes)
    if not names:
        raise _error('no scenes')
    for n in names:
        if not scenes[n]:
            raise _error('empty scene: %s' % (n,))
    containers = [pack_container(_prepare_entries(scenes[n])) for n in names]
    codecs, formats, allow_dense = _candidates(codec, format, utf8)

    best = None
    for c in codecs:
        # compress once per scene and codec (not once per format)
        data = [_compress(container, c) for container in containers]
        for f in formats:
            if f == 'dense' and not allow_dense:
                continue
            entry = _entry_of(c, f)
            strings = [_encode_format(d, f) for d in data]
            size = _decoder_bytes_of(entry, served, not cdn)
            for s in strings:
                size += _string_cost(s, served)
            if best is None or size < best['size']:
                best = {'codec': c, 'format': f, 'entry': entry,
                        'strings': strings, 'size': size}
    if best is None:
        raise _error('no candidate format')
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


# ---------------------------------------------------------------- CDN

# A base URL the caller writes: http(s), no trailing slash, and only characters
# that go as they are into an HTML attribute, a JS string and an import map
# (same rule as cdnBase in src/pack.ts).
_CDN_URL = re.compile(
    r'^https?://[A-Za-z0-9._~%!$()*+,;=:@\[\]-][A-Za-z0-9._~%!$()*+,;=:@\[\]/-]*\Z')


def cdn_base(base, version=None):
    """Resolve a CDN base: 'jsdelivr' and 'unpkg' become the version-pinned
    package root; anything else must be an http(s) URL without a trailing slash."""
    version = VERSION if version is None else version
    if base == 'jsdelivr':
        return 'https://cdn.jsdelivr.net/npm/utfpack@%s' % version
    if base == 'unpkg':
        return 'https://unpkg.com/utfpack@%s' % version
    message = ('cdn base must be jsdelivr, unpkg or an http(s) URL '
               'without a trailing slash: %s' % (base,))
    if not isinstance(base, str) or not _CDN_URL.match(base) \
            or base.endswith('/'):
        raise _error(message)
    # Rebuild the value as a URL: a host, no credentials, no query or fragment
    # (rejects https://user:pass@host, https://: and https://@host).
    try:
        parts = urllib.parse.urlsplit(base)
        parts.port  # raises ValueError for a bad port
    except ValueError:
        raise _error(message) from None
    authority = base.split('/')[2]
    if parts.scheme not in ('http', 'https') or not parts.hostname \
            or '@' in authority or parts.query or parts.fragment \
            or '?' in base or '#' in base:
        raise _error(message)
    # The integrity values belong to this version: a version in the URL must be it.
    pinned = re.search(r'(?:^|/)utfpack@([^/]*)', parts.path)
    if pinned and pinned.group(1) != version:
        raise _error('pin the exact version %s in the CDN URL (the integrity '
                     'values belong to utfpack@%s): %s' % (version, version, base))
    return base


def _cdn_file(entry):
    if entry not in _DECODERS:
        raise _error('unknown entry: %s' % (entry,))
    return 'utfpack' if entry == 'utfpack' else entry[len('utfpack/'):]


def cdn_url(base, entry):
    """`<base>/dist/cdn/<name>.js` for an entry (the classic decoder)."""
    return '%s/dist/cdn/%s.js' % (cdn_base(base), _cdn_file(entry))


def decoder_sri(entry):
    """`sha384-<base64>` of the embedded decoder (UTF-8); equals the value in
    dist/cdn/sri.json for `<name>.js`."""
    _cdn_file(entry)
    digest = hashlib.sha384(decoder_script(entry).encode('utf-8')).digest()
    return 'sha384-' + base64.b64encode(digest).decode('ascii')


def cdn_tag(entry, base):
    """`<script src integrity crossorigin>` that loads the classic decoder."""
    return ('<script src="%s" integrity="%s" crossorigin="anonymous">'
            '</script>\n' % (cdn_url(base, entry), decoder_sri(entry)))


_INLINE_SCRIPT = re.compile(r'<script>(.*?)</script>', re.S)


def csp_hashes(html):
    """The CSP source expressions ("'sha256-...'") of the inline scripts in an
    html output, in order; scripts with attributes (the CDN tag) are skipped."""
    return ["'sha256-%s'" % base64.b64encode(
        hashlib.sha256(body.encode('utf-8')).digest()).decode('ascii')
        for body in _INLINE_SCRIPT.findall(html)]


def _check_cdn_mode(mode, global_name, decoder):
    if mode == 'module':
        raise _error('module output with --cdn is not supported in Python '
                     '(no .mjs is embedded); use the Node side')
    if mode != 'html':
        raise _error('cdn needs emit html, not %s' % mode
                     + (' (a classic script cannot load another script '
                        'synchronously)' if mode == 'script' else ''))
    if not decoder:
        raise _error('cdn cannot be combined with decoder=False')
    if global_name not in (None, 'utfpack'):
        raise _error('cdn cannot be combined with a global name '
                     '(the CDN file defines utfpack)')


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
         decoder=True, cdn=None):
    """Render a pack() result as 'module', 'string', 'script' or 'html'.

    'script' and 'html' return the global decoder followed by the data script;
    decoder=False leaves the decoder out.  cdn='jsdelivr'|'unpkg'|<url> (html
    only) puts a <script src integrity crossorigin> in place of the decoder.
    """
    if mode not in _EMIT_MODES:
        raise _error('unknown emit mode: %s' % (mode,))
    if cdn is not None:
        _check_cdn_mode(mode, global_name, decoder)
    if mode == 'module':
        return result['module']
    if mode == 'string':
        return result['string']
    name = 'utfpackData' if name is None else name
    _check_identifier(name, 'name')
    global_name, sync = _check_emit_options(
        result['codec'], global_name, sync)
    _check_not_global(name, global_name, 'name')
    if cdn is not None:
        prefix = cdn_tag(result['entry'], cdn)
    else:
        prefix = _decoder_prefix(result['entry'], mode, global_name) \
            if decoder else ''
    return prefix + _emit_text(result['string'], mode, name, global_name, sync)


def emit_scenes(result, mode, global_name='utfpack', sync=False, decoder=True,
                cdn=None):
    """Render a pack_scenes() result: the decoder followed by one script per
    scene (mode 'script' or 'html'; cdn is html only)."""
    if mode not in ('script', 'html'):
        raise _error('unknown emit mode: %s' % (mode,))
    if cdn is not None:
        _check_cdn_mode(mode, global_name, decoder)
    global_name, sync = _check_emit_options(
        result['codec'], global_name, sync)
    names = list(result['strings'])
    for name in names:
        _check_identifier(name, 'scene name')
        _check_not_global(name, global_name, 'scene name')
    out = []
    if cdn is not None:
        out.append(cdn_tag(result['entry'], cdn))
    elif decoder:
        out.append(_decoder_prefix(result['entry'], mode, global_name))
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
            if exclude is None or os.path.abspath(path) != exclude:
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
            if exclude is None or absolute != exclude:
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
    # --sync needs the lzma entries: for script / html output a missing --codec
    # becomes lzma, and deflate with --sync is refused before packing.  With
    # module / string output --sync is not used.
    sync = script_output and args.sync
    codec = args.codec if args.codec is not None \
        else ('lzma' if sync else 'auto')
    if sync and codec == 'deflate':
        _fail('--sync needs the lzma codec')
    return codec


def _check_cdn_args(args, mode):
    # same rules as the Node CLI; module output is refused in Python
    if args.cdn is not None:
        if mode == 'module':
            _fail('module output with --cdn is not supported in Python '
                  '(no .mjs is embedded); use --emit html or the Node side')
        if mode != 'html':
            _fail('--cdn needs --emit html, not %s' % mode
                  + (' (a classic script cannot load another script '
                     'synchronously)' if mode == 'script' else ''))
        if args.no_decoder:
            _fail('--cdn cannot be combined with --no-decoder')
        if args.global_name is not None:
            _fail('--cdn cannot be combined with --global '
                  '(the CDN file defines utfpack)')
        cdn_base(args.cdn)
    if args.csp and mode != 'html':
        _fail('--csp needs --emit html, not %s' % mode)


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
    _check_cdn_args(args, emit_mode)

    exclude = None if output is None else os.path.abspath(output)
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
                         served=args.served, utf8=args.utf8, emit=emit_mode,
                         cdn=args.cdn is not None)
    with_decoder = not args.no_decoder
    content = emit_scenes(result, emit_mode, global_name=args.global_name,
                          sync=args.sync, decoder=with_decoder, cdn=args.cdn)
    _write_output(output, content)

    decoder_bytes = GLOBAL_DECODER_BYTES[result['entry']]['min'] \
        if with_decoder and args.cdn is None else 0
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
    if args.no_decoder and not script_output:
        _fail('--no-decoder needs --emit script or html')
    codec = _pack_codec(args, script_output)
    _check_cdn_args(args, mode)
    # --name and --global are used (and checked) for script and html only
    name = args.name if args.name is not None else 'utfpackData'
    global_name = args.global_name if args.global_name is not None \
        else 'utfpack'
    if script_output:
        _check_identifier(name, '--name')
        _check_identifier(global_name, '--global')
        _check_not_global(name, global_name, '--name')

    files = _collect(args.paths, args.base,
                     None if output is None else os.path.abspath(output))
    result = pack(dict(files), codec=codec, format=args.format,
                  served=args.served, utf8=args.utf8, emit=mode,
                  cdn=args.cdn is not None)
    content = emit(result, mode, name=name, global_name=global_name,
                   sync=args.sync, decoder=not args.no_decoder, cdn=args.cdn)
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
        epilog=('Notes: deflate uses zlib level 9. The brotli figures are not '
                'computed here (brotli is not in the Python standard '
                'library): with --served brotli the string sizes used to '
                'choose a candidate are approximated by gzip sizes. The '
                '"as-is" size on stderr is not minified.'),
        allow_abbrev=False,
    )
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
    parser.add_argument('--served', choices=_SERVED, default='none',
                        help='how the output is served; brotli is '
                             'approximated by gzip')
    parser.add_argument('--utf8', action='store_true',
                        help='allow dense with --format auto (UTF-8 output)')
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
    parser.add_argument('--no-decoder', action='store_true',
                        help='script and html output: leave the decoder out')
    parser.add_argument('--cdn', metavar='BASE',
                        help='html output: load the decoder from a CDN '
                             '(jsdelivr, unpkg or an http(s) URL without a '
                             'trailing slash) with a sha384 integrity')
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
