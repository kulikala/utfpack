import { UtfpackError } from './errors.ts';
import { chars, bytes } from './profiles.ts';
import type { Profile } from './profiles.ts';
import { encodeBytes, decodeBytes } from './engine.ts';
import { frame, unframe } from './frame.ts';
import { deflate } from './deflate.ts';
import { inflate } from './inflate.ts';
import { hasDecompressionStream, inflateStream } from './stream.ts';

export { chars, bytes, UtfpackError };
export type { Profile, ProfileClass } from './profiles.ts';

export interface EncodeOptions {
  profile?: Profile;
  compress?: boolean | 'auto';
  level?: number;
}

export interface DecodeOptions {
  profile?: Profile;
  maxOutput?: number;
}

function copy(src: Uint8Array): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(src.length);
  out.set(src);
  return out;
}

export function encode(data: Uint8Array, opts: EncodeOptions = {}): string {
  const profile = opts.profile ?? chars;
  const compress = opts.compress ?? 'auto';
  const level = opts.level ?? 9;

  let body: Uint8Array = data;
  let deflated = false;
  if (compress !== false) {
    const compressed = deflate(data, level);
    if (compress === true || compressed.length < data.length) {
      body = compressed;
      deflated = true;
    }
  }

  return encodeBytes(profile, frame(profile, body, deflated));
}

export function decode(text: string, opts: DecodeOptions = {}): Uint8Array<ArrayBuffer> {
  const profile = opts.profile ?? chars;
  const { deflated, body } = unframe(decodeBytes(profile, text));

  if (deflated) {
    return inflate(body, opts.maxOutput);
  }

  if (opts.maxOutput !== undefined && body.length > opts.maxOutput) {
    throw new UtfpackError('too-large');
  }
  return copy(body);
}

export async function decodeAsync(
  text: string,
  opts: DecodeOptions = {},
): Promise<Uint8Array<ArrayBuffer>> {
  const profile = opts.profile ?? chars;
  const { deflated, body } = unframe(decodeBytes(profile, text));

  if (!deflated) {
    if (opts.maxOutput !== undefined && body.length > opts.maxOutput) {
      throw new UtfpackError('too-large');
    }
    return copy(body);
  }

  if (hasDecompressionStream()) {
    return inflateStream(body, opts.maxOutput);
  }
  return inflate(body, opts.maxOutput);
}
