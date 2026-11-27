# Python packer

`python/utfpack_pack.py` packs data from Python with the standard library only (Python 3.8 or later, no pip packages). It writes the same container, markers, codecs and formats as the Node tool, and the same emitted text for the same string, and it embeds the classic decoders, so `--emit html --embed-decoder` and scene mode work without Node at run time. The compressed bytes can differ from the Node tool's (deflate uses zlib instead of zopfli), so the strings are not byte-identical, but every decoder reads both. The output is data only; the page loads a decoder from any host ([Loading the decoder](decoder.md)).

To get the file, take `python/utfpack_pack.py` from the source repository, copy it from an installed npm package (`node_modules/utfpack/python/utfpack_pack.py`) or from the package tarball. `npm pack utfpack` is only a way to fetch the tarball (it installs nothing and runs no packing):

```sh
npm pack utfpack                                              # writes utfpack-<version>.tgz
tar -xzf utfpack-<version>.tgz package/python/utfpack_pack.py # extracts package/python/utfpack_pack.py
```

Run it as `python3 path/to/utfpack_pack.py …` from any directory, or put it next to your code or on `sys.path` and `import utfpack_pack`.

The options and the roles of the arguments are those of `utfpack pack`: `assets` is the input directory (`assets/config.json`, `assets/messages.txt`), `--base assets` makes the stored names `config.json` and `messages.txt`, and `-o` names the output file. Without `-o` the output goes to stdout.

```sh
python3 utfpack_pack.py pack assets --base assets -o public/packed.js                         # export default "<string>";
python3 utfpack_pack.py pack assets --base assets --emit html -o public/packed.html           # data script only
python3 utfpack_pack.py pack assets --base assets --emit html --embed-decoder -o public/packed.html   # inline decoder + data script
python3 utfpack_pack.py pack assets --base assets --embed-decoder -o public/packed.js         # module that imports utfpack/<entry>, for a bundler
python3 utfpack_pack.py pack --scene menu=assets/menu --scene help=assets/help --emit html -o public/scenes.html
python3 utfpack_pack.py decoder --entry utfpack/lzma --emit html -o public/decoder.html
```

The commands are `pack` and `decoder`; the options are those of `utfpack pack` and `utfpack decoder` (see [CLI reference](cli.md)). The Python packer has no `stats`, `sri` or `unpack` command; take the integrity value for a script tag from `utfpack sri` in the Node tool, or from `decoder_sri` below. The API is:

```python
import utfpack_pack as up

# files: file name -> content (str or bytes); result is a dict with the keys 'string', 'codec', 'format', 'entry', 'module'
result = up.pack({'config.json': '{"x":1}', 'logo.bin': b'\xff\x00\x80'}, emit='html')
fragment = up.emit(result, 'html')            # the data script only: <script>globalThis.utfpackData=…</script>
open('public/packed.html', 'w', encoding='utf-8').write(fragment)  # UTF-8, the HTML fragment to paste into a page
hashes = up.csp_hashes(fragment)              # a list: ["'sha256-…'", …], one per inline script

inline = up.pack({'config.json': '{"x":1}'}, emit='html', embed_decoder=True)
offline = up.emit(inline, 'html', embed_decoder=True)  # <script>decoder</script> + data script
decoder = up.decoder_script(inline['entry'])  # decoder text, no <script> tags, no trailing newline
integrity = up.decoder_sri('utfpack')         # the string 'sha384-…' of the classic utfpack.js

scenes = up.pack_scenes({'menu': {'items.json': '[]'}, 'help': {'faq.txt': '2'}})
scene_fragment = up.emit_scenes(scenes, 'html')  # one script per scene
```

- `pack(files, codec='auto', format='auto', ascii=False, emit='module', embed_decoder=False)` and `pack_scenes(scenes, codec='auto', format='auto', ascii=False, emit='script', embed_decoder=False)` take the options of the Node API under snake-case names: `embed_decoder` is `embedDecoder`, and `global_name` (below) is `global`. The smallest string in UTF-8 bytes is chosen; `embed_decoder=True` adds the decoder size of each candidate. As in Node, `emit` only selects the size table for that comparison: the classic decoder sizes for `'script'` and `'html'`, the bundler sizes for `'module'` and `'string'`; `emit()` writes the text. The default is `emit='module'` for `pack`. `pack_scenes` validates `emit` (any of the four modes is accepted) and then ignores it: scenes are written as scripts, so it always counts the classic sizes (its default is `emit='script'`). The CLI passes `embed_decoder=True` for `--embed-decoder`.
- `emit(result, mode, name='utfpackData', global_name='utfpack', sync=False, embed_decoder=False)`; `mode` is `'module'`, `'string'`, `'script'` or `'html'`. The output is data only; with `embed_decoder=True`, `'script'` and `'html'` start with the inline decoder and `'module'` imports the package entry (`import{unpack}from"utfpack/dense";export default unpack("…");`) for a bundler. `pack(...)['module']` is the same module text as `emit(result, 'module', embed_decoder=…)` for the `embed_decoder` given to `pack`.
- `emit_scenes(result, mode, global_name='utfpack', sync=False, embed_decoder=False)`; `mode` is `'script'` or `'html'`.
- `decoder_script(entry, global_name='utfpack')`, `decoder_sri(entry)`, `csp_hashes(html)`. `entry` is a package entry name such as `utfpack/lzma`.

Differences from the Node tool:

- deflate uses zlib, which makes the deflate output about 10% larger than the Node tool's zopfli output.
- If the Python build lacks the `lzma` module, only deflate is offered: `auto` picks among the deflate formats (also for `script` and `html`), and `--codec lzma` is an error. `--sync` with `--emit script` or `--emit html` selects LZMA when no codec is given, so it is an error too.
- The `as-is` figure of the stderr summary line (see [the CLI reference](cli.md#the-summary-line)) is the size of the unminified as-is module.
- `decoder_sri(entry)` returns the integrity value of the classic `.js` file only; there is no `.mjs` value (Node's `sri` takes `'js'` or `'mjs'`).

The [name rules](html.md#global-names) apply (the list is `_RESERVED_NAMES`). Usage errors of the command line print `utfpack: …` and exit with code 1, as the Node tool does.

The fragment is written as UTF-8 (the command line does this itself) because a dense string holds non-ASCII characters that the page reads as UTF-8; `--ascii` keeps the string to printable ASCII.
