# utfpack

utfpack embeds binary or JSON data in JavaScript as a compact text string. The data is deflated in Node, and the browser inflates it with the built-in `DecompressionStream('deflate-raw')`, so the page ships no inflate code.

## When to use

utfpack is for data that has to live inside JavaScript: a single-file build, an inline `<script>`, a bookmarklet, a worker, or anything else where a separate request is not wanted or not possible.

The decoder is an ES module. Targets that use it directly: a bundled single-file build, an inline `<script type="module">` and a module worker. For classic scripts and bookmarklets, see "Without ES modules" under Quick start.

utfpack pays off when the file that carries the data is delivered uncompressed: a page opened from disk, a file sent as an attachment, a host without HTTP compression, or a limit on the raw file size. If that file is served with gzip or brotli, utfpack does not make it smaller. The HTTP compression already does the work of deflate, so embedding the JSON as-is, or fetching `data.json`, is smaller at every measured size (see "Compared with JSON as-is" under Benchmarks).

Without compression, utfpack is smaller than JSON as-is at every measured size, from 1 KiB of deflated data (3711 B of JSON text) up: 1658 B against 3324 B at 1 KiB, and about 70% smaller at 1 MiB.

Terms used in this document:

- **deflated data**: the bytes after deflate. Percentages are measured against this size unless a table says otherwise.
- **string**: the encoded text you ship, for example the value inside `export default "…";`.
- **decoder**: the browser code from this package that your page ships.
- **served compressed**: the HTTP response for the file that contains the string uses gzip or brotli. To check, run `curl -sI -H 'Accept-Encoding: gzip, br' https://example.com/app.js | grep -i content-encoding`. A `content-encoding: gzip` or `br` line means yes; no output means no.

## Install

```sh
npm install utfpack
```

- Encoding needs Node >= 22.
- The package is ESM only. TypeScript projects use `moduleResolution` `bundler` or `nodenext`.
- The decoder needs `DecompressionStream` with `deflate-raw` (Chrome 103+, Firefox 113+, Safari 16.4+). `utfpack/sync` does not need it.

## Quick start

The format used to encode must match the entry point used to decode: a string made with `format: 'base64'` is decoded with `utfpack/base64`, a string made with `format: 'dense'` with `utfpack/dense`, and a base91 string (the default) with `utfpack`. There is no auto-detection. A mismatch fails with an invalid-character error or produces garbage.

| Format | Entry point | Functions |
|---|---|---|
| `base91` (default) | `utfpack` | `decode`, `decodeText`, `decodeJSON` |
| `base64` | `utfpack/base64` | `decode`, `decodeText`, `decodeJSON` |
| `dense` | `utfpack/dense` | `decode`, `decodeText`, `decodeJSON` |
| `base91` | `utfpack/sync` | `decodeSync`, `decodeTextSync`, `decodeJSONSync` |

`decode` returns `Promise<Uint8Array>`, `decodeText` returns `Promise<string>` and `decodeJSON` returns `Promise<unknown>`. The `Sync` functions return the values directly. `utfpack/encode` is the Node-side encoder.

The browser code below assumes a bundler or native ES modules. Without a bundler, an import map lists the entry points you use:

```html
<script type="importmap">
  {
    "imports": {
      "utfpack": "/node_modules/utfpack/dist/index.js",
      "utfpack/base64": "/node_modules/utfpack/dist/base64.js",
      "utfpack/dense": "/node_modules/utfpack/dist/dense.js",
      "utfpack/sync": "/node_modules/utfpack/dist/sync.js"
    }
  }
</script>
```

`utfpack/sync` imports `fflate`, so a page that uses it also needs `"fflate": "/node_modules/fflate/esm/browser.js"` in the map. Without a bundler nothing is minified and the files are loaded as separate requests, so the decoder sizes in Benchmarks are lower bounds.

**JSON.** Encode a file with the CLI and write it as a JavaScript module (the default format is base91):

```sh
npx utfpack encode data.json --module -o data.js
```

Decode it in the browser:

