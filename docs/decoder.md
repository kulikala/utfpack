# Loading the decoder

`pack` writes data only. The page loads a decoder from a host of its choice and combines it with the data. The host does not affect how the decoder behaves, and utfpack never writes or checks a host URL: the page, or your own build, names it.

## The files

The package ships seven decoders as prebuilt files under `dist/cdn/`. Each decoder is an *entry* (a package entry name such as `utfpack/lzma`; `utfpack/lzma` is the files `lzma.js` and `lzma.mjs`, and `utfpack` is `utfpack.js` and `utfpack.mjs`) and ships as two files: a classic script (`.js`, defines the global `utfpack`) and an ES module (`.mjs`, one minified file with no relative imports). `dist/cdn/` also holds `sri.json` with the Subresource Integrity (SRI) value of every file: its SHA-384 hash as `sha384-<base64>`, which a browser compares with the bytes it downloads.

| Decoder | Package entry | Reads | `.js` | `.mjs` | Bundler adds |
|---|---|---|---:|---:|---:|
| `utfpack` | `utfpack` | all six formats | 8,008 | 7,983 | 7,794 |
| `base91` | `utfpack/base91` | `A` (deflate, base91) | 1,493 | 1,465 | 1,447 |
| `base64` | `utfpack/base64` | `B` (deflate, base64) | 1,189 | 1,161 | 1,143 |
| `dense` | `utfpack/dense` | `C` (deflate, dense) | 4,635 | 4,607 | 4,587 |
| `lzma` | `utfpack/lzma` | `D` (LZMA, base91) | 3,954 | 3,929 | 3,894 |
| `lzma-base64` | `utfpack/lzma-base64` | `E` (LZMA, base64) | 3,650 | 3,625 | 3,590 |
| `lzma-dense` | `utfpack/lzma-dense` | `F` (LZMA, dense) | 7,131 | 7,106 | 7,071 |

Sizes are bytes, minified. The `.js` and `.mjs` columns are the sizes of the files in `dist/cdn/` as a host serves them. The last column is a different measure: the size of an esbuild bundle (minified, ES module output, browser platform) of a module that holds only `import{unpack}from"<entry>";export{unpack};`, which is the size a bundler adds to your bundle when it imports the entry. It is the figure that applies when you bundle, not when a host serves the `.mjs` file. `--embed-decoder` counts the classic `.js` size with `--emit script` and `--emit html`, and the bundler size with `--emit module` and `--emit string`.

