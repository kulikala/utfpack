---
name: utfpack
description: Use when data files (JSON, text, CSV, small binaries) must reach browser JavaScript inside a page or script and the file size matters - a single HTML file, a page opened from disk, a host without gzip, data split across several places on one page - or when a project already uses the utfpack package, its CLI or its Python packer.
---

# utfpack

utfpack packs several files into one compressed string that is safe inside JavaScript and inline `<script>` tags. In the browser the string unpacks to a record of the files: `{ 'a.json': '…', 'logo.png': Uint8Array }` (text as strings, binary as `Uint8Array`). Packing runs locally with `npx utfpack` (Node 22+) or `python3 utfpack_pack.py` (stdlib only); the browser only decodes.

## Pick the output by where the data goes

| The page or app | Command | Page code reads |
|---|---|---|
| Built with a bundler (Vite, esbuild, webpack) | `npx utfpack pack data --base data -o src/data.js` | `import files from './data.js'; const f = await files;` |
| One HTML file, decoder inline | `npx utfpack pack data --base data --emit html -o data.html` | `globalThis.utfpackData` |
| One HTML file, decoder from jsDelivr | add `--cdn jsdelivr` to the line above | `globalThis.utfpackData` |
| Several places on one page, one decoder | `npx utfpack pack --scene settings=data/settings --scene docs=data/docs --emit html [--cdn jsdelivr] -o scenes.html` | `globalThis.settings`, `globalThis.docs` |
| Own call to `unpack` | `npx utfpack pack data --base data --emit string -o data.txt`, decoder tag from `npx utfpack cdn --entry <entry on pack's stderr> --emit tag` | `utfpack.unpack("…")` |
| Python build step | `python3 node_modules/utfpack/python/utfpack_pack.py` with the same arguments | same as above |

`--base data` stores `data/a.json` as `a.json`. Each `--scene` takes one directory or one file, and its names are relative to that directory; to give a scene some of the files of a shared folder, copy them into a directory per scene first. `pack` prints the choice on stderr (`codec=lzma format=base91 entry=utfpack/lzma …`); the entry matters when you add data later.

## Page code after the pasted lines

The `--emit html` output is one `<script>` line for the decoder, then one line per data set. Paste the lines unedited into the page; data lines may move elsewhere in the page but must stay after the decoder line. The page code comes after the data line it reads, in one of three forms:

```html
<script type="module">const files = await globalThis.utfpackData;</script>  <!-- module: top-level await -->
<script>utfpackData.then((files) => { /* … */ });</script>                   <!-- classic script -->
<script>const files = utfpackData;</script>                                    <!-- only with --sync (LZMA) -->
```

The global is a Promise unless `--sync` was given. A classic `<script>` cannot use top-level `await`.

## Options that change the result

- Served with gzip or brotli: pass `--served gzip|brotli`. Under brotli, plain embedding is often smaller for small data; run `npx utfpack stats data --base data` and tell the user the numbers before choosing.
- `--utf8` allows the denser non-ASCII format. Use it only if every tool on the way keeps UTF-8 and the page has `<meta charset="utf-8">`.
- `--cdn jsdelivr` writes `<script src … integrity … crossorigin>` pinned to the installed version. It cannot be combined with `--emit script`, `--no-decoder` or `--global`. The page then needs network access to the CDN, also when opened from disk.
- `--csp` prints the `sha256` hashes of the inline scripts for a Content-Security-Policy.
- Adding a data set to a page that already has a decoder: `pack --scene <name>=<dir> --codec <codec> --format <format> --no-decoder`, with the codec and format of the existing decoder (its stderr line, or the file name in its CDN URL: `lzma.js` is `--codec lzma --format base91`, `base64.js` is `deflate`/`base64`, `utfpack.js` is `deflate`/`base91`).

Names given to `--name`, `--global` and scenes must be plain JS identifiers that are not reserved words or window properties (`name`, `location`, `top`, …); the error message names the rejected one.

## Check the result

- `npx utfpack unpack data.js -d out` restores the files from a module; for a string, add `--entry <entry>`.
- Open the page in a headless browser and read the record, or check the values it renders. A page that imports `./data.js` as a module does not load from `file://`; the `--emit html` forms do.

`npx utfpack --help` lists every option; the package README covers CDN forms with import maps, CSP details and measurements.
