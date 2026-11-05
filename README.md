# utfpack

Pass binary or JSON data to JavaScript running in the browser, as small as possible.

The data is deflated locally (Node, CLI), turned into a JavaScript-safe string, and shipped as UTF-8 text inside a `.js` file or JSON. In the browser the string is decoded and inflated with the built-in `DecompressionStream('deflate-raw')`, so the browser runtime contains no inflate code.

## Install

```sh
npm install utfpack
```

- Encoding needs Node >= 22.
- The package is ESM only. TypeScript projects use `moduleResolution` `bundler` or `nodenext`.
- The browser runtime needs `DecompressionStream` with `deflate-raw` (Chrome 103+, Firefox 113+, Safari 16.4+). `utfpack/sync` does not need it.

## Quick start

Encode a file with the CLI and write it as a JavaScript module:

```sh
npx utfpack encode data.json --module -o data.js
```

Decode it in the browser:

```js
import data from './data.js';
import { decodeJSON } from 'utfpack';

const value = await decodeJSON(data);
```

Encode from Node:

```js
import { encode, encodeText, encodeJSON } from 'utfpack/encode';

encode(bytes, { format: 'base91', level: 9 }); // Uint8Array -> string
encodeText('hello', { format: 'base64' });     // string -> string
encodeJSON({ a: 1 }, { level: 6 });            // any JSON value -> string
```

`format` is `'base91'` (default), `'base64'` or `'utf8'`. `level` is the deflate level, 1 to 9 (default 9).

Browser entry points:

| Entry point | Functions | Minified size | Use it when |
|---|---|---:|---|
| `utfpack` | `decode`, `decodeText`, `decodeJSON` | 581 bytes (`decode`), 551 bytes (`decodeJSON`) | Default. The string is base91. |
| `utfpack/base64` | `decode`, `decodeText`, `decodeJSON` | 254 bytes | The file is served with gzip or brotli. |
| `utfpack/utf8` | `decode`, `decodeText`, `decodeJSON` | 2807 bytes | The file is served uncompressed and the bundler keeps UTF-8. |
| `utfpack/sync` | `decodeSync`, `decodeTextSync`, `decodeJSONSync` | 4199 bytes | The decode cannot be awaited. The string is base91. |

`decode` returns `Promise<Uint8Array>`, `decodeText` returns `Promise<string>`, `decodeJSON` returns `Promise<unknown>`. The `Sync` variants return the values directly.

## Which format

**base91 (default).** The alphabet is 91 printable ASCII characters. The string sits unescaped in a double-quoted JavaScript string, in JSON and in an inline `<script>`, and it survives bundlers with default settings. It adds about 23% over the deflated bytes, and under gzip it lands close to base64.

**base64.** Smallest when the file is served with gzip or brotli, because the encoding overhead almost disappears (see Theory). It has the smallest runtime, 254 bytes.

**utf8.** The densest format, about +17% over the deflated bytes. It pays off when the file is served uncompressed and the bundler keeps UTF-8 (esbuild `charset: 'utf8'`). With esbuild defaults the string grows by more than 80%, and under gzip it is larger than base64. The runtime is about 3 KB.

**sync.** Decodes synchronously with fflate (about 4 KB). Use it when you cannot await.

Decision rule:

- Served with gzip or brotli: `utfpack/base64`.
- Served uncompressed and the bundler keeps UTF-8: `utfpack/utf8` for payloads of about 100 KB and up. Below that the larger runtime outweighs the denser string.
- Anything else, including unknown delivery and bundler settings: `utfpack` (base91).
- Synchronous decode required: `utfpack/sync`.

## Theory

How far can a string go? The answer depends on how the length is measured and on how the text is transported.

**Length in UTF-8 bytes.** Let `c1` to `c4` be the number of allowed characters whose UTF-8 encoding is 1 to 4 bytes long. The number of valid UTF-8 strings of `n` bytes grows as `λ^n`, where `λ` is the largest root of