```js
import data from './data.js';
import { decodeJSON } from 'utfpack';

const value = await decodeJSON(data);
```

**Without ES modules.** A classic `<script>` and a bookmarklet cannot use `import`. Bundle your entry file into one IIFE file with esbuild. `app.js` imports the `--module` file and the decoder:

```js
// app.js
import data from './data.js';
import { decodeJSON } from 'utfpack';

decodeJSON(data).then((value) => {
  // use value
});
```

```sh
npx esbuild app.js --bundle --minify --format=iife --charset=utf8 --outfile=app.min.js
```

`app.min.js` has no `import` and runs as a classic script (`<script src="app.min.js"></script>`). Top-level `await` is not available in an IIFE, so use `.then`. `--charset=utf8` matters only for dense strings (see Embedding notes).

To use the CLI output without `--module`, run `npx utfpack encode data.json`. It prints the plain string with no trailing newline. Paste it between double quotes in the entry file, instead of importing it:

```js
import { decodeJSON } from 'utfpack';

const data = "PASTE_THE_STRING_HERE";
decodeJSON(data).then((value) => {
  // use value
});
```

**Synchronous.** When the data must be ready without `await`, decode a base91 string with `utfpack/sync`. The same IIFE build works for a classic script:

```js
import data from './data.js';
import { decodeJSONSync } from 'utfpack/sync';

const value = decodeJSONSync(data);
```

**Binary.** Encode any file the same way. `decode` returns the original bytes as a `Uint8Array`:

```sh
npx utfpack encode module.wasm --module -o module-data.js
```

```js
import data from './module-data.js';
import { decode } from 'utfpack';

const bytes = await decode(data);
const blob = new Blob([bytes]);                       // for example an image or a download
const { instance } = await WebAssembly.instantiate(bytes); // or a WebAssembly module
```

**Node API.** `format` is `'base91'` (default), `'base64'` or `'dense'`. `level` is the deflate level, 1 to 9 (default 9).

```js
import { encode, encodeText, encodeJSON } from 'utfpack/encode';

encode(bytes, { format: 'base91', level: 9 }); // Uint8Array -> string
encodeText('hello', { format: 'base64' });     // string -> string
encodeJSON({ a: 1 }, { format: 'dense' });     // any JSON value -> string
```

`decodeText` decodes the bytes as UTF-8 and drops a leading BOM.

## Which format

The deflated data is turned into a string in one of three formats. The names below are explained once here:

- **base64** is the standard encoding with 64 characters.
- **base91** uses 91 printable ASCII characters.
- **dense** uses printable ASCII plus characters from U+00A0 to U+FFFF (see Theory).
- **fflate** is a small JavaScript deflate library. Only `utfpack/sync` uses it, in place of `DecompressionStream`. It is a dependency of utfpack, so `npm install utfpack` installs it. `utfpack/sync` supports base91 strings only.
- **base122** is an existing encoding that maps 7 bits to most UTF-8 bytes. Its alphabet is all of ASCII except NUL, LF, CR, `"`, `&` and `\`, plus 2-byte characters that stand for the six excluded values. It appears here only as a size reference and is not offered as a format.
- **cannot be awaited**: the code must return the data synchronously, for example a synchronous function or getter, or a classic script that runs before anything else.

Decision rule, checked in this order:

1. **The file with the string is served compressed.** For JSON or text, do not use utfpack: embed the data as-is (see When to use). For binary data such as images, wasm or other non-text files, which cannot be embedded as-is, use `utfpack/base64`: it has the smallest decoder (255 bytes), and under gzip or brotli its string ends within about 1.5% of the deflated data from 10 KiB up. Smaller payloads show larger percentages because of the fixed `export default "";` wrapper.
2. **The decode cannot be awaited.** Use `utfpack/sync` with a base91 string.
3. **Uncompressed, and the deflated data is under about 3 KiB.** Use `utfpack/base64`. At this size its smaller decoder outweighs its longer string.
4. **Uncompressed, the deflated data is about 39 KiB or more, the bundler keeps non-ASCII characters, and the `.js` file is served as UTF-8.** Use `utfpack/dense`. Below about 39 KiB its larger decoder (2761 bytes) outweighs its denser string.
5. **Anything else**, including unknown bundler settings: use `utfpack` (base91). The string adds about 23% over the deflated data, is safe in a double-quoted JavaScript string, in JSON and in an inline `<script>`, and survives bundlers with default settings. Its characters are printable ASCII without `"`, `\`, `<` or backtick, so no JavaScript or HTML escaping applies.

