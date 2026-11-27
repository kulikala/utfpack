# Single HTML pages and scenes

With `--emit script` and `--emit html`, `pack` writes the data as classic scripts instead of an ES module, for one group of files in a page or for several groups (scenes) that share one decoder. Terms used below: the *summary line* is the line `pack` prints on stderr (`codec=… format=… entry=… output=… as-is=…`, see [the CLI reference](cli.md#the-summary-line)); an *entry* is a package entry name such as `utfpack/lzma` (the decoder files in `dist/cdn/` are named after it without the `utfpack/` prefix, and `utfpack` is `utfpack.js`); a *fragment* is HTML that is pasted into a page and is not a page of its own. The `--emit html` output is a fragment that holds only the data script (and with `--embed-decoder` the decoder script before it). The page itself provides `<meta charset="utf-8">` and, without `--embed-decoder`, the decoder tag before the data ([Loading the decoder](decoder.md)). `--embed-decoder` puts the decoder into the output, for a page that must work offline or without a third-party host.

## One group of files

The decoder returns a *record*: an object whose keys are the stored file names and whose values are the contents (a string for UTF-8 text, otherwise a `Uint8Array`). The module that `pack` writes by default contains an `export`, so it cannot be pasted into an inline `<script>` as it is. Two ways to put the data into one HTML file (the second, `--emit html`, also serves to replace a JSON constant in an existing page, shown at the end of this section):

- Bundle the application with esbuild into one classic script and inline the result in a `<script>`. Write `src/packed.js` with `--embed-decoder`; that module imports its decoder and exports a Promise of the record (the default module exports only the string). With an `src/app.js` that does `import files from './packed.js'`, two commands write the bundle:

  ```sh
  npx utfpack pack assets --base assets --embed-decoder -o src/packed.js
  npx esbuild src/app.js --bundle --minify --format=iife --charset=utf8 --outfile=public/app.min.js
  ```

  `--embed-decoder` makes `packed.js` import the decoder, so the bundle holds it; `--charset=utf8` keeps a dense string as it is (see [the README](../README.md#one-classic-script-bundle)).
- Write `<script>` tags with `--emit html` and paste them into the page:

  ```sh
  npx utfpack pack assets --base assets --emit html -o public/packed.html
  ```

  The input is the directory `assets` (`assets/config.json`, `assets/messages.txt`). `--base assets` stores the names `config.json` and `messages.txt`. `public/packed.html` is the output: a fragment with the data script (the summary line names the codec, format and entry). Paste it into the page, which reads `globalThis.utfpackData` (a Promise of `{ 'config.json': …, 'messages.txt': … }`):

  ```
  <script>globalThis.utfpackData=utfpack.unpack("…");</script>
  ```

  The page loads a decoder before it. The universal decoder reads whatever format `pack` chose:

  ```html
  <script src="<URL of utfpack.js>" integrity="sha384-…" crossorigin="anonymous"></script>
  <script>globalThis.utfpackData=utfpack.unpack("…");</script>
  ```

  The decoder tag is a classic script without `async` or `defer`, so the browser runs it first. The URL and the integrity value come from the installed version: [Loading the decoder](decoder.md#the-url-and-the-integrity-value) lists the hosts, and `utfpack sri` prints the value. A single-format decoder (`dense.js`, `lzma.js`, …) works as well when it decodes the codec and format pair of the string; the `entry=` field of the summary line names it.

  With `--embed-decoder`, the first tag holds the decoder of the chosen entry itself (`<script>var utfpack=(()=>{"use strict";…</script>`), and the page works without a network connection, also from `file://`:

  ```sh
  npx utfpack pack assets --base assets --emit html --embed-decoder -o public/packed.html
  ```

  `--emit script` writes the data script without the `<script>` tag, for a `.js` file loaded with a classic `<script src>`. The page loads the decoder before it, or the file carries it with `--embed-decoder` (the decoder, a newline, the data script).

The page code reads the data from the global and comes after the pasted tags. It takes one of three forms, (a) to (c):

```html
<!-- (a) module script: top-level await -->
<script type="module">
  const files = await globalThis.utfpackData; // { 'config.json': …, 'messages.txt': … }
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

Top-level `await` works only in `<script type="module">`; a classic `<script>` uses `.then`. Without `--sync`, `globalThis.utfpackData` is a Promise of the record. With `--sync`, the data script calls `unpackSync` and the global is the record, without `await`. `unpackSync` decodes LZMA strings only, so with `--emit script` or `--emit html`, `--sync` picks LZMA when `--codec` is not given and `--codec deflate` is an error before any file is read.

```sh
npx utfpack pack assets --base assets --emit html --sync
```

With `--embed-decoder`, `--emit script` and `--emit html` compare the candidates (codec and format pairs) by string plus the classic decoder of that pair; without it only the strings are compared. The decoders are prebuilt (`utfpack decoder --entry <entry>` prints one), so `--emit html` does not call esbuild.

To replace a JSON constant in a page's module script (`const DATA = {…};`), pack the JSON as one file and read it from the record; the data tags go before the module script, which runs after the page is parsed:

```sh
npx utfpack pack data.json --emit html --embed-decoder -o packed.html
```

```html
<script>var utfpack=(()=>{"use strict";…</script>             <!-- line 1 of packed.html: the decoder -->
<script>globalThis.utfpackData=utfpack.unpack("…");</script>  <!-- line 2: the data -->
<script type="module">
  const DATA = JSON.parse((await globalThis.utfpackData)['data.json']);
  // the code that used DATA follows unchanged
</script>
```

The value must be plain JSON data. Under a Content-Security-Policy, add the `--csp` hashes of the two tags to `script-src` (see [Safety and conditions](#safety-and-conditions)).

Names are stored relative to `--base`, or without `--base` to the parent of each path, so a single file such as `data.json` is stored under its own name. In scene form, names are relative to the scene's directory (`assets/menu/items.json` is stored as `items.json`; a file path is stored under its own name).

## Global names

`--name` (default `utfpackData`) is the global that receives the data, `--global` (default `utfpack`) is the global of the decoder, and a scene name is the global that receives that scene. All three must be ASCII JS identifiers (letters, digits, `_` and `$`, not starting with a digit) outside this list:

- reserved words: `break case catch class const continue debugger default delete do else enum export extends false finally for function if import in instanceof new null return super switch this throw true try typeof var void while with yield`;
- strict-mode reserved words: `let static implements interface package private protected public await`;
- window properties that an assignment overwrites or that navigate the page: `globalThis window self top parent frames opener document location name history navigator screen origin closed length status frameElement customElements localStorage sessionStorage indexedDB crypto performance caches`;
- built-in objects and functions of JavaScript and of the browser, such as `Object`, `Array`, `Promise`, `JSON`, `Response`, `fetch`, `console` and `setTimeout`;
- `undefined NaN Infinity eval arguments __proto__ constructor prototype hasOwnProperty toString valueOf`.

A scene name or `--name` equal to the `--global` name is rejected, because the assignment would replace the decoder. The error message names the identifier. `--name` and `--global` are checked when the output is `script` or `html`; with `module` or `string` they are not used and not checked. `RESERVED_NAMES` in `utfpack/pack` holds the full list.

The decoder files in `dist/cdn/` define `utfpack`. To use another global name, write the decoder with `--global` (`utfpack decoder --entry <entry> --global lib2`, or `--embed-decoder --global lib2`) and give the data the same `--global`.

## Safety and conditions

Properties of the emitted text (the decoders and the data scripts of every codec and format):

- It contains no `</script`, no `<!--` and no `<script` apart from the tags themselves, and no NUL, CR, U+2028 or U+2029.
- The decoder uses no `eval` and no `new Function`, so a strict Content-Security-Policy works with a hash or a nonce for each inline `<script>`, without `unsafe-eval` ([Content Security Policy](decoder.md#content-security-policy)).
- With `--embed-decoder` it works from `file://` without a network connection.

Conditions:

- `pack` can choose `dense` unless `--ascii` is given. A fragment that contains dense text has no charset declaration of its own, so the page needs `<meta charset="utf-8">`, and a `.js` file from `--emit script` needs to be read as UTF-8; otherwise the browser may read the text in another charset and the data does not decode. `--ascii` keeps the string to printable ASCII.
- An XHTML page (`application/xhtml+xml`) needs `--format base64` or a CDATA section around each script, because base91 and dense contain `&`.
- The output has one `<script>` tag per line, the decoder tag first when there is one. Each data line (in scene mode, each scene's line) may be moved to a different place in the page as long as it stays after the decoder and is not edited inside.

## Multiple scenes

A page that carries data in several places (one per level, screen or language) loads the decoder once. Each part is a **scene**: a name and the files under it. `--scene <name>=<path>` adds one scene: `<name>` is the global that receives its files and `<path>` is the directory (or file) that holds them; the name follows the [name rules](#global-names). A scene without files is an error. The output has one `<script>` line per scene (after the decoder line with `--embed-decoder`).

```sh
npx utfpack pack --scene menu=assets/menu --scene help=assets/help --emit html -o public/scenes.html
```

`pack` picks one codec and format for all scenes, the one with the smallest total of scene strings (with `--embed-decoder`, decoder and scene strings, the decoder counted once). It prints the summary line on stderr; for two tiny scene directories it is:

```
codec=deflate format=dense entry=utfpack/dense decoder=0 scenes: menu=24 help=24 output=154
```

`decoder=` is the size of the inline decoder (0 without `--embed-decoder`), each `<name>=` is the size of that scene's string, and `output=` is the size of the whole output in bytes: the decoder script (if any) plus every data script with its tag. Each line, `<script>globalThis.menu=utfpack.unpack("…");</script>` and its newline, is 53 bytes without the string, so two lines are 106 bytes; 24 + 24 bytes of strings plus 106 make 154. The output:

```html
<script>globalThis.menu=utfpack.unpack("…");</script>
<script>globalThis.help=utfpack.unpack("…");</script>
```

The page code comes after the tags and reads each scene from its global, in one of three forms, (a) to (c):

```html
<!-- (a) module script: top-level await -->
<script type="module">
  const menuFiles = await globalThis.menu; // { 'items.json': '…' } for scene menu
  const helpFiles = await globalThis.help;
  …
</script>

<!-- (b) classic script -->
<script>
  Promise.all([menu, help]).then(([menuFiles, helpFiles]) => {
    …
  });
</script>

<!-- (c) with --sync (LZMA only): each global is the record itself -->
<script>
  const menuFiles = menu, helpFiles = help;
  …
</script>
```

`--emit script` writes the scene scripts without the tags (with `--embed-decoder`, after the decoder), and `--sync`, `--global` and `--embed-decoder` work as in [One group of files](#one-group-of-files).

To add a scene to a page later, pack it on its own with `--scene`. The universal decoder reads any format, so the new scene can use whatever `pack` chooses. With a single-format decoder on the page, pass the codec and format of that decoder's entry (the marker table in [How it works](how-it-works.md#the-marker) maps each entry to its codec and format; `utfpack/lzma` is `--codec lzma --format base91`):

```sh
npx utfpack pack --scene extra=assets/extra --codec lzma --format base91 -o public/extra.html
```

All scenes packed together share one codec and format. A page can hold several decoders when each has its own global. A page that has a decoder with the global `utfpack` (`utfpack.js` from a host) adds a second decoder `lib2` and data packed for it like this; `--name` gives the second data script its own global, because both would otherwise assign `utfpackData`:

```sh
npx utfpack decoder --entry utfpack/lzma --global lib2 -o public/lib2.js
npx utfpack pack extra --base extra --global lib2 --name extraData --emit html -o public/extra.html
```

The page loads `public/lib2.js` with a classic `<script src>` after `utfpack.js` and before the fragment `extra.html`; `extraData` is then a Promise of the files of `extra`. With `--embed-decoder` the fragment carries the `lib2` decoder itself.
