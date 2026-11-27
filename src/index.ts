// The decoder for all six formats: the first character of the string names
// the codec and the format. LZMA strings are decoded without
// DecompressionStream, so they also work where it is missing.
import { decode91 } from './base91.ts';
import { unpackContainer } from './container.ts';
import type { Unpacked } from './container.ts';
import { decodeBytes } from './engine.ts';
import { MARKERS, fromBase64, inflateRaw } from './entries.ts';
import { UtfpackError } from './errors.ts';
import { lzmaDecode } from './lzma.ts';
import { dense } from './profiles.ts';

export { UtfpackError } from './errors.ts';
export type { UtfpackErrorCode } from './errors.ts';
export type { Unpacked } from './container.ts';

/** The compressed bytes of `s` and whether they are LZMA; throws 'bad-format' for an unknown marker. */
function compressed(s: string): [lzma: boolean, data: Uint8Array] {
  const marker = typeof s === 'string' && s !== '' ? MARKERS.indexOf(s[0]!) : -1;
  if (marker < 0) {
    throw new UtfpackError('bad-format', 'utfpack: not a utfpack string (unknown marker)');
  }
  const text = s.slice(1);
  const format = marker % 3;
  return [
    marker > 2,
    format === 0 ? decode91(text) : format === 1 ? fromBase64(text) : decodeBytes(dense, text),
  ];
}

/** Synchronous; for LZMA strings only (a deflate string needs the asynchronous unpack). */
export function unpackSync(s: string): Unpacked {
  const [lzma, data] = compressed(s);
  if (!lzma) {
    throw new UtfpackError(
      'bad-format',
      'utfpack: unpackSync needs an lzma string; use unpack for a deflate string',
    );
  }
  return unpackContainer(lzmaDecode(data));
}

export async function unpack(s: string): Promise<Unpacked> {
  const [lzma, data] = compressed(s);
  return unpackContainer(lzma ? lzmaDecode(data) : await inflateRaw(data));
}
