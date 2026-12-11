# utfpack

[![npm](https://img.shields.io/npm/v/utfpack.svg)](https://www.npmjs.com/package/utfpack)

utfpack carries data files (JSON, text, CSV, small binaries) inside a web page's JavaScript or HTML as one compact text string. The string takes fewer bytes than the same files written as plain strings in a JS module. In the browser, a small decoder library turns the string back into the files: text files as strings, other files as `Uint8Array`. The page loads the decoder from any host it likes (a CDN that mirrors npm, or its own server) and combines it with the data; `pack` writes the data only.

When the page cannot load the decoder from a host, `--embed-decoder` puts the decoder into the HTML or script output (for a bundler, the module imports it from the package and the bundle carries it), so the page loads nothing else: for a page that works offline or from disk, a page that may load scripts only from a fixed list of hosts, or a version that a CDN does not serve yet (a CDN that mirrors npm serves a version only after it is published).

## What it saves, what it costs

- Measured in bytes of the written file, which holds the data only (the decoder is a separate file), text of hundreds of KB to a few MB comes out about 70% smaller than the same files as plain strings in a JS module, tens of KB about 55% smaller, and a few KB about 40% smaller. Many small files packed together save the most, because they are compressed as one.
- The decoder is a separate file of 1 to 8 KB that the page loads once. With `--embed-decoder` the output carries it, which uses up most of the saving for a few KB of data.
- The browser decodes the string before the page can use the files. On a recent desktop computer this takes up to about a tenth of a second per MB of text, depending on the codec and format; plain strings need no such step.

`npx utfpack stats assets --base assets` measures your own files. [Benchmarks](docs/benchmarks.md) has the measured data sets, conditions and figures.

## Quick start

The example is a page that needs two data files when it starts: `assets/config.json` holds its settings, and `assets/messages.txt` holds the text it shows. Instead of fetching each file with its own request, or writing the files into the page's script as plain strings, the page carries both as one packed string, which takes fewer bytes than the plain strings. In the browser the decoder turns the string back into the two files, and the page reads each one by its name.

Packing needs Node.js 22 or later, or the Python packer ([Requirements and install](#requirements-and-install)). Install utfpack in the project first (`npm install utfpack`): `npx utfpack` then runs that installed version, so the packer, the decoder URL and its integrity value all come from one version. This command packs the two files into one HTML `<script>` tag:

```sh
npx utfpack pack assets/config.json assets/messages.txt --base assets --emit html -o packed.html
```

- `assets/config.json assets/messages.txt` are the input: the files to pack. A directory works too (`pack assets` reads every file under it).
- `--base assets` is the directory that the stored names are relative to, so the files are named `config.json` and `messages.txt`. Without it, names are relative to the parent directory of each input: `assets/config.json` given as a file is stored as `config.json`, and the directory `assets` given as input stores `assets/config.json`.
- `--emit html -o packed.html` writes the output, an HTML `<script>` tag, to `packed.html`; the summary line on stderr is described below the examples.

`packed.html` holds one line, `<script>globalThis.utfpackData=utfpack.unpack("…");</script>`. Paste it into your page after a script tag that loads the decoder, and read the files from `utfpackData`, a Promise of the files keyed by their names:

```html
<!doctype html>
<meta charset="utf-8">
<script src="<URL of utfpack.js>" integrity="sha384-…" crossorigin="anonymous"></script>
<script>globalThis.utfpackData=utfpack.unpack("…");</script>   <!-- the line from packed.html -->
<script type="module">
  const files = await utfpackData;   // { 'config.json': '…', 'messages.txt': '…' }
  const config = JSON.parse(files['config.json']);
</script>
```

`<URL of utfpack.js>` is the universal decoder `dist/cdn/utfpack.js`, of the same version as the packer, on a host that serves the package's files unchanged: a CDN that mirrors npm (jsDelivr, unpkg, esm.sh) or your own server. `integrity` is its SHA-384 hash, which the browser checks. [Loading the decoder](docs/decoder.md#the-url-and-the-integrity-value) gives the URL of each host and the commands that print the version and the value. The `<meta charset="utf-8">` line is needed because the data string can contain non-ASCII characters.

The ES module variant writes the output as a module file (the default `--emit module`) that exports the string, and the page passes it to the decoder imported from any host:

```sh
npx utfpack pack assets/config.json assets/messages.txt --base assets -o packed.js
```

```html
<script type="module">
  import { unpack } from '<URL of utfpack.mjs>';
  import packed from './packed.js';   // packed.js: export default "<string>";
  const files = await unpack(packed); // { 'config.json': '…', 'messages.txt': '…' }
</script>
```

Neither form needs a bundler or an import map. The module form needs the page to be served over http(s), because browsers do not load module files from `file://`.

`pack` reports its choice on stderr; for 3.6 MB of text files it prints `codec=lzma format=dense entry=utfpack/lzma-dense output=1053916 as-is=3629453`: the codec and format it chose, and the size of the output against the same files as plain strings in a JS module ([The summary line](docs/cli.md#the-summary-line)).

## Choosing the options

With no options, `pack` tries every codec and format and keeps the smallest output. Options describe the page:

| The page | Option |
|---|---|
| Loads the decoder from a host | none (the default), with `--emit html` for an HTML page |
| Is built with a bundler | `--embed-decoder` (the module then imports the decoder from the package) |
| Must work offline, from disk, or without scripts from other hosts | `--emit html --embed-decoder` |
| Goes through a tool that may escape or re-encode non-ASCII text | `--ascii` |
| Needs the files without waiting for a Promise | `--sync` (uses the LZMA codec; `utfpackData` then holds the files themselves) |
| Must run in browsers without `DecompressionStream('deflate-raw')` | `--codec lzma` |

The codec is the compression. `deflate` has the smallest decoder, packs fast and suits a few KB of data. `lzma` gives smaller output from tens of KB up, runs in any ES2022 browser and can decode synchronously (with `--sync`), but its decoder is larger and packing several MB takes tens of seconds.

The format is how the compressed bytes become text. `dense` gives the smallest output and uses non-ASCII characters, so the page's JS or HTML file must stay UTF-8. `base91` and `base64` are printable ASCII; `base64` has the smallest decoder. `--ascii` leaves `dense` out, for example when a bundler escapes non-ASCII characters as `\uXXXX` (esbuild without `--charset=utf8`).

Every string starts with a character that names its codec and format, so the universal decoder `utfpack` reads all of them. `--embed-decoder` uses a smaller single-format decoder for the chosen pair. [CLI reference](docs/cli.md) lists every command and option, and [How it works](docs/how-it-works.md) describes the format.

## Common setups

### With a bundler

```sh
npm install utfpack
npx utfpack pack assets/config.json assets/messages.txt --base assets --embed-decoder -o src/packed.js
```

With `--embed-decoder`, `src/packed.js` imports the decoder from the package and exports a Promise of the files:

```js
import files from './packed.js';
const { 'config.json': configText } = await files;
```

The bundler puts the minified decoder into the bundle. Use `--ascii` when the bundler escapes non-ASCII characters.

### One classic script bundle

For a page that loads the application as one classic script (`<script src="app.min.js">`), bundle the application and the packed module together. The module exports a Promise, so the application code needs no top-level `await`:

```js
// src/app.js
import files from './packed.js';
files.then((f) => { document.body.textContent = f['messages.txt']; });
```

```sh
npm install utfpack
npx utfpack pack assets/config.json assets/messages.txt --base assets --embed-decoder -o src/packed.js
npx esbuild src/app.js --bundle --minify --format=iife --charset=utf8 --outfile=public/app.min.js
```

`--charset=utf8` keeps a dense string as it is; without it esbuild escapes non-ASCII characters and the string grows (or pack with `--ascii`).

### One HTML file that works offline

`--embed-decoder` puts the decoder into the output, so the page needs no other file and works from `file://`:

```sh
npx utfpack pack assets/config.json assets/messages.txt --base assets --emit html --embed-decoder -o packed.html
```

`packed.html` then holds two lines, the decoder and the data:

```html
<script>var utfpack=(()=>{"use strict";…</script>
<script>globalThis.utfpackData=utfpack.unpack("…");</script>
```

Paste both lines into the page, then add page code that reads `utfpackData`. Both lines are inline scripts: under a Content-Security-Policy, add `--csp` to the command and put the `'sha256-…'` values it prints into `script-src` ([Content Security Policy](docs/decoder.md#content-security-policy)).

### Replace a JSON constant in an existing page

A page that holds its data as a constant in a module script, such as `const DATA = {…};`, can take the data from utfpack instead. Write the value to a file as JSON (for example with `JSON.stringify(DATA)`) and pack that one file; without `--base` it is stored under its own name:

```sh
npx utfpack pack data.json --emit html --embed-decoder -o packed.html
```

Paste the lines of `packed.html` before the module script, and replace the constant:

```html
<script>var utfpack=(()=>{"use strict";…</script>
<script>globalThis.utfpackData=utfpack.unpack("…");</script>
<script type="module">
  const DATA = JSON.parse((await globalThis.utfpackData)['data.json']);
  // the rest of the module is unchanged
</script>
```

The classic scripts run while the page is parsed and the module script runs after parsing, so `utfpackData` exists when the module reads it. [Single HTML pages and scenes](docs/html.md) covers page code in a classic script, `--sync`, scenes (several groups of files, each in its own global), the allowed global names and Content Security Policy.

## Requirements and install

```sh
npm install utfpack
```

`npx utfpack` also works without installing; it then fetches the latest published version. Install the package when a bundler takes the decoder from `node_modules` or you serve `node_modules/utfpack/dist/cdn/` yourself.

Packing needs one of:

- Node.js 22 or later, for the CLI (`npx utfpack`) and the Node API (`utfpack/pack`).
- Python 3.8 or later with the standard library only, for the Python packer: the single file [`python/utfpack_pack.py`](python/utfpack_pack.py), which writes the same output as `pack` but has no `stats`, `sri` or `unpack` command ([Python packer](docs/python.md)).

Decoding runs in the browser. Deflate strings need `DecompressionStream('deflate-raw')` (Chrome 103, Firefox 113, Safari 16.4 or later); LZMA strings need only ES2022. The decoders are tested in Node and in headless Chrome; Firefox and Safari are not tested.

## Limitations

- utfpack provides no encryption and no checksum. A damaged string can unpack to different content without an error.
- A base91 string contains `'`, `&`, `$`, `{` and spaces, and can start or end with a space. Put it in a double-quoted JS string (as `pack` does), not in a single-quoted or template literal or an HTML attribute, and do not trim it.
- A dense string contains spaces and right-to-left letters, but no control characters, format characters, combining marks or U+FFFD, and Unicode normalization leaves it unchanged. It can end with a space that is part of the data, and an editor shows its right-to-left letters in right-to-left order, which makes it hard to edit by hand. Treat a dense module as generated: do not edit or trim it.
- A decoder loaded from a host needs network access to that host. `--embed-decoder` removes that condition.
- File names and string contents must be well-formed Unicode, and names must be unique; `pack` stops with an error otherwise.
- The Node packer's LZMA is written in JavaScript, so packing several MB can take tens of seconds, and `pack` prints nothing until it finishes.
- A file comes back as a string whenever its bytes are valid UTF-8, also when it was passed to the Node API's `pack()` as a `Uint8Array`. Binary files such as images are almost never valid UTF-8 and come back as `Uint8Array`.

## Documentation

- [CLI reference](docs/cli.md): every command and option.
- [Loading the decoder](docs/decoder.md): the decoder files, sizes, integrity values, any host, your own host, Content Security Policy.
- [Single HTML pages and scenes](docs/html.md): `--emit script` and `--emit html`, scenes, global names, safety of the emitted text.
- [Node and browser API](docs/api.md): `pack`, `emit`, `packScenes`, `sri` and `unpack`.
- [Python packer](docs/python.md): the Python command line and API, and how it differs from the Node tool.
- [How it works](docs/how-it-works.md): the container, marker, codecs, encodings and decoder sizes.
- [Benchmarks](docs/benchmarks.md): measured sizes and decoding times, with the data sets and conditions.
- [Development](docs/development.md): building, testing, reproducing the measurements and publishing a release.

## Agent skill

The package ships an agent skill, `skills/utfpack/SKILL.md`, in the Agent Skills format (a Markdown file with `name` and `description` front matter) that Claude Code, Codex and other coding agents load from a skills directory. It tells an agent which `pack` command fits a page or app, how to put the output into the page, and how to check the result in a headless browser. `utfpack skill` prints the file; `--dir` writes it as `<dir>/utfpack/SKILL.md` and prints that path:

```sh
npx utfpack skill --dir .claude/skills   # Claude Code, this project
npx utfpack skill --dir ~/.claude/skills # Claude Code, all projects
npx utfpack skill --dir .agents/skills   # Codex and other agents that read .agents/skills
```

## License

MIT
