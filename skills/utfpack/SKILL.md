---
name: utfpack
description: Use when data files (JSON, text, Markdown, CSV, small binaries) are embedded in a web page or in browser JavaScript - a standalone or offline HTML file, a page opened from disk, a single-file build, JSON inlined in a script tag, data for several sections of one page - and the size of the page or script matters, or when a project already uses the utfpack package, its CLI or its Python packer.
---

# utfpack

utfpack packs local files into one text string that sits in a JavaScript module or an inline `<script>`. In the browser a decoder library turns the string back into a **record**: an object whose keys are the file names and whose values are the contents (`{ 'config.json': '{"title":"Hello"}', 'logo.png': Uint8Array }`). A file whose bytes are valid UTF-8 comes back as a string, any other file as a `Uint8Array`.

`pack` writes the data only. The page loads the decoder from any host or takes it from a bundle; `--embed-decoder` puts the decoder into the output instead. Packing runs on the developer's machine; the browser only decodes.

## Setup

- Node 22+: `npm install utfpack`, or `npx utfpack …` without a `package.json`.
- Python 3.8+ without Node: take the single file `python/utfpack_pack.py` from the npm package (`npm pack utfpack` downloads it as a tarball) or from its source repository and run `python3 utfpack_pack.py pack …` with the same arguments and options as `pack` (`--emit`, `--embed-decoder`, `--scene` included). It has no `stats`, `sri` or `unpack` command: compare the size of its output file (which already contains the decoder with `--embed-decoder` and `--emit html`) with the size of the files written as JS strings yourself, and check the output in a headless browser.

`pack <paths…>` takes the files or directories to pack. `--base <dir>` makes the stored names relative to that directory: `pack assets --base assets` stores `assets/config.json` as `config.json`. Without `--base`, names are relative to the parent directory of each path: `pack assets` stores `assets/config.json`, and `pack assets/config.json` stores `config.json`. `-o <file>` names the output file; without it the output goes to stdout. The examples below pack the directory `assets/` and write into `public/` or `src/`.

## Decide whether to pack

Run `npx utfpack stats assets --base assets`. It prints one row per codec and format and an `as-is` row for the same files written as JS strings. `String bytes` is the data alone, for a page that loads the decoder from a host; `Total` adds the decoder, for `--embed-decoder` (the next section decides which applies). Pack only when the smallest packed row in that column is below `as-is`, and tell the user that row's size and the `as-is` size. When packing does not pay (for example with a few hundred bytes of files), say so and embed the files as plain strings instead (for a page that may run from disk, an inline classic script that assigns `JSON.stringify` of an object of the file texts to a global, with every `</` written as `<\/`), unless the user wants utfpack anyway. `pack` chooses the codec and format itself.

## Pick the command by where the data goes

Read the page and its build setup to pick the row: a bundler configuration (Vite, webpack, esbuild, Rollup) means the bundler row; otherwise use the HTML rows, which work in any page, including pages whose own code is a module script. A page that must not request any other file, or must work offline or from disk, needs `--embed-decoder` (a separate `packed.js` cannot be imported from `file://`). A page that may load one script from a host can use the default. When the request does not say whether loading the decoder from a host is acceptable, use `--embed-decoder` without asking, and tell the user that the default keeps the page smaller by loading the decoder separately. Choose output paths that fit the project; `public/` and `src/` are examples.

A **scene** is a named group of files for one section of a page; the scene name is the global that holds that group's record.

| The page or app | Command | Page code reads (a Promise of the record) |
|---|---|---|
| HTML page, decoder loaded from a host | `npx utfpack pack assets --base assets --emit html -o public/packed.html`, plus a decoder tag | `globalThis.utfpackData` |
| One HTML file that must work offline or from disk | `npx utfpack pack assets --base assets --emit html --embed-decoder -o public/packed.html` | `globalThis.utfpackData` |
| ES modules in a page, decoder imported from a host | `npx utfpack pack assets --base assets -o public/packed.js` | `import { unpack } from '<URL of utfpack.mjs>'; import packed from './packed.js'; const files = await unpack(packed);` |
| ES modules built with a bundler; the bundle carries the decoder | `npx utfpack pack assets --base assets --embed-decoder -o src/packed.js` | `import files from './packed.js'` |
| Several sections of one page, each with its own files | `npx utfpack pack --scene settings=assets/settings --scene docs=assets/docs --emit html [--embed-decoder] -o public/scenes.html` | `globalThis.settings`, `globalThis.docs` |

Use one record when every section may see all files; scenes keep each section's files apart. `--scene name=path` takes one directory or one file; keys are relative to that directory, and a single file keeps its own name.

**The decoder tag.** Without `--embed-decoder`, the data tag calls the global `utfpack`, so the page loads `dist/cdn/utfpack.js` before it. This universal decoder reads every format `pack` writes, because each string starts with a marker for its codec and format. Any host that serves the package files unchanged works, including the project's own server (copy `node_modules/utfpack/dist/cdn/`); when the default (no `--embed-decoder`) is chosen, use the host the project already uses, and ask the user when nothing in the project settles it. A host that mirrors npm serves a version only after it is published (`npm view utfpack versions`).

```html
<meta charset="utf-8">
<script src="<URL of utfpack.js>" integrity="sha384-…" crossorigin="anonymous"></script>
```