`npx utfpack stats yourfile` prints the deflated size of your file (the `deflated (level 9)` line) and the string size of each format, so it answers the size questions above. Add the decoder size from the Quick start table to compare totals.

How to check the conditions:

- **Served compressed.** Run the `curl` command under Terms. Check the URL that serves the file with the string.
- **The bundler keeps non-ASCII characters.** Open the built file and look inside the string. `\u` escapes mean the bundler escaped the characters. This behaviour was measured with esbuild only: esbuild escapes non-ASCII by default and keeps it with `charset: 'utf8'`; terser keeps it unless `ascii_only` is set. For other tools, check the built file.
- **The `.js` file is served as UTF-8.** Check that the response header is `Content-Type: text/javascript; charset=utf-8`, or that the tag is `<script charset="utf-8">`.

Both thresholds come from the minified decoder sizes and the 1 MiB overheads with `charset: 'utf8'` (see Benchmarks):

```
break-even deflated size = (larger decoder bytes − smaller decoder bytes) / (overhead of the smaller decoder's format − overhead of the larger decoder's format)

base64 vs base91: (582 − 255)  / (33.3% − 22.9%) = 327 / 0.104  ≈  3,100 bytes, about 3 KiB
base91 vs dense:  (2761 − 582) / (22.9% − 17.4%) = 2179 / 0.055 ≈ 39,600 bytes, about 39 KiB
```

## Theory

This section is background. No action is needed to use the package.

A string is shipped as UTF-8 bytes, so the question is how many bits of data one byte of text can carry. If a string carries `bits per byte` bits in each byte, then

```
overhead = 8 / (bits per byte) − 1
```

over the deflated data. base64 carries exactly 6 bits per character, and each character is one byte, so its overhead is 8 / 6 − 1 = +33.3%.

For a string alphabet, let `c1` to `c4` be the number of allowed characters whose UTF-8 encoding is 1 to 4 bytes long. The number of valid strings of `n` bytes grows as `λ^n`, where `λ` is the largest root of

```
λ^4 = c1·λ^3 + c2·λ^2 + c3·λ + c4
```

and a string carries at most `log2 λ` bits per byte. Even with every Unicode scalar value allowed, the limit is 7.18 bits per byte, which is +11.5% over the deflated data.

The "base122 exclusions" row is the limit for base122's alphabet under this formula: every Unicode scalar value except the six ASCII characters base122 excludes (NUL, LF, CR, `"`, `&`, `\`) and U+FFFE and U+FFFF. It tops out at +12.3%. base122 itself carries 7 bits per byte and reaches +14.3% as a string.

Output of `python3 -I scripts/theory.py`:

| Alphabet | λ | bits/byte | UTF-8 overhead |
|---|---:|---:|---:|
| All Unicode scalar values | 144.57 | 7.176 | +11.5% |
| base122 exclusions | 139.33 | 7.122 | +12.3% |
| utfpack `dense` | 112.61 | 6.815 | +17.4% |
| utfpack `base91` | 91.00 | 6.508 | +22.9% |
| base122 (7 bits) | 128.00 | 7.000 | +14.3% |
| base64 (6 bits) | 64.00 | 6.000 | +33.3% |

**The dense alphabet.** In plain words: printable ASCII, plus every character from U+00A0 to U+FFFF. The exact set is 91 ASCII characters (the base91 alphabet), 1,888 characters from U+00A0 to U+07FF (two bytes in UTF-8) and 61,403 characters from U+0800 to U+FFFF (three bytes). These are left out:

