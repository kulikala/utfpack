# utfpack

utfpack combines several data files (text or binary) into one JavaScript module. The module embeds the files as a single compact string. In the browser, `import files from './data.js'` yields a Promise of the files: text files as strings, other files as `Uint8Array`.

```js
import files from './data.js'; // made with: npx utfpack pack data --base data -o data.js
const { 'a.json': a, 'b.txt': b } = await files;
```

The gain is largest when the JS file is delivered without HTTP compression. In the six measured datasets (dataset A to F, see Results), the packed module is 20% to 76% smaller than a module that embeds the same texts directly, when the bundler keeps UTF-8; with esbuild's default settings, which escape non-ASCII text, the reduction reaches 85%. When the file is served with gzip, packing was smaller on every measured set from 27.6 KB of text up and larger on the 4.8 KB set; sizes in between were not measured. With brotli, packing is within about 1% on the three sets of large files and larger on the small sets and on the set of 141 small files. Serving the files separately and fetching them over a compressed connection is an alternative that this README does not measure.

Terms used below: a **dataset** is the set of files packed together (the six measured sets in Results are dataset A to F); **as-is** means embedding the texts directly in a JS module without packing; the **codec** is the compression (deflate or LZMA); the **format** is the text encoding of the compressed bytes (base91, base64 or dense); an **entry point** is the package module that decodes one codec and format, such as `utfpack/lzma`; a **scene** is a named group of files that a page reads from its own global (a property of `globalThis`); a **global decoder** is a prebuilt decoder script that defines the global `utfpack`, so a page loads it with a `<script>` tag instead of an import.

## Install

```sh
npm install utfpack
```

The package includes the CLI (`npx utfpack`, Node 22 or later), the browser decoders, the prebuilt CDN files and a Python packer that needs only the Python 3.8+ standard library.

## Quick start

```sh
npx utfpack pack data --base data -o data.js
```

`pack` reads every file under `data/`. With `--base data`, each name is stored relative to `data/`, so `data/a.json` is stored as `a.json`; without `--base`, the name keeps the directory, `data/a.json`. It writes `data.js` and prints the chosen codec and encoding with two sizes on stderr. For the eight files of dataset A (see Results):

```
codec=lzma format=base91 entry=utfpack/lzma output=1104298 as-is=3629493
```

`output` is the size of `data.js` itself. A bundler replaces its import line with the minified decoder, so the bundled module in Results is larger by the decoder size minus a few hundred bytes (dataset A: 1,104,298 B for `data.js`, 1,107,224 B bundled with the 3,572 B LZMA decoder). `as-is` is the size of the same files embedded unpacked in one minified JS module (`n/a` if a file is not valid UTF-8); it can differ from Results by a few bytes because of minifier settings.

`data.js` imports its decoder from the package (`import{unpack}from"utfpack/lzma"`), so load it through a bundler (esbuild, Rollup, Vite, webpack) or an import map. Without a bundler, serve `node_modules/utfpack/dist/` and map the entry that `data.js` imports:

```html
<script type="importmap">
  {
    "imports": {
      "utfpack": "/node_modules/utfpack/dist/index.js",
      "utfpack/base64": "/node_modules/utfpack/dist/base64.js",
      "utfpack/dense": "/node_modules/utfpack/dist/dense.js",
      "utfpack/lzma": "/node_modules/utfpack/dist/lzma-entry.js",
      "utfpack/lzma-base64": "/node_modules/utfpack/dist/lzma-base64.js",
      "utfpack/lzma-dense": "/node_modules/utfpack/dist/lzma-dense.js"
    }
  }
</script>
<script type="module">
  import files from './data.js';
  console.log(Object.keys(await files));
</script>
```

The file for `utfpack/lzma` is `lzma-entry.js` (the package's `exports` map defines each entry's file). Without a bundler nothing is minified, so the decoder is loaded as several small files.

```sh
npx utfpack pack data --base data -o data.js --served gzip   # data.js is served with gzip: compare gzip sizes
npx utfpack pack data --base data -o data.js --utf8          # allow dense: only if the bundler keeps non-ASCII (esbuild --charset=utf8) and data.js is served as UTF-8
```

Without ES modules, bundle the application into one classic script. The module exports a Promise, so no top-level `await` is needed:

```js
// app.js
import files from './data.js';
files.then((f) => { document.body.textContent = f['b.txt']; });
```

```sh
npx esbuild app.js --bundle --minify --format=iife --outfile=app.min.js
```

To keep the data in one HTML file without a bundler, see Single HTML page.

## Single HTML page

`data.js` contains a bare `import` and an `export`, so it cannot be pasted into an inline `<script>` as it is. Two ways to put the data into one HTML file:

- Bundle the application with esbuild into one classic script (the command above) and inline the result in a `<script>`.
- Write `<script>` tags with `--emit html` and paste them into the page. One command writes the decoder and the data:

  ```sh
  npx utfpack pack data --base data --emit html -o data.html
  ```

  `data.html` holds two tags. The first is the decoder of the entry that `pack` chose (the line `pack` prints on stderr names it: `codec=deflate format=base64 entry=utfpack/base64 …`); the second is the data:

  ```
  <script>var utfpack=(()=>{"use strict";…</script>
  <script>globalThis.utfpackData=utfpack.unpack("Y2JL1Msqzs8TZE3SK6ko4a1WqlCyMqzlykjNycnnAgA=");</script>
  ```

  Paste the file into the page, then the page code. The data script runs at once and calls `utfpack.unpack`, so the decoder is defined before it, in the same file. With `--emit script` the file has the same two parts without the `<script>` tags (the decoder, a newline, the data script), for a `.js` file loaded with a classic `<script src>`.

The page code reads the data from the global. It must come after the pasted tags. Three working variants, (a) to (c):

```html
<!-- (a) module script: top-level await -->
<script type="module">
  const files = await globalThis.utfpackData; // { 'a.json': …, 'b.txt': … }
  …
</script>

<!-- (b) classic script -->
<script>
  utfpackData.then((files) => {
    …
  });
</script>

<!-- (c) with --sync (LZMA only): the global is the record itself -->
<script>
  const files = utfpackData;
  …
</script>
```

Top-level `await` works only in `<script type="module">`; a classic `<script>` uses `.then`. Without `--sync`, `globalThis.utfpackData` is a Promise of the record. With `--sync`, the data script calls `unpackSync` and the global is the record, without `await`. `unpackSync` exists only in the LZMA entries, so with `--emit script` or `--emit html`, `--sync` picks LZMA when `--codec` is not given and `--codec deflate` is an error before any file is read.

```sh
npx utfpack pack data --base data --emit html --sync
```

`--no-decoder` leaves the decoder out and writes the data script only. Use it for a second group of files on a page whose decoder is already there. The second group uses the scene form, so that its names are relative to its own directory, and the same codec and format as the decoder (pass `--codec` and `--format`; the decoder of that entry comes from `utfpack decoder --entry <entry>`):