Take the URL from the table of hosts in `docs/decoder.md` of the package, with the version from `npx utfpack --version`, and take the integrity value from `npx utfpack sri --entry utfpack --kind js`; the value is the same on every host. If the installed version is not published yet, the host cannot serve it: use `--embed-decoder` or the project's own server. For the ES module form, `--kind mjs` gives the value for a `<link rel="modulepreload" integrity=…>`.

`pack` reports its choice on stderr (`codec=… format=… entry=… output=… as-is=…`). Tell the user the codec, the format, the output size and the as-is size. `entry` names the single-format decoder (a smaller decoder for that one codec and format) that `--embed-decoder` puts into the output.

## Put the HTML output into the page

`public/packed.html` is a fragment, not a page: with `--embed-decoder` a `<script>` line that defines the decoder, then one `<script>` line per record; without it only the record lines. On the first pack, add two marker comments to the page, `<!-- utfpack:start -->` and `<!-- utfpack:end -->`, before the page's classic scripts that use the data (and after the decoder tag when the decoder comes from a host). Module scripts run after the page is parsed, so their position does not matter. Put the fragment between them, and on each later pack replace everything between them, so that no stale lines stay.

Then replace each place where the page code fetched one of the packed files with a read from the record: the key is the file's name relative to `--base` as a string (`files['dir/a.json']`), and a file that is not in the record is `undefined`; a text value is a string (`JSON.parse` it for JSON), and a binary value is a `Uint8Array`. The global holds a Promise of the record: read it with `.then` in a classic script or with `await` in a module script. When the page code must have the data synchronously (it runs before any Promise could settle and cannot be made async), add `--sync`: `pack` then uses the lzma codec and the global holds the record itself.

The output of `pack` holds data strings, in the module or script file and in the fragment wherever it is pasted. A base91 or dense string can end with a space that is part of the data, and a dense string (which `pack` may choose unless `--ascii` is given) contains right-to-left letters that editors display reversed. Trimming or hand-editing a string breaks the data, so change the output only by packing again and replacing it whole. Put output files in the ignore lists of tools that rewrite files (editor save actions, formatters, linters that fix files). If such a tool runs over the page that holds the fragment, repeat the checks in "Check the result" and pack again if the data no longer matches.

The decoder and the packer must be the same utfpack version: a dense string of one version does not decode with another version's decoder, and a decoder file does not state its version. So to add or change data on a page that already holds utfpack data, pack all of the page's data again in one `pack` run with the installed version. Pass the old files with the new ones and keep the page's records as they are: the same records, scenes and global names (`--name` or scene name) that the page code reads; a second record packed separately under the same global replaces the first. Then replace the whole region between the markers with the new fragment, which also replaces an embedded decoder; on a page without markers, remove the old decoder and record `<script>` lines and put the markers there. A decoder from a host needs a new URL and integrity value in its tag. If the old files are no longer on disk, recover them with `unpack` one record at a time: it does not read a whole page, so copy one record's `<script>` line (not the decoder line) into a `.html` file of its own, and pack the recovered folder with `--base` set to it so that the keys stay the same. If the installed version cannot decode it, try the earlier versions that `npm view utfpack versions` lists, as `npx utfpack@<version> unpack …`.

## Options that change the result

- The dense format uses non-ASCII characters and gives the smallest string. It needs every tool on the way to keep UTF-8 and the page to declare `<meta charset="utf-8">`. Add `--ascii` when a bundler escapes non-ASCII characters (esbuild without `--charset=utf8`) or the page's encoding is unknown.
- `--codec lzma` for browsers older than Chrome 103, Firefox 113 or Safari 16.4, which lack `DecompressionStream('deflate-raw')`.
- `--csp` prints the `'sha256-…'` hash of each inline script, for the page's `Content-Security-Policy: script-src` (with `--emit html`). A decoder from a host needs that host in `script-src`.
- `--emit script` writes a classic `.js` file with the record line only (with `--embed-decoder`, the decoder first).
- To add a record to a page that already holds a single-format decoder, pack it with `--scene`, or with `--codec` (`deflate` or `lzma`) and `--format` (`base91`, `base64` or `dense`) that match that decoder's entry (`utfpack/lzma` is lzma with base91, `utfpack/dense` is deflate with dense); the universal decoder reads any choice. Either way the record must come from the decoder's version, which holds only when the installed utfpack wrote that decoder. Otherwise pack all of the page's data again as "Put the HTML output into the page" describes.
- `--name` sets the global of a single record (default `utfpackData`) and `--global` the decoder's global (default `utfpack`; the `dist/cdn` files define `utfpack`, so another name needs `--embed-decoder` or a decoder written by `utfpack decoder --entry <entry> --global <name>`). These names and scene names must be plain JS identifiers that are neither reserved words nor window properties such as `name` or `top`; `pack` names the identifier it rejects.

## Check the result

- Module output: `npx utfpack unpack src/packed.js -d unpacked`, then compare `unpacked/` with `assets/`. `unpack` also reads script and html output with one record, and plain strings.
- HTML output: load the page in a headless browser (Playwright or whatever the project uses), await the global, and compare each entry of the record with its file byte for byte. When the decoder URL is not reachable yet (an unpublished version, no network), intercept that request in the browser tool and answer it with the package's own `dist/cdn/utfpack.js` (or `.mjs`); the integrity value matches it.

`npx utfpack --help` lists every command and option. The package README describes the formats, the decoder files and the measurements.