```
λ^4 = c1·λ^3 + c2·λ^2 + c3·λ + c4
```

A string carries at most `log2 λ` bits per byte. Even with every Unicode scalar value allowed, a UTF-8 string carries at most 7.18 bits per byte, which is +11.5% over the raw bytes. The alphabet that base122 uses tops out at +12.3%, and base122 itself reaches +14.3%.

| Alphabet | λ | bits/byte | UTF-8 overhead |
|---|---:|---:|---:|
| All Unicode scalar values | 144.57 | 7.176 | +11.5% |
| base122 exclusions | 139.33 | 7.122 | +12.3% |
| utfpack `utf8` | 112.61 | 6.815 | +17.4% |
| utfpack `base91` | 91.00 | 6.508 | +22.9% |
| base122 (7 bits) | 128.00 | 7.000 | +14.3% |
| base64 (6 bits) | 64.00 | 6.000 | +33.3% |

**Length in characters.** Measured in UTF-16 code units, an alphabet of `N` characters carries at most `log2 N` bits per character.

**The utf8 format.** It uses the 91 ASCII characters of base91, U+00A0 to U+07FF, and U+0800 to U+FFFF without surrogates, U+2028, U+2029, U+FEFF and noncharacters (61,403 characters). Control characters are left out because esbuild escapes them, and U+2028, U+2029 and U+FEFF are left out for the same reason; an escaped character takes several bytes in the output.

**Transport.** Under HTTP gzip or brotli, an alphabet whose size is a power of two, such as base64, loses almost all of its overhead: the compressor sees 6 bits of entropy in every 8-bit byte and removes the padding. At 1 MiB, base64 is +33.3% uncompressed, +1.0% under gzip and +0.0% under brotli. base91 is +22.9% uncompressed, +1.3% under gzip and +0.9% under brotli. The utf8 format with `charset: 'utf8'` is +17.4% uncompressed, +11.0% under gzip and +0.6% under brotli. Dense encodings therefore matter for uncompressed delivery.

## Benchmarks

Payload: JSON-like data, deflated to about 1 KiB, 10 KiB, 100 KiB and 1 MiB. The percentage in each cell is the growth over the deflated payload. Measured on an Apple M3 Max (Darwin arm64) with Node v26.12.0. base122 is a size reference only.

Produced by `npm run size`:

| Import | Minified bytes | gzip -9 |
|---|---:|---:|
| `decode` from `utfpack` | 581 | 421 |
| `decodeJSON` from `utfpack` | 551 | 411 |
| `decode` from `utfpack/base64` | 254 | 207 |
| `decode` from `utfpack/utf8` | 2807 | 1381 |
| `decodeSync` from `utfpack/sync` | 4199 | 2193 |

Produced by `npm run bench`.

Decode runtime size (minified ESM):

| Metric | base64 | base91 | utf8 |
|---|---:|---:|---:|
| Decode runtime bytes | 254 | 581 | 2807 |

Minified `export default` module size:

