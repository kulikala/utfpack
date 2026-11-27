# Node and browser API

## Node API

```js
import { writeFile } from 'node:fs/promises';
import { pack } from 'utfpack/pack';

const result = await pack(
  // config.json comes back as a string; logo.bin is not valid UTF-8, so unpack returns it as a Uint8Array
  { 'config.json': '{"x":1}', 'logo.bin': new Uint8Array([0xff, 0x00, 0x80]) },
  { codec: 'auto' },
);
await writeFile('public/packed.js', result.module);   // export default "<string>"; the page passes it to unpack
```

```ts
pack(
  files: Record<string, string | Uint8Array>,
  opts?: {
    codec?: 'auto' | 'deflate' | 'lzma';             // default 'auto'
    format?: 'auto' | 'base91' | 'base64' | 'dense'; // default 'auto'
    ascii?: boolean;                                 // default false; true leaves dense out of 'auto'
    emit?: 'module' | 'string' | 'script' | 'html';  // default 'module'; selects the decoder size table (see below)
    embedDecoder?: boolean;                          // default false; true adds the decoder size to each candidate
  },
): Promise<{
  string: string;   // the marker character, then the encoded bytes
  codec: 'deflate' | 'lzma';
  format: 'base91' | 'base64' | 'dense';
  entry: string;    // the decoder of this codec and format alone: 'utfpack/base91', 'utfpack/base64', …, 'utfpack/lzma-dense'
  module: string;   // export default "<string>";  (with embedDecoder: import{unpack}from"<entry>";export default unpack("<string>");)
}>
```

`files` maps a name to its content; a string is stored as UTF-8. A *candidate* is one codec and format pair allowed by the options (six when both are `auto`), and an *entry* is a package entry name such as `utfpack/lzma`; the decoder files in `dist/cdn/` are named after the entry without the `utfpack/` prefix (`utfpack/lzma` is `lzma.js`), and the universal entry `utfpack` is `utfpack.js`.

`pack` keeps the candidate with the smallest string in UTF-8 bytes. With `embedDecoder: true` it adds the decoder size of each candidate, and the `emit` option of `pack` only selects which size table that uses: `DECODER_BYTES` (the bundled module size) for `'module'` and `'string'`, `GLOBAL_DECODER_BYTES` (the classic `.js` size) for `'script'` and `'html'`; both are exported by `utfpack/pack`, keyed by entry. `pack` does not write the script or the HTML; `emit()` below does. `ascii: true` with `format: 'dense'` makes the Promise reject with a `TypeError`.

The same module writes the script and HTML forms and packs scenes:

```ts
emit(result: PackResult, mode: 'module' | 'string' | 'script' | 'html',
     opts?: { name?: string; global?: string; sync?: boolean; embedDecoder?: boolean }): Promise<string>

packScenes(
  scenes: Record<string, Record<string, string | Uint8Array>>, // scene name -> files
  opts?: {
    codec?: 'auto' | 'deflate' | 'lzma';             // as for pack
    format?: 'auto' | 'base91' | 'base64' | 'dense';
    ascii?: boolean;
    embedDecoder?: boolean;
  },
): Promise<{
  codec: 'deflate' | 'lzma';
  format: 'base91' | 'base64' | 'dense';
  entry: string;
  strings: Record<string, string>;   // scene name -> its string
}>

emitScenes(result: SceneResult, mode: 'script' | 'html',
           opts?: { global?: string; sync?: boolean; embedDecoder?: boolean }): Promise<string>
```

`PackResult` is the object that `pack` resolves to and `SceneResult` the object that `packScenes` resolves to; both types are exported by `utfpack/pack`.

```ts

decoderScript(entry: string, opts?: { global?: string }): Promise<string> // the classic decoder, no trailing newline
```

```js
import { pack, emit } from 'utfpack/pack';

const result = await pack({ 'config.json': '{"x":1}' }, { emit: 'html' });
const dataOnly = await emit(result, 'html');   // <script>globalThis.utfpackData=utfpack.unpack("…");</script>

const inline = await pack({ 'config.json': '{"x":1}' }, { emit: 'html', embedDecoder: true });
const offline = await emit(inline, 'html', { embedDecoder: true }); // inline decoder + data tag
```

`emit` writes by mode (the mode is its second argument):

| Mode | Default | `embedDecoder: true` |
|---|---|---|
| `module` | `export default "<string>";` | `import{unpack}from"utfpack/lzma";export default unpack("<string>");` (the entry of the result), for a bundler |
| `string` | the string | the string |
| `script` | `globalThis.<name>=<global>.unpack("…");` | the classic decoder of `result.entry`, a newline, then the data line |
| `html` | the data line in a `<script>` tag | the decoder in a `<script>` tag, then the data tag |

