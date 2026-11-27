# CLI reference

## Commands

```
utfpack pack <paths…> [-o <out.js>] [--base <dir>] [--codec auto|deflate|lzma]
             [--format auto|base91|base64|dense] [--ascii]
             [--emit module|string|script|html] [--string] [--name <ident>] [--global <ident>]
             [--sync] [--embed-decoder] [--csp]
utfpack pack --scene <name>=<path> --scene <name>=<path> … [-o <out.html>] [--emit script|html]
             [--global <ident>] [--sync] [--embed-decoder] [--csp]
             [--codec auto|deflate|lzma] [--format auto|base91|base64|dense] [--ascii]
utfpack decoder --entry <entry> [--emit script|html] [--global <ident>] [-o <out>]
utfpack sri [--entry <entry>]… [--kind js|mjs]
utfpack unpack <file> -d <dir>
utfpack stats <paths…> [--base <dir>]
utfpack skill [--dir <skills dir>]
utfpack --version
```

## pack

```sh
npx utfpack pack assets --base assets -o public/packed.js
```

- Input: `assets`, a directory holding `assets/config.json` and `assets/messages.txt`. `pack` takes any number of files and directories (text or binary); directories are read recursively, entries in name order. The container stores the files in UTF-16 code-unit order of their stored names, whatever the order of the arguments.
- `--base assets`: the stored names are relative to `assets`, so the files get the names `config.json` and `messages.txt`. Without `--base` they would be `assets/config.json` and `assets/messages.txt`.
- Output: `-o public/packed.js` is a module, `export default "<string>";`. A page that imports the decoder (`utfpack.mjs` from any host) calls `unpack` on that default export and gets the record `{ 'config.json': …, 'messages.txt': … }`. Without `-o` the output goes to stdout. The output is data only: the page loads a decoder itself ([Loading the decoder](decoder.md)).

### The summary line

`pack` prints one line on stderr, the *summary line*, whatever the output:

```
codec=lzma format=dense entry=utfpack/lzma-dense output=1053916 as-is=3629453
```

The fields:

