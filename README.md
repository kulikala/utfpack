# utfpack

utfpack combines several data files (text or binary) into one JavaScript module. The module embeds the files as a single compact string. In the browser, `import files from './data.js'` yields a Promise of the files: text files as strings, other files as `Uint8Array`.

```js
import files from './data.js';
const { 'a.json': a, 'b.txt': b } = await files;
```

## Install

```sh
npm install utfpack
```

Node 22 or later builds the module. The generated module runs in browsers with ES modules; the deflate entries also need `DecompressionStream` with `deflate-raw` (Chrome 103, Firefox 113, Safari 16.4 or later).

## Quick start

```sh
npx utfpack pack data/ -o data.js
```

`pack` reads every file under `data/` and stores each name relative to the parent of `data/` (the file `data/a.json` is stored as `data/a.json`; add `--base data` to store `a.json`). It writes `data.js` and prints the chosen codec and encoding with two sizes on stderr. For the eight dataset files of bundle A (see Results):

```
codec=lzma format=base91 entry=utfpack/lzma output=1103697 as-is=3629453
```

`output` is the size of `data.js`. `as-is` is the size of the same files embedded unpacked in one minified JS module (`n/a` if a file is not valid UTF-8).

`data.js` imports its decoder from the package (`import{unpack}from"utfpack/lzma"`), so load it through a bundler (esbuild, Rollup, Vite, webpack) or an import map that resolves `utfpack`.

```sh
npx utfpack pack data/ -o data.js --served gzip   # data.js is served with gzip: compare gzip sizes
npx utfpack pack data/ -o data.js --utf8          # data.js is served as UTF-8: allow the densest encoding
```

Without ES modules, bundle the application into one classic script. The module exports a Promise, so no top-level `await` is needed:

```js
// app.js
import files from './data.js';
files.then((f) => { document.body.textContent = f['data/b.txt']; });
```

```sh
npx esbuild app.js --bundle --minify --format=iife --outfile=app.min.js
```

## How it works

Terms: the **container** is the byte sequence that holds all files with their names. **Solid** compression compresses the whole container in one run, so repeated content across files is shared. The **decoder** is the browser code that turns the string back into files. A file is **served compressed** when the HTTP server sends it with gzip or brotli.

`pack` runs four steps:

1. Build the container from the files.
2. Compress the container once (solid) with deflate or LZMA.
3. Encode the compressed bytes as a string that is safe inside a JavaScript string literal.
4. Write a module `import{unpack}from"<entry>";export default unpack("<string>");`.

In the browser, `unpack` decodes the string, decompresses the bytes and splits the container back into files.

The container holds a varint file count, then per file a varint name length, the UTF-8 name and a varint `length * 2 + text flag`, followed by all file data concatenated. A file whose bytes are valid UTF-8 has the text flag set and comes back as a string.

Solid compression matters most with many small files. For bundle F (141 small files, see Results), per-file ZIP compression totals 147,565 B and solid deflate 88,896 B.

Six entry points combine a codec with an encoding. The sizes are decoder bytes measured by `npm run size` (esbuild, minified, then gzip -9 and brotli 11):

| Entry | Codec | Encoding | Decoder min | gzip | brotli |
|---|---|---|---:|---:|---:|
| `utfpack` | deflate | base91 | 1,009 | 607 | 555 |
| `utfpack/base64` | deflate | base64 | 682 | 428 | 374 |
| `utfpack/dense` | deflate | dense | 3,154 | 1,546 | 1,416 |
| `utfpack/lzma` | LZMA | base91 | 3,428 | 1,745 | 1,620 |
| `utfpack/lzma-base64` | LZMA | base64 | 3,101 | 1,583 | 1,476 |
| `utfpack/lzma-dense` | LZMA | dense | 5,610 | 2,671 | 2,474 |

Codecs:

- deflate: compressed with zopfli in Node. The browser inflates with the built-in `DecompressionStream`, so no inflate code ships; the decoder only decodes the string and splits the container.
- LZMA: a better ratio on larger inputs. An LZMA decoder of about 2.6 KB ships.

Encodings:

- base91 (default): printable ASCII without `"`, `\`, `<` and the backtick. It is safe in JS strings, JSON and an inline `<script>`, and bundlers leave it unchanged with default settings.
- base64: the standard alphabet. The decoder is smaller and the string is larger.
- dense: the densest string. It uses non-ASCII characters, so it is safe only when the bundler keeps non-ASCII characters and the file is served as UTF-8. Opt in with `--utf8`.

`pack` picks the codec and encoding with the smallest total of string and decoder. Deflate wins for small bundles (its inflate decoder costs 0 B because the browser provides it); LZMA wins for larger ones.

## Results

The baseline is the same files embedded as-is in one JS module (`export default {"name": "text", ...}`), minified with esbuild. It is measured with esbuild's `charset: 'utf8'` and with esbuild's default charset, which escapes non-ASCII characters as `\uXXXX` (Japanese text about doubles in size).

Dataset bundles:

| Bundle | Content | Files | Text bytes |
|---|---|---:|---:|
| A | all eight text files (bash manual, esbuild source, Japanese novel, word list, and others) | 8 | 3,626,568 |
| B | A without the word list | 7 | 1,132,683 |
| C | Japanese text | 2 | 563,278 |
| D | small (readme, license, short Japanese excerpt) | 3 | 27,620 |
| E | tiny (license, short Japanese excerpt) | 2 | 4,837 |
| F | many small files (141 `package.json`, LICENSE and README files) | 141 | 335,368 |

Module size in bytes when served without compression: as-is against `pack` with the default options (`--served none`). The reduction is against the utf8-charset baseline, then against the default-charset baseline.

| Bundle | as-is (utf8 charset) | as-is (default charset) | utfpack auto | Codec + encoding | Reduction (utf8 / default) |
|---|---:|---:|---:|---|---:|
| A | 3,629,470 | 4,190,391 | 1,107,080 | LZMA + base91 | -69.5% / -73.6% |
| B | 1,135,570 | 1,696,491 | 323,064 | LZMA + base91 | -71.6% / -81.0% |
| C | 564,964 | 1,124,656 | 168,374 | LZMA + base91 | -70.2% / -85.0% |
| D | 28,142 | 31,834 | 13,699 | deflate + base91 | -51.3% / -57.0% |
| E | 4,926 | 8,538 | 3,843 | deflate + base64 | -22.0% / -55.0% |
| F | 341,914 | 342,707 | 81,376 | LZMA + base91 | -76.2% / -76.3% |

When the module is served compressed, the baseline shrinks too. Bytes on the wire, as-is against the smallest packed module (the smallest of the pack variants measured; gzip -9 and brotli 11):

| Bundle | as-is gzip | best packed gzip | as-is brotli | best packed brotli |
|---|---:|---:|---:|---:|
| A | 1,077,583 | 908,390 (-15.7%) | 910,525 | 901,335 (-1.0%) |
| B | 322,569 | 264,512 (-18.0%) | 259,621 | 262,136 (+1.0%) |
| C | 172,991 | 137,442 (-20.5%) | 136,454 | 136,016 (-0.3%) |
| D | 11,188 | 10,975 (-1.9%) | 9,322 | 10,722 (+15.0%) |
| E | 2,656 | 2,929 (+10.3%) | 2,168 | 2,772 (+27.9%) |
| F | 88,903 | 66,026 (-25.7%) | 59,738 | 64,913 (+8.7%) |

Under gzip, packing is smaller from about 27 KB of text up. Under brotli, as-is and packed are within about 1% on the larger text bundles A to C; as-is wins on the small bundles D and E and on the many-small-files bundle F. For tiny bundles as-is wins under any compression.

Expand time in Chrome 156 (milliseconds until the files are available), as-is against `pack` auto:

| Bundle | as-is | utfpack auto |
|---|---:|---:|
| A | 14 | 152 |
| B | 5 | 43 |
| C | 3 | 24 |
| D | 1 | 2 |
| E | 0 | 1 |
| F | 2 | 15 |

Every module was verified in Node and in headless Chrome: in Chrome, 54 modules decoded to the original files with 0 mismatches.

To reproduce, run `scripts/make-datasets.sh`, `node scripts/archive-compare.mjs` and `node scripts/archive-browser-check.mjs` in a checkout. The scripts are in the source tree and are not part of the npm package.

## Choosing options

Use utfpack when the file that carries the data is delivered without HTTP compression: a page opened from disk, a single-file build, a file sent as an attachment, a host without gzip or brotli, or a limit on the raw file size. Under gzip, utfpack still helps for bundles above about 27 KB of text. Under brotli, as-is is as small or smaller in most measured cases.

With no options, `pack` assumes the file is served uncompressed. It compares every codec and encoding (dense only with `--utf8`) and picks the smallest string plus decoder.

- `--served gzip` or `--served brotli`: the file is served compressed. `pack` compares the compressed size of each candidate string plus the compressed size of its decoder.
- `--utf8`: the bundler keeps non-ASCII characters and the file is served as UTF-8. Dense becomes a candidate.
- `--codec deflate` or `--codec lzma`: fix the codec, for example `lzma` to get synchronous decoding with `unpackSync`, or `deflate` to avoid the LZMA decoder.
- `--format base91`, `base64` or `dense`: fix the encoding. An explicit `dense` is used even without `--utf8`.

## CLI

```
utfpack pack <paths…> [-o <out.js>] [--base <dir>] [--codec auto|deflate|lzma]
             [--format auto|base91|base64|dense] [--served none|gzip|brotli] [--utf8] [--string]