The *marker* is the first character of a packed string (`A` to `F`); it names the codec and the format ([How it works](how-it-works.md#the-marker)). `UtfpackError` is the error class that every decoder exports; its `code` says what is wrong with the input ([Browser API](api.md#browser-api)).

- **The universal decoder** (`utfpack.js`, `utfpack.mjs`) reads the marker of the string and decodes any of the six. `unpack(s)` returns a Promise; `unpackSync(s)` decodes LZMA strings and throws for deflate. Use it when you do not want to match the decoder to the data.
- **A single-format decoder** is smaller and decodes one codec and format pair (the six entries other than `utfpack`). It rejects any other string with `UtfpackError`, code `bad-format`. `pack` prints the matching one as `entry=` on its summary line (the stderr line `codec=… format=… entry=… output=… as-is=…`, see [the summary line](cli.md#the-summary-line)).

Only the string tells the pairs apart (the first character, see [How it works](how-it-works.md#the-marker)), so the data tag works with any decoder that reads its pair.

## The URL and the integrity value

A page names a decoder file by its URL and, optionally, checks it with an integrity value: a SHA-384 hash of the file that the browser compares with the bytes it downloads. Both depend on the version of utfpack, because every version has its own files and its own hashes. Use the decoder of the same version as the packer that wrote the data, and take the version and the value from that installed package:

```sh
npm install utfpack                         # or pin a version: npm install utfpack@<version>
npx utfpack --version                       # prints the version, for the URL
npx utfpack sri --entry utfpack --kind js   # prints: utfpack.js sha384-…
```

`npx utfpack` inside the project runs the installed package. Outside a project it fetches the latest published version; pin it as `npx utfpack@<version> …` to get the values of another version.

`utfpack sri` takes `--entry <entry>` (repeatable; all seven by default) and `--kind js|mjs` (both by default) and prints one line per file: the file name, a space, and the value. The `integrity` attribute takes the `sha384-…` part. The value belongs to the file, so it is the same on every host that serves the file unchanged.

### Hosts

A host can be any server that returns the files of `dist/cdn/` byte for byte, because only then does the integrity value from `utfpack sri` match. These hosts do so for a version published on npm (`<version>` is the version, `<file>` a file name such as `utfpack.js` or `lzma-dense.mjs`):

| Host | URL of a file |
|---|---|
| jsDelivr | `https://cdn.jsdelivr.net/npm/utfpack@<version>/dist/cdn/<file>` |
| unpkg | `https://unpkg.com/utfpack@<version>/dist/cdn/<file>` |
| esm.sh | `https://esm.sh/utfpack@<version>/dist/cdn/<file>?raw` |
| your own server | wherever you copy `node_modules/utfpack/dist/cdn/` (or only the files you use) |

- jsDelivr, unpkg and esm.sh serve every version published on npm, and allow cross-origin requests, which `crossorigin="anonymous"` needs. They serve the same bytes, so any of them works; use the one the site already loads scripts from.
- esm.sh without `?raw` returns a version of the file that esm.sh compiled itself, not the file from npm, so the integrity value does not match it.
- cdnjs, another common library CDN, serves only libraries added to its catalog, under its own URL scheme; it does not mirror npm.
- Your own server needs to send the `.mjs` files with a JavaScript content type (`text/javascript`), which browsers require for module scripts, and `Access-Control-Allow-Origin` when the page is on another origin.
- The examples below write the URL as `<URL of utfpack.js>` or `<URL of utfpack.mjs>`; replace it with one of the URLs above.

## A script tag

The data tag from `--emit html` calls the global `utfpack`, so the decoder tag comes before it:

```html
<meta charset="utf-8">
<script src="<URL of utfpack.js>" integrity="sha384-…" crossorigin="anonymous"></script>
<script>globalThis.utfpackData=utfpack.unpack("…");</script>
```

`integrity` is the value `npx utfpack sri --entry utfpack --kind js` prints. `crossorigin="anonymous"` fetches the file as a cross-origin request, which the browser needs to check the file against the value; a file that does not match is not run.

## An ES module import

Browsers block module imports from `file://`, so this page has to be served over http or https. `packed.js` is the default output of `pack` (a module with `export default "<string>";`).

```html
<script type="module">
  import { unpack } from '<URL of utfpack.mjs>';
  import packed from './packed.js';     // the default export is the string
  const files = await unpack(packed);   // { 'config.json': …, 'messages.txt': … }
</script>
```

The page is `public/index.html`, served next to `public/packed.js`, which this command wrote:

```sh
npx utfpack pack assets --base assets -o public/packed.js
```

An `import` statement carries no integrity value. To have the browser check the file, add a `modulepreload` link with the integrity value before the module script. Its `href` must be the same URL as the import; the browser fetches the module once, checks it against the value, and the import uses that fetch:

```html
<link rel="modulepreload" href="<URL of utfpack.mjs>" integrity="sha384-…" crossorigin="anonymous">
```

`npx utfpack sri --entry utfpack --kind mjs` prints that value.

## Without a host

- **One file that works offline.** `--embed-decoder` with `--emit html` or `--emit script` writes the decoder of the chosen entry in front of the data, so the page needs no other file and works from `file://` ([Single HTML pages](html.md)). The decoder is the one of the entry that `pack` chose (`utfpack/<entry>`, the stderr summary line shows it):

  ```sh
  npx utfpack pack assets --base assets --emit html --embed-decoder -o public/packed.html
  ```

- **A bundler.** `--embed-decoder` writes a module that imports the decoder by its package name; the bundler resolves it from `node_modules/utfpack`:

  ```sh
  npx utfpack pack assets --base assets --embed-decoder -o public/packed.js
  # import{unpack}from"utfpack/lzma-dense";export default unpack("…");
  ```

  Or import the decoder yourself, with `import { unpack } from 'utfpack'` (universal) or `utfpack/<entry>`, and pass it the string. A module written without `--embed-decoder` exports the string as its default export:

  ```js
  import { unpack } from 'utfpack';
  import packed from './packed.js';   // export default "<string>";
  const files = await unpack(packed);
  ```

- `utfpack decoder --entry <entry> [--emit script|html] [--global <name>]` prints the classic decoder on its own, for a page that holds the data in a separate tag or file.

## Content Security Policy

The decoder uses no `eval` and no `new Function`, so a strict policy works without `unsafe-eval`:

- A decoder loaded from a host needs that host (or a nonce) in `script-src`.
- The inline data tags of `--emit html` need a hash or a nonce each. `--csp` prints the `'sha256-…'` of every inline script on stderr after the summary line:

  ```sh
  npx utfpack pack assets --base assets --emit html --csp -o public/packed.html
  # 'sha256-…'
  ```

  With `--embed-decoder` the inline decoder is a script too, and `--csp` prints its hash as well. `--csp` needs `--emit html`.
