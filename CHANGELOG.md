# Changelog

All notable changes to utfpack are listed here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/).

## [0.2.1] - 2026-12-12

### Changed

- The agent skill keeps the packer and the decoder of a page on one utfpack version when the agent adds data to a page that already holds packed data.
- The agent skill keeps formatters and editors that rewrite files away from packed output.
- If you installed the skill with `utfpack skill --dir`, run that command again to update your copy.

The library, the commands, the decoders and packed output are the same as in 0.2.0, so data packed with 0.2.0 needs no repacking.

## [0.2.0] - 2026-12-12

### Changed

- **Dense strings from 0.1.0 do not decode with 0.2.0, and the reverse.** Repack your data with 0.2.0 and load the 0.2.0 decoder. base91 and base64 strings are unchanged.
- Dense strings use a new alphabet that Unicode normalization leaves unchanged, so editors, form submissions and servers keep a dense string intact. See [The dense alphabet](docs/how-it-works.md#the-dense-alphabet).
- Dense output is about 1.5% larger, and the decoders that read dense strings are about 1.4 KB larger (8 KB for the universal decoder).
- The package is published from GitHub Actions with npm provenance.

## [0.1.0] - 2026-11-27

### Added

- `utfpack pack` packs data files into one text string, written as a JS module, a script or an HTML `<script>` tag, with named scenes for one HTML page. It picks the smallest of the deflate and LZMA codecs and the dense, base91 and base64 formats, or ASCII output only with `--ascii`.
- A universal decoder and single-format decoders for the browser, loaded from a host or put into the output with `--embed-decoder`.
- The commands `sri`, `stats`, `unpack` and `decoder`, a Node and browser API, a Python packer that writes the same format, and an agent skill installed with `utfpack skill`.

[0.2.1]: https://github.com/kulikala/utfpack/compare/v0.2.0...v0.2.1
[0.2.0]: https://github.com/kulikala/utfpack/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/kulikala/utfpack/releases/tag/v0.1.0
