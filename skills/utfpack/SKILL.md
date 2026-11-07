---
name: utfpack
description: Use when data files (JSON, text, Markdown, CSV, small binaries) are embedded in a web page or in browser JavaScript - a standalone or offline HTML file, a page opened from disk, a single-file build, JSON inlined in a script tag, data for several sections of one page - and the size of the page or script matters, or when a project already uses the utfpack package, its CLI or its Python packer.
---

# utfpack

utfpack packs several files into one compressed string and writes it into a JavaScript module or `<script>` tags. In the browser a small **decoder** script (0.8 to 5.5 KB, depending on the compression) turns the string back into a **record**: an object whose keys are the file names and whose values are the contents, such as `{ 'config.json': '{"title":"Hello"}', 'logo.png': Uint8Array }`. A file whose bytes are valid UTF-8 comes back as a string, any other file as a `Uint8Array`. The string never contains `"`, `\`, `<` or a line break, so it can sit inside a quoted string in an inline script.

Packing runs on the developer's machine; the browser only runs the decoder.

## Setup

- In a Node 22+ project: `npm install utfpack`. In a folder without `package.json`, `npx utfpack …` downloads it on first use.
- Python 3.8+ without Node: `curl -fO https://cdn.jsdelivr.net/npm/utfpack/python/utfpack_pack.py`, then `python3 utfpack_pack.py pack …` with the same `pack` options as below. It has no `stats`, `unpack` or `cdn` command.

Below, `data` is a directory that holds the files to pack; copy the files there first if they live in different places. `--base data` stores `data/a.json` under the key `a.json`; without it the key is `data/a.json`.

## Decide whether to pack

Run `npx utfpack stats data --base data`. It prints one row per compression choice and an `as-is` row for embedding the files directly as JS strings, with totals (data plus decoder) in three columns: `Total` (uncompressed), `Total gzip -9` and `Total brotli 11`. Pick the column by how the file reaches the browser:

- opened from disk, sent as an attachment, or served without compression: `Total`;
- served by a web server with gzip or brotli: that column;
- a standalone HTML file with no word on hosting: `Total` (opened from disk);
- otherwise unknown: ask the user.

The packed rows are named `<codec>/<format>`, such as `deflate/base64`. Pack only if the smallest packed row in that column is below the `as-is` row, and tell the user both numbers. `pack` then picks the compression itself; `stats` only answers whether packing pays. Typical outcome: packing wins clearly when uncompressed (20 to 75% smaller from a few KB of data up); under gzip it wins from about 30 KB; under brotli direct embedding is often smaller.

## Pick the command by where the data goes

A **scene** is a named group of files for one section of a page; the scene name becomes the global that holds that group's record.

| The page or app | Command | Page code reads (a Promise of the record) |
|---|---|---|
| Built with a bundler (Vite, esbuild, webpack); not for pages opened from disk | `npx utfpack pack data --base data -o src/data.js` | `import files from './data.js'` |
| One HTML file that must work offline or from disk | `npx utfpack pack data --base data --emit html -o data.html` | `globalThis.utfpackData` |
| HTML pages that may load the decoder from jsDelivr (smaller page, cached across pages, needs network) | `npx utfpack pack data --base data --emit html --cdn jsdelivr -o data.html` | `globalThis.utfpackData` |
| Several sections of one page, each with its own files | `npx utfpack pack --scene settings=dir1 --scene docs=dir2 --emit html [--cdn jsdelivr] -o scenes.html` | `globalThis.settings`, `globalThis.docs` |

Use one row. One record is enough when every section of the page may see all files; scenes keep each section's files apart. The bundler row writes an ES module that imports its decoder from the installed package, so the bundler includes the decoder. Each `--scene name=path` takes one directory or one file; keys are relative to that directory, and a single file is stored under its own name.

`pack` prints its choice on stderr, for example `codec=deflate format=base91 entry=utfpack …`: the **codec** is the compression (deflate or lzma), the **format** is how the compressed bytes become text (base91 or base64; dense only with `--utf8`), and the **entry** is the decoder for that pair. A page has one decoder, so data added to it later must use the same codec and format; keep the `pack` command and its stderr line in the project (a build script, or an HTML comment outside the inserted block).

## Put the HTML output into the page

`data.html` is a fragment, not a page: one `<script>` line that defines the decoder (or loads it from jsDelivr with an `integrity` hash), then one `<script>` line per record (`globalThis.utfpackData=utfpack.unpack("…");`). Write two marker comments into the page where the data belongs, then let a script fill the fragment in between; a later pack replaces exactly the old lines. Without the markers the script changes nothing.