```sh
npx utfpack decoder --entry utfpack/lzma --emit html -o decoder.html
npx utfpack pack --scene more=more --codec lzma --format base91 --no-decoder -o more.html
```

The scene name `more` is the global that receives the files. **Key rule:** in scene form, names are relative to the scene's directory (`more/x.json` is stored as `x.json`; a file path is stored under its own name). With positional paths, names are relative to `--base`, or to the parent of each path without it.

With `--emit script` or `--emit html`, `pack` compares the candidates with the sizes of the global decoders (the files that go into the page), not with the module entries. The decoder files are the six entries of the table below, built ahead of time, so `--emit html` does not call esbuild.

Global decoder sizes in bytes (`npm run size`: esbuild, minified, then gzip -9 and brotli 11). Each file starts with `var utfpack=` and is 31 to 83 bytes larger than the matching module entry:

| Entry | Codec | Encoding | Decoder min | gzip | brotli |
|---|---|---|---:|---:|---:|
| `utfpack` | deflate | base91 | 1,128 | 685 | 623 |
| `utfpack/base64` | deflate | base64 | 824 | 513 | 449 |
| `utfpack/dense` | deflate | dense | 2,980 | 1,508 | 1,381 |
| `utfpack/lzma` | LZMA | base91 | 3,650 | 1,877 | 1,750 |
| `utfpack/lzma-base64` | LZMA | base64 | 3,346 | 1,725 | 1,597 |
| `utfpack/lzma-dense` | LZMA | dense | 5,490 | 2,669 | 2,479 |

**Names.** `--name` (default `utfpackData`) is the global that receives the data, `--global` (default `utfpack`) is the global of the decoder, and a scene name is the global that receives that scene. All three must be ASCII JS identifiers outside this list:

- reserved words: `break case catch class const continue debugger default delete do else enum export extends false finally for function if import in instanceof new null return super switch this throw true try typeof var void while with yield`;
- strict-mode reserved words: `let static implements interface package private protected public await`;
- window properties that an assignment overwrites or that navigate the page: `globalThis window self top parent frames opener document location name history navigator screen origin closed length status frameElement customElements localStorage sessionStorage indexedDB crypto performance caches`;
- `undefined NaN Infinity eval arguments __proto__ constructor prototype hasOwnProperty toString valueOf`.

A scene name or `--name` equal to the `--global` name is rejected, because the assignment would replace the decoder. The error message names the identifier. `--name` and `--global` are checked when the output is `script` or `html`; with `module` or `string` they are not used and not checked. `RESERVED_NAMES` in `utfpack/pack` holds the list.

Safety of the emitted text (verified for the six decoders and for the data scripts of every codec and format):

- It contains no `</script`, no `<!--` and no `<script` apart from the tags themselves, and no NUL, CR, U+2028 or U+2029.
- The decoder uses no `eval` and no `new Function`, so a strict Content-Security-Policy works with a hash or a nonce for each `<script>`, without `unsafe-eval`.
- It works from `file://`.

Conditions:

- `dense` is chosen only with `--utf8` or `--format dense`. A fragment that contains dense text has no charset declaration of its own, so the page needs `<meta charset="utf-8">`; without it the browser may read the fragment in another charset and the data does not decode.
- An XHTML page (`application/xhtml+xml`) needs `--format base64` or a CDATA section around each script, because base91 and dense contain `&`.
- The output has one `<script>` tag per line, the decoder tag first. Each data line (in scene mode, each scene's line) may be moved to a different place in the page as long as it stays after the decoder tag and is not edited inside. The decoder tag may also be produced separately with `utfpack decoder --entry <entry> --emit html`.

## Multiple scenes

A page that carries data in several places (one per level, screen or language) ships the decoder once. Each part is a **scene**: a name and the files under it. `--scene <name>=<path>` adds one scene; the name is the global that receives its files and follows the name rules of Single HTML page. Names follow the key rule in Single HTML page. A scene without files is an error. The output has one `<script>` line per scene after the decoder line; each scene's line may be moved to the place in the page that uses it, as long as it stays after the decoder line and is not edited inside.

```sh
npx utfpack pack --scene a=dir1 --scene b=dir2 --emit html -o scenes.html
```

```
codec=deflate format=base64 entry=utfpack/base64 decoder=824 scenes: a=36 b=20 output=998
```

`pack` picks one codec and format for all scenes, the one with the smallest total of decoder and scene strings (the decoder is counted once), and writes the decoder followed by one script per scene:

```html
<script>var utfpack=(()=>{"use strict";…</script>
<script>globalThis.a=utfpack.unpack("Y+TITSzQyyrOz5OsVspJLUvNUbIyrOUCAA==");</script>
<script>globalThis.b=utfpack.unpack("Y+RIyi8u1iupKOEGMbgA");</script>
```

The page code comes after the tags and reads each scene from its global. Three working variants, (a) to (c):

```html
<!-- (a) module script: top-level await -->
<script type="module">
  const fa = await globalThis.a; // { 'x.txt': '1' } for scene a
  const fb = await globalThis.b;
  …
</script>

<!-- (b) classic script -->
<script>
  Promise.all([a, b]).then(([fa, fb]) => {
    …
  });
</script>

<!-- (c) with --sync (LZMA only): each global is the record itself -->
<script>
  const fa = a, fb = b;
  …
</script>
```

Top-level `await` works only in `<script type="module">`. `--emit script` writes the same without the tags, `--sync` and `--global` work as in the single-page form, and `--no-decoder` leaves the decoder out.

To add a scene to a page later, write each new scene with `--no-decoder` and the same codec and format as the decoder already on the page; the first pack prints them on stderr (`codec=… format=… entry=…`). Write the decoder with `utfpack decoder` only if the page does not have it yet, and place it before every scene line (`--no-decoder` leaves the decoder out; `dirC/x.json` is stored as `x.json`, by the key rule in Single HTML page):

```sh
npx utfpack decoder --entry utfpack/lzma --emit html -o decoder.html
npx utfpack pack --scene sceneC=dirC --codec lzma --format base91 --no-decoder -o sceneC.html
```

All scenes of a page use the same codec and format, because there is one decoder per codec and format. Loading two decoders replaces the global `utfpack`; give them different names with `--global` (`decoder --global lib2` and `pack … --global lib2`) to use both.

## Serving the decoder from a CDN

The CDN response headers were measured on 2026-11-07 on an already published package (fflate 0.8.3) at jsDelivr and unpkg; the verification below ran against a local origin that sends those headers.

The decoder can come from a CDN instead of the page. The package ships prebuilt files under `dist/cdn/`: `<name>.js` (the global decoder, classic script) and `<name>.mjs` (a single-file ES module with no relative imports, minified) for the six names `utfpack`, `base64`, `dense`, `lzma`, `lzma-base64` and `lzma-dense`, and `sri.json` with the Subresource Integrity (SRI) value of every file: its SHA-384 hash as `sha384-<base64>`, which a browser compares with the bytes it downloads. `package.json` points the `unpkg` and `jsdelivr` fields at `dist/cdn/utfpack.js`.

`--cdn` takes `jsdelivr`, `unpkg` or an `http(s)` base URL without a trailing slash. The two short names resolve to the installed version, `https://cdn.jsdelivr.net/npm/utfpack@0.1.0` and `https://unpkg.com/utfpack@0.1.0`. Use an `https` base: a page served over `https` blocks `http` subresources as mixed content, so an `http` base works only for local testing (a loopback address is exempt). A base is checked as a URL: it needs a host and cannot carry a user name, a password, a query or a fragment.

The SRI values in `dist/cdn/sri.json` belong to the installed version. A base that contains `utfpack@<version>` must therefore name exactly the installed version; `@0.1`, `@latest` or any other version is an error (`pin the exact version 0.1.0 in the CDN URL`), because a CDN that resolves it to different bytes would break the page. The short names already pin it. Exact version URLs are also the ones both CDNs serve with a one-year immutable cache (jsDelivr caches a version-range URL such as `@0.1` for 7 days).

With `--cdn` the page does not carry the decoder, so the automatic choice of codec and format ignores the decoder size and compares only the data strings. A small single dataset can then get `lzma` where the same data with an inline decoder gets `deflate` (the `lzma` decoder is about 2.5 KB larger). The summary line shows `decoder=0` in scene mode.

Three forms load the decoder from the CDN. They are numbered here and referred to by number in the rest of this README. The data of the examples is `a.json` and `b.txt` in `data/`. Without `--cdn`, `pack` chooses `utfpack/base64` for it (the smallest page with the inline decoder); with `--cdn` it chooses `utfpack` (base91), the shortest data string.

| Form | Decoder | Data | Integrity check |
|---|---|---|---|
| 1. Classic script tag | `<script src integrity>` of the `.js` file | inline `<script>` in the page | yes |
| 2. ES module import | `import` of the `.mjs` URL inside `data.js` | `data.js` | no |
| 3. Import map | `.mjs` file mapped by an import map | `data.js` or an inline module | yes |

### Form 1. Classic script tag with integrity

`--emit html --cdn` writes a `<script src integrity crossorigin>` tag in place of the inline decoder, followed by the inline data scripts:

```sh
npx utfpack pack data --base data --emit html --cdn jsdelivr -o data.html
```

```html
<script src="https://cdn.jsdelivr.net/npm/utfpack@0.1.0/dist/cdn/utfpack.js" integrity="sha384-tVMxIVoM0KAMfWoPOSZZEu56jvo7b3zh853TCS1CZKcpzPSjtDsq/SHWM388p+bd" crossorigin="anonymous"></script>
<script>globalThis.utfpackData=utfpack.unpack("e'['@WdsSu*Zv:G0C9md{_g$BA0b$*2lR=b  ");</script>
```

Paste both lines into the page, then the page code after them. The page code reads `globalThis.utfpackData` (in a module script with `await`, in a classic script with `.then`, or as the record itself with `--sync`):

```html
<!doctype html>
<meta charset="utf-8">
<!-- the two lines of data.html -->
<script src="https://cdn.jsdelivr.net/npm/utfpack@0.1.0/dist/cdn/utfpack.js" integrity="sha384-tVMxIVoM0KAMfWoPOSZZEu56jvo7b3zh853TCS1CZKcpzPSjtDsq/SHWM388p+bd" crossorigin="anonymous"></script>
<script>globalThis.utfpackData=utfpack.unpack("e'['@WdsSu*Zv:G0C9md{_g$BA0b$*2lR=b  ");</script>
<!-- the page code -->
<script type="module">
  const files = await globalThis.utfpackData;
  document.body.textContent = files['b.txt'];
</script>
```

The classic form is `utfpackData.then((files) => { … })`. With `--sync` (LZMA only; `pack` then writes the `lzma` tag and `unpackSync`) the page code is `const files = utfpackData;`. Single HTML page describes the variants (a) to (c) of the page code and `--sync`.

Scene mode takes `--cdn` in the same way (one tag, then one data script per scene). `--cdn` needs `--emit html` or `module` (`--emit script` is an error: a classic script cannot load another script synchronously) and cannot be combined with `--no-decoder` or `--global`, because the CDN file defines `utfpack`.

### Form 2. ES module import from the CDN

The module output with `--cdn` imports the `.mjs` file by URL, so a page without a bundler needs no import map:

```sh
npx utfpack pack data --base data --cdn jsdelivr -o data.js
```

```js
import{unpack}from"https://cdn.jsdelivr.net/npm/utfpack@0.1.0/dist/cdn/utfpack.mjs";export default unpack("e'['@WdsSu*Zv:G0C9md{_g$BA0b$*2lR=b  ");
```

Serve `data.js` next to the page and import it:

```html
<!doctype html>
<script type="module">
  import files from './data.js';
  const { 'a.json': a, 'b.txt': b } = await files;
  document.body.textContent = b;
</script>
```

An `import` statement cannot carry an integrity value, so this form has no integrity check. Use form 3 when the page needs one.

### Form 3. Import map with integrity

The default module output stays as it is (`import{unpack}from"utfpack/base64"`), and the page maps the bare name to the CDN file and lists its integrity value. The `entry=` field on the stderr line of `pack` names the entry to map:

```sh
npx utfpack pack data --base data -o data.js
```

```
codec=deflate format=base64 entry=utfpack/base64 output=102 as-is=65
```

```sh
npx utfpack cdn --entry utfpack/base64 --emit importmap
```

```html
<script type="importmap">{"imports":{"utfpack/base64":"https://cdn.jsdelivr.net/npm/utfpack@0.1.0/dist/cdn/base64.mjs"},"integrity":{"https://cdn.jsdelivr.net/npm/utfpack@0.1.0/dist/cdn/base64.mjs":"sha384-0IBL8xvo4m23gfrQHBb5bnWfA8AEdpgw8jNOLixERrNcSXugA4RZ13J3EnpFA59z"}}</script>
```

Put the import map before every module script of the page:

```html
<!doctype html>
<!-- the output of utfpack cdn --emit importmap -->
<script type="importmap">{"imports":{"utfpack/base64":"https://cdn.jsdelivr.net/npm/utfpack@0.1.0/dist/cdn/base64.mjs"},"integrity":{"https://cdn.jsdelivr.net/npm/utfpack@0.1.0/dist/cdn/base64.mjs":"sha384-0IBL8xvo4m23gfrQHBb5bnWfA8AEdpgw8jNOLixERrNcSXugA4RZ13J3EnpFA59z"}}</script>
<script type="module">
  import files from './data.js';
  const { 'a.json': a, 'b.txt': b } = await files;
  document.body.textContent = b;
</script>
```

`--entry` is given once per entry; several `--entry` options write one map for all of them.

Form 3 also works with the data inline in the page, so the page needs no `data.js`. `--emit string` writes the encoded string alone; the page passes it to `unpack` of the mapped entry (the same entry as in the import map):

```sh
npx utfpack pack data --base data --emit string -o data.txt
```

```html
<!doctype html>
<!-- the import map from above, before the module script -->
<script type="importmap">{"imports":{"utfpack/base64":"https://cdn.jsdelivr.net/npm/utfpack@0.1.0/dist/cdn/base64.mjs"},"integrity":{"https://cdn.jsdelivr.net/npm/utfpack@0.1.0/dist/cdn/base64.mjs":"sha384-0IBL8xvo4m23gfrQHBb5bnWfA8AEdpgw8jNOLixERrNcSXugA4RZ13J3EnpFA59z"}}</script>
<script type="module">
  import { unpack } from 'utfpack/base64';
  const files = await unpack("Y2JL1Msqzs/jZ03SK6ko4a5WqlCyMqzNSM3JyQcA"); // the contents of data.txt
  document.body.textContent = files['b.txt'];
</script>
```

Browser support, from @mdn/browser-compat-data 8.1.8:

| Feature | Chrome | Firefox | Safari |
| --- | --- | --- | --- |
| `integrity` on `<script>` (CDN form 1) | 45 | 43 | 11.1 |
| `integrity` in an import map (CDN form 3) | 127 | 138 | 18 |

`utfpack cdn --entry <entry> [--base jsdelivr|unpkg|<url>] [--emit tag|importmap|url|sri] [--kind js|mjs] [--csp]` writes the pieces separately: `tag` is the script tag of form 1 (default), `importmap` the map of form 3, `url` the file's URL and `sri` its integrity value. `--csp` is described under Content Security Policy.

### Your own CDN

Any static host serves the files. Upload the package's `dist/cdn/` directory so that `<base>/dist/cdn/<name>.js` and `<base>/dist/cdn/<name>.mjs` answer for the six names. `sri.json` is read by the CLI on your machine and need not be uploaded. The integrity values are those of the files of the installed package, so upload that package's files unchanged.

The host sends these headers for the files:

- `Content-Type: text/javascript; charset=utf-8` for `.js` and `.mjs`: a module import needs a JavaScript MIME type.
- `Access-Control-Allow-Origin: *`. A specific origin also works for `http(s)` pages; a `file://` page sends the origin `null`, so `*` is the simple choice.
- For versioned paths, a long immutable cache: `Cache-Control: public, max-age=31536000, immutable`.

Pass the base to `--cdn` and to `cdn --base`. The base is the URL under which `dist/cdn/` sits:

```sh
npx utfpack pack data --base data --cdn https://static.example.com/utfpack/0.1.0 --emit html -o data.html
```

```html
<script src="https://static.example.com/utfpack/0.1.0/dist/cdn/utfpack.js" integrity="sha384-tVMxIVoM0KAMfWoPOSZZEu56jvo7b3zh853TCS1CZKcpzPSjtDsq/SHWM388p+bd" crossorigin="anonymous"></script>
<script>globalThis.utfpackData=utfpack.unpack("e'['@WdsSu*Zv:G0C9md{_g$BA0b$*2lR=b  ");</script>
```

`npx utfpack cdn --entry utfpack/base64 --base https://static.example.com/utfpack/0.1.0 --emit url --kind mjs` prints `https://static.example.com/utfpack/0.1.0/dist/cdn/base64.mjs`. The base needs `https` for a page served over `https` (see the mixed content rule above).

### Requirements

- The CDN sends `Access-Control-Allow-Origin`. A script with `integrity` is checked only when it is fetched with CORS (hence `crossorigin="anonymous"`), and a module import is always a CORS fetch. jsDelivr and unpkg send the header for version-pinned URLs (measured 2026-11-07 on fflate 0.8.3, an already published package), together with `Cross-Origin-Resource-Policy: cross-origin` and a one-year immutable cache.
- A page with `Cross-Origin-Embedder-Policy: require-corp` loads the decoder through the CORS request alone.
- A page with a Content Security Policy allows the sources named under Content Security Policy.

### Content Security Policy

A Content Security Policy (CSP) is a header that your server sends with the page. Its `script-src` directive lists where scripts may come from. The examples below are policies you write in your server config. In a `script-src` list, `'self'` allows scripts loaded from the page's own origin (an external file such as `data.js`, not inline code), a URL origin such as `https://cdn.jsdelivr.net` allows scripts from that host, and `'sha256-…'` allows the one inline script whose text has that hash. The decoder does not use `eval`, so `'unsafe-eval'` is not needed.

Two options print the hashes:

- `pack --csp` (with `--emit html`) prints the `'sha256-…'` source expressions of the inline `<script>` elements on stderr, one per line, after the usual summary line. It does not cover the CDN `<script src integrity>` tag. Without `--cdn`, the decoder is an inline script as well and `--csp` prints its hash first.
- `cdn --emit importmap --csp` prints the `'sha256-…'` of the import map's inline script on stderr (the map itself stays on stdout). The hash covers the exact text between `<script type="importmap">` and `</script>`. It is an error with any other `--emit`. Python has no import map output, so this option exists in the Node tool only.

A hash covers the exact characters between the tags, so any edit of that text needs a new hash. Inline page code that you write yourself needs its own hash or a nonce, or goes into a file served from `'self'`; `--csp` does not see it.

**Form 1.** Allow the CDN origin, or the SHA-384 hash of the decoder (`utfpack cdn --entry <entry> --emit sri`, written as `'sha384-…'`), and the hashes of the inline data scripts from `pack --csp`:

```sh
npx utfpack pack data --base data --emit html --cdn jsdelivr --csp -o data.html
```

```
'sha256-z579Le8L3oposnoPaEZXZbn/lKDmnfu3VhXvwjWdrMo='
```

```
Content-Security-Policy: script-src https://cdn.jsdelivr.net 'sha256-z579Le8L3oposnoPaEZXZbn/lKDmnfu3VhXvwjWdrMo='
```

A policy made of hashes alone (no `'strict-dynamic'`) needs either the CDN origin or the decoder's `'sha384-…'`, because the CDN `<script src integrity>` tag is not covered by `--csp`; for example `'sha384-tVMxIVoM0KAMfWoPOSZZEu56jvo7b3zh853TCS1CZKcpzPSjtDsq/SHWM388p+bd'` for the `utfpack` entry.

**Form 2.** Allow the CDN origin (where `data.js` imports the decoder from) and `'self'` (for `data.js` itself):

```
Content-Security-Policy: script-src 'self' https://cdn.jsdelivr.net
```

**Form 3.** Allow the CDN origin, `'self'` (for `data.js`) and the hash of the import map:

```sh
npx utfpack cdn --entry utfpack/base64 --emit importmap --csp
```

```
'sha256-3A6ov8tHkFcfRdJMmeoVkQDsRIlAvtCdKVYGXRHk7qA='
```

```
Content-Security-Policy: script-src 'self' https://cdn.jsdelivr.net 'sha256-3A6ov8tHkFcfRdJMmeoVkQDsRIlAvtCdKVYGXRHk7qA='
```

With the data inline (form 3 without `data.js`), `'self'` is not needed for `data.js`; the inline module script that holds the string needs its own hash or nonce.

### Verification

`test/cdn-browser.test.ts` runs the 13 cases in Chrome 156.0.8078.80. A second local origin plays the CDN and sends the headers measured on jsDelivr (CORS, CORP, nosniff, immutable cache, brotli). The cases run against that local origin, not against the jsDelivr and unpkg URLs. Every case below passes.

| Case | Result |
| --- | --- |
| a. classic tag and inline scene scripts over http, six entries | all six decode both scenes |
| b. the same page opened from `file://` | all six decode (the CDN is on http with CORS) |
| c1. ES module import from the CDN `.mjs`, http, six entries | all six decode |
| c2. ES module import from a `file://` page | an inline module decodes; importing a local `./data.mjs` from `file://` is blocked by Chrome |
| d. import map with integrity and the default module output, six entries | all six bare names resolve to the CDN `.mjs` |
| e1. classic decoder with a changed byte | not executed, error event on the script, `Failed to find a valid digest in the 'integrity' attribute` |
| e2. `.mjs` with a changed byte under import map integrity | the import is rejected with the same message |
| e3. the same changed `.mjs` imported directly, without integrity (form 2) | runs and decodes, so e2 was stopped by integrity |
| f. CDN without `Access-Control-Allow-Origin` | the classic tag with `crossorigin` and the module import both fail with a CORS error |
| g1. COEP `require-corp` and COOP `same-origin`, CDN sends CORP | `crossOriginIsolated` is true and both scenes decode |
| g2. COEP `require-corp`, CDN without CORP | both scenes decode (a CORS request is exempt from the CORP check) |
| h1. CSP `script-src` with the CDN origin and the `--csp` hashes | scenes decode with no violation; without the hashes the inline data scripts are blocked |
| h2. CSP with the inline decoder hashed too (no `--cdn`) | three hashes (decoder and two scenes) are enough |

### Trade-offs

- Browsers partition the HTTP cache by top-level site, so a CDN copy of the decoder is not shared between different sites. The gain is reuse across the pages of one site and a nearby edge server.
- For a single page, an inline decoder of 1 to 3.6 KB can be faster than a new connection (DNS, TCP, TLS) to the CDN.
- A `file://` page needs network access to reach the CDN.
- A `file://` page cannot import a local `./data.mjs`: Chrome blocks it. In a `file://` page use the classic form (form 1) or put the module inline in a `<script type="module">`.

## Python

`python/utfpack_pack.py` packs data from Python with the standard library only (Python 3.8 or later, no pip packages). It is a single file with no dependencies. It writes the same container, codecs, formats and output text as the Node tool and embeds the six global decoders, so `--emit html` and scene mode work without Node at run time.

To get the file, copy it from an installed npm package (`node_modules/utfpack/python/utfpack_pack.py`) or from the package tarball:

```sh
npm pack utfpack                                              # writes utfpack-<version>.tgz
tar -xzf utfpack-<version>.tgz package/python/utfpack_pack.py # extracts package/python/utfpack_pack.py
```

Run it as `python3 path/to/utfpack_pack.py …` from any directory, or put it next to your code or on `sys.path` and `import utfpack_pack`.

```sh
python3 utfpack_pack.py pack data --base data --emit html -o data.html
python3 utfpack_pack.py pack --scene a=dir1 --scene b=dir2 --emit html -o scenes.html
python3 utfpack_pack.py decoder --entry utfpack/lzma --emit html -o decoder.html
python3 utfpack_pack.py pack data --base data --emit html --cdn jsdelivr --csp -o data.html   # decoder from the CDN (see Serving the decoder from a CDN)
```

The options are those of `utfpack pack` and `utfpack decoder` (see CLI). The API:

```python
import utfpack_pack as up

result = up.pack({'a.json': '{"x":1}', 'img.bin': b'\xff\x00\x80'}, served='gzip', emit='html')
# {'string', 'codec', 'format', 'entry', 'module'}
page = up.emit(result, 'html')                # <script>decoder</script> + <script>globalThis.utfpackData=…</script>
open('data.html', 'w', encoding='utf-8').write(page)  # the HTML fragment to paste into a page
data_tag = up.emit(result, 'html', decoder=False)  # the data script only
decoder = up.decoder_script(result['entry'])  # decoder text, no <script> tags, no trailing newline

scenes = up.pack_scenes({'a': {'x.txt': '1'}, 'b': {'y.txt': '2'}})
page = up.emit_scenes(scenes, 'html')         # decoder + one script per scene

cdn_page = up.emit(result, 'html', cdn='jsdelivr')  # <script src integrity crossorigin> + data script
hashes = up.csp_hashes(cdn_page)              # ["'sha256-…'"] for each inline script
```

- `pack(files, codec='auto', format='auto', served='none', utf8=False, emit='module', cdn=False)` and `pack_scenes(scenes, codec='auto', format='auto', served='none', utf8=False, emit='script', cdn=False)` take the options of the Node API. `emit` is the mode the result will be rendered in; `'script'` and `'html'` choose among the candidates with the global decoder sizes. `cdn=True` (the decoder is loaded from a CDN) counts the decoder as 0 bytes; the CLI passes it whenever `--cdn` is given.
- `emit(result, mode, name='utfpackData', global_name='utfpack', sync=False, decoder=True, cdn=None)`; `mode` is `'module'`, `'string'`, `'script'` or `'html'`. `'script'` and `'html'` return the global decoder followed by the data script; `decoder=False` returns the data script only.
- `emit_scenes(result, mode, global_name='utfpack', sync=False, decoder=True, cdn=None)`; `mode` is `'script'` or `'html'`.
- `decoder_script(entry, global_name='utfpack')`.

Differences from the Node tool:

- deflate uses zlib, which makes the deflate output about 10% larger than the Node tool's zopfli output.
- `--served brotli` compares candidates by gzip size, because the standard library has no brotli (the decoder sizes still use the brotli figures).
- If the Python build lacks the `lzma` module, only deflate is offered and `--codec lzma` is an error.
- The `as-is` size on stderr is not minified.

The name rules of Single HTML page apply (the list is `_RESERVED_NAMES`). Usage errors of the command line print `utfpack: …` and exit with code 1, as the Node tool does.

The output decodes with the same browser entry points as the Node tool's output (verified in Node and in Chrome). It is not byte-identical to the Node tool's output, because the compressors differ.

## How it works

Terms: the **container** is the byte sequence that holds all files with their names. **Solid** compression compresses the whole container in one run, so repeated content across files is shared. The **decoder** is the browser code that turns the string back into files. A file is **served compressed** when the HTTP server sends it with gzip or brotli.

`pack` runs four steps:

1. Build the container from the files.
2. Compress the container once (solid) with deflate or LZMA.
3. Encode the compressed bytes as a string that is safe inside a JavaScript string literal.
4. Write a module `import{unpack}from"<entry>";export default unpack("<string>");`.

In the browser, `unpack` decodes the string, decompresses the bytes and splits the container back into files.

The container holds a varint file count, then per file a varint name length, the UTF-8 name and a varint `length * 2 + text flag`, followed by all file data concatenated. A file whose bytes are valid UTF-8 has the text flag set and comes back as a string.

Solid compression matters most with many small files. For dataset F (141 small files, see Results), the JS module is 181,918 B with per-file ZIP compression (`zip -9` + base91) and 105,636 B with solid deflate (`pack deflate` + base91). Both are module sizes: the encoded string plus its decoder.

Six entry points combine a codec with an encoding. The sizes are decoder bytes measured by `npm run size` (esbuild, minified, then gzip -9 and brotli 11):

| Entry | Codec | Encoding | Decoder min | gzip | brotli |
|---|---|---|---:|---:|---:|
| `utfpack` | deflate | base91 | 1,097 | 676 | 616 |
| `utfpack/base64` | deflate | base64 | 793 | 501 | 439 |
| `utfpack/dense` | deflate | dense | 2,934 | 1,494 | 1,368 |
| `utfpack/lzma` | LZMA | base91 | 3,572 | 1,855 | 1,725 |
| `utfpack/lzma-base64` | LZMA | base64 | 3,268 | 1,702 | 1,573 |
| `utfpack/lzma-dense` | LZMA | dense | 5,407 | 2,649 | 2,444 |

Codecs:

- deflate: compressed with zopfli in Node. The browser inflates with the built-in `DecompressionStream`, so no inflate code ships; the decoder only decodes the string and splits the container.
- LZMA: a better ratio on larger inputs. An LZMA decoder of about 2.5 KB ships.

Encodings:

- base91 (default): printable ASCII without `"`, `\`, `<` and the backtick. It is safe in JS strings, JSON and an inline `<script>`, and bundlers leave it unchanged with default settings.
- base64: the standard alphabet. The decoder is smaller and the string is larger.
- dense: the densest string. It uses non-ASCII characters, so it is safe only when the bundler keeps non-ASCII characters and the file is served as UTF-8. Opt in with `--utf8`.

`pack` picks the codec and encoding with the smallest total of string and decoder. Deflate wins for small datasets (its inflate decoder costs 0 B because the browser provides it); LZMA wins for larger ones.

## Results

The baseline is the same files embedded as-is in one JS module (`export default {"name": "text", ...}`), minified with esbuild. It is measured with esbuild's `charset: 'utf8'` and with esbuild's default charset, which escapes non-ASCII characters as `\uXXXX` (Japanese text about doubles in size).

Datasets:

| Dataset | Content | Files | Text bytes |
|---|---|---:|---:|
| A | all eight text files (bash manual, esbuild source, Japanese novel, word list, and others) | 8 | 3,626,568 |
| B | A without the word list | 7 | 1,132,683 |
| C | Japanese text | 2 | 563,278 |
| D | small (readme, license, short Japanese excerpt) | 3 | 27,620 |
| E | tiny (license, short Japanese excerpt) | 2 | 4,837 |
| F | many small files (141 `package.json`, LICENSE and README files) | 141 | 335,368 |

Module size in bytes when served without compression: as-is against `pack` with the default options (`--served none`). The reduction is against the utf8-charset baseline, then against the default-charset baseline.

| Dataset | as-is (utf8 charset) | as-is (default charset) | utfpack auto | Codec + encoding | Reduction (utf8 / default) |
|---|---:|---:|---:|---|---:|
| A | 3,629,470 | 4,190,391 | 1,107,224 | LZMA + base91 | -69.5% / -73.6% |
| B | 1,135,570 | 1,696,491 | 323,208 | LZMA + base91 | -71.5% / -80.9% |
| C | 564,964 | 1,124,656 | 168,518 | LZMA + base91 | -70.2% / -85.0% |
| D | 28,142 | 31,834 | 13,787 | deflate + base91 | -51.0% / -56.7% |
| E | 4,926 | 8,538 | 3,954 | deflate + base64 | -19.7% / -53.7% |
| F | 341,914 | 342,707 | 81,520 | LZMA + base91 | -76.2% / -76.2% |

When the module is served compressed, the baseline shrinks too. Bytes on the wire, as-is against the smallest packed module (the smallest of the six fixed codec and format combinations after gzip -9 and brotli 11; the smallest was base64 in every dataset, so `pack --served gzip` or `--served brotli` without `--utf8` produces these modules):

| Dataset | as-is gzip | best packed gzip | as-is brotli | best packed brotli |
|---|---:|---:|---:|---:|
| A | 1,077,583 | 908,526 (-15.7%) | 910,525 | 899,130 (-1.3%) |
| B | 322,569 | 264,642 (-18.0%) | 259,621 | 261,580 (+0.8%) |
| C | 172,991 | 137,574 (-20.5%) | 136,454 | 135,762 (-0.5%) |
| D | 11,188 | 11,067 (-1.1%) | 9,322 | 10,782 (+15.7%) |
| E | 2,656 | 3,013 (+13.4%) | 2,168 | 2,832 (+30.6%) |
| F | 88,903 | 66,157 (-25.6%) | 59,738 | 65,009 (+8.8%) |

Under gzip, packing is smaller on every dataset from D (27,620 B of text, -1.1%) up; as-is is smaller on the tiny dataset E. Under brotli, packing is smaller on A (-1.3%) and C (-0.5%) and as-is is smaller on B (packed +0.8%), on the small datasets D and E and on the many-small-files dataset F. For the tiny dataset E, as-is wins under both gzip and brotli; uncompressed, packing is still smaller.

Expand time in Chrome 156 (milliseconds until the files are available), as-is against `pack` auto:

| Dataset | as-is | utfpack auto |
|---|---:|---:|
| A | 14 | 162 |
| B | 5 | 45 |
| C | 2 | 26 |
| D | 0 | 1 |
| E | 0 | 1 |
| F | 2 | 16 |

Every module was verified in Node and in headless Chrome: in Chrome, 54 modules (6 datasets × 9 modules: as-is, the ZIP reference, the six fixed combinations and auto) decoded to the original files with 0 mismatches.

To reproduce, run `scripts/make-datasets.sh` once, then `npm run compare` in a checkout. `make-datasets.sh` builds the dataset and is macOS-specific (it uses `man bash` and `/usr/share/dict/web2`). `npm run compare` builds the package, runs `scripts/archive-compare.mjs` and `scripts/archive-browser-check.mjs`, and writes `datasets/archive-compare.md` and `datasets/archive-browser.md`. The scripts are in the source tree and are not part of the npm package.

## Choosing options

Use utfpack when the file that carries the data is delivered without HTTP compression: a page opened from disk, a single-file build, a file sent as an attachment, a host without gzip or brotli, or a limit on the raw file size. Under gzip, utfpack helped on every measured dataset from D (27.6 KB of text) up and not on E (4.8 KB); sizes in between were not measured. Under brotli, as-is is smaller on four of the six measured datasets and packing is smaller by at most 1.3% on the other two.

With no options, `pack` assumes the file is served uncompressed. It compares every codec and encoding (dense only with `--utf8`) and picks the smallest string plus decoder.

- `--served gzip` or `--served brotli`: the file is served compressed. `pack` compares the compressed size of each candidate string plus the compressed size of its decoder.
- `--utf8`: the bundler keeps non-ASCII characters and the file is served as UTF-8. Dense becomes a candidate.
- `--codec deflate` or `--codec lzma`: fix the codec, for example `deflate` to avoid the LZMA decoder, or `lzma` for synchronous decoding. The generated module always returns a Promise; for synchronous access, write the string with `--string` and call `unpackSync` yourself:

  ```sh
  npx utfpack pack data --base data --codec lzma --format base91 --string -o data.txt
  ```

  ```js
  import { unpackSync } from 'utfpack/lzma';
  const files = unpackSync("…contents of data.txt…");
  ```

  In a single HTML page, `--emit html --sync` produces a script whose global is already the record (see Single HTML page).
- `--format base91`, `base64` or `dense`: fix the encoding. An explicit `dense` is used even without `--utf8`.
- `--cdn jsdelivr|unpkg|<url>` (and `cdn=` in `emit` and `emit_scenes`) writes the classic decoder tag with its SHA-384 integrity value, computed from the embedded decoder with `hashlib` (it equals the value in `dist/cdn/sri.json`), for `--emit html` and scene mode. There is no module output with `--cdn`, because the Python file embeds no `.mjs`; use the Node tool for CDN forms 2 and 3 (see Serving the decoder from a CDN). `--csp` (`csp_hashes`) prints the sha256 hashes of the inline scripts. Python has no `cdn` command; `cdn_base`, `cdn_url` and `cdn_tag` are the helpers.

## CLI

```
utfpack pack <paths…> [-o <out.js>] [--base <dir>] [--codec auto|deflate|lzma]
             [--format auto|base91|base64|dense] [--served none|gzip|brotli] [--utf8]
             [--emit module|string|script|html] [--string] [--name <ident>] [--global <ident>] [--sync] [--no-decoder]
             [--cdn jsdelivr|unpkg|<url>] [--csp]
utfpack pack --scene <name>=<path> --scene <name>=<path> … [-o <out.html>] [--emit script|html]
             [--global <ident>] [--sync] [--no-decoder] [--cdn jsdelivr|unpkg|<url>] [--csp]
             [--codec …] [--format …] [--served …] [--utf8]
utfpack decoder --entry <entry> [--emit script|html] [--global <ident>] [-o <out>]
utfpack cdn --entry <entry> [--base jsdelivr|unpkg|<url>] [--emit tag|importmap|url|sri] [--kind js|mjs] [--csp]
utfpack unpack <file> -d <dir> [--entry <name>]
utfpack stats <paths…> [--base <dir>]
utfpack skill [--dir <skills dir>]
```

`pack` reads files and directories (directories recursively, sorted by name) and writes the result to `-o`, or to stdout without `-o`.

- `--base <dir>`: store names relative to `<dir>`. The default is the parent of each path argument.
- `--codec`: `auto` (default), `deflate` or `lzma`. With `--sync` and `--emit script|html` and no `--codec`, `auto` becomes `lzma`.
- `--format`: `auto` (default), `base91`, `base64` or `dense`.
- `--served`: `none` (default), `gzip` or `brotli`.
- `--utf8`: allow dense in `auto`.
- `--emit`: what to write. `module` (default) is the ES module; `string` is the encoded string; `script` is the global decoder, a newline and `globalThis.<name>=<global>.unpack("…");`, for a classic script; `html` is the same with each part in its own `<script>` tag (see Single HTML page). With `script` and `html`, the candidates are compared with the global decoder sizes.
- `--string`: the same as `--emit string`.
- `--name <ident>`: the global that receives the files in `script` and `html` output (default `utfpackData`).
- `--global <ident>`: the global of the decoder that the data script calls (default `utfpack`; `decoder --global` renames the decoder the same way).
- `--sync`: call `unpackSync` instead of `unpack` (`script` and `html` output; LZMA only).
- `--no-decoder`: leave the decoder out of `script` and `html` output. It is an error with `module` and `string`.
- `--cdn <base>`: load the decoder from a CDN (see Serving the decoder from a CDN). `jsdelivr` and `unpkg` resolve to the installed version; any other value is an `http(s)` base URL without a trailing slash, a host, credentials, query or fragment (a `utfpack@<version>` in it must be the installed version). With `--cdn` the automatic choice does not count the decoder size. With `--emit html` (and in scene mode) the decoder is a `<script src integrity crossorigin>` tag; with `--emit module` the module imports the `.mjs` by URL. It is an error with `script` and `string`, with `--no-decoder` and with `--global`.
- `--csp`: with `--emit html`, print the `'sha256-…'` hash of each inline script on stderr after the summary line, for a `script-src` directive (see Content Security Policy). It is an error with other emit modes.

`--name`, `--global` and scene names must be JS identifiers outside the list in Single HTML page, and a scene name or `--name` must differ from `--global`. The error names the identifier.
- `--scene <name>=<path>`: one scene; give it two or more times. Scene mode writes the decoder followed by one script per scene (see Multiple scenes), takes `--emit script|html` (default `html`), and cannot be combined with input paths, `--base`, `--name` or `--string`. A scene without files is an error.

`cdn` prints a piece of the CDN setup for one entry (`--entry` is repeated for `--emit importmap` only): `--emit tag` (default) is the `<script src integrity crossorigin>` tag of the classic file, `importmap` is the import map with integrity for the `.mjs` files, `url` is the URL of one file and `sri` its `sha384-…` value. `--base` is `jsdelivr` (default), `unpkg` or a URL; `--kind js|mjs` picks the classic or module file for `url` and `sri` (`tag` is always `.js` and `importmap` always `.mjs`). `--csp` (with `--emit importmap` only) prints the `'sha256-…'` of the import map's inline script on stderr (see Content Security Policy).

`decoder` writes the global-version decoder for one entry (one of the six entries above): `script` (default) is the decoder followed by a newline, `html` wraps it in `<script>` tags. `--global` renames the decoder's global.

`unpack` reads a module written by `pack` and writes the files into `-d <dir>`. For a plain string (from `--string`), `--entry <name>` names the entry (one of the six entries above). It rejects names that are absolute or contain `..`.

`skill` prints the agent skill, a Markdown instruction file for coding agents (see Agent skill), to stdout. `--dir <dir>` writes it to `<dir>/utfpack/SKILL.md` instead and prints that path.

`stats <paths…> [--base <dir>]` reads the same input as `pack` and prints one table: a row for each of the six codec and format pairs (`deflate/base91` … `lzma/dense`) and an `as-is` row for the minified module that embeds the texts directly. The columns:

- `String bytes` and `Decoder`: the packed string and the decoder of that pair's module entry (minified).
- `Total`: the two added, as the file is when served uncompressed.
- `Total gzip -9` and `Total brotli 11`: the string and the decoder compressed separately, then added, as the file is when the server compresses it.
- `Total, non-ASCII escaped`: the total when the bundler escapes non-ASCII characters (esbuild's default); `-` for dense, which grows under escaping.

Pick the column that matches how the file is served and compare the smallest pair with `as-is`: packing pays only when the pair is smaller.

## Node API

```js
import { writeFile } from 'node:fs/promises';
import { pack } from 'utfpack/pack';

const result = await pack(
  { 'a.json': '{"x":1}', 'img.bin': new Uint8Array([0xff, 0x00, 0x80]) }, // not valid UTF-8, so it comes back as Uint8Array
  { served: 'gzip' },
);
await writeFile('data.js', result.module);
```

```ts
pack(
  files: Record<string, string | Uint8Array>,
  opts?: {
    codec?: 'auto' | 'deflate' | 'lzma';             // default 'auto'
    format?: 'auto' | 'base91' | 'base64' | 'dense'; // default 'auto'
    served?: 'none' | 'gzip' | 'brotli';             // default 'none'
    utf8?: boolean;                                  // default false; allows dense in 'auto'
    emit?: 'module' | 'string' | 'script' | 'html';  // default 'module'; 'script' and 'html' compare with GLOBAL_DECODER_BYTES
    cdn?: boolean;                                   // default false; true counts the decoder as 0 bytes (it comes from a CDN)
  },
): Promise<{
  string: string;   // the encoded string
  codec: 'deflate' | 'lzma';
  format: 'base91' | 'base64' | 'dense';
  entry: string;    // 'utfpack', 'utfpack/base64', ..., 'utfpack/lzma-dense'
  module: string;   // import{unpack}from"<entry>";export default unpack("<string>");
}>
```

`files` maps a name to its content; a string is stored as UTF-8. `utfpack/pack` also exports `DECODER_BYTES` and `GLOBAL_DECODER_BYTES`, the decoder sizes per entry that the comparison uses for modules and for the global decoders.

The same module writes the script and HTML forms and packs scenes:

```ts
emit(result, mode: 'module' | 'string' | 'script' | 'html',
     opts?: { name?: string; global?: string; sync?: boolean; decoder?: boolean; cdn?: string }): Promise<string>

packScenes(
  scenes: Record<string, Record<string, string | Uint8Array>>, // scene name -> files
  opts?: { codec?; format?; served?; utf8? },                   // as for pack
): Promise<{ codec; format; entry; strings: Record<string, string> }>

emitScenes(result, mode: 'script' | 'html',
           opts?: { global?: string; sync?: boolean; decoder?: boolean; cdn?: string }): Promise<string>

decoderScript(entry: string, opts?: { global?: string }): Promise<string> // no trailing newline
```

```js
import { pack, emit, decoderScript } from 'utfpack/pack';

const result = await pack({ 'a.json': '{"x":1}' }, { emit: 'html' });
const html = await emit(result, 'html');                        // decoder + data
const dataOnly = await emit(result, 'html', { decoder: false }); // data script only
```

`emit` with `module` or `string` returns the result as it is. With `script` or `html` it returns the global decoder of `result.entry` followed by the data script (`decoder: false` leaves the decoder out); pass `emit: 'script'` or `'html'` to `pack` so that the candidates are compared with the sizes of the decoder that goes into the page. `emitScenes` writes the decoder (unless `decoder: false`) and one script per scene. `name`, `global` and scene names follow the name rules of Single HTML page (`checkIdentifier` and `RESERVED_NAMES` are exported); `sync` needs the LZMA codec and applies to `script` and `html`. `packScenes` rejects a scene without files.

`cdn` takes `'jsdelivr'`, `'unpkg'` or a URL (see Serving the decoder from a CDN). `emit(result, 'html', { cdn })` and `emitScenes(result, 'html', { cdn })` put the `<script src integrity crossorigin>` tag where the decoder would be; `emit(result, 'module', { cdn })` returns a module that imports the `.mjs` from the CDN. Other modes, `decoder: false` and a `global` other than `utfpack` throw a `TypeError` with `cdn`. `utfpack/pack` also exports the pieces:

```js
import { cdnBase, cdnUrl, sri, cdnTag, cdnImportMap, cspHashes } from 'utfpack/pack';

cdnBase('jsdelivr');                        // 'https://cdn.jsdelivr.net/npm/utfpack@0.1.0'
cdnUrl('jsdelivr', 'utfpack/lzma', 'mjs');  // base + '/dist/cdn/lzma.mjs' ('js' for the classic file)
sri('utfpack/lzma', 'mjs');                 // 'sha384-…' from dist/cdn/sri.json
cdnTag('utfpack/lzma', 'jsdelivr');         // the script tag of CDN form 1
cdnImportMap(['utfpack/lzma'], 'jsdelivr'); // the import map of CDN form 3
cspHashes(html);                            // ["'sha256-…'", …] for the inline <script> elements of html (and of an import map)
```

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
- Errors reject the Promise: `unpack` returns a rejected Promise for invalid input (an invalid character or a corrupt container); `unpackSync` throws.
- utfpack provides no encryption and no checksum. A damaged string can unpack to different content without an error.
- Text files keep a leading BOM: a file that starts with U+FEFF comes back with it.
- Names and string contents must be well-formed Unicode (a lone surrogate is an error in the Node tool and in Python) and names are unique.
- The dense alphabet includes characters that editors, Unicode normalization or bidi warnings can change or flag: no-break and other spaces, format and bidi control characters, and combining marks. Treat a dense module as generated and do not edit it.
- The module embeds its entry name, so the matching decoder is imported automatically.
- A file is returned as a string whenever its bytes are valid UTF-8, including a `Uint8Array` passed to `pack`.
- In a script or HTML page, the data script runs while the page loads and needs the decoder defined before it. `--emit script|html` writes the decoder first; with `--no-decoder` or `decoder`, the decoder and the data script have to agree on the entry and on the global name.
- All scenes of one page use one codec and one format. Two decoders loaded under the same global replace each other.
- `python/utfpack_pack.py` produces the same text as the Node tool except for the compressed bytes (zlib instead of zopfli).

## Agent skill

The package ships an agent skill, `skills/utfpack/SKILL.md`, in the Agent Skills format (a Markdown file with `name` and `description` front matter) that Claude Code, Codex and other coding agents load from a skills directory. It tells an agent whether packing pays for the way a page is served (from `stats`), which `pack` command fits a page or app, how to insert the output and read the data in page code, and how to check the result in a headless browser. `utfpack skill` prints the file; `--dir` writes it as `<dir>/utfpack/SKILL.md` and prints that path:

```sh
npx utfpack skill --dir .claude/skills   # Claude Code, this project
npx utfpack skill --dir ~/.claude/skills # Claude Code, all projects
npx utfpack skill --dir .agents/skills   # Codex and other agents that read .agents/skills
```

## License

MIT