Pass the same `embedDecoder` to `pack` and to `emit()`, and the `emit` option of `pack` equal to the `mode` argument of `emit()`, so that the candidates are compared with the sizes of what goes into the page. `packScenes` has no such choice: scenes are always written as scripts, so with `embedDecoder: true` it always adds the classic `.js` sizes (`GLOBAL_DECODER_BYTES`), and an `emit` option passed to it is ignored. `emitScenes` writes one script per scene in the same way. `name`, `global` and scene names follow the [name rules](html.md#global-names) (`checkIdentifier` and `RESERVED_NAMES` are exported); `sync` needs the LZMA codec and applies to `script` and `html`. The Promise of `packScenes` rejects for a scene without files.

`utfpack/pack` also exports the integrity and policy helpers:

```js
import { ENTRIES, decoderFile, sri, cspHashes } from 'utfpack/pack';

ENTRIES;                          // ['utfpack', 'utfpack/base91', …, 'utfpack/lzma-dense']
decoderFile('utfpack/lzma', 'mjs'); // 'lzma.mjs' ('js' for the classic file)
sri('utfpack/lzma', 'mjs');       // 'sha384-…' from dist/cdn/sri.json; the same value on any host
cspHashes(html);                  // ["'sha256-…'", …] for the inline <script> elements of html
```

## Browser API

The entry `utfpack` is the universal decoder. It exports

- `unpack(s: string): Promise<Record<string, string | Uint8Array>>`, which decodes a string of any of the six formats, and
- `unpackSync(s: string): Record<string, string | Uint8Array>`, which returns the same record without a Promise for LZMA strings (markers `D`, `E`, `F`) and throws `UtfpackError` with code `bad-format` for a deflate string.

The string comes from `pack`. Files whose bytes are valid UTF-8 come back as strings and all others as `Uint8Array`. `UtfpackError` (with a `code`) is exported too; every entry below exports it, as the classic `.js` files expose it on the global.

```js
import { unpack } from 'utfpack';
const files = await unpack(packed);   // packed: the string that pack wrote, e.g. the default export of public/packed.js
```

The single-format entries decode one codec and format pair each. Each exports `unpack`; the three LZMA entries also export `unpackSync`:

| Entry | Codec and format | Marker | `unpackSync` |
|---|---|---|---|
| `utfpack/base91` | deflate, base91 | `A` | no |
| `utfpack/base64` | deflate, base64 | `B` | no |
| `utfpack/dense` | deflate, dense | `C` | no |
| `utfpack/lzma` | LZMA, base91 | `D` | yes |
| `utfpack/lzma-base64` | LZMA, base64 | `E` | yes |
| `utfpack/lzma-dense` | LZMA, dense | `F` | yes |

A single-format entry rejects a string of another pair with `UtfpackError`, code `bad-format` (`unpack` returns a rejected Promise; `unpackSync` throws). The marker table is in [How it works](how-it-works.md#the-marker). The three LZMA entries produce `bad-format`; `utfpack/lzma-dense` also produces `invalid-char`, `bad-length` and `bad-value`, while `utfpack/lzma` and `utfpack/lzma-base64` report damage after the marker as a plain `Error`.

`UtfpackError.code` is one of:

| Code | Thrown when |
|---|---|
| `bad-format` | the first character is not the marker of the entry (or, for the universal entry, not a marker at all), the string is empty, or `unpackSync` gets a deflate string |
| `invalid-char` | a dense string contains a character outside the dense alphabet |
| `bad-length` | a dense string is empty or has a length that no input produces |
| `bad-value` | a decoded dense block holds a value that no input produces |
| `bad-version` | reserved for a marker of a later format version; this version never throws it, and reports any unknown marker as `bad-format` |

Other damage (a character outside base91, a corrupt LZMA stream, a corrupt container) throws a plain `Error`.

The prebuilt files for a script tag or an `import` from any host are in `dist/cdn/` ([Loading the decoder](decoder.md)); the classic `.js` files define the global `utfpack` with the same exports.

## Notes

- base91 strings contain no `"`, so they are written inside double quotes. Keep them in double quotes when you embed a string yourself.
- dense strings contain non-ASCII characters. They need a bundler setting that keeps them (esbuild `charset: 'utf8'`) and a file read as UTF-8. With esbuild's default charset they are escaped and become larger than base91; `ascii: true` (`--ascii`) avoids dense.
- `unpack` returns a Promise that rejects for invalid input (an invalid character, a wrong marker or a corrupt container); `unpackSync` throws the same errors synchronously.
- utfpack provides no encryption and no checksum. A damaged string can unpack to different content without an error.
- Text files keep a leading BOM: a file that starts with U+FEFF comes back with it.
- A dense string contains combining marks and right-to-left letters, which editors may display oddly, and no control characters or Unicode format characters. Treat a dense module as generated and do not edit it.
- A file is returned as a string whenever its bytes are valid UTF-8, including a `Uint8Array` passed to `pack`.
- In a script or HTML page, the data script runs while the page loads and needs the decoder defined before it. With `--embed-decoder` the inline decoder comes first; otherwise the page loads a decoder before the data tag, and the decoder and the data script have to agree on the global name.

## Packing notes

These apply to the Node tool (`pack`, `packScenes`, the CLI) and to the [Python packer](python.md), not to the browser decoders.

- Names and string contents must be well-formed Unicode (a lone surrogate is an error) and names are unique.
- All scenes of one `packScenes` call (and so of one page packed together) use one codec and one format.
- The Python packer writes the same container, markers, encodings and emitted text as the Node tool; only the compressed bytes can differ ([Python packer](python.md)).