```html
<!-- utfpack:start --><!-- utfpack:end -->
```

```sh
node -e 'const fs=require("fs");const [page,frag]=process.argv.slice(1);const s=fs.readFileSync(page,"utf8");fs.writeFileSync(page,s.replace(/<!-- utfpack:start -->[\s\S]*?<!-- utfpack:end -->/,()=>"<!-- utfpack:start -->\n"+fs.readFileSync(frag,"utf8")+"<!-- utfpack:end -->"))' index.html data.html
```

The block can sit in `<head>` or `<body>`. A record line may move elsewhere in the page, but it must stay after the decoder line. The page code comes after the record line it reads. The global holds a Promise of the record; read it in a classic script with `.then`, or in a module script with `await`:

```html
<script>utfpackData.then((files) => { document.title = JSON.parse(files['config.json']).title; });</script>
<script type="module">const files = await globalThis.utfpackData;</script>
```

For page code that cannot wait for a Promise, add `--sync`: `pack` then uses the lzma codec, whose decoder is larger (about 3.6 KB instead of 0.8 to 1.1 KB), and the global holds the record itself (`const files = utfpackData;`). It works with scenes and with `--cdn`.

## Options that change the result

- `--served gzip` or `--served brotli` tells `pack` that the server compresses the file, so it picks the codec by compressed size. The default is `none`.
- `--utf8` allows the dense format, which uses non-ASCII characters and is smaller. Use it only when every tool on the way keeps UTF-8 and the page declares `<meta charset="utf-8">`; a standalone HTML file written as UTF-8 with that tag qualifies.
- `--cdn jsdelivr` (or `unpkg`) writes a tag pinned to the installed version, with its `integrity` hash. The CDN serves only versions published on npm (`npm view utfpack versions`). It cannot be combined with `--emit script` (a classic `.js` file), `--no-decoder` or `--global`.
- `--csp` prints on stderr the `'sha256-…'` hash of each inline script, for the page's `Content-Security-Policy: script-src`.
- To add a record to a page that already has a decoder, write only the record line with the codec and format of that decoder: `npx utfpack pack --scene changelog=dir3 --codec deflate --format base91 --no-decoder --emit html -o more.html`. For a CDN decoder the file name tells the pair: `utfpack.js` is deflate/base91, `base64.js` deflate/base64, `dense.js` deflate/dense, `lzma.js` lzma/base91, `lzma-base64.js` lzma/base64, `lzma-dense.js` lzma/dense.

`--name` sets the global of a single record (default `utfpackData`) and `--global` the global of an inline decoder (default `utfpack`; a later record line needs the same `--global`). These names and scene names must be plain JS identifiers that are neither reserved words nor window properties such as `name`, `location` or `top`; `pack` rejects others and names the rejected identifier.

## Check the result

- Module: `npx utfpack unpack src/data.js -d out && diff -r data out`. `unpack` reads modules and plain strings, not HTML.
- HTML: load the page in a headless browser and compare the record with the files. With Playwright (`npm install playwright && npx playwright install chromium`), saved as `check.mjs` next to `index.html` and `data/`, run with `node check.mjs`:

  ```js
  import { chromium } from 'playwright';
  import { readFileSync } from 'node:fs';
  const browser = await chromium.launch();
  const page = await browser.newPage();
  await page.goto(new URL('index.html', `file://${process.cwd()}/`).href);
  const files = await page.evaluate(async () => {
    const r = await globalThis.utfpackData; // or the scene global
    return Object.fromEntries(Object.entries(r).map(([k, v]) => [k, typeof v === 'string' ? v : Array.from(v)]));
  });
  for (const [name, value] of Object.entries(files)) {
    const want = readFileSync(`data/${name}`);
    const same = typeof value === 'string' ? value === want.toString('utf8') : Buffer.from(value).equals(want);
    console.log(name, same ? 'ok' : 'DIFFERENT');
  }
  await browser.close();
  ```

  With a CDN decoder whose version is not yet published, answer the CDN request with the package's own file before `goto`; the `integrity` hash matches it: `await page.route('https://cdn.jsdelivr.net/**', (route) => route.fulfill({ path: 'node_modules/utfpack/dist/cdn/utfpack.js', headers: { 'access-control-allow-origin': '*', 'content-type': 'text/javascript' } }))`, with the file name from the tag.

`npx utfpack --help` lists every command and option. The package README has the import-map forms of the CDN setup, CSP details and the measurements; the tasks above do not need it.
