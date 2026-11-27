# Benchmarks

Measured with:

- utfpack 0.1.0
- esbuild 0.28.2, which builds the as-is baseline and the bundles
- Chrome 156.0.8078.80, headless
- Apple M3 Max
- measured 2026-11

The figures hold for these versions and this machine. `npx utfpack stats` measures your own files ([CLI reference](cli.md#stats)).

Terms: the *as-is module* holds the same files as plain strings in one minified JavaScript module, the baseline for every size. A pair such as `lzma/dense` names the codec (deflate or LZMA, the compression) and the format (base91, base64 or dense, how the compressed bytes become text); [How it works](how-it-works.md) describes both.

## The data

The saving depends on how much data a page carries and what kind it is. The five sets cover the range a page embeds, from a few KB to a few MB, and the two kinds of input that pack differently: multibyte text and many small files.

| Data | Files | Text bytes | What it shows |
|---|---:|---:|---|
| Mixed text: an English manual page, minified JavaScript, a Japanese novel and an excerpt of it, a JSON lock file, a Markdown readme, a license text and an English word list | 8 | 3,626,568 | a few MB of mixed content |
| Japanese text: a novel and an excerpt of it | 2 | 563,278 | multibyte text, where the dense format gains most |
| Small text: a Markdown readme, a license text and a short Japanese excerpt | 3 | 27,620 | tens of KB |
| Tiny text: a license text and a short Japanese excerpt | 2 | 4,837 | a few KB, where the decoder weighs most |
| Many small files: the `package.json`, license and readme files of npm packages, each under 16 KB | 141 | 335,368 | many files compressed as one |

## Method

- Baseline: the as-is module, minified with esbuild and written as `export default Promise.resolve({…})`. The wrapper makes each figure 17 bytes larger than the `as-is=` field of the summary line that `pack` prints (mixed text: 3,629,470 against 3,629,453).
- Size: bytes of the written module.
- Time: from importing the module until its Promise resolves, median of 5 runs, with the single-format decoder of the chosen pair bundled into the module. The module is imported from a blob URL inside the page, so no network time is included.

## Results

### Default module against as-is

The default module holds only the string; the decoder is a separate file. Bytes, as-is measured with esbuild's `charset: 'utf8'`:

| Data | Choice | Default module | as-is | Difference |
|---|---|---:|---:|---:|
| Mixed text, 3.6 MB | lzma/dense | 1,053,916 | 3,629,470 | −71.0% |
| Japanese text, 563 KB | lzma/dense | 157,498 | 564,964 | −72.1% |
| Small text, 28 KB | lzma/dense | 11,941 | 28,142 | −57.6% |
| Tiny text, 4.8 KB | deflate/dense | 2,796 | 4,926 | −43.2% |
| Many small files, 335 KB | lzma/dense | 74,442 | 341,914 | −78.2% |

The default module is 43% to 78% smaller. The decoder adds 1.2 to 6.7 KB as a classic script, which the browser caches (6,650 B for the universal decoder, 5,773 B for `lzma-dense`). All decoder sizes are in [How it works](how-it-works.md#decoders) and [Loading the decoder](decoder.md#the-files).

### With the decoder bundled, ASCII only

With `--embed-decoder --ascii` the single-format decoder of the chosen pair is bundled with the data, and the string is printable ASCII. The difference against the as-is module, decoder included:

| Data | against as-is, utf8 charset | against as-is, esbuild's default charset |
|---|---:|---:|
| Mixed text, 3.6 MB | −69.5% | −73.6% |
| Japanese text, 563 KB | −70.1% | −85.0% |
| Small text, 28 KB | −49.7% | −55.5% |
| Tiny text, 4.8 KB | −12.5% | −49.5% |
| Many small files, 335 KB | −76.1% | −76.1% |

esbuild's default charset escapes non-ASCII characters as `\uXXXX`, which makes the as-is module of Japanese text much larger; the packed ASCII string is not affected. The many small files are ASCII text, so both columns are equal for them. Which column applies depends on the bundler: esbuild with `--charset=utf8` keeps non-ASCII characters, and esbuild without it escapes them.

### Decode time

| Data | as-is | lzma/dense | lzma/base91 | deflate/dense | deflate/base91 |
|---|---:|---:|---:|---:|---:|
| Mixed text, 3.6 MB | 14 ms | 302 ms | 168 ms | not measured | not measured |
| Japanese text, 563 KB | 3 ms | 49 ms | 26 ms | 32 ms | 6 ms |

For the two sets in this table, `pack` chooses lzma/dense by default and lzma/base91 with `--ascii`.

### Deflate against LZMA on single files

Bytes of single files after compression, before the text encoding; the last column is LZMA against deflate. The two codecs trade places on small inputs, which is why `pack` tries both.

| File | Text bytes | deflate | lzma | Difference |
|---|---:|---:|---:|---:|
| an English word list | 2,493,885 | 662,238 | 637,927 | −3.7% |
| a Japanese novel | 559,512 | 161,733 | 133,901 | −17.2% |
| an English manual page | 382,593 | 99,325 | 87,286 | −12.1% |
| minified JavaScript | 97,463 | 20,340 | 19,442 | −4.4% |
| a JSON lock file | 65,495 | 12,478 | 12,193 | −2.3% |
| a Markdown readme | 22,783 | 8,004 | 7,865 | −1.7% |
| a short Japanese excerpt | 3,766 | 1,750 | 1,806 | +3.2% |
| a license text | 1,071 | 617 | 703 | +13.9% |

LZMA wins on larger inputs and loses on the two smallest files.