utfpack unpack <file> -d <dir> [--entry <name>]
utfpack stats <paths…> [--base <dir>]
```

`pack` reads files and directories (directories recursively, sorted by name) and writes the module to `-o`, or to stdout without `-o`.

- `--base <dir>`: store names relative to `<dir>`. The default is the parent of each path argument.
- `--codec`: `auto` (default), `deflate` or `lzma`.
- `--format`: `auto` (default), `base91`, `base64` or `dense`.
- `--served`: `none` (default), `gzip` or `brotli`.
- `--utf8`: allow dense in `auto`.
- `--string`: write only the encoded string instead of the module.

`unpack` reads a module written by `pack` and writes the files into `-d <dir>`. For a plain string (from `--string`), `--entry <name>` names the entry (one of the six entries above). It rejects names that are absolute or contain `..`.

`stats` prints one table with every codec and encoding combination: string bytes, decoder bytes, total, gzip -9 and brotli 11 sizes, and the as-is sizes with the utf8 and default charsets.

## Node API

```js
import { pack } from 'utfpack/pack';

const result = await pack(
  { 'a.json': '{"x":1}', 'img.bin': new Uint8Array([1, 2, 3]) },
  { served: 'gzip' },
);
await fs.promises.writeFile('data.js', result.module);
```

```ts
pack(
  files: Record<string, string | Uint8Array>,
  opts?: {
    codec?: 'auto' | 'deflate' | 'lzma';             // default 'auto'
    format?: 'auto' | 'base91' | 'base64' | 'dense'; // default 'auto'
    served?: 'none' | 'gzip' | 'brotli';             // default 'none'
    utf8?: boolean;                                  // default false; allows dense in 'auto'
  },
): Promise<{
  string: string;   // the encoded string
  codec: 'deflate' | 'lzma';
  format: 'base91' | 'base64' | 'dense';
  entry: string;    // 'utfpack', 'utfpack/base64', ..., 'utfpack/lzma-dense'
  module: string;   // import{unpack}from"<entry>";export default unpack("<string>");
}>
```

`files` maps a name to its content; a string is stored as UTF-8. `utfpack/pack` also exports `DECODER_BYTES`, the decoder sizes per entry that the comparison uses.

## Browser API

Each entry exports `unpack(s: string): Promise<Record<string, string | Uint8Array>>`. The string comes from `pack`. Files whose bytes are valid UTF-8 come back as strings and all others as `Uint8Array`.

```js
import { unpack } from 'utfpack';        // deflate + base91
import { unpack } from 'utfpack/lzma';   // LZMA + base91
```

The three LZMA entries (`utfpack/lzma`, `utfpack/lzma-base64`, `utfpack/lzma-dense`) also export `unpackSync(s)`, which returns the same record without a Promise.

## Notes

- base91 strings contain no `"`, so they are written inside double quotes. Keep them in double quotes when you embed a string yourself.
- dense strings contain non-ASCII characters. They need a bundler setting that keeps them (esbuild `charset: 'utf8'`) and a file served as UTF-8. With esbuild's default charset they are escaped and become larger than base91.
- Errors: `unpack` returns a rejected Promise for invalid input (an invalid character or a corrupt container); `unpackSync` throws.
- utfpack provides no encryption and no checksum. Damaged data is detected only when decoding fails.
- The module embeds its entry name, so the matching decoder is imported automatically.
- A file is returned as a string whenever its bytes are valid UTF-8, including a `Uint8Array` passed to `pack`.

## License

MIT