- ASCII `"`, `\`, `<`, backtick and DEL, and the control characters below U+0020, so the string needs no escaping in a JavaScript string, JSON or an inline `<script>`.
- The control characters U+0080 to U+009F, and U+2028, U+2029 and U+FEFF. esbuild escapes them, and an escaped character takes several bytes in the output.
- Surrogates (U+D800 to U+DFFF) and noncharacters (U+FDD0 to U+FDEF, U+FFFE, U+FFFF). They are not safe in UTF-8 text.

**Why served compressed changes the result.** All 64 base64 characters appear about equally often in deflated data. gzip and brotli write each character with an entropy code of about 6 bits, so they recover almost the whole +33.3%. base91 characters carry log2 91 ≈ 6.5 bits each, which does not pack as neatly into whole codes, so more of its overhead remains. At 1 MiB of deflated data, measured on the string after esbuild with `charset: 'utf8'`:

| Format | Not compressed | gzip -9 | brotli 11 |
|---|---:|---:|---:|
| base64 | +33.3% | +1.0% | +0.0% |
| base91 | +22.9% | +1.3% | +0.9% |
| dense | +17.4% | +11.0% | +0.6% |

Dense strings are therefore for files that are not served compressed.

**Why dense is +11.0% under gzip but +0.6% under brotli.** gzip's Huffman coding works on single bytes and does not see the 2- and 3-byte characters as units. brotli's context modeling captures them.

**Practical rule.** Under gzip, base64 ends within about 1% of the deflated data and dense about 11% above it. Under brotli every format ends within about 1.2% from 100 KiB up. Embedding JSON as-is is smaller still. So under compression, embed JSON as-is and use base64 only for binary data. Uncompressed, the decision rule under Which format applies.

**Length in characters.** It matters only for the in-memory length of the string in JavaScript: an alphabet of `N` characters carries at most `log2 N` bits per character.

## Benchmarks

There is no public repository URL. The scripts are in the source tree under `scripts/` (`size.ts`, `bench.ts`, `theory.py`) and are not in the npm package. Run `npm run size` and `npm run bench` one after the other, because both rebuild `dist`.

The payload is JSON-like rows (an id, a name, a score and three tags per row), deflated at level 9 to about 1 KiB, 10 KiB, 100 KiB and 1 MiB. Every percentage is the growth over the deflated data. Measured on an Apple M3 Max (arm64) with Node v26.12.0. base122 is a size reference only.

**Decoder size** (`npm run size`). Each row is the size of a bundle that imports only the named function(s). The decoder is bundled and minified with esbuild; `gzip -9` is that file gzipped. `decodeJSON` is smaller than `decode` because `decode` also wraps the result in a `Uint8Array`. The "all three functions" rows are the bundles that import `decode`, `decodeText` and `decodeJSON` together.

| Entry | Minified bytes | gzip -9 |
|---|---:|---:|
| `decode` from `utfpack` | 582 | 420 |
| `decodeJSON` from `utfpack` | 557 | 416 |
| all three functions from `utfpack` | 692 | 458 |
| `decode` from `utfpack/base64` | 255 | 206 |
| `decode` from `utfpack/dense` | 2761 | 1367 |
| all three functions from `utfpack/dense` | 3009 | 1428 |
| `decodeSync` from `utfpack/sync` | 4261 | 2204 |

**String size** (`npm run bench`). Each row is one payload and one format. The payload column gives the deflated size. The string is wrapped as `export default "…";` and minified with esbuild:

- `default charset`: esbuild with default settings, which escapes non-ASCII characters as `\u` sequences.
- `utf8 charset`: esbuild with `charset: 'utf8'`, which keeps them.
- `gzip -9` and `brotli 11`: the `utf8 charset` output compressed, as when the file is served compressed.

Each cell is the size in bytes, and the percentage is the growth over the deflated data. Small payloads show larger percentages because the fixed `export default "";` wrapper is a bigger share of the file.

The base122 string alone is +14.3% over the deflated data, but the tables show +21.5% at 1 MiB. esbuild escapes the control characters 07, 08, 0B, 0C and 1B that base122 uses, even with `charset: 'utf8'`, and each escape takes 2 to 4 bytes in the output.

| Payload | Format | default charset | utf8 charset | gzip -9 | brotli 11 |
|---|---|---:|---:|---:|---:|
| 1 KiB (1027 B) | base64 | 1403 (36.6%) | 1403 (36.6%) | 1120 (9.1%) | 1096 (6.7%) |
| 1 KiB (1027 B) | base91 | 1294 (26.0%) | 1294 (26.0%) | 1106 (7.7%) | 1087 (5.8%) |
| 1 KiB (1027 B) | dense | 1887 (83.7%) | 1239 (20.6%) | 1242 (20.9%) | 1100 (7.1%) |
| 1 KiB (1027 B) | base122 | 1541 (50.0%) | 1280 (24.6%) | 1225 (19.3%) | 1180 (14.9%) |
| 10 KiB (10248 B) | base64 | 13695 (33.6%) | 13695 (33.6%) | 10402 (1.5%) | 10333 (0.8%) |
| 10 KiB (10248 B) | base91 | 12633 (23.3%) | 12633 (23.3%) | 10430 (1.8%) | 10398 (1.5%) |
| 10 KiB (10248 B) | dense | 18715 (82.6%) | 12067 (17.7%) | 11420 (11.4%) | 10369 (1.2%) |
| 10 KiB (10248 B) | base122 | 14822 (44.6%) | 12513 (22.1%) | 11156 (8.9%) | 10912 (6.5%) |
| 100 KiB (102406 B) | base64 | 136575 (33.4%) | 136575 (33.4%) | 103487 (1.1%) | 102501 (0.1%) |
| 100 KiB (102406 B) | base91 | 125915 (23.0%) | 125915 (23.0%) | 103789 (1.4%) | 103625 (1.2%) |
| 100 KiB (102406 B) | dense | 188516 (84.1%) | 120289 (17.5%) | 113768 (11.1%) | 103061 (0.6%) |
| 100 KiB (102406 B) | base122 | 146401 (43.0%) | 124917 (22.0%) | 110425 (7.8%) | 107166 (4.6%) |
| 1 MiB (1048585 B) | base64 | 1398147 (33.3%) | 1398147 (33.3%) | 1058873 (1.0%) | 1048959 (0.0%) |
| 1 MiB (1048585 B) | base91 | 1289007 (22.9%) | 1289007 (22.9%) | 1062130 (1.3%) | 1057643 (0.9%) |
| 1 MiB (1048585 B) | dense | 1931821 (84.2%) | 1231398 (17.4%) | 1164134 (11.0%) | 1054698 (0.6%) |
| 1 MiB (1048585 B) | base122 | 1499973 (43.0%) | 1274222 (21.5%) | 1128373 (7.6%) | 1094586 (4.4%) |

**Smallest total.** For each payload, the format with the smallest decoder plus string, both minified. The uncompressed column adds the minified decoder to the `utf8 charset` string. The gzip column adds the gzipped decoder to the gzipped string. base122 is excluded because it has no decoder here. The "JSON as-is" column is the JSON embedded as `export default <json>;` and minified with esbuild, in bytes, uncompressed and gzipped with `gzip -9`.

| Payload | JSON as-is (min / gzip) | Uncompressed | gzip -9 |
|---|---:|---|---|
| 1 KiB | 3324 B / 1057 B | base64 (1658 B) | base64 (1326 B) |
| 10 KiB | 38361 B / 10207 B | base91 (13215 B) | base64 (10608 B) |
| 100 KiB | 402471 B / 101239 B | dense (123050 B) | base64 (103693 B) |
| 1 MiB | 4194521 B / 1035741 B | dense (1234159 B) | base64 (1059079 B) |

**Compared with JSON as-is.** The payload JSON is the text that is deflated. "JSON text" is its size in bytes. The savings use the smallest totals above, which include the decoder.

| Payload | JSON text | JSON as-is (min) | utfpack, uncompressed | Saved vs JSON text | Saved vs JSON as-is |
|---|---:|---:|---:|---:|---:|
| 1 KiB | 3711 B | 3324 B | 1658 B | 55.3% | 50.1% |
| 10 KiB | 43084 B | 38361 B | 13215 B | 69.3% | 65.6% |
| 100 KiB | 451552 B | 402471 B | 123050 B | 72.7% | 69.4% |
| 1 MiB | 4698654 B | 4194521 B | 1234159 B | 73.7% | 70.6% |

| Payload | JSON as-is, gzip -9 | utfpack, gzip -9 | utfpack vs JSON as-is |
|---|---:|---:|---:|
| 1 KiB | 1057 B | 1326 B | +25.4% |
| 10 KiB | 10207 B | 10608 B | +3.9% |
| 100 KiB | 101239 B | 103693 B | +2.4% |
| 1 MiB | 1035741 B | 1059079 B | +2.3% |

- Uncompressed, utfpack beats JSON as-is at every measured size, so there is no small-data threshold: 1 KiB of deflated data is the smallest size measured.
- Under gzip, a separately fetched `data.json` costs about the JSON-as-is gzip size and is smaller than utfpack at every measured size (2% to 25%).
- Under brotli, JSON as-is (875, 8431, 85753 and 860299 B) is 16% to 20% smaller than the smallest utfpack string (1087, 10333, 102501 and 1048959 B), because brotli compresses the JSON text better than deflate does.

**Decode time.** Measured on the 1 MiB payload with the shipped decoders (`dist/index.js`, `dist/base64.js`, `dist/dense.js`), in Node, as the median of 3 runs. Times vary from run to run. dense decodes about 13 times slower than base91 (180.4 ms against 13.8 ms), which matters only for large data.

| Format | Median ms |
|---|---:|
| base64 | 48.6 |
| base91 | 13.8 |
| dense | 180.4 |

## CLI

Run it with `npx utfpack`, or as `utfpack` after `npm install`.

```sh
utfpack encode <input> [-o <output>] [--format base91|base64|dense] [--level 1-9] [--module]
utfpack decode <input> [-o <output>] [--format base91|base64|dense]
utfpack stats  <input>
```

`<input>` is a file path, or `-` to read stdin.

- `encode` deflates the input and writes the string to stdout, or to the file given with `-o`.
- `--format` selects the format (default `base91`).
- `--level` sets the deflate level, 1 to 9 (default 9).
- `--module` writes `export default "…";` followed by a newline, a JavaScript module whose default export is the string.
- `decode` checks a string by writing the original bytes. It ignores a trailing newline and accepts `--module` output. Pass the same `--format` that was used to encode.
- `stats` deflates the input at level 9 and prints, for base64, base91, dense and base122, the UTF-8 byte count of the string, its growth over the deflated data, and its size under gzip -9 and brotli 11. Use it to choose a format.

## Embedding notes

- **Quoting.** A base91 string goes in double quotes. Its alphabet contains `'`, but no `"`, `\`, `<` or backtick, so inside double quotes it is safe in JSON and in an inline `<script>`. The base91 alphabet includes the space, so quote the whole string. `--module` and `encodeJSON` output need no hand quoting.
- **Dense needs two things.**
  - A bundler that keeps non-ASCII characters (esbuild `charset: 'utf8'`, terser `ascii_only: false`). Otherwise every character becomes a `\u` escape and the string grows by more than 80%.
  - The `.js` file served as UTF-8: `Content-Type: text/javascript; charset=utf-8`, or `<script charset="utf-8">`.
- **Dense files are generated.** Dense strings contain combining marks, spaces and bidi or format characters. Editors and Unicode-normalizing tools may change or flag them, so do not edit the file.
- **Errors.** Async decoders reject and never throw synchronously. Sync decoders throw. Invalid characters give `TypeError` (base91), a `DOMException` named `InvalidCharacterError` from `atob` (base64) or `UtfpackError` (dense, exported from `utfpack/dense`). Inflate failures come from `DecompressionStream` (async) or fflate (sync).
- **No protection.** There is no encryption and no checksum. Corrupted data is detected only if inflate fails.

## License

MIT