| Payload | Format | default charset | utf8 charset | gzip -9 | brotli 11 |
|---|---|---:|---:|---:|---:|
| 1 KiB (1027 B) | base64 | 1403 (36.6%) | 1403 (36.6%) | 1120 (9.1%) | 1096 (6.7%) |
| 1 KiB (1027 B) | base91 | 1294 (26.0%) | 1294 (26.0%) | 1106 (7.7%) | 1087 (5.8%) |
| 1 KiB (1027 B) | utf8 | 1887 (83.7%) | 1239 (20.6%) | 1242 (20.9%) | 1100 (7.1%) |
| 1 KiB (1027 B) | base122 | 1541 (50.0%) | 1280 (24.6%) | 1225 (19.3%) | 1180 (14.9%) |
| 10 KiB (10248 B) | base64 | 13695 (33.6%) | 13695 (33.6%) | 10402 (1.5%) | 10333 (0.8%) |
| 10 KiB (10248 B) | base91 | 12633 (23.3%) | 12633 (23.3%) | 10430 (1.8%) | 10398 (1.5%) |
| 10 KiB (10248 B) | utf8 | 18715 (82.6%) | 12067 (17.7%) | 11420 (11.4%) | 10369 (1.2%) |
| 10 KiB (10248 B) | base122 | 14822 (44.6%) | 12513 (22.1%) | 11156 (8.9%) | 10912 (6.5%) |
| 100 KiB (102406 B) | base64 | 136575 (33.4%) | 136575 (33.4%) | 103487 (1.1%) | 102501 (0.1%) |
| 100 KiB (102406 B) | base91 | 125915 (23.0%) | 125915 (23.0%) | 103789 (1.4%) | 103625 (1.2%) |
| 100 KiB (102406 B) | utf8 | 188516 (84.1%) | 120289 (17.5%) | 113768 (11.1%) | 103061 (0.6%) |
| 100 KiB (102406 B) | base122 | 146401 (43.0%) | 124917 (22.0%) | 110425 (7.8%) | 107166 (4.6%) |
| 1 MiB (1048585 B) | base64 | 1398147 (33.3%) | 1398147 (33.3%) | 1058873 (1.0%) | 1048959 (0.0%) |
| 1 MiB (1048585 B) | base91 | 1289007 (22.9%) | 1289007 (22.9%) | 1062130 (1.3%) | 1057643 (0.9%) |
| 1 MiB (1048585 B) | utf8 | 1931821 (84.2%) | 1231398 (17.4%) | 1164134 (11.0%) | 1054698 (0.6%) |
| 1 MiB (1048585 B) | base122 | 1499973 (43.0%) | 1274222 (21.5%) | 1128373 (7.6%) | 1094586 (4.4%) |

Smallest total (runtime + string):

| Payload | Uncompressed | gzip -9 |
|---|---|---|
| 1 KiB | base64 (1657 B) | base64 (1374 B) |
| 10 KiB | base91 (13214 B) | base64 (10656 B) |
| 100 KiB | utf8 (123096 B) | base64 (103741 B) |
| 1 MiB | utf8 (1234205 B) | base64 (1059127 B) |

Decode time (1 MiB, median of 3):

| Format | Median ms |
|---|---:|
| base64 | 4.7 |
| base91 | 9.5 |
| utf8 | 190.3 |
| base122 | 15.3 |

## CLI

```sh
utfpack encode <input> [-o <output>] [--format base91|base64|utf8] [--level 1-9] [--module]
utfpack decode <input> [-o <output>] [--format base91|base64|utf8]
utfpack stats  <input>
```

- `encode` deflates the input file and writes the string to stdout, or to the file given with `-o`.
- `--format` selects the format (default `base91`).
- `--level` sets the deflate level, 1 to 9 (default 9).
- `--module` writes `export default "…";` followed by a newline, a JavaScript module whose default export is the string.
- `decode` writes the original bytes. It ignores a trailing newline and accepts `--module` output. Pass the same `--format` that was used to encode.
- `stats` prints, for base64, base91, utf8 and base122, the UTF-8 byte count of the string, its growth over the deflated bytes, and its size under gzip -9 and brotli 11.

## Embedding notes

- base91 strings go in double quotes only. The alphabet includes `'`.
- utf8 strings need a bundler that keeps non-ASCII characters (esbuild `charset: 'utf8'`, terser `ascii_only: false`). Otherwise every character becomes a `\u` escape.
- The data is neither encrypted nor checksummed.
- Decode functions reject invalid characters: base91 with `TypeError`, base64 with the `InvalidCharacterError` `DOMException` from `atob`, utf8 with `UtfpackError`.
- Inflate errors come from `DecompressionStream`.

## License

MIT