- `codec` and `format`: the chosen codec (`deflate` or `lzma`) and text format (`base91`, `base64` or `dense`).
- `entry`: the decoder of that pair (a package entry name, see below).
- `output`: the size in bytes of what `pack` wrote (UTF-8), including the decoder with `--embed-decoder` and the `<script>` tags of `--emit html`.
- `as-is`: the size in bytes of the *as-is module*, the module that embeds the same texts directly (`export default {"name": "text", …}`), minified with esbuild when esbuild is installed in the project (otherwise unminified, marked `(not minified)`), or `n/a` when a file is not valid UTF-8. The figure is the baseline for `output`. The tables in [Benchmarks](benchmarks.md#method) wrap the as-is module in `Promise.resolve(…)`, so their figures are 17 bytes larger.

In scene mode the line is `codec=… format=… entry=… decoder=<bytes> scenes: <name>=<bytes> … output=<bytes>`: `decoder` is the size of the inline decoder (0 without `--embed-decoder`), each scene shows the size of its string, and `output` is the whole output.

An *entry* is a package entry name: `utfpack` (the universal decoder), `utfpack/base91`, `utfpack/base64`, `utfpack/dense`, `utfpack/lzma`, `utfpack/lzma-base64` or `utfpack/lzma-dense`. The decoder files in `dist/cdn/` are named after the entry without the `utfpack/` prefix, and `utfpack` is `utfpack.js`.

### Options

- `--base <dir>`: store names relative to `<dir>`. The default is the parent of each path argument: `pack assets --base assets` stores `config.json`; `pack assets` stores `assets/config.json`; a single file, `pack assets/config.json`, is stored under its own name, `config.json`.
- `--codec`: `auto` (default), `deflate` or `lzma`. With `--sync` and `--emit script|html` and no `--codec`, `auto` becomes `lzma`.
- `--format`: `auto` (default), `base91`, `base64` or `dense`. This is the text encoding; a *candidate* is one codec and format pair, and `auto` tries every allowed pair.
- `--ascii`: leave dense out of `auto`, so the string is printable ASCII. `--format dense` with `--ascii` is an error.
- `--emit`: what to write.

  | `--emit` | Output | With `--embed-decoder` |
  |---|---|---|
  | `module` (default) | `export default "<string>";` | `import{unpack}from"<entry>";export default unpack("<string>");`, for a bundler (`<entry>` is the entry on the summary line) |
  | `string` | the string | the same string; the decoder is not written, but its size is counted when the candidates are compared |
  | `script` | `globalThis.<name>=<global>.unpack("…");`, for a classic script file | the decoder of the chosen entry, a newline, then the same line |
  | `html` | the same line in a `<script>` tag | the decoder in a `<script>` tag, then the data tag |

- `--string`: the same as `--emit string`, the bare string for your own code to pass to a decoder's `unpack`.
- `--name <ident>`: the global that receives the files in `script` and `html` output (default `utfpackData`).
- `--global <ident>`: the global of the decoder that the data script calls (default `utfpack`). With `--embed-decoder` the inline decoder defines it; otherwise the decoder the page loads must define the same name. `utfpack.js` from `dist/cdn/` defines `utfpack`.
- `--sync`: call `unpackSync` instead of `unpack` (`script` and `html` output; LZMA only). The global then holds the files, not a Promise. With `--emit module` and `--emit string` the option is ignored without an error.
- `--embed-decoder`: the decoder of the chosen entry goes into the output or the bundle, so `pack` adds its size to each candidate when it chooses (the classic `.js` size with `script` and `html`, the bundled module size with `module` and `string`; both are in [Loading the decoder](decoder.md#the-files)), and `script` and `html` write the decoder in front of the data. Without it only the string sizes are compared.
- `--csp`: with `--emit html`, print the `'sha256-…'` hash of each inline script on stderr after the summary line, for a `script-src` directive ([Content Security Policy](decoder.md#content-security-policy)). It is an error with other emit modes.
- `--scene <name>=<path>`: one scene; give it two or more times. Scene mode writes one data script per scene (see [Multiple scenes](html.md#multiple-scenes)), takes `--emit script|html` (default `html`), and cannot be combined with input paths, `--base`, `--name` or `--string`. A scene without files is an error.

`--name`, `--global` and scene names must be ASCII JS identifiers (letters, digits, `_` and `$`, not starting with a digit) outside the list in [Global names](html.md#global-names), and a scene name or `--name` must differ from `--global`. The error names the identifier. `--name` and `--global` are checked for `script` and `html` output only.

## decoder

`decoder --entry <entry>` writes the classic decoder of one entry (a value from the list under [The summary line](#the-summary-line), such as `utfpack` or `utfpack/lzma`): `script` (default) is the decoder followed by a newline, `html` wraps it in `<script>` tags. `--global` renames the decoder's global.

## sri

`sri` prints `<file> <integrity>` for the decoder files in `dist/cdn/`, one per line, for the `integrity` attribute of a `<script>` tag on any host ([Loading the decoder](decoder.md#the-url-and-the-integrity-value)). `--entry <entry>` limits it to one entry (see [The summary line](#the-summary-line)) and can be repeated (all seven by default); `--kind js` or `--kind mjs` limits it to the classic or the module file (both by default).

```sh
npx utfpack sri --entry utfpack --kind js
# utfpack.js sha384-…
```

## unpack

The command `unpack <file> -d <dir>` reads a file written by `pack` (for example `public/packed.js`: a module in either form, a script or html output with one data string, or a plain string) and writes the files into the directory `<dir>`. It finds the codec and format from the marker of the string. It rejects names that are absolute or contain `..`. (The browser function `unpack(string)` is different: it returns the files as a record and writes nothing; see [Node and browser API](api.md#browser-api).)

## stats

`stats <paths…> [--base <dir>]` reads the same input as `pack` (`npx utfpack stats assets --base assets`) and prints a table with a row for each of the six codec and format pairs (`deflate/base91` … `lzma/dense`) and an `as-is` row for the minified module that embeds the texts directly. The columns:

- `String bytes`: the packed string alone, as the data file is when the decoder is a separate file (the default of `pack`).
- `Decoder`: the decoder of that codec and format pair, as the size a bundler adds (the last column of the table in [Loading the decoder](decoder.md#the-files)). `--embed-decoder` with `--emit script` or `--emit html` compares the classic `.js` size instead, which is a little larger.
- `Total`: `String bytes` and `Decoder` added, as the module is with `--embed-decoder`.
- `Total, non-ASCII escaped`: the total when the bundler escapes non-ASCII characters (esbuild's default); `-` for dense, which grows under escaping.

The `as-is` row has the same figure in the `String bytes` and `Total` columns and no decoder. Use `String bytes` for a decoder that is loaded separately and `Total` for `--embed-decoder`, and compare the smallest pair with `as-is`.

## skill

`skill` prints the agent skill, a Markdown instruction file for coding agents (see [Agent skill](../README.md#agent-skill)), to stdout. `--dir <dir>` writes it to `<dir>/utfpack/SKILL.md` instead and prints that path.
