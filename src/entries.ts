import { unpackContainer } from './container.ts';
import type { Unpacked } from './container.ts';
import { UtfpackError } from './errors.ts';

// The first character of a packed string names the codec and the format
// (format version 1): deflate A base91, B base64, C dense; lzma D base91,
// E base64, F dense. The encoded bytes follow it.
export const MARKERS = 'ABCDEF';

/** The encoded part of `s`; throws 'bad-format' unless `s` starts with `marker`. */
export function body(s: string, marker: string): string {
  if (typeof s !== 'string' || s[0] !== marker) {
    throw new UtfpackError('bad-format');
  }
  return s.slice(1);
}

export async function inflateRaw(
  data: Uint8Array,
): Promise<Uint8Array<ArrayBuffer>> {
  const stream = new Response(data as BodyInit).body!.pipeThrough(
    new DecompressionStream('deflate-raw'),
  );
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

export async function unpackDeflated(data: Uint8Array): Promise<Unpacked> {
  return unpackContainer(await inflateRaw(data));
}

export function fromBase64(s: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
}
