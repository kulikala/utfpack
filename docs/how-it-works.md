# How it works

Terms used below:

- container: the byte sequence that holds all files with their names.
- solid compression: the whole container is compressed in one run, so repeated content across files is shared.
- decoder: the browser code that turns the string back into files.
- marker: the first character of a string, which names its codec and format.
- candidate: one codec and format pair (six exist: deflate or LZMA, each with base91, base64 or dense).
- entry: a package entry name such as `utfpack/lzma`. The universal entry is `utfpack`, and the decoder files in `dist/cdn/` are named after the entry without the `utfpack/` prefix (`lzma.js`, `utfpack.js`).
- as-is module: a minified JavaScript module that embeds the same texts directly, the baseline for the [benchmarks](benchmarks.md).
- summary line: the line `pack` prints on stderr, described in [the CLI reference](cli.md#the-summary-line).

`pack` runs four steps:

1. Build the container from the files.
2. Compress the container once (solid) with deflate or LZMA.
3. Encode the compressed bytes as text that is safe inside a JavaScript string literal, and put the marker in front.
4. Write the string as selected by [`--emit`](cli.md#options): `export default "<string>";`, or with `--embed-decoder` a module that imports the decoder of the chosen entry, or script tags that call the decoder global.

In the browser, a decoder reads the marker, decodes the text to bytes, decompresses them and splits the container back into files. The page loads the decoder from any host ([Loading the decoder](decoder.md)).

## The container

The container holds, in this order, a varint file count, then for each file a varint name length, the UTF-8 name and a varint size field, followed by all file data concatenated in the same file order. A varint is an unsigned integer in LEB128: 7 bits per byte, least significant group first, and the high bit of a byte says another byte follows. The size field is `length * 2 + text flag`: the low bit is 1 for a text file and 0 for binary, and the remaining bits are the byte length of the file data. A file whose bytes are valid UTF-8 has the text flag set and comes back as a string.

Names and sizes come first, then all the data: to reach the data of a file, a decoder reads the whole list of names and size fields, and the data of the first file starts after that list. Files are stored in UTF-16 code unit order of their names.

Packing is lossless: `unpack` returns every file with the bytes that went in.

Solid compression matters most with many small files: the 141 small files of [Benchmarks](benchmarks.md#the-data) pack to 74,442 B as one container, against 341,914 B as the as-is module.

## The marker

| Marker | Codec | Format | Entry |
|---|---|---|---|
| `A` | deflate | base91 | `utfpack/base91` |
| `B` | deflate | base64 | `utfpack/base64` |
| `C` | deflate | dense | `utfpack/dense` |
| `D` | LZMA | base91 | `utfpack/lzma` |
| `E` | LZMA | base64 | `utfpack/lzma-base64` |
| `F` | LZMA | dense | `utfpack/lzma-dense` |

The marker is format version 1: one ASCII letter, followed by the encoded bytes. The entry `utfpack` is the universal decoder: it reads the marker and decodes all six. A single-format entry (one codec and format pair) accepts only its own marker and throws `UtfpackError` with code `bad-format` for any other string, for the empty string and for a string without a marker; the universal entry throws `bad-format` for a first character that is not a marker. `unpackSync` of the universal decoder decodes LZMA strings and throws `bad-format` for a deflate string. The code `bad-version` is reserved for a later format version; the current decoders do not throw it. The other codes are listed in [the API](api.md#browser-api).

## Decoders

Seven entries; sizes are minified bytes, as in [Loading the decoder](decoder.md#the-files): the classic script that defines the global `utfpack` (`dist/cdn/<name>.js`), the ES module file `<name>.mjs` as a host serves it, and the size a bundler adds when it imports the entry.

| Entry | Reads | Classic `.js` | `.mjs` | Bundler adds |
|---|---|---:|---:|---:|
| `utfpack` | all six | 6,650 | 6,625 | 6,436 |
| `utfpack/base91` | `A` | 1,493 | 1,465 | 1,447 |
| `utfpack/base64` | `B` | 1,189 | 1,161 | 1,143 |
| `utfpack/dense` | `C` | 3,284 | 3,256 | 3,238 |
| `utfpack/lzma` | `D` | 3,954 | 3,929 | 3,894 |
| `utfpack/lzma-base64` | `E` | 3,650 | 3,625 | 3,590 |
| `utfpack/lzma-dense` | `F` | 5,773 | 5,748 | 5,713 |

Codecs:

- deflate: compressed in Node with zopfli, a deflate compressor that is slower than zlib and writes smaller output (the result is still plain deflate). The browser inflates with the built-in `DecompressionStream('deflate-raw')` (Chrome 103, Firefox 113, Safari 16.4 or later), so no inflate code ships; the decoder only decodes the text and splits the container.
- LZMA: a better ratio on larger inputs. An LZMA decoder of about 2.5 KB ships, so LZMA strings decode without `DecompressionStream` and also synchronously.

Encodings (the UTF-8 size of the text is the compressed size times the factor in parentheses):

- base91 (about 1.23): printable ASCII without `"`, `\`, `<` and the backtick. It is safe in JS strings, JSON and an inline `<script>`, and bundlers leave it unchanged with default settings.
- base64 (about 1.33): the standard alphabet. Its decoder is the smallest of the three.
- dense (about 1.17): the densest text. Each character is one of 91 printable ASCII characters (those of base91), or a non-ASCII character of 2 or 3 bytes in UTF-8. It is safe only when the bundler keeps non-ASCII characters and the file is read as UTF-8. `--ascii` leaves it out.

### The dense alphabet

The dense alphabet has 91 one-byte, 1,878 two-byte and 61,371 three-byte characters. It is chosen from the characters U+00A0 to U+FFFD with these exclusions: surrogates, noncharacters (U+FDD0 to U+FDEF), U+FEFF, the line and paragraph separators U+2028 and U+2029, and the 42 Unicode format characters (category Cf, characters that steer text direction or joining without showing a glyph). That leaves no control characters and no format characters: no text-direction controls (U+200E, U+200F, U+202A to U+202E, U+2066 to U+2069 and others), no zero-width characters (U+200B to U+200D, U+2060), no soft hyphen (U+00AD). The table follows Unicode 17 character data. The alphabet still contains combining marks and right-to-left letters, which editors may display oddly and which Unicode normalization (a text step that rewrites characters into equivalent forms) can change, so a dense module is generated text that should not be edited.

## Choosing

`pack` encodes the container with every allowed candidate (codec and format pair) and keeps the candidate with the smallest string in UTF-8 bytes; the first candidate wins a tie. With `--embed-decoder` the size of that candidate's decoder (the classic `.js` size for `script` and `html`, the bundled module size for `module` and `string`) is added, so small sets get the small deflate decoders and large sets the LZMA ones. `--ascii` leaves dense out of the candidates. All scenes of one `pack` call share one candidate.
